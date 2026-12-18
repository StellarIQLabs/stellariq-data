import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pgTable, text } from "drizzle-orm/pg-core";
import { runMigrations } from "../../dist/database/migrate.js";
import { checkSchema } from "../../scripts/check-schema.mjs";
import { createTestDb } from "../helpers/pglite.mjs";

describe("schema drift check", () => {
  it("accepts the migrated schema and reports changed types, missing and unexpected names", async () => {
    const { client, close } = await createTestDb();
    try {
      await runMigrations(client);
      assert.deepEqual(await checkSchema(client), []);

      const wrongModel = pgTable("campaigns", { id: text("id") });
      const differences = await checkSchema(client, [wrongModel]);
      assert.ok(differences.includes("type mismatch campaigns.id: model text, database integer"));
      assert.ok(differences.includes("unexpected column campaigns.contract_id"));
      assert.ok(differences.includes("unexpected table donations"));

      await client.exec("ALTER TABLE campaigns ADD COLUMN unexpected TEXT");
      assert.ok((await checkSchema(client)).includes("unexpected column campaigns.unexpected"));
    } finally {
      await close();
    }
  });
});
