import { Asset } from "@stellar/stellar-base";
import { xlmUsdPriceAt } from "../../../packages/prices/src/index.js";
// @stellariq/indexer entrypoint: applies migrations, then follows the
// donations contract until SIGINT or SIGTERM, or catches up once with --once.
import { getConfig } from "../../../packages/core/src/config.js";
import { createLogger } from "../../../packages/core/src/logger.js";
import { createQueue, type JobQueue } from "../../../packages/core/src/queue.js";
import { createDb, closeDb } from "../../../database/client.js";
import { runMigrations } from "../../../database/migrate.js";
import { acquireContractLocks, fromPostgresJs } from "../../../database/sql.js";
import { ContractCampaignReader } from "./contract-reader.js";
import { DonationsIndexer } from "./donations-indexer.js";
import { StellarRpcClient } from "./rpc.js";
import { scheduleCampaignConsistency } from "./consistency.js";
import { DonationStore } from "./store.js";
import { createMonitoringServer, DEFAULT_HEALTH_MAX_SYNC_AGE_SECONDS } from "./monitoring.js";

export const SERVICE_NAME = "indexer";

export async function runIndexer(
  signal: AbortSignal,
  once = process.argv.slice(2).includes("--once"),
): Promise<void> {
  const config = getConfig();
  const logger = createLogger(SERVICE_NAME, config.logLevel);
  const handle = createDb(config.databaseUrl);
  let queue: JobQueue | undefined;
  let lockConnection: Awaited<ReturnType<typeof handle.client.reserve>> | undefined;
  let releaseLocks: (() => Promise<void>) | undefined;
  try {
    lockConnection = await handle.client.reserve();
    releaseLocks = await acquireContractLocks(fromPostgresJs(lockConnection), config.donationsContractIds);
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
      const needsDate = (await Promise.all(config.donationsContractIds.map((id) => store.getCursor(id)))).some((c) => !c?.cursor);
      if (needsDate) {
        startLedger = await rpc.ledgerAtOrAfter(config.indexerStartDate);
        logger.info(
          `resolved INDEXER_START_DATE=${config.indexerStartDate.toISOString()} to ledger ${startLedger}`,
        );
      }
    }
    const campaignReaders = new Map(
      config.donationsContractIds.map((id) => [id, new ContractCampaignReader(rpc, id, config.networkPassphrase)]),
    );
    const indexer = new DonationsIndexer(
      rpc,
      store,
      (contractId) => campaignReaders.get(contractId) ?? new ContractCampaignReader(rpc, contractId, config.networkPassphrase),
      { contractIds: config.donationsContractIds, ...(startLedger !== undefined ? { startLedger } : {}) },
      logger,
    );
    if (once) {
      logger.info(`catching up donations contract(s) ${config.donationsContractIds.join(", ")}`);
      await indexer.runOnce(signal);
      logger.info("caught up; exiting");
      return;
    }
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
    logger.info(`following donations contract(s) ${config.donationsContractIds.join(", ")}`);
    const stopConsistencyChecks = config.donationsContractIds.map((contractId) =>
      scheduleCampaignConsistency(
        {
          sql,
          source: campaignReaders.get(contractId) ?? new ContractCampaignReader(rpc, contractId, config.networkPassphrase),
          contractId,
          ...(queue ? { queue } : {}),
          logger,
        },
        signal,
      ),
    );
    try {
      await indexer.run(config.indexerPollMs, signal);
    } finally {
      for (const stop of stopConsistencyChecks) stop();
      await new Promise<void>((resolve, reject) => monitor.close((error) => (error ? reject(error) : resolve())));
    }
  } finally {
    try {
      await releaseLocks?.();
    } catch (error) {
      logger.warn(`failed to release indexer lock: ${(error as Error).message}`);
    } finally {
      lockConnection?.release();
      try {
        await queue?.close();
      } finally {
        await closeDb(handle);
      }
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  try {
    await runIndexer(controller.signal);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
