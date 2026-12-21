import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleMonitoringRequest } from "../../dist/apps/indexer/src/monitoring.js";
import { retryDelay } from "../../dist/apps/indexer/src/donations-indexer.js";

describe("indexer monitoring", () => {
  it("reports Prometheus counters and ledger lag as hand-written text", async () => {
    const response = { status: 0, headers: {}, body: "", writeHead(status, headers) { this.status = status; this.headers = headers; return this; }, end(body) { this.body = body; } };
    await handleMonitoringRequest(
      { method: "GET", url: "/metrics" },
      response,
      { getMetrics: () => ({ eventsHandled: 12, donationsInserted: 4, errors: 2, lastLedger: 90, lastSyncAt: Date.now() }) },
      { getHealth: async () => ({ latestLedger: 100, oldestLedger: 1, status: "healthy" }) },
      120,
    );
    const body = response.body;
    assert.equal(response.status, 200);
    assert.match(response.headers["content-type"], /text\/plain/);
    assert.match(body, /indexer_events_handled_total 12/);
    assert.match(body, /indexer_donations_inserted_total 4/);
    assert.match(body, /indexer_errors_total 2/);
    assert.match(body, /indexer_last_ledger 90/);
    assert.match(body, /indexer_ledger_lag 10/);
  });

  it("returns health data and 503 when the last successful sync is stale", async () => {
    const response = { status: 0, headers: {}, body: "", writeHead(status, headers) { this.status = status; this.headers = headers; return this; }, end(body) { this.body = body; } };
    await handleMonitoringRequest(
      { method: "GET", url: "/health" },
      response,
      { getMetrics: () => ({ eventsHandled: 1, donationsInserted: 1, errors: 0, lastLedger: 50, lastSyncAt: Date.now() - 5_000 }) },
      { getHealth: async () => ({ latestLedger: 55, oldestLedger: 1, status: "healthy" }) },
      1,
    );
    assert.equal(response.status, 503);
    assert.deepEqual(JSON.parse(response.body), {
      status: "stale",
      lastSyncedLedger: 50,
      secondsSinceLastSync: 5,
      rpcLatestLedger: 55,
    });
  });

  it("adds at most 20 percent retry jitter using the injected source", () => {
    assert.equal(retryDelay(1000, 2, () => 0), 4000);
    assert.equal(retryDelay(1000, 2, () => 1), 4800);
  });
});
