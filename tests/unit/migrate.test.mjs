import { describe, it } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { resetDatabase, runMigrations } from "../../dist/database/migrate.js";
import { createTestDb } from "../helpers/pglite.mjs";

describe("runMigrations", () => {
  it("applies every migration once and records it", async () => {
    const { client, close } = await createTestDb();
    try {
      const first = await runMigrations(client);
      assert.ok(first.length > 0);
      assert.equal(first[0], "0001_donations.sql");

      const second = await runMigrations(client);
      assert.deepEqual(second, []);

      const rows = await client.query("SELECT name FROM schema_migrations ORDER BY name");
      assert.deepEqual(rows.map((r) => r.name), first);
      const tables = await client.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name",
      );
      const names = tables.map((r) => r.table_name);
      assert.ok(names.includes("campaigns"));
      assert.ok(names.includes("donations"));
      await assert.rejects(client.query("INSERT INTO campaigns (id, contract_id, creator, beneficiary, token, goal, deadline, created_ledger) VALUES (0, 'c', 'a', 'b', 't', 1, 1, 1)"));
      await assert.rejects(client.query("INSERT INTO campaigns (id, contract_id, creator, beneficiary, token, goal, deadline, created_ledger) VALUES (1, 'c', 'a', 'b', 't', 0, 1, 1)"));
      await client.query("INSERT INTO campaigns (id, contract_id, creator, beneficiary, token, goal, deadline, created_ledger) VALUES (1, 'c', 'a', 'b', 't', 1, 1, 1)");
      await assert.rejects(client.query("INSERT INTO donations (id, contract_id, receipt_id, campaign_id, donor, amount, ledger, tx_hash) VALUES ('d', 'c', 1, 1, 'a', 0, 1, 'tx')"));
      await client.query("INSERT INTO donations (id, contract_id, receipt_id, campaign_id, donor, amount, ledger, tx_hash) VALUES ('large', 'c', 9007199254740993, 1, 'a', 1, 1, 'tx')");
      await client.query("INSERT INTO donations (id, contract_id, receipt_id, campaign_id, donor, amount, ledger, tx_hash) VALUES ('second-donor', 'c', 2, 1, 'b', 1, 1, 'tx')");
      await assert.rejects(client.query("INSERT INTO donations (id, contract_id, receipt_id, campaign_id, donor, amount, ledger, tx_hash) VALUES ('dup', 'c', 2, 1, 'b', 1, 1, 'tx')"));
      await assert.rejects(client.query("INSERT INTO donations (id, contract_id, receipt_id, campaign_id, donor, amount, ledger, tx_hash) VALUES ('other', 'other', 3, 1, 'b', 1, 1, 'tx')"));
      const [large] = await client.query("SELECT receipt_id::text AS receipt_id FROM donations WHERE id = 'large'");
      assert.equal(large.receipt_id, "9007199254740993");
      const dir = fileURLToPath(new URL("../../database/migrations", import.meta.url));
      await client.exec(await readFile(join(dir, "0005_campaign_counts.sql"), "utf8"));
      const [counts] = await client.query("SELECT donor_count, donation_count FROM campaigns WHERE id = 1");
      assert.equal(Number(counts.donor_count), 2);
      assert.equal(Number(counts.donation_count), 2);
    } finally {
      await close();
    }
  });

  it("rolls back all statements in a failed migration", async () => {
    const { client, close } = await createTestDb();
    try {
      await assert.rejects(runMigrations(client, fileURLToPath(new URL("../fixtures/failing-migrations/", import.meta.url))));
      const tables = await client.query("SELECT table_name FROM information_schema.tables WHERE table_name = 'partial_migration'");
      const rows = await client.query("SELECT name FROM schema_migrations");
      assert.deepEqual(tables, []);
      assert.deepEqual(rows, []);
    } finally { await close(); }
  });

  it("resets the schema and refuses reset in production", async () => {
    const { client, close } = await createTestDb();
    try {
      await runMigrations(client);
      await assert.rejects(resetDatabase(client, "production"), /disabled in production/);
      await resetDatabase(client, "test");
      assert.deepEqual(await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'campaigns'"), []);
    } finally { await close(); }
  });

  it("applies every migration file twice without error", async () => {
    const { client, close } = await createTestDb();
    try {
      const dir = fileURLToPath(new URL("../../database/migrations", import.meta.url));
      const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
      assert.ok(files.length > 0);
      for (const file of files) {
        const script = await readFile(join(dir, file), "utf8");
        await client.exec(script);
        await assert.doesNotReject(() => client.exec(script), `${file} failed on the second run`);
      }
    } finally {
      await close();
    }
  });
});
