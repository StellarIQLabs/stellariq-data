// Donation history endpoints over the indexer tables, against PGlite.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { Keypair, StrKey } from "@stellar/stellar-base";
import { runMigrations } from "../../dist/database/migrate.js";
import { createHistoryServer } from "../../dist/apps/history-api/src/server.js";
import { formatStroops } from "../../dist/apps/history-api/src/queries.js";
import { createTestDb } from "../helpers/pglite.mjs";

const DONOR_A = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 11)).publicKey();
const DONOR_B = StrKey.encodeContract(Buffer.alloc(32, 12));
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 13));

describe("history API", () => {
  let db;
  let server;
  let base;

  before(async () => {
    db = await createTestDb();
    await runMigrations(db.client);
    await db.client.exec(`
      INSERT INTO campaigns (id, contract_id, creator, beneficiary, token, goal, deadline, created_ledger)
      VALUES (1, 'CONTRACT', 'GCREATOR', 'GBENEF', '${TOKEN}', 1000000000000, 1900000000, 1),
             (2, 'CONTRACT', 'GCREATOR', 'GBENEF', '${TOKEN}', 1000000000000, 1900000000, 1);
    `);
    for (let receipt = 1; receipt <= 5; receipt++) {
      const donor = receipt % 2 === 0 ? DONOR_B : DONOR_A;
      await db.client.query(
        `INSERT INTO donations (id, receipt_id, campaign_id, donor, amount, ledger, tx_hash, ledger_closed_at)
         VALUES ($1, $2, 1, $3, $4, $5, $6, $7)`,
        [
          `c:${receipt}`,
          receipt,
          donor,
          String(receipt * 10_000_000),
          100 + receipt,
          `tx${receipt}`,
          `2026-12-0${receipt}T12:00:00Z`
        ]
      );
    }
    server = createHistoryServer(db.client);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.close();
  });

  const get = async (path, init) => {
    const response = await fetch(`${base}${path}`, init);
    return { status: response.status, body: await response.json(), headers: response.headers };
  };

  it("formats stroops as 7-decimal strings", () => {
    assert.equal(formatStroops(0n), "0.0000000");
    assert.equal(formatStroops(1n), "0.0000001");
    assert.equal(formatStroops(1_500_000_000n), "150.0000000");
  });

  it("serves health", async () => {
    assert.deepEqual((await get("/health")).body, { status: "ok" });
  });

  it("lists a campaign's donations newest first with the page envelope", async () => {
    const { status, body } = await get("/v1/campaigns/1/donations");
    assert.equal(status, 200);
    assert.deepEqual(body.page, 1);
    assert.deepEqual(body.limit, 20);
    assert.deepEqual(body.total, 5);
    assert.deepEqual(
      body.data.map((d) => d.receiptId),
      ["5", "4", "3", "2", "1"]
    );
    assert.deepEqual(body.data[0], {
      receiptId: "5",
      campaignId: 1,
      donor: DONOR_A,
      amount: "5.0000000",
      ledger: 105,
      ledgerClosedAt: "2026-12-05T12:00:00.000Z",
      txHash: "tx5"
    });
  });

  it("paginates campaign donations", async () => {
    const second = await get("/v1/campaigns/1/donations?page=2&limit=2");
    assert.equal(second.status, 200);
    assert.deepEqual(
      second.body.data.map((d) => d.receiptId),
      ["3", "2"]
    );
    assert.deepEqual([second.body.page, second.body.limit, second.body.total], [2, 2, 5]);
    const past = await get("/v1/campaigns/1/donations?page=9&limit=2");
    assert.deepEqual(past.body, { data: [], page: 9, limit: 2, total: 5 });
  });

  it("returns an empty list for a known campaign without donations", async () => {
    const { status, body } = await get("/v1/campaigns/2/donations");
    assert.equal(status, 200);
    assert.deepEqual(body, { data: [], page: 1, limit: 20, total: 0 });
  });

  it("lists a donor's donations across campaigns", async () => {
    const { status, body } = await get(`/v1/donors/${DONOR_B}/donations?limit=1`);
    assert.equal(status, 200);
    assert.deepEqual(body.total, 2);
    assert.deepEqual(
      body.data.map((d) => d.receiptId),
      ["4"]
    );
    const all = await get(`/v1/donors/${DONOR_A}/donations`);
    assert.deepEqual(
      all.body.data.map((d) => d.receiptId),
      ["5", "3", "1"]
    );
    assert.equal(all.body.data[2].amount, "1.0000000");
  });

  it("returns an empty list for a valid donor without donations", async () => {
    const stranger = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 99)).publicKey();
    assert.deepEqual((await get(`/v1/donors/${stranger}/donations`)).body.total, 0);
  });

  it("rejects bad pagination and bad ids with 400", async () => {
    for (const query of [
      "page=0",
      "page=-1",
      "page=abc",
      "limit=0",
      "limit=101",
      "limit=1.5",
      "page=1000001"
    ]) {
      const { status, body } = await get(`/v1/campaigns/1/donations?${query}`);
      assert.equal(status, 400, query);
      assert.match(body.error, /must be an integer/);
    }
    for (const path of [
      "/v1/campaigns/abc/donations",
      "/v1/campaigns/0/donations",
      "/v1/campaigns/-1/donations"
    ]) {
      assert.equal((await get(path)).status, 400, path);
    }
    const badDonor = await get("/v1/donors/GNOTVALID/donations");
    assert.equal(badDonor.status, 400);
    assert.match(badDonor.body.error, /valid Stellar address/);
    assert.equal((await get(`/v1/donors/${DONOR_A.slice(0, 55)}A/donations`)).status, 400);
  });

  it("returns 404 for unknown campaigns and routes, and 405 for other methods", async () => {
    assert.equal((await get("/v1/campaigns/999/donations")).status, 404);
    assert.equal((await get("/v1/campaigns/999/donations")).body.error, "campaign not found");
    assert.equal((await get("/v1/unknown")).status, 404);
    assert.equal((await get("/")).status, 404);
    const post = await get("/v1/campaigns/1/donations", { method: "POST" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get("allow"), "GET");
    assert.equal((await get("/health", { method: "POST" })).status, 405);
  });
});
