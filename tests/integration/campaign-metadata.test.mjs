// Campaign text and timing: filled from the contract after campaign_created,
// retried with backoff, and refreshed by the periodic re-sync.
import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { runMigrations } from "../../dist/database/migrate.js";
import { DonationsIndexer } from "../../dist/apps/indexer/src/donations-indexer.js";
import { DonationStore } from "../../dist/apps/indexer/src/store.js";
import { createTestDb } from "../helpers/pglite.mjs";
import { CHARITY, CONTRACT, CREATOR, TOKEN, campaignClosed, campaignCreated } from "../helpers/events.mjs";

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

/** Contract stand-in: per-campaign results, where an Error means the read fails. */
class FakeContract {
  constructor() {
    this.campaigns = new Map();
    this.calls = [];
  }
  async getCampaign(id) {
    this.calls.push(id);
    const result = this.campaigns.get(id);
    if (result instanceof Error) throw result;
    return result ?? null;
  }
}

const chain = (id, overrides = {}) => ({
  id,
  creator: CREATOR,
  beneficiary: CHARITY,
  token: TOKEN,
  goal: "1000",
  raised: "0",
  deadline: 1_900_000_000,
  open: true,
  title: `Campaign ${id}`,
  description: `About campaign ${id}`,
  ...overrides,
});

const page = (events, cursor) => ({ events, cursor, latestLedger: 500, oldestLedger: 100 });
const closeTime = (ledger) => new Date(Date.UTC(2026, 11, 1) + ledger * 5000);

describe("campaign metadata", () => {
  let db;
  let store;
  let contract;
  let warnings;

  beforeEach(async () => {
    db = await createTestDb();
    await runMigrations(db.client);
    store = new DonationStore(db.client);
    contract = new FakeContract();
    warnings = [];
  });
  afterEach(async () => {
    await db.close();
  });

  const indexerFor = (rpc, retryBaseMs = 1) =>
    new DonationsIndexer(
      rpc,
      store,
      contract,
      { contractId: CONTRACT, retryBaseMs },
      { debug() {}, info() {}, warn: (m) => warnings.push(m), error() {} },
    );
  const campaignRow = async (id) => (await db.client.query("SELECT * FROM campaigns WHERE id = $1", [id]))[0];

  it("fills title, description and created_at for a new campaign", async () => {
    contract.campaigns.set(1, chain(1));
    await indexerFor(new ScriptedRpc([page([campaignCreated(110, 1)], "c1")])).syncOnce();

    const row = await campaignRow(1);
    assert.equal(row.title, "Campaign 1");
    assert.equal(row.description, "About campaign 1");
    assert.deepEqual(row.created_at, closeTime(110));
    assert.deepEqual(contract.calls, [1]);
  });

  it("retries contract reads with backoff until the text is filled", async () => {
    contract.campaigns.set(1, new Error("rpc unavailable"));
    const flaky = contract.getCampaign.bind(contract);
    let failures = 2;
    contract.getCampaign = async (id) => {
      if (failures > 0) {
        failures -= 1;
        return flaky(id);
      }
      contract.campaigns.set(1, chain(1));
      return flaky(id);
    };
    await indexerFor(new ScriptedRpc([page([campaignCreated(110, 1)], "c1")])).syncOnce();

    assert.equal(contract.calls.length, 3);
    assert.equal((await campaignRow(1)).title, "Campaign 1");
    assert.deepEqual(warnings, []);
  });

  it("keeps the cursor and leaves text empty when contract reads keep failing", async () => {
    contract.campaigns.set(1, new Error("rpc unavailable"));
    const result = await indexerFor(new ScriptedRpc([page([campaignCreated(110, 1)], "c1")])).syncOnce();

    assert.equal(result.campaignsCreated, 1);
    assert.deepEqual(await store.getCursor(CONTRACT), { cursor: "c1", lastLedger: 500 });
    assert.equal((await campaignRow(1)).title, null);
    assert.equal(contract.calls.length, 4, "read attempts before giving up");
    assert.ok(warnings.some((m) => m.includes("campaign 1 text not filled yet")));
  });

  it("records closed_ledger from campaign_closed", async () => {
    contract.campaigns.set(1, chain(1));
    await indexerFor(new ScriptedRpc([page([campaignCreated(110, 1), campaignClosed(130, 1, 0n)], "c1")])).syncOnce();

    assert.equal((await campaignRow(1)).closed_ledger, 130);
    assert.equal((await campaignRow(1)).open, false);
  });

  it("re-sync refreshes open campaigns and leaves closed ones alone", async () => {
    contract.campaigns.set(1, chain(1));
    contract.campaigns.set(2, chain(2));
    await indexerFor(new ScriptedRpc([
      page([campaignCreated(110, 1), campaignCreated(111, 2), campaignClosed(112, 2, 0n)], "c1"),
    ])).syncOnce();

    contract.campaigns.set(1, chain(1, { title: "Renamed", description: "New text", raised: "200" }));
    contract.campaigns.set(2, chain(2, { title: "Closed and renamed" }));
    const refreshed = await indexerFor(new ScriptedRpc([])).resyncOpenCampaigns();

    assert.equal(refreshed, 1);
    const open = await campaignRow(1);
    assert.equal(open.title, "Renamed");
    assert.equal(open.description, "New text");
    assert.equal(open.raised, "200");
    assert.equal((await campaignRow(2)).title, "Campaign 2");
  });
});
