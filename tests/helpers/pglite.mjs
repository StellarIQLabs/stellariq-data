// In-process Postgres for tests, exposed through the same SqlClient
// interface the indexer uses in production.
import { PGlite } from "@electric-sql/pglite";

function wrap(db) {
  const client = {
    async query(text, params = []) {
      return (await db.query(text, params)).rows;
    },
    async exec(script) {
      await db.exec(script);
    },
    async transaction(fn) {
      if (!db.transaction) return fn(client);
      return db.transaction((tx) => fn(wrap(tx)));
    },
  };
  return client;
}

export async function createTestDb() {
  const db = new PGlite();
  await db.waitReady;
  return { client: wrap(db), close: () => db.close() };
}
