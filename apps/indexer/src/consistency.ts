// Compares indexed campaign totals with the donations contract. Totals are
// integers, so they must match exactly: any difference means events were
// missed or replayed. Mismatches are logged and pushed to QUEUES.signals.
import type { SqlClient } from "../../../database/sql.js";
import { QUEUES, type JobQueue } from "../../../packages/core/src/queue.js";
import type { CampaignSource } from "./contract-reader.js";

export const CAMPAIGN_CONSISTENCY_INTERVAL_MS = 10 * 60 * 1000;

export interface IndexedCampaignTotals {
  raised: string;
  donationCount: number;
  donorCount: number;
}

/** Only the fields the contract reports. Counts are compared when present. */
export interface OnchainCampaignTotals {
  raised: string;
  donationCount?: number;
  donorCount?: number;
}

/** Returns one message per field that differs. An empty list means the totals agree. */
export function checkCampaignConsistency(
  indexed: IndexedCampaignTotals,
  onchain: OnchainCampaignTotals
): string[] {
  const mismatches: string[] = [];
  if (BigInt(indexed.raised) !== BigInt(onchain.raised)) {
    mismatches.push(`raised: indexed ${indexed.raised}, onchain ${onchain.raised}`);
  }
  if (onchain.donationCount !== undefined && indexed.donationCount !== onchain.donationCount) {
    mismatches.push(`donation_count: indexed ${indexed.donationCount}, onchain ${onchain.donationCount}`);
  }
  if (onchain.donorCount !== undefined && indexed.donorCount !== onchain.donorCount) {
    mismatches.push(`donor_count: indexed ${indexed.donorCount}, onchain ${onchain.donorCount}`);
  }
  return mismatches;
}

export interface ConsistencyDeps {
  sql: SqlClient;
  source: CampaignSource;
  contractId: string;
  queue?: Pick<JobQueue, "push">;
  logger: { warn(message: string): void };
}

/** Checks every open campaign of the contract and returns how many drifted. */
export async function checkOpenCampaigns(deps: ConsistencyDeps, signal?: AbortSignal): Promise<number> {
  const rows = await deps.sql.query<{
    id: number;
    raised: string;
    donation_count: number;
    donor_count: number;
  }>(
    `SELECT id, raised::text AS raised, donation_count, donor_count
     FROM campaigns WHERE contract_id = $1 AND open ORDER BY id`,
    [deps.contractId]
  );
  let drifted = 0;
  for (const row of rows) {
    signal?.throwIfAborted();
    const campaignId = Number(row.id);
    const onchain = await deps.source.getCampaign(campaignId, signal);
    const mismatches = onchain
      ? checkCampaignConsistency(
          {
            raised: row.raised,
            donationCount: Number(row.donation_count),
            donorCount: Number(row.donor_count)
          },
          onchain
        )
      : ["campaign not found on contract"];
    if (mismatches.length === 0) continue;
    drifted += 1;
    deps.logger.warn(`campaign ${campaignId} drifted from the contract: ${mismatches.join("; ")}`);
    await deps.queue?.push(QUEUES.signals, {
      kind: "campaign_drift",
      contractId: deps.contractId,
      campaignId,
      mismatches
    });
  }
  return drifted;
}

/** Runs the check on an interval, skipping a tick while the previous run is still going. Returns a stop function. */
export function scheduleCampaignConsistency(
  deps: ConsistencyDeps,
  signal: AbortSignal,
  intervalMs = CAMPAIGN_CONSISTENCY_INTERVAL_MS
): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    checkOpenCampaigns(deps, signal)
      .catch((err: unknown) =>
        deps.logger.warn(`campaign consistency check failed: ${(err as Error).message}`)
      )
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  return () => clearInterval(timer);
}
