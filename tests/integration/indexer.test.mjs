// Donation events -> decoder -> Postgres, end to end, against PGlite (an
// in-process Postgres) and a scripted RPC.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { runMigrations } from "../../dist/database/migrate.js";
import { DonationsIndexer } from "../../dist/apps/indexer/src/donations-indexer.js";
import { DonationStore } from "../../dist/apps/indexer/src/store.js";
import { RpcError } from "../../dist/apps/indexer/src/rpc.js";
import { createTestDb } from "../helpers/pglite.mjs";
import {
  CONTRACT,
  CHARITY,
  CREATOR,
  DONOR_A,
  DONOR_B,
  TOKEN,
  campaignClosed,
  campaignCreated,
  donationMade,
  goalReached,
} from "../helpers/events.mjs";

/** RPC stand-in: returns scripted pages in order and records each query. */
class ScriptedRpc {
  constructor(pages, health = { status: "healthy", oldestLedger: 100, latestLedger: 500 }) {
    this.pages = [...pages];
    this.health = health;
    this.queries = [];
  }
  async getHealth() {
    return this.health;
  }
  async getEvents(query) {
    this.queries.push(query);
    const next = this.pages.shift();
    if (next instanceof Error) throw next;
    return next ?? { events: [], cursor: "end", latestLedger: this.health.latestLedger, oldestLedger: 100 };
  }
}

const page = (events, cursor, latestLedger = 500) => ({ events, cursor, latestLedger, oldestLedger: 100 });

const noCampaigns = { getCampaign: async () => null };

