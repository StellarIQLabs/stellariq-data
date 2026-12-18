// Loads deterministic local campaigns and donations for development.
// Run with: npm run seed
import { Keypair } from "@stellar/stellar-base";
import { getConfig } from "../dist/packages/core/src/config.js";
import { createDb, closeDb } from "../dist/database/client.js";
import { runMigrations } from "../dist/database/migrate.js";
import { fromPostgresJs } from "../dist/database/sql.js";
import { DonationStore } from "../dist/apps/indexer/src/store.js";

const config = getConfig();
const handle = createDb(config.databaseUrl);

function address(seed) {
  return Keypair.fromRawEd25519Seed(Uint8Array.from({ length: 32 }, () => seed)).publicKey();
}

const creator = address(1);
const beneficiary = address(2);
const donorA = address(3);
const donorB = address(4);
const token = "native";

const results = [
  {
    kind: "campaign_created",
    record: {
      campaignId: 9001,
      creator,
      beneficiary,
      token,
      goal: "1000000000",
      deadline: 1900000000,
      ledger: 100,
      txHash: "seed-campaign-9001",
    },
  },
  {
    kind: "campaign_created",
    record: {
      campaignId: 9002,
      creator,
      beneficiary: address(5),
      token,
      goal: "2500000000",
      deadline: 1900001000,
      ledger: 101,
      txHash: "seed-campaign-9002",
    },
  },
  {
    kind: "donation",
    record: {
      id: `${config.donationsContractId}:9001:1`,
      receiptId: 1,
      campaignId: 9001,
      donor: donorA,
      amount: "250000000",
      raisedAfter: "250000000",
      ledger: 110,
      ledgerClosedAt: new Date("2026-01-01T00:00:00.000Z").toISOString(),
      txHash: "seed-donation-1",
    },
  },
  {
    kind: "donation",
    record: {
      id: `${config.donationsContractId}:9001:2`,
      receiptId: 2,
      campaignId: 9001,
      donor: donorB,
      amount: "125000000",
      raisedAfter: "375000000",
      ledger: 111,
      ledgerClosedAt: new Date("2026-01-01T00:00:05.000Z").toISOString(),
      txHash: "seed-donation-2",
    },
  },
  {
    kind: "donation",
    record: {
      id: `${config.donationsContractId}:9002:3`,
      receiptId: 3,
      campaignId: 9002,
      donor: donorA,
      amount: "500000000",
      raisedAfter: "500000000",
      ledger: 112,
      ledgerClosedAt: new Date("2026-01-01T00:00:10.000Z").toISOString(),
      txHash: "seed-donation-3",
    },
  },
  {
    kind: "campaign_closed",
    record: {
      campaignId: 9002,
      raised: "500000000",
      ledger: 113,
      txHash: "seed-campaign-9002-closed",
    },
  },
];

try {
  const sql = fromPostgresJs(handle.client);
  await runMigrations(sql);
  const stats = await new DonationStore(sql).applyBatch(config.donationsContractId, results, []);
  console.log(
    `seeded ${stats.campaignsCreated} campaigns and ${stats.donationsInserted} donations; ` +
      `closed ${stats.campaignsClosed} campaign(s)`,
  );
} finally {
  await closeDb(handle);
}
