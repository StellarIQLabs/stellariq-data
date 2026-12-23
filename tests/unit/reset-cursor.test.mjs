import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { runMigrations } from "../../dist/database/migrate.js";
import { createTestDb } from "../helpers/pglite.mjs";
import { LockHeldError, advisoryLockKey, parseArgs, resetCursor } from "../../scripts/reset-cursor.mjs";

const CONTRACT = "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX";
const OTHER = "CDOTHERCONTRACT";

describe("reset-cursor", () => {
  it("parses contract id, optional ledger and --yes", () => {
    assert.deepEqual(parseArgs([CONTRACT]), { contractId: CONTRACT, ledger: undefined, yes: false });
    assert.deepEqual(parseArgs([CONTRACT, "123", "--yes"]), { contractId: CONTRACT, ledger: 123, yes: true });
    assert.deepEqual(parseArgs(["--yes", CONTRACT]), { contractId: CONTRACT, ledger: undefined, yes: true });
  });

  it("rejects missing, extra or invalid arguments", () => {
    assert.equal(parseArgs([]), null);
    assert.equal(parseArgs([CONTRACT, "0"]), null);
    assert.equal(parseArgs([CONTRACT, "-5"]), null);
    assert.equal(parseArgs([CONTRACT, "abc"]), null);
    assert.equal(parseArgs([CONTRACT, "1", "2"]), null);
    assert.equal(parseArgs([CONTRACT, "--unknown"]), null);
  });

  it("derives the contract-scoped advisory lock key", () => {
    assert.equal(advisoryLockKey(CONTRACT), `stellariq-indexer:${CONTRACT}`);
  });

  describe("database", () => {
    let db;
    let sql;

    beforeEach(async () => {
      db = await createTestDb();
      sql = db.client;
      await runMigrations(sql);
      await sql.query(
        `INSERT INTO indexer_state (contract_id, cursor, last_ledger)
         VALUES ($1, 'page-cursor', 400), ($2, 'other-cursor', 250)`,
        [CONTRACT, OTHER]
      );
    });

    afterEach(async () => {
      await db.close();
    });

    async function advisoryLocks() {
      const rows = await sql.query(
        "SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND granted"
      );
      return rows[0].count;
    }

    it("clears the saved cursor after confirmation and releases the lock", async () => {
      let prompted = false;
      const result = await resetCursor(sql, {
        contractId: CONTRACT,
        confirm: async () => {
          prompted = true;
          return true;
        }
      });
      assert.equal(prompted, true);
      assert.deepEqual(result, { action: "cleared", contractId: CONTRACT });
      const rows = await sql.query("SELECT cursor, last_ledger FROM indexer_state WHERE contract_id = $1", [
        CONTRACT
      ]);
      assert.equal(rows.length, 0);
      const others = await sql.query("SELECT cursor FROM indexer_state WHERE contract_id = $1", [OTHER]);
      assert.equal(others[0].cursor, "other-cursor");
      assert.equal(await advisoryLocks(), 0);
    });

    it("sets the saved ledger with no cursor after confirmation", async () => {
      const result = await resetCursor(sql, {
        contractId: CONTRACT,
        ledger: 123,
        confirm: async () => true
      });
      assert.deepEqual(result, { action: "set", contractId: CONTRACT, ledger: 123 });
      const rows = await sql.query("SELECT cursor, last_ledger FROM indexer_state WHERE contract_id = $1", [
        CONTRACT
      ]);
      assert.equal(rows[0].cursor, null);
      assert.equal(rows[0].last_ledger, 123);
      assert.equal(await advisoryLocks(), 0);
    });

    it("creates a row when setting a ledger for an unknown contract", async () => {
      const result = await resetCursor(sql, {
        contractId: "CNNEWCONTRACT",
        ledger: 77,
        confirm: async () => true
      });
      assert.deepEqual(result, { action: "set", contractId: "CNNEWCONTRACT", ledger: 77 });
      const rows = await sql.query("SELECT cursor, last_ledger FROM indexer_state WHERE contract_id = $1", [
        "CNNEWCONTRACT"
      ]);
      assert.equal(rows[0].cursor, null);
      assert.equal(rows[0].last_ledger, 77);
    });

    it("leaves the cursor unchanged when confirmation is declined", async () => {
      const result = await resetCursor(sql, {
        contractId: CONTRACT,
        ledger: 123,
        confirm: async () => false
      });
      assert.deepEqual(result, { action: "cancelled", contractId: CONTRACT });
      const rows = await sql.query("SELECT cursor, last_ledger FROM indexer_state WHERE contract_id = $1", [
        CONTRACT
      ]);
      assert.equal(rows[0].cursor, "page-cursor");
      assert.equal(rows[0].last_ledger, 400);
      assert.equal(await advisoryLocks(), 0);
    });

    it("refuses to run when the indexer holds the database lock", async () => {
      const calls = [];
      let confirmed = false;
      const lockedSql = {
        async transaction(fn) {
          return fn(this);
        },
        async query(text, params) {
          calls.push({ text, params });
          if (text.includes("pg_try_advisory_lock")) return [{ locked: false }];
          return [];
        }
      };
      await assert.rejects(
        resetCursor(lockedSql, {
          contractId: CONTRACT,
          confirm: async () => {
            confirmed = true;
            return true;
          }
        }),
        (err) => err instanceof LockHeldError && err.message.includes(CONTRACT)
      );
      assert.equal(confirmed, false);
      assert.deepEqual(calls[0].params, [advisoryLockKey(CONTRACT)]);
      assert.equal(
        calls.some((c) => c.text.includes("pg_advisory_unlock")),
        false
      );
      assert.equal(
        calls.some((c) => c.text.includes("DELETE")),
        false
      );
    });
  });
});
