// After building: node scripts/backfill-prices.mjs
// Updates only unpriced native-XLM donations with a known donation timestamp.
import { pathToFileURL } from "node:url";
import { Asset } from "@stellar/stellar-base";
import { getConfig } from "../dist/packages/core/src/config.js";
import { xlmUsdPriceAt } from "../dist/packages/prices/src/index.js";
import { createDb, closeDb } from "../dist/database/client.js";
import { runMigrations } from "../dist/database/migrate.js";
import { fromPostgresJs } from "../dist/database/sql.js";

export async function backfillPrices(sql, config, options = {}) {
  const nativeToken = Asset.native().contractId(config.networkPassphrase);
  const batchSize = options.batchSize ?? 100;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new Error("batchSize must be an integer between 1 and 1000");
  }
  let cursor = null;
  const stats = { examined: 0, valued: 0, missing: 0 };
  for (;;) {
    options.signal?.throwIfAborted();
    const rows = await sql.query(
      `SELECT d.id, d.ledger_closed_at
       FROM donations d JOIN campaigns c ON c.id = d.campaign_id
       WHERE c.token = $1 AND d.usd_value IS NULL AND d.ledger_closed_at IS NOT NULL
         AND ($2::text IS NULL OR d.id > $2)
       ORDER BY d.id LIMIT $3`,
      [nativeToken, cursor, batchSize]
    );
    if (rows.length === 0) return stats;
    for (const row of rows) {
      options.signal?.throwIfAborted();
      const price = await xlmUsdPriceAt(new Date(row.ledger_closed_at), {
        horizonUrl: config.horizonUrl, quoteAsset: config.priceQuoteAsset,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        signal: options.signal
      });
      options.signal?.throwIfAborted();
      stats.examined += 1;
      cursor = row.id;
      if (!price) { stats.missing += 1; continue; }
      const updated = await sql.query(
        `UPDATE donations SET usd_value = amount * $2::numeric * 0.0000001, price_source = $3
         WHERE id = $1 AND usd_value IS NULL RETURNING id`,
        [row.id, price.usdPerXlm, price.source]
      );
      stats.valued += updated.length;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = getConfig();
  if (!config.priceQuoteAsset) throw new Error("Set PRICE_QUOTE_ASSET=CODE:ISSUER before backfilling prices");
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  const handle = createDb(config.databaseUrl);
  try {
    const sql = fromPostgresJs(handle.client);
    await runMigrations(sql);
    console.log(JSON.stringify(await backfillPrices(sql, config, { signal: controller.signal })));
  } finally {
    await closeDb(handle);
  }
}
