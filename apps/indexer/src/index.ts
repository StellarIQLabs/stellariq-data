import { Asset } from "@stellar/stellar-base";
import { xlmUsdPriceAt } from "../../../packages/prices/src/index.js";
// @stellariq/indexer entrypoint: applies migrations, then follows the
// donations contract until SIGINT or SIGTERM.
import { getConfig } from "../../../packages/core/src/config.js";
import { createLogger } from "../../../packages/core/src/logger.js";
import { createQueue, type JobQueue } from "../../../packages/core/src/queue.js";
import { createDb, closeDb } from "../../../database/client.js";
import { runMigrations } from "../../../database/migrate.js";
import { fromPostgresJs } from "../../../database/sql.js";
import { ContractCampaignReader } from "./contract-reader.js";
import { DonationsIndexer } from "./donations-indexer.js";
import { StellarRpcClient } from "./rpc.js";
import { scheduleCampaignConsistency } from "./consistency.js";
import { DonationStore } from "./store.js";
import { createMonitoringServer, DEFAULT_HEALTH_MAX_SYNC_AGE_SECONDS } from "./monitoring.js";

export const SERVICE_NAME = "indexer";

export async function runIndexer(signal: AbortSignal): Promise<void> {
  const config = getConfig();
  const logger = createLogger(SERVICE_NAME, config.logLevel);
  const handle = createDb(config.databaseUrl);
  let queue: JobQueue | undefined;
  try {
    const sql = fromPostgresJs(handle.client);
    const applied = await runMigrations(sql);
    if (applied.length) logger.info(`applied migrations ${applied.join(", ")}`);

    const rpc = new StellarRpcClient({
      rpcUrl: config.stellarRpcUrl,
      rpcFallbackUrl: config.stellarRpcFallbackUrl,
      horizonUrl: config.horizonUrl,
    });
    queue = createQueue(config.redisUrl);
    const store = new DonationStore(sql, queue, (err, event) => {
      logger.warn(`failed to publish live donation receipt ${event.receiptId}: ${(err as Error).message}`);
    }, logger, config.priceQuoteAsset ? {
      nativeTokenId: Asset.native().contractId(config.networkPassphrase),
      priceAt: (timestamp, requestSignal) => xlmUsdPriceAt(timestamp, {
        horizonUrl: config.horizonUrl,
        quoteAsset: config.priceQuoteAsset,
        signal: requestSignal,
      }),
    } : undefined);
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
    const campaignReader = new ContractCampaignReader(rpc, config.donationsContractId, config.networkPassphrase);
    const indexer = new DonationsIndexer(
      rpc,
      store,
      campaignReader,
      { contractId: config.donationsContractId, ...(startLedger !== undefined ? { startLedger } : {}) },
      logger,
    );
    const monitor = createMonitoringServer(
      indexer,
      rpc,
      config.indexerHealthMaxSyncAgeSeconds ?? DEFAULT_HEALTH_MAX_SYNC_AGE_SECONDS,
    );
    await new Promise<void>((resolve, reject) => {
      monitor.once("error", reject);
      monitor.listen(config.indexerPort, "0.0.0.0", () => {
        monitor.removeListener("error", reject);
        resolve();
      });
    });
    logger.info(`following donations contract ${config.donationsContractId}`);
    const stopConsistency = scheduleCampaignConsistency(
      { sql, source: campaignReader, contractId: config.donationsContractId, queue, logger },
      signal,
    );
    try {
      await indexer.run(config.indexerPollMs, signal);
    } finally {
      stopConsistency();
      await new Promise<void>((resolve, reject) => monitor.close((error) => (error ? reject(error) : resolve())));
    }
  } finally {
    try {
      await queue?.close();
    } finally {
      await closeDb(handle);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  await runIndexer(controller.signal);
}
