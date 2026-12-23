import { delay, withAbort } from "../../../packages/core/src/abort.js";
// Follows the donations contract and keeps Postgres in step with it.
//
//   getEvents (cursor) -> XDR to native -> DonationsDecoder -> DonationStore
//
// The cursor is saved in the same transaction as the rows it covers, so the
// indexer resumes exactly where it stopped. Replays are harmless because
// donations are keyed by receipt id.
import { DonationsDecoder, type DonationDecodeResult, type IgnoreReasonCode } from "../../../packages/protocols/src/donations.js";
import type { CampaignSource, ChainCampaign } from "./contract-reader.js";
import { RpcError, type EventsPage, type StellarRpcClient } from "./rpc.js";
import type { ApplyStats, DonationStore } from "./store.js";
import { toRawEvent } from "./xdr.js";

type Logger = Record<"debug" | "info" | "warn" | "error", (message: string) => void>;
type Applicable = Exclude<DonationDecodeResult, { kind: "ignored" }>;

export interface IndexerOptions {
  contractId?: string;
  contractIds?: string[];
  /** First ledger to read when there is no saved cursor. Defaults to the oldest ledger RPC still has. */
  startLedger?: number;
  pageSize?: number;
  /** Injectable random source for deterministic retry jitter tests. */
  random?: () => number;
}

export interface IndexerMetrics {
  eventsHandled: number;
  donationsInserted: number;
  errors: number;
  lastLedger: number;
  lastSyncAt: number | null;
}

export interface SyncResult extends ApplyStats {
  events: number;
  ignored: number;
  ignoredByReason: Partial<Record<IgnoreReasonCode, number>>;
  lastLedger: number;
  /** True when the page was not full, so there is nothing more to read right now. */
  caughtUp: boolean;
  byContract: Record<string, ContractSyncResult>;
}

export interface ContractSyncResult extends ApplyStats {
  contractId: string;
  events: number;
  ignored: number;
  ignoredByReason: Partial<Record<IgnoreReasonCode, number>>;
  lastLedger: number;
  caughtUp: boolean;
}

const quietLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

export class DonationsIndexer {
  private readonly decoders = new Map<string, DonationsDecoder>();
  private readonly pageSize: number;
  private readonly random: () => number;
  private readonly metrics: IndexerMetrics = {
    eventsHandled: 0,
    donationsInserted: 0,
    errors: 0,
    lastLedger: 0,
    lastSyncAt: null,
  };

  constructor(
    private readonly rpc: Pick<StellarRpcClient, "getEvents" | "getHealth">,
    private readonly store: DonationStore,
    private readonly campaigns: CampaignSource | ((contractId: string) => CampaignSource),
    private readonly options: IndexerOptions,
    private readonly logger: Logger = quietLogger,
  ) {
    for (const contractId of this.contractIds()) {
      this.decoders.set(contractId, new DonationsDecoder(contractId));
    }
    this.pageSize = options.pageSize ?? 100;
    this.random = options.random ?? Math.random;
  }

  getMetrics(): Readonly<IndexerMetrics> {
    return { ...this.metrics };
  }

