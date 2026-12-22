import { createServer, type Server } from "node:http";
import type { DonationsIndexer } from "./donations-indexer.js";
import type { StellarRpcClient } from "./rpc.js";

export const DEFAULT_HEALTH_MAX_SYNC_AGE_SECONDS = 120;

export function createMonitoringServer(
  indexer: Pick<DonationsIndexer, "getMetrics">,
  rpc: Pick<StellarRpcClient, "getHealth">,
  maxSyncAgeSeconds: number,
): Server {
  return createServer((request, response) => {
    void handleMonitoringRequest(request, response, indexer, rpc, maxSyncAgeSeconds);
  });
}

interface MonitoringRequest {
  method?: string | undefined;
  url?: string | undefined;
}

interface MonitoringResponse {
  writeHead(status: number, headers: Record<string, string>): MonitoringResponse;
  end(body: string): unknown;
}

export async function handleMonitoringRequest(
  request: MonitoringRequest,
  response: MonitoringResponse,
  indexer: Pick<DonationsIndexer, "getMetrics">,
  rpc: Pick<StellarRpcClient, "getHealth">,
  maxSyncAgeSeconds: number,
): Promise<void> {
  if (request.method !== "GET" || (request.url !== "/health" && request.url !== "/metrics")) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
    return;
  }

  if (request.url === "/metrics") {
    const metrics = indexer.getMetrics();
    const output = [
      "# HELP indexer_events_handled_total Events handled by the indexer.",
      "# TYPE indexer_events_handled_total counter",
      `indexer_events_handled_total ${metrics.eventsHandled}`,
      "# HELP indexer_donations_inserted_total Donations inserted by the indexer.",
      "# TYPE indexer_donations_inserted_total counter",
      `indexer_donations_inserted_total ${metrics.donationsInserted}`,
      "# HELP indexer_receipt_gaps_total Missing receipt ids found between stored donations.",
      "# TYPE indexer_receipt_gaps_total counter",
      `indexer_receipt_gaps_total ${metrics.receiptGaps}`,
      "# HELP indexer_raised_mismatches_total Donations whose raised total disagrees with the previous donation.",
      "# TYPE indexer_raised_mismatches_total counter",
      `indexer_raised_mismatches_total ${metrics.raisedMismatches}`,
      "# HELP indexer_errors_total Sync errors encountered by the indexer.",
      "# TYPE indexer_errors_total counter",
      `indexer_errors_total ${metrics.errors}`,
      "# HELP indexer_last_ledger Last ledger successfully processed by the indexer.",
      "# TYPE indexer_last_ledger gauge",
      `indexer_last_ledger ${metrics.lastLedger}`,
      "# HELP indexer_ledger_lag Difference between the RPC latest ledger and the last processed ledger.",
      "# TYPE indexer_ledger_lag gauge",
    ];
    try {
      const { latestLedger } = await rpc.getHealth();
      output.push(`indexer_ledger_lag ${Math.max(0, latestLedger - metrics.lastLedger)}`);
    } catch {
      output.push("indexer_ledger_lag NaN");
    }
    response.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" }).end(`${output.join("\n")}\n`);
    return;
  }

  const metrics = indexer.getMetrics();
  try {
    const { latestLedger } = await rpc.getHealth();
    const secondsSinceLastSync = metrics.lastSyncAt === null
      ? null
      : Math.max(0, Math.floor((Date.now() - metrics.lastSyncAt) / 1000));
    const healthy = secondsSinceLastSync !== null && secondsSinceLastSync <= maxSyncAgeSeconds;
    response.writeHead(healthy ? 200 : 503, { "content-type": "application/json; charset=utf-8" }).end(
      `${JSON.stringify({
        status: healthy ? "ok" : "stale",
        lastSyncedLedger: metrics.lastLedger,
        secondsSinceLastSync,
        rpcLatestLedger: latestLedger,
      })}\n`,
    );
  } catch (error) {
    response.writeHead(503, { "content-type": "application/json; charset=utf-8" }).end(
      `${JSON.stringify({ status: "error", error: error instanceof Error ? error.message : "RPC unavailable" })}\n`,
    );
  }
}
