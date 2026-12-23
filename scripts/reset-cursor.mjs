import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

export const LOCK_NAMESPACE = "stellariq-indexer:";

export class LockHeldError extends Error {
  constructor(contractId) {
    super(`indexer holds the database lock for ${contractId}; stop it before resetting the cursor`);
    this.name = "LockHeldError";
    this.contractId = contractId;
  }
}

export function advisoryLockKey(contractId) {
  return `${LOCK_NAMESPACE}${contractId}`;
}

export function parseArgs(argv) {
  let contractId;
  let ledger;
  let yes = false;
  for (const arg of argv) {
    if (arg === "--yes") {
      yes = true;
      continue;
    }
    if (arg.startsWith("-") || (contractId !== undefined && ledger !== undefined)) {
      return null;
    }
    if (contractId === undefined) {
      contractId = arg.trim();
      if (contractId === "") return null;
    } else {
      const value = Number(arg);
      if (!Number.isSafeInteger(value) || value < 1) return null;
      ledger = value;
    }
  }
  return contractId === undefined ? null : { contractId, ledger, yes };
}

async function defaultConfirm({ contractId, ledger }) {
  const action = ledger === undefined ? "clear the saved cursor" : `set the saved start ledger to ${ledger}`;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise((resolve) => {
      rl.once("close", () => resolve(""));
      rl.question(`Reset cursor for ${contractId}: ${action}? Type "yes" to confirm: `, resolve);
    });
    return /^(yes|y)$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

export async function resetCursor(sql, { contractId, ledger, confirm = defaultConfirm }) {
  return sql.transaction(async (tx) => {
    const key = advisoryLockKey(contractId);
    const [locked] = await tx.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [key]);
    if (!locked?.locked) throw new LockHeldError(contractId);
    try {
      const confirmed = await confirm({ contractId, ledger });
      if (!confirmed) return { action: "cancelled", contractId };
      if (ledger === undefined) {
        await tx.query("DELETE FROM indexer_state WHERE contract_id = $1", [contractId]);
        return { action: "cleared", contractId };
      }
      await tx.query(
        `INSERT INTO indexer_state (contract_id, cursor, last_ledger, updated_at)
         VALUES ($1, NULL, $2, NOW())
         ON CONFLICT (contract_id) DO UPDATE
           SET cursor = NULL, last_ledger = EXCLUDED.last_ledger, updated_at = NOW()`,
        [contractId, ledger]
      );
      return { action: "set", contractId, ledger };
    } finally {
      await tx.query("SELECT pg_advisory_unlock(hashtext($1))", [key]);
    }
  });
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const parsed = parseArgs(process.argv.slice(2));
    if (!parsed) {
      console.error("usage: node scripts/reset-cursor.mjs <contract id> [ledger] [--yes]");
      process.exitCode = 1;
    } else {
      const { getConfig } = await import("../dist/packages/core/src/config.js");
      const { createDb, closeDb } = await import("../dist/database/client.js");
      const { fromPostgresJs } = await import("../dist/database/sql.js");
      const handle = createDb(getConfig().databaseUrl);
      try {
        const result = await resetCursor(fromPostgresJs(handle.client), {
          contractId: parsed.contractId,
          ledger: parsed.ledger,
          ...(parsed.yes ? { confirm: async () => true } : {})
        });
        if (result.action === "cleared") console.log(`cleared saved cursor for ${result.contractId}`);
        else if (result.action === "set")
          console.log(`set saved cursor for ${result.contractId} to ledger ${result.ledger}`);
        else console.log("cancelled; cursor unchanged");
      } finally {
        await closeDb(handle);
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