describe("DonationsIndexer", () => {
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

  const campaignRow = async (id) =>
    (await db.client.query("SELECT * FROM campaigns WHERE id = $1", [id]))[0];
  const donationRows = async () =>
    db.client.query("SELECT * FROM donations ORDER BY receipt_id");

  it("indexes a campaign and its donations and saves the cursor", async () => {
    const rpc = new ScriptedRpc([
      page(
        [
          campaignCreated(110, 1, 100_0000000n),
          donationMade(120, 1, DONOR_A, 1, 30_0000000n, 30_0000000n),
          donationMade(130, 1, DONOR_B, 2, 70_0000000n, 100_0000000n),
          goalReached(130, 1, 100_0000000n, 100_0000000n),
        ],
        "c1",
      ),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });

    const result = await indexer.syncOnce();

    assert.deepEqual(rpc.queries[0], { contractId: CONTRACT, startLedger: 100, limit: 100 });
    assert.equal(result.events, 4);
    assert.equal(result.ignored, 1, "goal_reached is not stored yet");
    assert.equal(result.campaignsCreated, 1);
    assert.equal(result.donationsInserted, 2);
    assert.equal(result.caughtUp, true);

    const c = await campaignRow(1);
    assert.equal(c.creator, CREATOR);
    assert.equal(c.beneficiary, CHARITY);
    assert.equal(c.token, TOKEN);
    assert.equal(c.raised, "1000000000");
    assert.equal(c.created_ledger, 110);
    assert.equal(c.open, true);

    const d = await donationRows();
    assert.deepEqual(d.map((r) => [r.receipt_id, r.donor, r.amount, r.raised_after]), [
      [1, DONOR_A, "300000000", "300000000"],
      [2, DONOR_B, "700000000", "1000000000"],
    ]);
    assert.ok(d[0].ledger_closed_at instanceof Date);

    assert.deepEqual(await store.getCursor(CONTRACT), { cursor: "c1", lastLedger: 500 });
  });

  it("continues from the saved cursor", async () => {
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1)], "c1"),
      page([donationMade(140, 1, DONOR_A, 1, 5n, 5n)], "c2"),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });
    await indexer.syncOnce();
    await indexer.syncOnce();

    assert.deepEqual(rpc.queries[1], { contractId: CONTRACT, cursor: "c1", limit: 100 });
    assert.equal((await donationRows()).length, 1);
    assert.equal((await store.getCursor(CONTRACT)).cursor, "c2");
  });

  it("never stores a receipt twice when a range is replayed", async () => {
    const events = [campaignCreated(110, 1), donationMade(120, 1, DONOR_A, 1, 10n, 10n)];
    const rpc = new ScriptedRpc([page(events, "c1"), page(events, "c-replay")]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });
    await indexer.syncOnce();

    const replay = await indexer.backfill(100, 200);

    assert.equal(replay.events, 2);
    assert.equal(replay.donationsInserted, 0);
    assert.equal(replay.campaignsCreated, 0);
    assert.equal((await donationRows()).length, 1);
    assert.equal((await campaignRow(1)).raised, "10");
    assert.equal((await store.getCursor(CONTRACT)).cursor, "c1", "backfill leaves the cursor alone");
  });

  it("fills in a campaign from contract state when its creation event is out of retention", async () => {
    const reads = [];
    const chain = {
      async getCampaign(id) {
        reads.push(id);
        return {
          id,
          creator: CREATOR,
          beneficiary: CHARITY,
          token: TOKEN,
          goal: "3000",
          raised: "500",
          deadline: 1_900_000_000,
          open: true,
        };
      },
    };
    const rpc = new ScriptedRpc([page([donationMade(150, 7, DONOR_A, 12, 40n, 540n)], "c1")]);
    const indexer = new DonationsIndexer(rpc, store, chain, { contractId: CONTRACT });

    const result = await indexer.syncOnce();

    assert.deepEqual(reads, [7]);
    assert.equal(result.campaignsSeeded, 1);
    assert.equal(result.donationsInserted, 1);
    const c = await campaignRow(7);
    assert.equal(c.created_ledger, 0, "0 marks a row read from contract state");
    assert.equal(c.raised, "540", "the donation's running total is newer than the read");
  });

  it("marks a campaign closed", async () => {
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 2), donationMade(120, 2, DONOR_A, 1, 9n, 9n), campaignClosed(130, 2, 9n)], "c1"),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });
    const result = await indexer.syncOnce();

    assert.equal(result.campaignsClosed, 1);
    const c = await campaignRow(2);
    assert.equal(c.open, false);
    assert.equal(c.raised, "9");
  });

  it("restarts at the oldest retained ledger when the cursor has expired", async () => {
    const warnings = [];
    const logger = { debug() {}, info() {}, warn: (m) => warnings.push(m), error() {} };
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1)], "c1"),
      new RpcError("getEvents", "cursor is before the oldest ledger"),
      page([], "c2", 900),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT }, logger);
    await indexer.syncOnce();
    rpc.health = { status: "healthy", oldestLedger: 300, latestLedger: 900 };

    await indexer.syncOnce();

    assert.deepEqual(rpc.queries[2], { contractId: CONTRACT, startLedger: 300, limit: 100 });
    assert.match(warnings[0], /possible gap/);
    assert.deepEqual(await store.getCursor(CONTRACT), { cursor: "c2", lastLedger: 900 });
  });

  it("reports a full page as not caught up and records the last event ledger", async () => {
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1), donationMade(111, 1, DONOR_A, 1, 1n, 1n)], "c1", 999),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT, pageSize: 2 });
    const result = await indexer.syncOnce();

    assert.equal(result.caughtUp, false);
    assert.equal(result.lastLedger, 111);
  });

  it("honours a configured start ledger but never goes below retention", async () => {
    const late = new ScriptedRpc([page([], "c1")]);
    await new DonationsIndexer(late, store, noCampaigns, { contractId: CONTRACT, startLedger: 250 }).syncOnce();
    assert.equal(late.queries[0].startLedger, 250);

    const db2 = await createTestDb();
    try {
      await runMigrations(db2.client);
      const early = new ScriptedRpc([page([], "c1")]);
      await new DonationsIndexer(early, new DonationStore(db2.client), noCampaigns, {
        contractId: CONTRACT,
        startLedger: 5,
      }).syncOnce();
      assert.equal(early.queries[0].startLedger, 100);
    } finally {
      await db2.close();
    }
  });
});
