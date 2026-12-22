import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Asset } from "@stellar/stellar-base";
import { runMigrations } from "../../dist/database/migrate.js";
import { DonationStore } from "../../dist/apps/indexer/src/store.js";
import { DonationsIndexer } from "../../dist/apps/indexer/src/donations-indexer.js";
import { xlmUsdPriceAt } from "../../dist/packages/prices/src/index.js";
import { backfillPrices } from "../../scripts/backfill-prices.mjs";
import { createTestDb } from "../helpers/pglite.mjs";
import { CONTRACT, CREATOR, CHARITY, DONOR_A, donationMade } from "../helpers/events.mjs";

const networkPassphrase = "Test SDF Network ; September 2015";
const nativeTokenId = Asset.native().contractId(networkPassphrase);
const config = {
  networkPassphrase, horizonUrl: "https://horizon.example/",
  priceQuoteAsset: "USDC:GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
};
const campaign = (id, token = nativeTokenId) => ({
  id, token, creator: CREATOR, beneficiary: CHARITY, goal: "100000000000000000000000",
  raised: "0", deadline: 1900000000, open: true,
});
const quoteFetch = async (url) => ({ ok: true, json: async () => ({ _embedded: { records: [{
  timestamp: String(Number(new URL(url).searchParams.get("start_time")) + 3600000),
  avg: "0.2500000",
}] } }) });
const noPrice = async () => ({ ok: true, json: async () => ({ _embedded: { records: [] } }) });
const rpcFor = (events) => ({
  getHealth: async () => ({ oldestLedger: 100 }),
  getEvents: async () => ({ events, cursor: "saved", latestLedger: 500, oldestLedger: 100 }),
});
const decimal = (value) => value.replace(/0+$/, "").replace(/\.$/, "");

describe("native XLM donation valuations", () => {
  let db;
  beforeEach(async () => { db = await createTestDb(); await runMigrations(db.client); });
  afterEach(async () => db.close());

  const pricedStore = (fetchImpl) => new DonationStore(db.client, undefined, undefined, undefined, {
    nativeTokenId,
    priceAt: (timestamp, signal) => xlmUsdPriceAt(timestamp, {
      horizonUrl: config.horizonUrl, quoteAsset: config.priceQuoteAsset, fetchImpl, signal,
    }),
  });
  const rows = () => db.client.query("SELECT * FROM donations ORDER BY receipt_id");

  it("maps the native SAC for the configured network and preserves exact stroop arithmetic", async () => {
    assert.equal(nativeTokenId, "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC");
    assert.notEqual(nativeTokenId, Asset.native().contractId("Public Global Stellar Network ; September 2015"));
    const store = pricedStore(quoteFetch);
    const amount = 9007199254740993n;
    const indexer = new DonationsIndexer(rpcFor([donationMade(120, 1, DONOR_A, 1, amount, amount)]),
      store, { getCampaign: async (id) => campaign(id) }, { contractId: CONTRACT });
    await indexer.syncOnce();
    const [donation] = await rows();
    assert.equal(decimal(donation.usd_value), "225179981.368524825");
    assert.match(donation.price_source, /horizon:.*trade_aggregations/);
    assert.equal(donation.amount, amount.toString());
    assert.equal((await store.getCursor(CONTRACT)).cursor, "saved");
  });

  it("still stores donations and their cursor when Horizon has no price", async () => {
    const store = pricedStore(noPrice);
    await new DonationsIndexer(rpcFor([donationMade(120, 1, DONOR_A, 1, 300000000n, 300000000n)]),
      store, { getCampaign: async (id) => campaign(id) }, { contractId: CONTRACT }).syncOnce();
    const [donation] = await rows();
    assert.equal(donation.usd_value, null);
    assert.equal(donation.price_source, null);
    assert.equal((await store.getCursor(CONTRACT)).cursor, "saved");
  });

  it("does not treat arbitrary SACs as XLM or invent a missing timestamp", async () => {
    let requests = 0;
    const store = pricedStore(async () => { requests += 1; return quoteFetch(new URL(config.horizonUrl)); });
    const missingTime = donationMade(121, 1, DONOR_A, 2, 10n, 20n);
    missingTime.ledgerClosedAt = null;
    const result = await new DonationsIndexer(rpcFor([donationMade(120, 2, DONOR_A, 1, 10n, 10n), missingTime]),
      store, { getCampaign: async (id) => campaign(id, id === 2 ? CONTRACT : nativeTokenId) },
      { contractId: CONTRACT }).syncOnce();
    assert.equal(requests, 0);
    assert.equal(result.ignoredByReason.malformed, 1, "a donation without a close time is not stored");
    assert.deepEqual((await rows()).map((row) => row.usd_value), [null]);
  });

  it("backfills old native-XLM rows, advances past missing prices and is idempotent", async () => {
    const store = new DonationStore(db.client);
    const events = [
      donationMade(120, 1, DONOR_A, 1, 300000000n, 300000000n),
      donationMade(121, 1, DONOR_A, 2, 10000000n, 310000000n),
      donationMade(122, 2, DONOR_A, 3, 10000000n, 10000000n),
    ];
    await new DonationsIndexer(rpcFor(events), store,
      { getCampaign: async (id) => campaign(id, id === 2 ? CONTRACT : nativeTokenId) },
      { contractId: CONTRACT }).syncOnce();
    const cursor = await store.getCursor(CONTRACT);
    assert.deepEqual(await backfillPrices(db.client, config, { fetchImpl: noPrice, batchSize: 1 }),
      { examined: 2, valued: 0, missing: 2 });
    assert.deepEqual(await backfillPrices(db.client, config, { fetchImpl: quoteFetch, batchSize: 1 }),
      { examined: 2, valued: 2, missing: 0 });
    const donated = await rows();
    assert.equal(Number(donated[0].usd_value), 7.5);
    assert.equal(Number(donated[1].usd_value), 0.25);
    assert.equal(donated[2].usd_value, null);
    assert.deepEqual(await backfillPrices(db.client, config, {
      fetchImpl: async () => assert.fail("already valued rows must not fetch again"),
    }), { examined: 0, valued: 0, missing: 0 });
    assert.deepEqual(await store.getCursor(CONTRACT), cursor);
  });

  it("rolls back when shutdown interrupts pricing before persistence", async () => {
    const controller = new AbortController();
    const store = new DonationStore(db.client, undefined, undefined, undefined, {
      nativeTokenId,
      priceAt: async () => { controller.abort(); return null; },
    });
    const indexer = new DonationsIndexer(rpcFor([donationMade(120, 1, DONOR_A, 1, 10n, 10n)]),
      store, { getCampaign: async (id) => campaign(id) }, { contractId: CONTRACT });
    await assert.rejects(indexer.syncOnce(controller.signal), /abort/i);
    assert.equal((await rows()).length, 0);
    assert.equal((await db.client.query("SELECT * FROM campaigns")).length, 0);
    assert.equal(await store.getCursor(CONTRACT), null);
  });
});
