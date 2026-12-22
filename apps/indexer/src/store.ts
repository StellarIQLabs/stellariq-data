import type { XlmUsdPrice } from "../../../packages/prices/src/index.js";
// Writes decoded donation events to Postgres. Every batch is applied in one
// transaction together with the new cursor, so a crash never leaves rows
// written without the cursor (or the reverse), and replaying a range is safe:
// donations are keyed by receipt id and inserted at most once.
import type { SqlClient } from "../../../database/sql.js";
import { CHANNELS, type JobQueue } from "../../../packages/core/src/queue.js";
import { createLogger } from "../../../packages/core/src/logger.js";
import type { DonationDecodeResult } from "../../../packages/protocols/src/donations.js";
import type { ChainCampaign } from "./contract-reader.js";

export interface IndexerCursor {
  cursor: string | null;
  lastLedger: number;
}

export interface ApplyStats {
  campaignsCreated: number;
  donationsInserted: number;
  donationsSkipped: number;
  campaignsClosed: number;
  campaignsSeeded: number;
}

/** A stored donation, as the receipt checks read it. */
export interface ReceiptRow {
  receiptId: number;
  campaignId: number;
  amount: string;
  raisedAfter: string | null;
  ledger: number;
}

export interface DonationLiveEvent {
  campaignId: number;
  receiptId: string;
  donor: string;
  amount: string;
  txHash: string;
}

export type DonationPublisher = Pick<JobQueue, "publish">;

type Applicable = Exclude<DonationDecodeResult, { kind: "ignored" }>;

export interface DonationValuation {
  nativeTokenId: string;
  priceAt(timestamp: string, signal?: AbortSignal): Promise<XlmUsdPrice | null>;
}

export class DonationStore {
  constructor(
    private readonly sql: SqlClient,
    private readonly publisher?: DonationPublisher,
    private readonly onPublishError?: (error: unknown, event: DonationLiveEvent) => void,
    private readonly logger = createLogger("indexer"),
    private readonly valuation?: DonationValuation,
  ) {}

  async getCursor(contractId: string): Promise<IndexerCursor | null> {
    const rows = await this.sql.query<{ cursor: string | null; last_ledger: number }>(
      "SELECT cursor, last_ledger FROM indexer_state WHERE contract_id = $1",
      [contractId],
    );
    const row = rows[0];
    return row ? { cursor: row.cursor, lastLedger: Number(row.last_ledger) } : null;
  }

  /** Campaign ids from `ids` that have no row yet. */
  async missingCampaigns(ids: number[]): Promise<number[]> {
    if (ids.length === 0) return [];
    const rows = await this.sql.query<{ id: number }>("SELECT id FROM campaigns WHERE id = ANY($1::bigint[])", [
      ids,
    ]);
    const known = new Set(rows.map((r) => Number(r.id)));
    return ids.filter((id) => !known.has(id));
  }

  /**
   * Stored donations from the last receipt before `fromReceipt` through
   * `toReceipt`, in receipt order: the window the gap checks need.
   */
  async receiptWindow(fromReceipt: number, toReceipt: number): Promise<ReceiptRow[]> {
    const rows = await this.sql.query<{
      receipt_id: number | string;
      campaign_id: number | string;
      amount: string;
      raised_after: string | null;
      ledger: number;
    }>(
      `SELECT receipt_id, campaign_id, amount, raised_after, ledger FROM donations
       WHERE receipt_id >= (SELECT COALESCE(MAX(receipt_id), 0) FROM donations WHERE receipt_id < $1)
         AND receipt_id <= $2
       ORDER BY receipt_id`,
      [fromReceipt, toReceipt],
    );
    return rows.map((r) => ({
      receiptId: Number(r.receipt_id),
      campaignId: Number(r.campaign_id),
      amount: String(r.amount),
      raisedAfter: r.raised_after === null ? null : String(r.raised_after),
      ledger: Number(r.ledger),
    }));
  }

  /** Ids of campaigns still open, for the periodic re-sync against the contract. */
  async openCampaignIds(): Promise<number[]> {
    const rows = await this.sql.query<{ id: number }>("SELECT id FROM campaigns WHERE open");
    return rows.map((r) => Number(r.id));
  }

  /** Fills title and description from the contract. `raised` only ever moves up. */
  async refreshCampaign(
    id: number,
    fields: { title: string | null; description: string | null; raised?: string },
  ): Promise<void> {
    await this.sql.query(
      `UPDATE campaigns
       SET title = COALESCE($2, title),
           description = COALESCE($3, description),
           raised = GREATEST(raised, $4::numeric),
           updated_at = NOW()
       WHERE id = $1`,
      [id, fields.title, fields.description, fields.raised ?? null],
    );
  }

