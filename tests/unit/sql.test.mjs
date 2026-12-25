import { describe, it } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import {
  ContractLockError,
  acquireContractLocks,
  advisoryLockKey,
  fromPostgresJs,
  releaseContractLock,
  tryAcquireContractLock,
} from "../../dist/database/sql.js";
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

const CONTRACT_A = "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX";
const CONTRACT_B = "CDOTHERCONTRACT";

function lockSqlMock(held = new Set()) {
  const queries = [];
  return {
    held,
    queries,
    async query(text, params = []) {
      queries.push({ text, params });
      const key = params[0];
      if (text.includes("pg_try_advisory_lock")) {
        if (held.has(key)) return [{ locked: false }];
        held.add(key);
        return [{ locked: true }];
      }
      if (text.includes("pg_advisory_unlock")) {
        held.delete(key);
        return [{ unlocked: true }];
      }
      return [];
    },
    async exec() {},
    async transaction(fn) {
      return fn(this);
    },
  };
}

describe("contract advisory locks", () => {
  it("keys locks by contract id", () => {
    assert.equal(advisoryLockKey(CONTRACT_A), `stellariq-indexer:${CONTRACT_A}`);
    assert.equal(advisoryLockKey(CONTRACT_B), `stellariq-indexer:${CONTRACT_B}`);
  });

  it("acquires and releases a real Postgres advisory lock", async () => {
    const { client, close } = await createTestDb();
    try {
      assert.equal(await tryAcquireContractLock(client, CONTRACT_A), true);
      const during = await client.query(
        "SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND granted",
      );
      assert.equal(during[0].count, 1);
      await releaseContractLock(client, CONTRACT_A);
      const release = await acquireContractLocks(client, [CONTRACT_B]);
      await release();
      const after = await client.query(
        "SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND granted",
      );
      assert.equal(after[0].count, 0);
    } finally {
      await close();
    }
  });

  it("reports a clear error when a second instance tries to lock the same contract", async () => {
    const sql = lockSqlMock(new Set([advisoryLockKey(CONTRACT_A)]));
    await assert.rejects(
      acquireContractLocks(sql, [CONTRACT_A]),
      (error) => error instanceof ContractLockError && error.message.includes(CONTRACT_A),
    );
    assert.deepEqual([...sql.held], [advisoryLockKey(CONTRACT_A)]);
  });

  it("does not block a different contract and releases all locks on shutdown", async () => {
    const sql = lockSqlMock();
    const release = await acquireContractLocks(sql, [CONTRACT_A, CONTRACT_B]);
    assert.deepEqual([...sql.held], [advisoryLockKey(CONTRACT_A), advisoryLockKey(CONTRACT_B)]);
    await release();
    assert.equal(sql.held.size, 0);
    await release();
  });

  it("releases already-acquired locks when a later contract is locked", async () => {
    const sql = lockSqlMock(new Set([advisoryLockKey(CONTRACT_B)]));
    await assert.rejects(acquireContractLocks(sql, [CONTRACT_A, CONTRACT_B]), ContractLockError);
    assert.deepEqual([...sql.held], [advisoryLockKey(CONTRACT_B)]);
  });
});
