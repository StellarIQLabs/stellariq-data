import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../dist/packages/core/src/config.js";

const VARS = [
  "DATABASE_URL",
  "REDIS_URL",
  "STELLAR_RPC_URL",
  "HORIZON_URL",
  "NETWORK_PASSPHRASE",
  "DONATIONS_CONTRACT_ID",
  "INDEXER_START_LEDGER",
  "INDEXER_START_DATE",
  "INDEXER_POLL_MS",
  "INDEXER_PORT",
  "INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS",
  "LOG_LEVEL",
];

describe("getConfig", () => {
  let saved;
  beforeEach(() => {
    saved = Object.fromEntries(VARS.map((name) => [name, process.env[name]]));
    for (const name of VARS) delete process.env[name];
  });
  afterEach(() => {
    for (const name of VARS) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  it("returns the documented defaults when nothing is set", () => {
    assert.deepEqual(getConfig(), {
      databaseUrl: "postgres://stellariq:stellariq@localhost:5432/stellariq",
      redisUrl: "redis://localhost:6379",
      stellarRpcUrl: "https://soroban-testnet.stellar.org",
      horizonUrl: "https://horizon-testnet.stellar.org",
      networkPassphrase: "Test SDF Network ; September 2015",
      donationsContractId: "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX",
      indexerStartLedger: undefined,
      indexerStartDate: undefined,
      indexerPollMs: 5000,
      indexerPort: 4101,
      indexerHealthMaxSyncAgeSeconds: 120,
      logLevel: "info",
    });
  });

  it("names the variable when a required setting is empty", () => {
    const required = [
      "DATABASE_URL",
      "REDIS_URL",
      "STELLAR_RPC_URL",
      "HORIZON_URL",
      "NETWORK_PASSPHRASE",
      "DONATIONS_CONTRACT_ID",
      "INDEXER_POLL_MS",
      "INDEXER_PORT",
      "LOG_LEVEL",
    ];
    for (const name of required) {
      process.env[name] = "";
      assert.throws(() => getConfig(), new RegExp(name), `${name} should be named in the error`);
      delete process.env[name];
    }
  });

  it("names INDEXER_START_LEDGER when it is not a positive integer", () => {
    for (const bad of ["abc", "0", "-5", "1.5"]) {
      process.env.INDEXER_START_LEDGER = bad;
      assert.throws(() => getConfig(), /INDEXER_START_LEDGER/, `value ${bad}`);
    }
    process.env.INDEXER_START_LEDGER = "250";
    assert.equal(getConfig().indexerStartLedger, 250);
  });

  it("validates INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS as a positive integer", () => {
    for (const bad of ["abc", "0", "-5", "1.5"]) {
      process.env.INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS = bad;
      assert.throws(() => getConfig(), /INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS/, `value ${bad}`);
    }
    process.env.INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS = "300";
    assert.equal(getConfig().indexerHealthMaxSyncAgeSeconds, 300);
  });
});
