// Donation events -> decoder -> Postgres, end to end, against PGlite (an
// in-process Postgres) and a scripted RPC.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { runMigrations } from "../../dist/database/migrate.js";
import { CHANNELS, createQueue } from "../../dist/packages/core/src/queue.js";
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
  tokenAllowed,
  tokenDisallowed,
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
  const tokenEventRows = async () =>
    db.client.query("SELECT token, action, ledger, tx_hash FROM token_events ORDER BY ledger, action");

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
    assert.equal(result.ignored, 0, "goal_reached is decoded, not ignored");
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
    assert.equal(Number(c.donor_count), 2);
    assert.equal(Number(c.donation_count), 2);
    assert.equal(c.goal_reached_ledger, 130);
    assert.equal(c.goal_reached_at.toISOString(), new Date(Date.UTC(2026, 11, 1) + 130 * 5000).toISOString());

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
    const events = [
      campaignCreated(110, 1),
      donationMade(120, 1, DONOR_A, 1, 10n, 10n),
      goalReached(130, 1, 10n, 10n),
    ];
    const replayEvents = [
      campaignCreated(110, 1),
      donationMade(120, 1, DONOR_A, 1, 10n, 10n),
      goalReached(150, 1, 15n, 10n),
    ];
    const rpc = new ScriptedRpc([page(events, "c1"), page(replayEvents, "c-replay")]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });
    await indexer.syncOnce();

    const replay = await indexer.backfill(100, 200);

    assert.equal(replay.events, 3);
    assert.equal(replay.donationsInserted, 0);
    assert.equal(replay.campaignsCreated, 0);
    assert.equal((await donationRows()).length, 1);
    const replayedCampaign = await campaignRow(1);
    assert.equal(replayedCampaign.raised, "10");
    assert.equal(Number(replayedCampaign.donor_count), 1);
    assert.equal(Number(replayedCampaign.donation_count), 1);
    assert.equal(replayedCampaign.goal_reached_ledger, 130);
    assert.equal(
      replayedCampaign.goal_reached_at.toISOString(),
      new Date(Date.UTC(2026, 11, 1) + 130 * 5000).toISOString(),
    );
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

  it("stores a donation that arrives before its campaign_created against the seeded campaign", async () => {
    const chain = {
      async getCampaign(id) {
        return {
          id,
          creator: CREATOR,
          beneficiary: CHARITY,
          token: TOKEN,
          goal: "1000",
          raised: "100",
          deadline: 1_900_000_000,
          open: true,
        };
      },
    };
    const rpc = new ScriptedRpc([page([donationMade(160, 9, DONOR_A, 3, 25n, 125n)], "c1")]);
    const indexer = new DonationsIndexer(rpc, store, chain, { contractId: CONTRACT });

    const result = await indexer.syncOnce();

    assert.equal(result.campaignsSeeded, 1);
    assert.equal(result.donationsInserted, 1);
    const rows = await donationRows();
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].campaign_id), 9);
    assert.equal(rows[0].amount, "25");
    const c = await campaignRow(9);
    assert.equal(Number(c.id), Number(rows[0].campaign_id), "donation references the seeded campaign");
    assert.equal(c.raised, "125");
    assert.equal(Number(c.donor_count), 1);
    assert.equal(Number(c.donation_count), 1);
  });

  it("skips non-positive donation amounts, counts them, and logs a warning", async () => {
    const warnings = [];
    const logger = { debug() {}, info() {}, warn: (message) => warnings.push(message), error() {} };
    const safeStore = new DonationStore(db.client, undefined, undefined, logger);
    const record = (receiptId, amount) => ({
      kind: "donation",
      record: {
        id: `${CONTRACT}:${receiptId}`,
        receiptId: String(receiptId),
        campaignId: 19,
        donor: DONOR_A,
        amount: String(amount),
        raisedAfter: "50",
        ledger: 120,
        ledgerClosedAt: null,
        txHash: `tx-${receiptId}`,
      },
    });

    const stats = await safeStore.applyBatch(
      CONTRACT,
      [record(1, 10), record(2, 0), record(3, -5)],
      [
        {
          id: 19,
          creator: CREATOR,
          beneficiary: CHARITY,
          token: TOKEN,
          goal: "1000",
          raised: "0",
          deadline: 1_900_000_000,
          open: true,
        },
      ],
    );

    assert.equal(stats.donationsInserted, 1);
    assert.equal(stats.donationsSkipped, 2);
    assert.deepEqual((await donationRows()).map((row) => row.amount), ["10"]);
    assert.equal((await campaignRow(19)).raised, "50");
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /receipt 2 with non-positive amount 0/);
    assert.match(warnings[1], /receipt 3 with non-positive amount -5/);
  });

  it("marks a campaign closed", async () => {
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 2), donationMade(120, 2, DONOR_A, 1, 9n, 9n), campaignClosed(130, 2, 9n)], "c1"),
      page([campaignClosed(150, 2, 12n)], "c2"),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });
    const result = await indexer.syncOnce();

    assert.equal(result.campaignsClosed, 1);
    const c = await campaignRow(2);
    assert.equal(c.open, false);
    assert.equal(c.raised, "9");
    assert.equal(c.closed_ledger, 130);
    assert.equal(c.closed_at.toISOString(), new Date(Date.UTC(2026, 11, 1) + 130 * 5000).toISOString());

    const replay = await indexer.backfill(150, 150);
    assert.equal(replay.campaignsClosed, 0);
    const replayed = await campaignRow(2);
    assert.equal(replayed.closed_ledger, 130);
    assert.equal(replayed.closed_at.toISOString(), new Date(Date.UTC(2026, 11, 1) + 130 * 5000).toISOString());
  });

  it("stores token allowlist changes once across replays", async () => {
    const events = [tokenAllowed(110, TOKEN), tokenDisallowed(120, TOKEN)];
    const rpc = new ScriptedRpc([page(events, "c1"), page(events, "c-replay")]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });

    await indexer.syncOnce();
    assert.deepEqual(
      (await tokenEventRows()).map(({ token, action, ledger }) => [token, action, ledger]),
      [
        [TOKEN, "allowed", 110],
        [TOKEN, "disallowed", 120],
      ],
    );

    const replay = await indexer.backfill(100, 120);
    assert.equal(replay.events, 2);
    assert.equal((await tokenEventRows()).length, 2);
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

  it("publishes live donation messages after commit and skips replayed duplicates", async () => {
    const queue = createQueue(undefined);
    const published = [];
    await queue.subscribe(CHANNELS.donationsLive, (payload) => published.push(payload));

    const liveStore = new DonationStore(db.client, queue);
    const ev1 = donationMade(120, 1, DONOR_A, 1, 30_0000000n, 30_0000000n);
    const ev2 = donationMade(130, 1, DONOR_B, 2, 70_0000000n, 100_0000000n);
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1, 100_0000000n), ev1, ev2], "c1"),
      page([ev1, ev2], "c2"),
    ]);
    const indexer = new DonationsIndexer(rpc, liveStore, noCampaigns, { contractId: CONTRACT });

    await indexer.syncOnce();
    assert.deepEqual(published, [
      {
        campaignId: 1,
        receiptId: "1",
        donor: DONOR_A,
        amount: "300000000",
        txHash: ev1.txHash,
      },
      {
        campaignId: 1,
        receiptId: "2",
        donor: DONOR_B,
        amount: "700000000",
        txHash: ev2.txHash,
      },
    ]);

    // Replaying the same donations must not republish them.
    await indexer.syncOnce();
    assert.equal(published.length, 2);
  });

  it("publishes only after transaction commits and never on rollback", async () => {
    const order = [];
    const trackingSql = {
      query: (...args) => db.client.query(...args),
      async transaction(fn) {
        const result = await db.client.transaction(fn);
        order.push("commit");
        return result;
      },
    };
    const publisher = {
      async publish(channel, payload) {
        order.push(`publish:${channel}:${payload.receiptId}`);
      },
    };

    const liveStore = new DonationStore(trackingSql, publisher);
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1), donationMade(120, 1, DONOR_A, 1, 10n, 10n)], "c1"),
    ]);
    await new DonationsIndexer(rpc, liveStore, noCampaigns, { contractId: CONTRACT }).syncOnce();
    assert.deepEqual(order, ["commit", `publish:${CHANNELS.donationsLive}:1`]);

    // If the transaction fails and rolls back, nothing is published.
    const failingSql = {
      query: (...args) => db.client.query(...args),
      async transaction(fn) {
        return db.client.transaction(async (tx) => {
          await fn(tx);
          throw new Error("simulated commit failure");
        });
      },
    };
    const publishedOnRollback = [];
    const rollbackStore = new DonationStore(failingSql, {
      async publish(channel, payload) {
        publishedOnRollback.push({ channel, payload });
      },
    });
    const rpc2 = new ScriptedRpc([page([donationMade(130, 1, DONOR_B, 2, 20n, 30n)], "c2")]);
    await assert.rejects(
      () => new DonationsIndexer(rpc2, rollbackStore, noCampaigns, { contractId: CONTRACT }).syncOnce(),
      /simulated commit failure/,
    );
    assert.deepEqual(publishedOnRollback, []);
  });

  it("does not fail the batch when publishing throws", async () => {
    const errors = [];
    const brokenPublisher = {
      async publish() {
        throw new Error("redis unavailable");
      },
    };
    const liveStore = new DonationStore(db.client, brokenPublisher, (err, event) => {
      errors.push({ message: err.message, receiptId: event.receiptId });
    });
    const rpc = new ScriptedRpc([
      page([campaignCreated(110, 1), donationMade(120, 1, DONOR_A, 1, 25n, 25n)], "c1"),
    ]);
    const result = await new DonationsIndexer(rpc, liveStore, noCampaigns, { contractId: CONTRACT }).syncOnce();

    assert.equal(result.donationsInserted, 1);
    assert.equal((await donationRows()).length, 1);
    assert.deepEqual(errors, [{ message: "redis unavailable", receiptId: "1" }]);
  });

  it("stores a page of 1000 donations with the cursor within the time budget", async () => {
    const events = [campaignCreated(110, 1, 10_000_0000000n)];
    for (let i = 1; i <= 1000; i += 1) {
      events.push(donationMade(120 + i, 1, DONOR_A, i, 1n, BigInt(i)));
    }
    const rpc = new ScriptedRpc([page(events, "big-page", 2000)]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT, pageSize: 1001 });

    const started = Date.now();
    const result = await indexer.syncOnce();
    const elapsed = Date.now() - started;

    assert.equal(result.donationsInserted, 1000);
    assert.ok(elapsed < 15_000, `1000 donations took ${elapsed} ms`);
    assert.equal((await donationRows()).length, 1000);
    assert.equal((await campaignRow(1)).raised, "1000");
    assert.deepEqual(await store.getCursor(CONTRACT), { cursor: "big-page", lastLedger: 1120 });
  });

  it("stores none of a large page when the cursor update fails", async () => {
    const failingCursor = {
      query: (...args) => db.client.query(...args),
      transaction: (fn) =>
        db.client.transaction((tx) =>
          fn({
            query: (text, ...rest) =>
              /INSERT INTO indexer_state/.test(text)
                ? Promise.reject(new Error("cursor update failed"))
                : tx.query(text, ...rest),
          }),
        ),
    };
    const events = [campaignCreated(110, 1)];
    for (let i = 1; i <= 50; i += 1) events.push(donationMade(120 + i, 1, DONOR_B, i, 1n, BigInt(i)));
    const rpc = new ScriptedRpc([page(events, "never-saved")]);
    const indexer = new DonationsIndexer(rpc, new DonationStore(failingCursor), noCampaigns, { contractId: CONTRACT });

    await assert.rejects(() => indexer.syncOnce(), /cursor update failed/);

    assert.equal((await donationRows()).length, 0);
    assert.equal(await campaignRow(1), undefined);
    assert.equal(await store.getCursor(CONTRACT), null);
  });

  it("stores two campaigns in one page independently", async () => {
    const rpc = new ScriptedRpc([
      page(
        [
          campaignCreated(110, 1, 100n),
          campaignCreated(111, 2, 500n),
          donationMade(120, 1, DONOR_A, 1, 10n, 10n),
          donationMade(121, 2, DONOR_B, 2, 70n, 70n),
          donationMade(122, 1, DONOR_B, 3, 5n, 15n),
        ],
        "two",
      ),
    ]);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });

    const result = await indexer.syncOnce();

    assert.equal(result.campaignsCreated, 2);
    assert.equal(result.donationsInserted, 3);
    assert.equal((await campaignRow(1)).raised, "15");
    assert.equal((await campaignRow(2)).raised, "70");
    const rows = await db.client.query(
      "SELECT campaign_id, receipt_id, amount FROM donations ORDER BY receipt_id",
    );
    assert.deepEqual(
      rows.map((r) => [Number(r.campaign_id), Number(r.receipt_id), r.amount]),
      [
        [1, 1, "10"],
        [2, 2, "70"],
        [1, 3, "5"],
      ],
    );
  });
});

