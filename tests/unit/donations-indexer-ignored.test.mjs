import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DonationsIndexer } from "../../dist/apps/indexer/src/donations-indexer.js";
import { CONTRACT, goalReached } from "../helpers/events.mjs";
import { nativeToScVal, xdr } from "@stellar/stellar-base";

function makeIndexer(events) {
  const infoLogs = [];
  const rpc = {
    getHealth: async () => ({ oldestLedger: 1, latestLedger: 200 }),
    getEvents: async () => ({ events, cursor: "c1", latestLedger: 200 })
  };
  const store = {
    getCursor: async () => ({ cursor: "c0", lastLedger: 100 }),
    missingCampaigns: async () => [],
    applyBatch: async () => ({
      campaignsCreated: 0,
      donationsInserted: 0,
      donationsSkipped: 0,
      campaignsClosed: 0,
      campaignsSeeded: 0
    })
  };
  const campaigns = { getCampaign: async () => null };
  const logger = {
    debug() {},
    info(msg) {
      infoLogs.push(msg);
    },
    warn() {},
    error() {}
  };
  const indexer = new DonationsIndexer(rpc, store, campaigns, { contractId: CONTRACT }, logger);
  return { indexer, infoLogs };
}

describe("DonationsIndexer ignoredByReason (#70)", () => {
  it("counts unknown_event without logging an ignored summary at info", async () => {
    const unknown = goalReached(150, 1, 100n, 100n);
    unknown.topic[0] = xdr.ScVal.scvSymbol("future_event").toXDR("base64");
    const { indexer, infoLogs } = makeIndexer([unknown]);

    const res = await indexer.syncOnce();
    assert.equal(res.ignored, 1);
    assert.deepEqual(res.ignoredByReason, { unknown_event: 1 });
    assert.equal(
      infoLogs.some((line) => line.includes("ignored events")),
      false
    );
  });

  it("logs an info summary when non-unknown_event reasons are ignored", async () => {
    const unsupported = {
      id: "0000000000000000151-0000000001",
      type: "contract",
      ledger: 151,
      ledgerClosedAt: "2026-12-19T12:00:00Z",
      contractId: CONTRACT,
      txHash: "tx-v2",
      topic: [
        xdr.ScVal.scvSymbol("campaign_closed").toXDR("base64"),
        nativeToScVal(1, { type: "u32" }).toXDR("base64")
      ],
      value: nativeToScVal(
        { raised: 100n, version: 2 },
        { type: { raised: ["symbol", "i128"], version: ["symbol", "u32"] } }
      ).toXDR("base64")
    };
    const { indexer, infoLogs } = makeIndexer([unsupported]);

    const res = await indexer.syncOnce();
    assert.equal(res.ignored, 1);
    assert.deepEqual(res.ignoredByReason, { unsupported_version: 1 });
    assert.equal(
      infoLogs.some((line) => line.includes("ignored events (unsupported_version=1)")),
      true
    );
  });
});
