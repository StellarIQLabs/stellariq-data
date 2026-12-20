import { describe, it } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { fromPostgresJs } from "../../dist/database/sql.js";
import { createTestDb } from "../helpers/pglite.mjs";

const TABLE = "tx_rollback_check";

// Same rollback scenario run against whichever backend supplies the client.
async function assertRollsBackOnError(client) {
  await client.exec(`DROP TABLE IF EXISTS ${TABLE}; CREATE TABLE ${TABLE} (id integer PRIMARY KEY)`);
  try {
    await assert.rejects(
      client.transaction(async (tx) => {
        await tx.query(`INSERT INTO ${TABLE} (id) VALUES ($1)`, [1]);
        await tx.query(`INSERT INTO ${TABLE} (id) VALUES ($1)`, [2]);
        throw new Error("boom");
      }),
      /boom/,
    );
    const rows = await client.query(`SELECT id FROM ${TABLE}`);
    assert.equal(rows.length, 0);
  } finally {
    await client.exec(`DROP TABLE IF EXISTS ${TABLE}`);
  }
}

describe("SqlClient.transaction rollback", () => {
  it("leaves no rows after a thrown error (PGlite)", async () => {
    const { client, close } = await createTestDb();
    try {
      await assertRollsBackOnError(client);
    } finally {
      await close();
    }
  });

  it("leaves no rows after a thrown error (postgres-js)", { skip: !process.env.DATABASE_URL }, async () => {
    const sql = postgres(process.env.DATABASE_URL, { max: 1 });
    try {
      await assertRollsBackOnError(fromPostgresJs(sql));
    } finally {
      await sql.end();
    }
  });
});
