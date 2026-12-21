// @stellariq/indexer entrypoint: applies migrations, then follows the
// donations contract until SIGINT or SIGTERM.
import { getConfig } from "../../../packages/core/src/config.js";
import { createLogger } from "../../../packages/core/src/logger.js";
import { createQueue } from "../../../packages/core/src/queue.js";
import { createDb, closeDb } from "../../../database/client.js";
import { runMigrations } from "../../../database/migrate.js";
import { fromPostgresJs } from "../../../database/sql.js";
import { ContractCampaignReader } from "./contract-reader.js";
import { DonationsIndexer } from "./donations-indexer.js";
import { StellarRpcClient } from "./rpc.js";
import { DonationStore } from "./store.js";

export const SERVICE_NAME = "indexer";

export async function runIndexer(signal: AbortSignal): Promise<void> {
  const config = getConfig();
  const logger = createLogger(SERVICE_NAME);
  const handle = createDb(config.databaseUrl);
  try {
    const sql = fromPostgresJs(handle.client);
    const applied = await runMigrations(sql);
    if (applied.length) logger.info(`applied migrations ${applied.join(", ")}`);

    const rpc = new StellarRpcClient({
      rpcUrl: config.stellarRpcUrl,
      rpcFallbackUrl: config.stellarRpcFallbackUrl,
      horizonUrl: config.horizonUrl,
    });
    const queue = createQueue(config.redisUrl);
    const store = new DonationStore(sql, queue, (err, event) => {
      logger.warn(`failed to publish live donation receipt ${event.receiptId}: ${(err as Error).message}`);
    }, logger);
    let startLedger = config.indexerStartLedger;
    if (startLedger === undefined && config.indexerStartDate !== undefined) {
      const saved = await store.getCursor(config.donationsContractId);
      if (!saved?.cursor) {
        startLedger = await rpc.ledgerAtOrAfter(config.indexerStartDate);
        logger.info(
          `resolved INDEXER_START_DATE=${config.indexerStartDate.toISOString()} to ledger ${startLedger}`,
        );
      }
    }
    const indexer = new DonationsIndexer(
      rpc,
      store,
      new ContractCampaignReader(rpc, config.donationsContractId, config.networkPassphrase),
      { contractId: config.donationsContractId, ...(startLedger !== undefined ? { startLedger } : {}) },
      logger,
    );
    logger.info(`following donations contract ${config.donationsContractId}`);
    await indexer.run(config.indexerPollMs, signal);
  } finally {
    await closeDb(handle);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  await runIndexer(controller.signal);
}
