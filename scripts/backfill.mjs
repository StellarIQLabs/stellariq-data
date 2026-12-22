import { Asset } from "@stellar/stellar-base";
import { xlmUsdPriceAt } from "../dist/packages/prices/src/index.js";
// Re-reads a ledger range from Stellar RPC and stores any donation events
// that are missing. Safe to run while the indexer is running: rows are keyed
// by receipt id and the indexer's saved cursor is not touched.
//
//   npm run build
//   node scripts/backfill.mjs <fromLedger> <toLedger>
//
// RPC only keeps recent ledgers (about seven days on testnet), so the range
// must fall inside its retention window.
import { getConfig } from "../dist/packages/core/src/config.js";
import { createLogger } from "../dist/packages/core/src/logger.js";
import { createDb, closeDb } from "../dist/database/client.js";
import { runMigrations } from "../dist/database/migrate.js";
import { fromPostgresJs } from "../dist/database/sql.js";
import { StellarRpcClient } from "../dist/apps/indexer/src/rpc.js";
import { ContractCampaignReader } from "../dist/apps/indexer/src/contract-reader.js";
import { DonationsIndexer } from "../dist/apps/indexer/src/donations-indexer.js";
import { DonationStore } from "../dist/apps/indexer/src/store.js";

const from = Number(process.argv[2]);
const to = Number(process.argv[3]);
if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) {
  console.error("usage: node scripts/backfill.mjs <fromLedger> <toLedger>");
  process.exit(1);
}

const config = getConfig();
const logger = createLogger("backfill");
const rpc = new StellarRpcClient({ rpcUrl: config.stellarRpcUrl, horizonUrl: config.horizonUrl });
const { oldestLedger, latestLedger } = await rpc.getHealth();
if (from < oldestLedger || to > latestLedger) {
  console.error(`range ${from}..${to} is outside what RPC keeps (${oldestLedger}..${latestLedger})`);
  process.exit(1);
}

const handle = createDb(config.databaseUrl);
try {
  const sql = fromPostgresJs(handle.client);
  await runMigrations(sql);
  const indexer = new DonationsIndexer(
    rpc,
    new DonationStore(sql, undefined, undefined, logger, config.priceQuoteAsset ? {
      nativeTokenId: Asset.native().contractId(config.networkPassphrase),
      priceAt: (timestamp, signal) => xlmUsdPriceAt(timestamp, {
        horizonUrl: config.horizonUrl, quoteAsset: config.priceQuoteAsset, signal,
      }),
    } : undefined),
    new ContractCampaignReader(rpc, config.donationsContractId, config.networkPassphrase),
    { contractId: config.donationsContractId },
    logger,
  );
  const result = await indexer.backfill(from, to);
  logger.info(
    `ledgers ${from}..${to}: ${result.events} events, ${result.donationsInserted} donations added, ` +
      `${result.campaignsCreated} campaigns added, ${result.campaignsSeeded} filled from contract state`,
  );
} finally {
  await closeDb(handle);
}