describe("poll-loop cancellation", () => {
  const immediate = () => new Promise((resolve) => setImmediate(resolve));
  const promptly = async (operation) => {
    let timer;
    try {
      await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("shutdown did not finish within one second")), 1000);
      })]);
    } finally { clearTimeout(timer); }
  };
  for (const fails of [false, true]) {
    it("aborts a long " + (fails ? "retry backoff" : "poll sleep") + " immediately", async () => {
      const controller = new AbortController();
      let calls = 0;
      const indexer = new DonationsIndexer({}, {}, noCampaigns, { contractId: CONTRACT, random: () => 0 });
      indexer.syncOnce = async () => {
        calls += 1;
        if (fails) throw new Error("retry later");
        return { caughtUp: true };
      };
      const running = indexer.run(60_000, controller.signal);
      try {
        await immediate();
        assert.equal(calls, 1);
        controller.abort();
        await promptly(running);
        assert.equal(calls, 1);
        assert.equal(indexer.getMetrics().errors, fails ? 1 : 0);
      } finally { controller.abort(); await running; }
    });
  }

  it("returns while RPC is pending and never persists its late page", async () => {
    const db = await createTestDb();
    await runMigrations(db.client);
    const controller = new AbortController();
    let release;
    let started;
    const entered = new Promise((resolve) => { started = resolve; });
    const rpc = {
      getHealth: async () => ({ oldestLedger: 100 }),
      getEvents: async () => {
        started();
        return new Promise((resolve) => { release = resolve; });
      },
    };
    const store = new DonationStore(db.client);
    const indexer = new DonationsIndexer(rpc, store, noCampaigns, { contractId: CONTRACT });
    const running = indexer.run(60_000, controller.signal);
    try {
      await entered;
      controller.abort();
      await promptly(running);
      release(page([campaignCreated(110, 1), donationMade(120, 1, DONOR_A, 1, 10n, 10n)], "late"));
      await immediate();
      assert.equal(await store.getCursor(CONTRACT), null);
      assert.equal((await db.client.query("SELECT id FROM donations")).length, 0);
      assert.equal(indexer.getMetrics().lastSyncAt, null);
    } finally { controller.abort(); await running; await db.close(); }
  });

  it("keeps draining full pages before sleeping when not aborted", async () => {
    const controller = new AbortController();
    let calls = 0;
    const indexer = new DonationsIndexer({}, {}, noCampaigns, { contractId: CONTRACT });
    indexer.syncOnce = async () => ({ caughtUp: ++calls > 1 });
    const running = indexer.run(60_000, controller.signal);
    try {
      await immediate();
      assert.equal(calls, 2);
    } finally { controller.abort(); await promptly(running); }
  });

  it("does not start a sync with an already-aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const indexer = new DonationsIndexer({}, {}, noCampaigns, { contractId: CONTRACT });
    indexer.syncOnce = async () => assert.fail("sync should not run");
    await indexer.run(60_000, controller.signal);
  });
});

describe("one-shot catch-up", () => {
  it("drains full pages until caught up and stops", async () => {
    let calls = 0;
    const indexer = new DonationsIndexer({}, {}, noCampaigns, { contractId: CONTRACT });
    indexer.syncOnce = async () => ({ caughtUp: ++calls >= 3 });
    const result = await indexer.runOnce();
    assert.equal(result.caughtUp, true);
    assert.equal(calls, 3);
  });

  it("propagates a sync failure", async () => {
    const indexer = new DonationsIndexer({}, {}, noCampaigns, { contractId: CONTRACT });
    indexer.syncOnce = async () => { throw new Error("rpc down"); };
    await assert.rejects(() => indexer.runOnce(), /rpc down/);
  });

  it("does not start a sync with an already-aborted signal", async () => {
    const controller = new AbortController();
    controller.abort();
    const indexer = new DonationsIndexer({}, {}, noCampaigns, { contractId: CONTRACT });
    indexer.syncOnce = async () => assert.fail("sync should not run");
    await assert.rejects(() => indexer.runOnce(controller.signal));
  });
});
