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
import type { ApplyStats, DonationStore, ReceiptRow } from "./store.js";
import { toRawEvent } from "./xdr.js";

type Logger = Record<"debug" | "info" | "warn" | "error", (message: string) => void>;
type Applicable = Exclude<DonationDecodeResult, { kind: "ignored" }>;

/** How often open campaigns are re-read from the contract to catch drift. */
export const CAMPAIGN_RESYNC_MS = 10 * 60_000;
/** Attempts to read a new campaign's text from the contract before leaving it to the re-sync. */
const ENRICH_ATTEMPTS = 4;

export interface IndexerOptions {
  contractId: string;
  /** First ledger to read when there is no saved cursor. Defaults to the oldest ledger RPC still has. */
  startLedger?: number;
  pageSize?: number;
  /** Base delay for retrying contract reads; doubles per attempt. Defaults to 1000 ms. */
  retryBaseMs?: number;
  /** Injectable random source for deterministic retry jitter tests. */
  random?: () => number;
}

export interface IndexerMetrics {
  eventsHandled: number;
  donationsInserted: number;
  /** Receipt ids missing between two stored donations (each one triggers a targeted backfill). */
  receiptGaps: number;
  /** Donations whose raised_after is not the campaign's previous raised_after plus amount. */
  raisedMismatches: number;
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
    receiptGaps: 0,
    raisedMismatches: 0,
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
  async syncOnce(signal?: AbortSignal): Promise<SyncResult> {
    signal?.throwIfAborted();
    const { contractId } = this.options;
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
        this.logger.warn(`cursor rejected (${err.message}); restarting at ledger ${oldestLedger}, possible gap`);
        page = await this.rpc.getEvents({ contractId, startLedger: oldestLedger, limit: this.pageSize }, signal);
      }
    } else {
      const { oldestLedger } = await this.rpc.getHealth(signal);
      const startLedger = Math.max(this.options.startLedger ?? oldestLedger, oldestLedger);
      this.logger.info(`no saved cursor; starting at ledger ${startLedger}`);
      page = await this.rpc.getEvents({ contractId, startLedger, limit: this.pageSize }, signal);
    }

    signal?.throwIfAborted();
    const full = page.events.length >= this.pageSize;
    const lastEventLedger = page.events.reduce((max, e) => Math.max(max, e.ledger), 0);
    const lastLedger = full ? lastEventLedger : Math.max(page.latestLedger, lastEventLedger);
    const { applicable, ignored, ignoredByReason } = this.decode(page);
    const seeded = await this.seedMissingCampaigns(applicable, signal);
    signal?.throwIfAborted();
    const stats = await this.store.applyBatch(contractId, applicable, seeded, {
      cursor: page.cursor || saved?.cursor || null,
      lastLedger,
    }, signal);
    signal?.throwIfAborted();
    await this.enrichCreated(applicable, signal);
    const checks = await this.checkReceipts(applicable, signal);
    this.metrics.eventsHandled += page.events.length;
    this.metrics.donationsInserted += stats.donationsInserted;
    this.metrics.receiptGaps += checks.gaps;
    this.metrics.raisedMismatches += checks.raisedMismatches;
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
      await this.enrichCreated(applicable);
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

  /** Re-reads every open campaign from the contract, so titles and raised totals catch up with drift. */
  async resyncOpenCampaigns(signal?: AbortSignal): Promise<number> {
    let refreshed = 0;
    for (const id of await this.store.openCampaignIds()) {
      signal?.throwIfAborted();
      try {
        const chain = await this.campaigns.getCampaign(id, signal);
        if (!chain) continue;
        await this.store.refreshCampaign(id, { title: chain.title, description: chain.description, raised: chain.raised });
        refreshed += 1;
      } catch (err) {
        if (signal?.aborted) throw err;
        this.logger.warn(`campaign ${id} re-sync failed: ${(err as Error).message}`);
      }
    }
    return refreshed;
  }

  /** Polls until `signal` aborts, sleeping `pollMs` once caught up and backing off on errors. */
  async run(pollMs: number, signal: AbortSignal): Promise<void> {
    let failures = 0;
    let lastResync = 0;
    while (!signal.aborted) {
      let wait = pollMs;
      if (Date.now() - lastResync >= CAMPAIGN_RESYNC_MS) {
        lastResync = Date.now();
        try {
          await withAbort(this.resyncOpenCampaigns(signal), signal);
        } catch (err) {
          if (signal.aborted) return;
          this.logger.warn(`campaign re-sync failed: ${(err as Error).message}`);
        }
      }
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

  /**
   * Checks the receipts stored for this batch: ids must have no gaps, and each
   * raised_after must equal the campaign's previous raised_after plus amount.
   * A gap is backfilled from the ledgers of its neighbouring receipts.
   */
  private async checkReceipts(
    results: Applicable[],
    signal?: AbortSignal,
  ): Promise<{ gaps: number; raisedMismatches: number }> {
    const ids = results.flatMap((r) => (r.kind === "donation" ? [Number(r.record.receiptId)] : []));
    if (ids.length === 0) return { gaps: 0, raisedMismatches: 0 };
    const low = Math.min(...ids);
    const high = Math.max(...ids);
    let rows = await this.store.receiptWindow(low, high);
    const gaps = findReceiptGaps(rows);
    for (const gap of gaps) {
      signal?.throwIfAborted();
      this.logger.warn(
        `receipts ${gap.fromReceipt} and ${gap.toReceipt} are not consecutive; backfilling ledgers ${gap.fromLedger}-${gap.toLedger}`,
      );
      try {
        await this.backfill(gap.fromLedger, gap.toLedger);
      } catch (err) {
        if (signal?.aborted) throw err;
        this.logger.error(`receipt gap backfill failed: ${(err as Error).message}`);
      }
    }
    if (gaps.length > 0) {
      // Re-read after backfilling, so a mismatch caused by a missing receipt is counted only if it persists.
      rows = await this.store.receiptWindow(low, high);
      this.logger.warn(`${gaps.length} receipt gap(s) found, ${this.metrics.receiptGaps + gaps.length} in total`);
    }
    const raisedMismatches = findRaisedMismatches(rows).length;
    if (raisedMismatches > 0) {
      this.logger.warn(`${raisedMismatches} donation(s) disagree with the campaign's previous raised total`);
    }
    return { gaps: gaps.length, raisedMismatches };
  }

  /** Fills title and description for campaigns created in this batch. Failures wait for the re-sync. */
  private async enrichCreated(results: Applicable[], signal?: AbortSignal): Promise<void> {
    for (const r of results) {
      if (r.kind !== "campaign_created") continue;
      const id = r.record.campaignId;
      try {
        const chain = await withRetry(
          () => this.campaigns.getCampaign(id, signal),
          ENRICH_ATTEMPTS,
          this.options.retryBaseMs ?? 1000,
          this.random,
          signal,
        );
        if (chain) {
          await this.store.refreshCampaign(id, { title: chain.title, description: chain.description });
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        this.logger.warn(`campaign ${id} text not filled yet (${(err as Error).message}); the re-sync will retry`);
      }
    }
  }

  /** Reads campaigns referenced in this batch that have no row and no creation event in it. */
  private async seedMissingCampaigns(results: Applicable[], signal?: AbortSignal): Promise<ChainCampaign[]> {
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
      signal?.throwIfAborted();
      const campaign = await this.campaigns.getCampaign(id, signal);
      if (campaign) seeded.push(campaign);
      else this.logger.warn(`campaign ${id} is referenced by an event but not found on the contract`);
    }
    return seeded;
  }
}

/** Runs `fn` up to `attempts` times, waiting with exponential backoff between failures. */
async function withRetry<T>(
  fn: () => Promise<T>,
  attempts: number,
  baseMs: number,
  random: () => number,
  signal?: AbortSignal,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= attempts || signal?.aborted) throw err;
      await delay(retryDelay(baseMs, attempt, random), signal);
    }
  }
}

