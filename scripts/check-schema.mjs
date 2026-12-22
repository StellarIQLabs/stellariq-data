// Compare the schema produced by the SQL migrations with the Drizzle tables.
// Run after `npm run build`, or use `npm run check:schema`.
import { pathToFileURL } from "node:url";
import { getTableColumns, getTableName } from "drizzle-orm";
import { runMigrations } from "../dist/database/migrate.js";
import * as models from "../dist/packages/models/src/donations.js";
import { createTestDb } from "../tests/helpers/pglite.mjs";

const normalizeType = (type) => type.toLowerCase().replace(/\s*,\s*/g, ",").trim();

export async function checkSchema(
  client,
  tables = [models.campaigns, models.donations, models.indexerState, models.tokenEvents],
) {
  const expected = new Map();
  for (const table of tables) {
    const name = getTableName(table);
    expected.set(name, new Map(Object.values(getTableColumns(table)).map((column) => [
      column.name,
      normalizeType(column.getSQLType()),
    ])));
  }

  const rows = await client.query(`
    SELECT c.relname AS table_name, a.attname AS column_name,
           pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname <> 'schema_migrations'
      AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum
  `);
  const actual = new Map();
  for (const row of rows) {
    if (!actual.has(row.table_name)) actual.set(row.table_name, new Map());
    actual.get(row.table_name).set(row.column_name, normalizeType(row.data_type));
  }

  const differences = [];
  for (const name of new Set([...expected.keys(), ...actual.keys()])) {
    if (!expected.has(name)) {
      differences.push(`unexpected table ${name}`);
      continue;
    }
    if (!actual.has(name)) {
      differences.push(`missing table ${name}`);
      continue;
    }
    const modelColumns = expected.get(name);
    const databaseColumns = actual.get(name);
    for (const column of new Set([...modelColumns.keys(), ...databaseColumns.keys()])) {
      if (!modelColumns.has(column)) differences.push(`unexpected column ${name}.${column}`);
      else if (!databaseColumns.has(column)) differences.push(`missing column ${name}.${column}`);
      else if (modelColumns.get(column) !== databaseColumns.get(column)) {
        differences.push(
          `type mismatch ${name}.${column}: model ${modelColumns.get(column)}, database ${databaseColumns.get(column)}`,
        );
      }
    }
  }
  return differences;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { client, close } = await createTestDb();
  try {
    await runMigrations(client);
    const differences = await checkSchema(client);
    if (differences.length) {
      console.error(`Schema differs from Drizzle models:\n${differences.map((item) => `- ${item}`).join("\n")}`);
      process.exitCode = 1;
    } else {
      console.log("Database schema matches Drizzle models.");
    }
  } finally {
    await close();
  }
}
