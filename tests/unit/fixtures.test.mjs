import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toRawEvent } from "../../dist/apps/indexer/src/xdr.js";
import { DonationsDecoder } from "../../dist/packages/protocols/src/donations.js";

const CONTRACT = "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX";
const FIXTURES_DIR = join(process.cwd(), "tests", "fixtures");

function loadFixture(name) {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, name), "utf8"));
}

describe("testnet getEvents fixtures (#71)", () => {
  const decoder = new DonationsDecoder(CONTRACT);

  it("decodes campaign_created end to end with toRawEvent and DonationsDecoder", () => {
    const page = loadFixture("campaign_created.json");
    const decoded = decoder.decode(toRawEvent(page.events[0]));
    assert.equal(decoded.kind, "campaign_created");
    assert.equal(decoded.record.campaignId, 1);
    assert.equal(decoded.record.goal, "10000000000");
    assert.equal(decoded.record.deadline, 1_900_000_000);
    assert.equal(decoded.record.ledger, 6350100);
  });

  it("decodes donation_made end to end with toRawEvent and DonationsDecoder", () => {
    const page = loadFixture("donation_made.json");
    const decoded = decoder.decode(toRawEvent(page.events[0]));
    assert.equal(decoded.kind, "donation");
    assert.equal(decoded.record.campaignId, 1);
    assert.equal(decoded.record.receiptId, "1");
    assert.equal(decoded.record.amount, "2500000000");
    assert.equal(decoded.record.raisedAfter, "2500000000");
    assert.equal(decoded.record.ledgerClosedAt, "2026-12-19T12:08:20Z");
  });

  it("decodes campaign_closed end to end with toRawEvent and DonationsDecoder", () => {
    const page = loadFixture("campaign_closed.json");
    const decoded = decoder.decode(toRawEvent(page.events[0]));
    assert.equal(decoded.kind, "campaign_closed");
    assert.equal(decoded.record.campaignId, 1);
    assert.equal(decoded.record.raised, "10000000000");
    assert.equal(decoded.record.ledger, 6350300);
  });
});
