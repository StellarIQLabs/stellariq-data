import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { maskConfig, maskUrl } from "../../scripts/print-config.mjs";

describe("print-config masking", () => {
  it("masks the password in connection URLs", () => {
    const masked = maskUrl("postgres://stellariq:stellariq@localhost:5432/stellariq");
    assert.equal(masked, "postgres://stellariq:***@localhost:5432/stellariq");
    assert.equal(masked.includes(":stellariq@"), false);
  });

  it("masks a password when the URL has no username", () => {
    assert.equal(maskUrl("redis://:secret@localhost:6379/0"), "redis://:***@localhost:6379/0");
  });

  it("leaves URLs without a password unchanged", () => {
    assert.equal(maskUrl("redis://localhost:6379"), "redis://localhost:6379");
    assert.equal(maskUrl("https://horizon-testnet.stellar.org"), "https://horizon-testnet.stellar.org");
  });

  it("leaves non-URL settings unchanged", () => {
    assert.equal(maskUrl("Test SDF Network ; September 2015"), "Test SDF Network ; September 2015");
    assert.equal(maskUrl("CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX"),
      "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX");
    assert.equal(maskUrl(""), "");
  });

  it("masks every URL password in a config object but keeps other values", () => {
    const masked = maskConfig({
      databaseUrl: "postgres://user:pass@db.example.com:5432/app",
      redisUrl: "redis://:redispass@cache.example.com:6379",
      logLevel: "debug",
      indexerStartLedger: undefined,
    });
    assert.equal(masked.databaseUrl, "postgres://user:***@db.example.com:5432/app");
    assert.equal(masked.redisUrl, "redis://:***@cache.example.com:6379");
    assert.equal(masked.logLevel, "debug");
    assert.equal(masked.indexerStartLedger, undefined);
  });
});