  private contractIds(): string[] {
    const ids = this.options.contractIds?.length
      ? this.options.contractIds
      : this.options.contractId
        ? [this.options.contractId]
        : [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      const trimmed = id.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
    if (out.length === 0) throw new Error("at least one contract id is required");
    return out;
  }

  private campaignSource(contractId: string): CampaignSource {
    return typeof this.campaigns === "function" ? this.campaigns(contractId) : this.campaigns;
  }

  /** Reads one page of events after the saved cursor and stores it. */
  async syncOnce(signal?: AbortSignal): Promise<SyncResult> {
    signal?.throwIfAborted();
    const byContract: Record<string, ContractSyncResult> = {};
    const total: SyncResult = {
      campaignsCreated: 0,
      donationsInserted: 0,
      donationsSkipped: 0,
      campaignsClosed: 0,
      campaignsSeeded: 0,
      events: 0,
      ignored: 0,
      ignoredByReason: {},
      lastLedger: this.metrics.lastLedger,
      caughtUp: true,
      byContract,
    };
    for (const contractId of this.contractIds()) {
      const result = await this.syncContractOnce(contractId, signal);
      byContract[contractId] = result;
      total.campaignsCreated += result.campaignsCreated;
      total.donationsInserted += result.donationsInserted;
      total.donationsSkipped += result.donationsSkipped;
      total.campaignsClosed += result.campaignsClosed;
      total.campaignsSeeded += result.campaignsSeeded;
      total.events += result.events;
      total.ignored += result.ignored;
      for (const [code, count] of Object.entries(result.ignoredByReason)) {
        const key = code as IgnoreReasonCode;
        total.ignoredByReason[key] = (total.ignoredByReason[key] ?? 0) + (count ?? 0);
      }
      total.lastLedger = Math.max(total.lastLedger, result.lastLedger);
      total.caughtUp = total.caughtUp && result.caughtUp;
    }
    this.metrics.lastSyncAt = Date.now();
    return total;
  }

  private async syncContractOnce(contractId: string, signal?: AbortSignal): Promise<ContractSyncResult> {
    const saved = await this.store.getCursor(contractId);
    signal?.throwIfAborted();
    let page: EventsPage;
    if (saved?.cursor) {
      try {
        page = await this.rpc.getEvents({ contractId, cursor: saved.cursor, limit: this.pageSize }, signal);
      } catch (err) {
        if (!(err instanceof RpcError)) throw err;
        // The cursor fell out of the RPC retention window (the indexer was
        // down too long). Restart from the oldest ledger RPC still has and
        // say so: events in between are lost to this source.
        const { oldestLedger } = await this.rpc.getHealth(signal);
        this.logger.warn(`[${contractId}] cursor rejected (${err.message}); restarting at ledger ${oldestLedger}, possible gap`);
        page = await this.rpc.getEvents({ contractId, startLedger: oldestLedger, limit: this.pageSize }, signal);
      }
    } else {
      const { oldestLedger } = await this.rpc.getHealth(signal);
      const startLedger = Math.max(this.options.startLedger ?? oldestLedger, oldestLedger);
      this.logger.info(`[${contractId}] no saved cursor; starting at ledger ${startLedger}`);
      page = await this.rpc.getEvents({ contractId, startLedger, limit: this.pageSize }, signal);
    }

    signal?.throwIfAborted();
    const full = page.events.length >= this.pageSize;
    const lastEventLedger = page.events.reduce((max, e) => Math.max(max, e.ledger), 0);
    const lastLedger = full ? lastEventLedger : Math.max(page.latestLedger, lastEventLedger);
    const { applicable, ignored, ignoredByReason } = this.decode(contractId, page);
    const seeded = await this.seedMissingCampaigns(contractId, applicable, signal);
    signal?.throwIfAborted();
    const stats = await this.store.applyBatch(contractId, applicable, seeded, {
      cursor: page.cursor || saved?.cursor || null,
      lastLedger,
    }, signal);
    signal?.throwIfAborted();
    this.metrics.eventsHandled += page.events.length;
    this.metrics.donationsInserted += stats.donationsInserted;
    this.metrics.lastLedger = Math.max(this.metrics.lastLedger, lastLedger);
    if (page.events.length > 0) {
      this.logger.info(
        `[${contractId}] ledger ${lastLedger}: ${page.events.length} events, ${stats.donationsInserted} new donations, ` +
          `${stats.campaignsCreated} new campaigns, ${stats.campaignsSeeded} filled from contract state`,
      );
    }
    const notableIgnored = Object.entries(ignoredByReason).filter(
      ([code, count]) => code !== "unknown_event" && (count ?? 0) > 0
    );
    if (notableIgnored.length > 0) {
      const summary = notableIgnored.map(([code, count]) => `${code}=${count}`).join(", ");
      this.logger.info(`[${contractId}] ledger ${lastLedger}: ignored events (${summary})`);
    }
    return { contractId, ...stats, events: page.events.length, ignored, ignoredByReason, lastLedger, caughtUp: !full };
  }

  /**
   * Re-reads `fromLedger..toLedger` (inclusive) and stores anything missing.
   * The saved cursor is not touched, so this is safe while the indexer runs.
   */
  async backfill(fromLedger: number, toLedger: number, contractId = this.contractIds()[0]): Promise<ApplyStats & { events: number }> {
    const total: ApplyStats & { events: number } = {
      campaignsCreated: 0,
      donationsInserted: 0,
      donationsSkipped: 0,
      campaignsClosed: 0,
      campaignsSeeded: 0,
      events: 0,
    };
    let page = await this.rpc.getEvents({
      contractId,
      startLedger: fromLedger,
      endLedger: toLedger + 1,
      limit: this.pageSize,
    });
    for (;;) {
      const inRange = { ...page, events: page.events.filter((e) => e.ledger <= toLedger) };
      const { applicable } = this.decode(contractId, inRange);
      const seeded = await this.seedMissingCampaigns(contractId, applicable);
      const stats = await this.store.applyBatch(contractId, applicable, seeded);
      total.events += inRange.events.length;
      total.campaignsCreated += stats.campaignsCreated;
      total.donationsInserted += stats.donationsInserted;
      total.donationsSkipped += stats.donationsSkipped;
      total.campaignsClosed += stats.campaignsClosed;
      total.campaignsSeeded += stats.campaignsSeeded;
      const done =
        page.events.length < this.pageSize || inRange.events.length < page.events.length || !page.cursor;
      if (done) return total;
      page = await this.rpc.getEvents({ contractId, cursor: page.cursor, limit: this.pageSize });
    }
  }

  /** Drains full pages until caught up, then returns. Errors propagate. */
  async runOnce(signal?: AbortSignal): Promise<SyncResult> {
    let result: SyncResult;
    do {
      signal?.throwIfAborted();
      result = await this.syncOnce(signal);
      signal?.throwIfAborted();
    } while (!result.caughtUp);
    return result;
  }

  /** Polls until `signal` aborts, sleeping `pollMs` once caught up and backing off on errors. */
  async run(pollMs: number, signal: AbortSignal): Promise<void> {
    let failures = 0;
    while (!signal.aborted) {
      let wait = pollMs;
      try {
        const result = await withAbort(this.syncOnce(signal), signal);
        failures = 0;
        if (!result.caughtUp) wait = 0;
      } catch (err) {
        if (signal.aborted) return;
        failures += 1;
        this.metrics.errors += 1;
        wait = retryDelay(pollMs, failures, this.random);
        this.logger.error(`sync failed (attempt ${failures}): ${(err as Error).message}; retrying in ${wait} ms`);
      }
      if (signal.aborted) return;
      if (wait > 0) {
        try {
          await delay(wait, signal);
        } catch (error) {
          if (signal.aborted) return;
          throw error;
        }
      }
    }
  }

  private decode(contractId: string, page: EventsPage): {
    applicable: Applicable[];
    ignored: number;
    ignoredByReason: Partial<Record<IgnoreReasonCode, number>>;
  } {
    const decoder = this.decoders.get(contractId) ?? new DonationsDecoder(contractId);
    this.decoders.set(contractId, decoder);
    const applicable: Applicable[] = [];
    const ignoredByReason: Partial<Record<IgnoreReasonCode, number>> = {};
    let ignored = 0;
    for (const event of page.events) {
      const result = decoder.decode(toRawEvent(event));
      if (result.kind === "ignored") {
        ignored += 1;
        ignoredByReason[result.reasonCode] = (ignoredByReason[result.reasonCode] ?? 0) + 1;
        this.logger.debug(`[${contractId}] ignored event ${event.id}: ${result.reason}`);
      } else {
        applicable.push(result);
      }
    }
    return { applicable, ignored, ignoredByReason };
  }

  /** Reads campaigns referenced in this batch that have no row and no creation event in it. */
  private async seedMissingCampaigns(
    contractId: string,
    results: Applicable[],
    signal?: AbortSignal,
  ): Promise<ChainCampaign[]> {
    const created = new Set<number>();
    const referenced = new Set<number>();
    for (const r of results) {
      // Allowlist events are contract-wide and reference no campaign.
      if (r.kind === "token_allowed" || r.kind === "token_disallowed") continue;
      if (r.kind === "campaign_created") created.add(r.record.campaignId);
      else if (!created.has(r.record.campaignId)) referenced.add(r.record.campaignId);
    }
    const missing = await this.store.missingCampaigns(contractId, [...referenced]);
    const seeded: ChainCampaign[] = [];
    const source = this.campaignSource(contractId);
    for (const id of missing) {
      signal?.throwIfAborted();
      const campaign = await source.getCampaign(id, signal);
      if (campaign) seeded.push(campaign);
      else this.logger.warn(`[${contractId}] campaign ${id} is referenced by an event but not found on the contract`);
    }
    return seeded;
  }
}

export function retryDelay(pollMs: number, failures: number, random: () => number = Math.random): number {
  const backoff = Math.min(pollMs * 2 ** failures, 60_000);
  return Math.round(backoff * (1 + random() * 0.2));
}