  /**
   * Applies decoded events in order, inserts `seeded` campaigns read from the
   * contract first, and saves the cursor. Pass `cursor: undefined` to apply
   * without moving the cursor (used by backfill).
   */
  async applyBatch(
    contractId: string,
    results: Applicable[],
    seeded: ChainCampaign[],
    cursor?: IndexerCursor,
    signal?: AbortSignal,
  ): Promise<ApplyStats> {
    signal?.throwIfAborted();
    const quotes = new Map<string, XlmUsdPrice | null>();
    const tokens = new Map<number, string>();
    const { stats, inserted } = await this.sql.transaction(async (tx) => {
      const stats: ApplyStats = {
        campaignsCreated: 0,
        donationsInserted: 0,
        donationsSkipped: 0,
        campaignsClosed: 0,
        campaignsSeeded: 0,
      };
      const inserted: DonationLiveEvent[] = [];

      for (const c of seeded) {
        signal?.throwIfAborted();
        // created_ledger 0 marks a row filled from contract state because
        // its creation event was outside the RPC retention window.
        const rows = await tx.query(
          `INSERT INTO campaigns (id, contract_id, creator, beneficiary, token, goal, raised, deadline, open, created_ledger, title, description)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10, $11)
           ON CONFLICT (id) DO NOTHING RETURNING id`,
          [c.id, contractId, c.creator, c.beneficiary, c.token, c.goal, c.raised, c.deadline, c.open, c.title, c.description],
        );
        stats.campaignsSeeded += rows.length;
      }

      for (const r of results) {
        signal?.throwIfAborted();
        switch (r.kind) {
          case "campaign_created": {
            const c = r.record;
            const rows = await tx.query(
              `INSERT INTO campaigns (id, contract_id, creator, beneficiary, token, goal, deadline, created_ledger, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
               ON CONFLICT (id) DO NOTHING RETURNING id`,
              [c.campaignId, contractId, c.creator, c.beneficiary, c.token, c.goal, c.deadline, c.ledger, c.createdAt],
            );
            stats.campaignsCreated += rows.length;
            break;
          }
          case "donation": {
            const d = r.record;
            if (BigInt(d.amount) <= 0n) {
              stats.donationsSkipped += 1;
              this.logger.warn(`skipping donation receipt ${d.receiptId} with non-positive amount ${d.amount}`);
              break;
            }
            let price: XlmUsdPrice | null = null;
            if (this.valuation) {
              if (!tokens.has(d.campaignId)) {
                const campaigns = await tx.query<{ token: string }>("SELECT token FROM campaigns WHERE id = $1", [d.campaignId]);
                if (campaigns[0]) tokens.set(d.campaignId, campaigns[0].token);
              }
              if (tokens.get(d.campaignId) === this.valuation.nativeTokenId) {
                if (!quotes.has(d.occurredAt)) {
                  quotes.set(d.occurredAt, await this.valuation.priceAt(d.occurredAt, signal));
                }
                price = quotes.get(d.occurredAt) ?? null;
              }
            }
            signal?.throwIfAborted();
            const rows = await tx.query(
              `INSERT INTO donations (id, receipt_id, campaign_id, donor, amount, ledger, tx_hash, raised_after, ledger_closed_at, occurred_at, usd_value, price_source)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $5::numeric * $10::numeric * 0.0000001, $11)
               ON CONFLICT (id) DO NOTHING RETURNING id`,
              [d.id, d.receiptId, d.campaignId, d.donor, d.amount, d.ledger, d.txHash, d.raisedAfter, d.occurredAt,
                price?.usdPerXlm ?? null, price?.source ?? null],
            );
            if (rows.length > 0) {
              stats.donationsInserted += 1;
              inserted.push({
                campaignId: d.campaignId,
                receiptId: d.receiptId,
                donor: d.donor,
                amount: d.amount,
                txHash: d.txHash,
              });
              // The contract reports the running total, so take the largest
              // value seen rather than adding amounts (safe under replays).
              await tx.query(
                `UPDATE campaigns
                 SET raised = GREATEST(raised, $2::numeric),
                     donation_count = donation_count + 1,
                     donor_count = donor_count + CASE
                       WHEN NOT EXISTS (
                         SELECT 1 FROM donations
                         WHERE campaign_id = $1 AND donor = $3 AND id <> $4
                       ) THEN 1 ELSE 0
                     END,
                     updated_at = NOW()
                 WHERE id = $1`,
                [d.campaignId, d.raisedAfter, d.donor, d.id],
              );
            }
            break;
          }
          case "campaign_closed": {
            const c = r.record;
            const rows = await tx.query(
              `UPDATE campaigns
               SET open = FALSE, raised = GREATEST(raised, $2::numeric),
                   closed_ledger = $3, closed_at = $4, updated_at = NOW()
               WHERE id = $1 AND open RETURNING id`,
              [c.campaignId, c.raised, c.ledger, c.closedAt],
            );
            stats.campaignsClosed += rows.length;
            break;
          }
          case "goal_reached": {
            const g = r.record;
            await tx.query(
              `UPDATE campaigns
               SET goal_reached_at = $2, goal_reached_ledger = $3, updated_at = NOW()
               WHERE id = $1 AND goal_reached_ledger IS NULL`,
              [g.campaignId, g.goalReachedAt, g.ledger],
            );
            break;
          }
          case "token_allowed":
          case "token_disallowed": {
            const event = r.record;
            await tx.query(
              `INSERT INTO token_events (token, action, ledger, tx_hash)
               VALUES ($1, $2, $3, $4)
               ON CONFLICT DO NOTHING`,
              [event.token, event.action, event.ledger, event.txHash],
            );
            break;
          }
        }
      }

      signal?.throwIfAborted();
      if (cursor) {
        await tx.query(
          `INSERT INTO indexer_state (contract_id, cursor, last_ledger, updated_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (contract_id) DO UPDATE
             SET cursor = EXCLUDED.cursor, last_ledger = EXCLUDED.last_ledger, updated_at = NOW()`,
          [contractId, cursor.cursor, cursor.lastLedger],
        );
      }
      signal?.throwIfAborted();
      return { stats, inserted };
    });

    if (this.publisher && inserted.length > 0) {
      for (const event of inserted) {
        signal?.throwIfAborted();
        try {
          await this.publisher.publish(CHANNELS.donationsLive, event);
        } catch (err) {
          this.onPublishError?.(err, event);
        }
      }
    }

    return stats;
  }
}
