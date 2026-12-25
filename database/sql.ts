// Minimal SQL interface the indexer and migrator depend on. Production uses
// postgres-js through `fromPostgresJs`; tests use PGlite, an in-process
// Postgres, through the same interface.
import type { Sql } from "postgres";

export interface SqlClient {
  /** Runs one parameterized statement and returns its rows. */
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /** Runs a script that may hold several statements. No parameters. */
  exec(script: string): Promise<void>;
  /** Runs `fn` in a transaction. Nested calls reuse the outer transaction. */
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
}

interface UnsafeRunner {
  unsafe(text: string, params?: never[]): PromiseLike<unknown>;
}

function runnerClient(runner: UnsafeRunner, begin?: Sql["begin"]): SqlClient {
  const client: SqlClient = {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      const rows = (await runner.unsafe(text, params as never[])) as T[];
      return [...rows];
    },
    async exec(script: string): Promise<void> {
      // postgres-js sends unsafe() text as a single simple-query message when
      // it contains multiple statements. Keep it inside the caller's BEGIN.
      await runner.unsafe(script, [] as never[]);
    },
    async transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T> {
      if (!begin) return fn(client);
      return (await begin((tx) => fn(runnerClient(tx as UnsafeRunner)))) as T;
    },
  };
  return client;
}

export function fromPostgresJs(sql: Sql): SqlClient {
  return runnerClient(sql, sql.begin.bind(sql));
}

export const ADVISORY_LOCK_NAMESPACE = "stellariq-indexer:";

export function advisoryLockKey(contractId: string): string {
  return `${ADVISORY_LOCK_NAMESPACE}${contractId}`;
}

export class ContractLockError extends Error {
  constructor(readonly contractId: string) {
    super(`another indexer is already running for contract ${contractId}; exiting`);
    this.name = "ContractLockError";
  }
}

export async function tryAcquireContractLock(sql: SqlClient, contractId: string): Promise<boolean> {
  const rows = await sql.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
    [advisoryLockKey(contractId)],
  );
  return rows[0]?.locked === true;
}

export async function releaseContractLock(sql: SqlClient, contractId: string): Promise<void> {
  await sql.query("SELECT pg_advisory_unlock(hashtext($1))", [advisoryLockKey(contractId)]);
}

export async function acquireContractLocks(
  sql: SqlClient,
  contractIds: string[],
): Promise<() => Promise<void>> {
  const acquired: string[] = [];
  const release = async (): Promise<void> => {
    let firstError: Error | undefined;
    while (acquired.length > 0) {
      const contractId = acquired.pop() as string;
      try {
        await releaseContractLock(sql, contractId);
      } catch (error) {
        firstError ??= error instanceof Error ? error : new Error(`failed to release lock for ${contractId}`);
      }
    }
    if (firstError) throw firstError;
  };
  try {
    for (const contractId of contractIds) {
      if (!(await tryAcquireContractLock(sql, contractId))) {
        throw new ContractLockError(contractId);
      }
      acquired.push(contractId);
    }
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}
