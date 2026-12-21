// Applies the SQL files in database/migrations in name order. Each file runs
// once, inside a transaction, and is recorded in schema_migrations.
//
// Drizzle's migrator needs a meta/_journal.json that these hand-written SQL
// files never had, so it could not apply them. This runner has no such need.
//
// Run with `node dist/database/migrate.js` after `npm run build`.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SqlClient } from "./sql.js";

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("../../database/migrations", import.meta.url));

export async function resetDatabase(client: SqlClient, env = process.env.NODE_ENV): Promise<void> {
  if (env === "production") throw new Error("database reset is disabled in production");
  await client.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
}

export async function runMigrations(client: SqlClient, dir = DEFAULT_MIGRATIONS_DIR): Promise<string[]> {
  await client.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`,
  );
  const done = new Set(
    (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).map((r) => r.name),
  );
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const script = await readFile(join(dir, file), "utf8");
    await client.transaction(async (tx) => {
      await tx.exec(script);
      await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    });
    applied.push(file);
  }
  return applied;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { getConfig } = await import("../packages/core/src/config.js");
  const { createLogger } = await import("../packages/core/src/logger.js");
  const { createDb, closeDb } = await import("./client.js");
  const { fromPostgresJs } = await import("./sql.js");
  const logger = createLogger("migrate");
  const handle = createDb(getConfig().databaseUrl);
  try {
    if (process.argv.includes("--reset")) await resetDatabase(fromPostgresJs(handle.client));
    const applied = await runMigrations(fromPostgresJs(handle.client));
    logger.info(applied.length ? `applied ${applied.join(", ")}` : "schema is up to date");
  } finally {
    await closeDb(handle);
  }
}
