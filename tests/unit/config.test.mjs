import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../dist/packages/core/src/config.js";

const VARS = [
  "DATABASE_URL",
  "REDIS_URL",
  "STELLAR_RPC_URL",
  "STELLAR_RPC_FALLBACK_URL",
  "HORIZON_URL",
  "PRICE_QUOTE_ASSET",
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
      stellarRpcFallbackUrl: undefined,
      horizonUrl: "https://horizon-testnet.stellar.org",
      priceQuoteAsset: undefined,
      networkPassphrase: "Test SDF Network ; September 2015",
      donationsContractId: "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX",
      donationsContractIds: ["CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX"],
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

  it("reads the optional Stellar RPC fallback URL", () => {
    process.env.STELLAR_RPC_FALLBACK_URL = "https://rpc-fallback.test";
    assert.equal(getConfig().stellarRpcFallbackUrl, "https://rpc-fallback.test");
  });
  for (const name of ["INDEXER_POLL_MS", "INDEXER_PORT", "INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS", "INDEXER_START_LEDGER"]) {
    it("rejects invalid positive integer values for " + name, () => {
      for (const value of ["abc", "NaN", "Infinity", "0", "-1", "1.5", " ", "9007199254740992"]) {
        process.env[name] = value;
        assert.throws(() => getConfig(), new RegExp(name), value);
      }
    });
  }

  it("enforces safe timer and port bounds", () => {
    for (const value of ["1", "999", "2147483648", ""]) {
      process.env.INDEXER_POLL_MS = value;
      assert.throws(() => getConfig(), /INDEXER_POLL_MS/);
    }
    process.env.INDEXER_POLL_MS = "1000";
    assert.equal(getConfig().indexerPollMs, 1000);
    process.env.INDEXER_PORT = "65535";
    assert.equal(getConfig().indexerPort, 65535);
    process.env.INDEXER_PORT = "65536";
    assert.throws(() => getConfig(), /INDEXER_PORT/);
  });

  it("retains defaults for explicitly empty optional settings", () => {
    process.env.INDEXER_START_LEDGER = "";
    process.env.INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS = "";
    assert.equal(getConfig().indexerStartLedger, undefined);
    assert.equal(getConfig().indexerHealthMaxSyncAgeSeconds, 120);
  });

  it("validates the optional price quote asset", () => {
    process.env.PRICE_QUOTE_ASSET = "USDC:not-an-issuer";
    assert.throws(() => getConfig(), /PRICE_QUOTE_ASSET/);
    process.env.PRICE_QUOTE_ASSET = "";
    assert.equal(getConfig().priceQuoteAsset, undefined);
  });

});
