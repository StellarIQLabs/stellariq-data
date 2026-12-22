// Receipt gap detection end to end: a missing receipt is backfilled from the
// neighbouring ledgers, and raised totals that disagree are counted.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { runMigrations } from "../../dist/database/migrate.js";
import { DonationsIndexer } from "../../dist/apps/indexer/src/donations-indexer.js";
import { DonationStore } from "../../dist/apps/indexer/src/store.js";
import { createTestDb } from "../helpers/pglite.mjs";
import { CONTRACT, DONOR_A, DONOR_B, campaignCreated, donationMade } from "../helpers/events.mjs";

/** RPC stand-in: returns the scripted pages in order, one per getEvents call. */
class ScriptedRpc {
  constructor(pages) {
    this.pages = [...pages];
  }
  async getHealth() {
    return { status: "healthy", oldestLedger: 100, latestLedger: 500 };
  }
  async getEvents() {
    return this.pages.shift() ?? { events: [], cursor: "end", latestLedger: 500, oldestLedger: 100 };
  }
}

const page = (events, cursor) => ({ events, cursor, latestLedger: 500, oldestLedger: 100 });
const noCampaigns = { getCampaign: async () => null };

describe("receipt gap checks", () => {
  let db;
  let store;
  beforeEach(async () => {
    db = await createTestDb();
    await runMigrations(db.client);
    store = new DonationStore(db.client);
  });
  afterEach(async () => {
    await db.close();
  });

  const receiptIds = async () =>
    (await db.client.query("SELECT receipt_id FROM donations ORDER BY receipt_id")).map((r) => Number(r.receipt_id));
  const campaignRaised = async () =>
    (await db.client.query("SELECT raised FROM campaigns WHERE id = 1"))[0].raised;

  it("backfills a missing receipt from the ledgers around it and counts the gap", async () => {
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1), donationMade(120, 1, DONOR_A, 1, 10n, 10n), donationMade(121, 1, DONOR_B, 2, 5n, 15n)], "c1"),
      page([donationMade(140, 1, DONOR_A, 5, 7n, 29n)], "c2"),
      // Backfill of ledgers 121..140 returns the two receipts that were missing.
      page([donationMade(130, 1, DONOR_B, 3, 3n, 18n), donationMade(135, 1, DONOR_A, 4, 4n, 22n)], "b1"),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });

    await indexer.syncOnce();
    await indexer.syncOnce();

    assert.deepEqual(await receiptIds(), [1, 2, 3, 4, 5]);
    assert.equal(await campaignRaised(), "29");
    assert.equal(indexer.getMetrics().receiptGaps, 1);
    assert.equal(indexer.getMetrics().raisedMismatches, 0);
  });

  it("counts a gap that the backfill cannot fill without stopping the sync", async () => {
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1), donationMade(120, 1, DONOR_A, 1, 10n, 10n), donationMade(121, 1, DONOR_B, 2, 5n, 15n)], "c1"),
      page([donationMade(140, 1, DONOR_A, 5, 7n, 29n)], "c2"),
      page([], "b1"),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });

    await indexer.syncOnce();
    const result = await indexer.syncOnce();

    assert.equal(result.donationsInserted, 1);
    assert.deepEqual(await receiptIds(), [1, 2, 5]);
    assert.equal(indexer.getMetrics().receiptGaps, 1);
    assert.equal((await store.getCursor(CONTRACT)).cursor, "c2");
  });

  it("counts a raised total that disagrees with the campaign's previous donation", async () => {
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1), donationMade(120, 1, DONOR_A, 1, 10n, 10n), donationMade(121, 1, DONOR_B, 2, 5n, 99n)], "c1"),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });

    await indexer.syncOnce();

    assert.equal(indexer.getMetrics().receiptGaps, 0);
    assert.equal(indexer.getMetrics().raisedMismatches, 1);
  });
});
