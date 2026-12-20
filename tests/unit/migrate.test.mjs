import { describe, it } from "node:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { runMigrations } from "../../dist/database/migrate.js";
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
    } finally {
      await close();
    }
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