/** A missing receipt range: the stored receipts on either side and their ledgers. */
export interface ReceiptGap {
  fromReceipt: number;
  fromLedger: number;
  toReceipt: number;
  toLedger: number;
}

/** Gaps between consecutive stored receipts; `rows` must be in receipt order. */
export function findReceiptGaps(rows: ReceiptRow[]): ReceiptGap[] {
  const gaps: ReceiptGap[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const before = rows[i - 1];
    const after = rows[i];
    if (after.receiptId - before.receiptId > 1) {
      gaps.push({
        fromReceipt: before.receiptId,
        fromLedger: before.ledger,
        toReceipt: after.receiptId,
        toLedger: after.ledger,
      });
    }
  }
  return gaps;
}

/**
 * Receipt ids whose raised_after is not the previous raised_after of the same
 * campaign plus their amount. Pairs are compared only within `rows`.
 */
export function findRaisedMismatches(rows: ReceiptRow[]): number[] {
  const previous = new Map<number, ReceiptRow>();
  const mismatches: number[] = [];
  for (const row of rows) {
    const before = previous.get(row.campaignId);
    if (before && before.raisedAfter !== null && row.raisedAfter !== null) {
      if (BigInt(before.raisedAfter) + BigInt(row.amount) !== BigInt(row.raisedAfter)) {
        mismatches.push(row.receiptId);
      }
    }
    previous.set(row.campaignId, row);
  }
  return mismatches;
}

export function retryDelay(pollMs: number, failures: number, random: () => number = Math.random): number {
  const backoff = Math.min(pollMs * 2 ** failures, 60_000);
  return Math.round(backoff * (1 + random() * 0.2));
}

