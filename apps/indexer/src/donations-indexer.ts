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
  contractId: string;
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
}

const quietLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };

export class DonationsIndexer {
  private readonly decoder: DonationsDecoder;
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
    private readonly campaigns: CampaignSource,
    private readonly options: IndexerOptions,
    private readonly logger: Logger = quietLogger,
  ) {
    this.decoder = new DonationsDecoder(options.contractId);
    this.pageSize = options.pageSize ?? 100;
    this.random = options.random ?? Math.random;
  }

  getMetrics(): Readonly<IndexerMetrics> {
    return { ...this.metrics };
  }

  /** Reads one page of events after the saved cursor and stores it. */
  async syncOnce(): Promise<SyncResult> {
    const { contractId } = this.options;
    const saved = await this.store.getCursor(contractId);
    let page: EventsPage;
    if (saved?.cursor) {
      try {
        page = await this.rpc.getEvents({ contractId, cursor: saved.cursor, limit: this.pageSize });
      } catch (err) {
        if (!(err instanceof RpcError)) throw err;
        // The cursor fell out of the RPC retention window (the indexer was
        // down too long). Restart from the oldest ledger RPC still has and
        // say so: events in between are lost to this source.
        const { oldestLedger } = await this.rpc.getHealth();
        this.logger.warn(`cursor rejected (${err.message}); restarting at ledger ${oldestLedger}, possible gap`);
        page = await this.rpc.getEvents({ contractId, startLedger: oldestLedger, limit: this.pageSize });
      }
    } else {
      const { oldestLedger } = await this.rpc.getHealth();
      const startLedger = Math.max(this.options.startLedger ?? oldestLedger, oldestLedger);
      this.logger.info(`no saved cursor; starting at ledger ${startLedger}`);
      page = await this.rpc.getEvents({ contractId, startLedger, limit: this.pageSize });
    }

    const full = page.events.length >= this.pageSize;
    const lastEventLedger = page.events.reduce((max, e) => Math.max(max, e.ledger), 0);
    const lastLedger = full ? lastEventLedger : Math.max(page.latestLedger, lastEventLedger);
    const { applicable, ignored, ignoredByReason } = this.decode(page);
    const seeded = await this.seedMissingCampaigns(applicable);
    const stats = await this.store.applyBatch(contractId, applicable, seeded, {
      cursor: page.cursor || saved?.cursor || null,
      lastLedger,
    });
    this.metrics.eventsHandled += page.events.length;
    this.metrics.donationsInserted += stats.donationsInserted;
    this.metrics.lastLedger = lastLedger;
    this.metrics.lastSyncAt = Date.now();
    if (page.events.length > 0) {
      this.logger.info(
        `ledger ${lastLedger}: ${page.events.length} events, ${stats.donationsInserted} new donations, ` +
          `${stats.campaignsCreated} new campaigns, ${stats.campaignsSeeded} filled from contract state`,
      );
    }
    const notableIgnored = Object.entries(ignoredByReason).filter(
      ([code, count]) => code !== "unknown_event" && (count ?? 0) > 0
    );
    if (notableIgnored.length > 0) {
      const summary = notableIgnored.map(([code, count]) => `${code}=${count}`).join(", ");
      this.logger.info(`ledger ${lastLedger}: ignored events (${summary})`);
    }
    return { ...stats, events: page.events.length, ignored, ignoredByReason, lastLedger, caughtUp: !full };
  }

  /**
   * Re-reads `fromLedger..toLedger` (inclusive) and stores anything missing.
   * The saved cursor is not touched, so this is safe while the indexer runs.
   */
  async backfill(fromLedger: number, toLedger: number): Promise<ApplyStats & { events: number }> {
    const { contractId } = this.options;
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
      const { applicable } = this.decode(inRange);
      const seeded = await this.seedMissingCampaigns(applicable);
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

  /** Polls until `signal` aborts, sleeping `pollMs` once caught up and backing off on errors. */
  async run(pollMs: number, signal: AbortSignal): Promise<void> {
    let failures = 0;
    while (!signal.aborted) {
      let wait = pollMs;
      try {
        const result = await this.syncOnce();
        failures = 0;
        if (!result.caughtUp) wait = 0;
      } catch (err) {
        failures += 1;
        this.metrics.errors += 1;
        wait = retryDelay(pollMs, failures, this.random);
        this.logger.error(`sync failed (attempt ${failures}): ${(err as Error).message}; retrying in ${wait} ms`);
      }
      if (wait > 0) await sleep(wait, signal);
    }
  }

  private decode(page: EventsPage): {
    applicable: Applicable[];
    ignored: number;
    ignoredByReason: Partial<Record<IgnoreReasonCode, number>>;
  } {
    const applicable: Applicable[] = [];
    const ignoredByReason: Partial<Record<IgnoreReasonCode, number>> = {};
    let ignored = 0;
    for (const event of page.events) {
      const result = this.decoder.decode(toRawEvent(event));
      if (result.kind === "ignored") {
        ignored += 1;
        ignoredByReason[result.reasonCode] = (ignoredByReason[result.reasonCode] ?? 0) + 1;
        this.logger.debug(`ignored event ${event.id}: ${result.reason}`);
      } else {
        applicable.push(result);
      }
    }
    return { applicable, ignored, ignoredByReason };
  }

  /** Reads campaigns referenced in this batch that have no row and no creation event in it. */
  private async seedMissingCampaigns(results: Applicable[]): Promise<ChainCampaign[]> {
    const created = new Set<number>();
    const referenced = new Set<number>();
    for (const r of results) {
      // Allowlist events are contract-wide and reference no campaign.
      if (r.kind === "token_allowed" || r.kind === "token_disallowed") continue;
      if (r.kind === "campaign_created") created.add(r.record.campaignId);
      else if (!created.has(r.record.campaignId)) referenced.add(r.record.campaignId);
    }
    const missing = await this.store.missingCampaigns([...referenced]);
    const seeded: ChainCampaign[] = [];
    for (const id of missing) {
      const campaign = await this.campaigns.getCampaign(id);
      if (campaign) seeded.push(campaign);
      else this.logger.warn(`campaign ${id} is referenced by an event but not found on the contract`);
    }
    return seeded;
  }
}

export function retryDelay(pollMs: number, failures: number, random: () => number = Math.random): number {
  const backoff = Math.min(pollMs * 2 ** failures, 60_000);
  return Math.round(backoff * (1 + random() * 0.2));
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
