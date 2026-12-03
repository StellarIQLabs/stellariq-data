import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toRawEvent } from "../../dist/apps/indexer/src/xdr.js";
import { DonationsDecoder } from "../../dist/packages/protocols/src/donations.js";
import { CONTRACT, CHARITY, DONOR_A, TOKEN, campaignCreated, donationMade } from "../helpers/events.mjs";

describe("toRawEvent", () => {
  it("turns XDR topics and data into native values", () => {
    const raw = toRawEvent(donationMade(120, 3, DONOR_A, 9, 25_0000000n, 75_0000000n));
    assert.deepEqual(raw.topics, ["donation_made", 3, DONOR_A]);
    assert.deepEqual(raw.data, { amount: 25_0000000n, raised: 75_0000000n, receipt_id: 9n, version: 1 });
    assert.equal(raw.contractId, CONTRACT);
    assert.equal(raw.ledger, 120);
    assert.match(raw.ledgerClosedAt, /^2026-12-/);
  });

  it("feeds the decoder a campaign it can read", () => {
    const decoded = new DonationsDecoder(CONTRACT).decode(toRawEvent(campaignCreated(110, 3, 500_0000000n)));
    assert.equal(decoded.kind, "campaign_created");
    assert.equal(decoded.record.campaignId, 3);
    assert.equal(decoded.record.beneficiary, CHARITY);
    assert.equal(decoded.record.token, TOKEN);
    assert.equal(decoded.record.goal, "5000000000");
    assert.equal(decoded.record.deadline, 1_900_000_000);
  });

  it("keeps the ledger close time on decoded donations", () => {
    const ev = donationMade(130, 1, DONOR_A, 1, 1n, 1n);
    const decoded = new DonationsDecoder(CONTRACT).decode(toRawEvent(ev));
    assert.equal(decoded.kind, "donation");
    assert.equal(decoded.record.ledgerClosedAt, ev.ledgerClosedAt);
  });
});
