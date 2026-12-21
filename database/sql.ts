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
      return (await begin((tx) => fn(runnerClient(tx as unknown as UnsafeRunner)))) as T;
    },
  };
  return client;
}

export function fromPostgresJs(sql: Sql): SqlClient {
  return runnerClient(sql, sql.begin.bind(sql));
}
