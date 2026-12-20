import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nativeToScVal, xdr } from "@stellar/stellar-base";
import { XdrDecodeError, toRawEvent } from "../../dist/apps/indexer/src/xdr.js";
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

describe("toRawEvent ScVal coverage", () => {
  const withValue = (scv) => ({ ...donationMade(140, 1, DONOR_A, 1, 1n, 1n), value: scv.toXDR("base64") });

  it("decodes a string", () => {
    assert.equal(toRawEvent(withValue(xdr.ScVal.scvString("hello donor"))).data, "hello donor");
  });

  it("decodes true and false", () => {
    assert.equal(toRawEvent(withValue(xdr.ScVal.scvBool(true))).data, true);
    assert.equal(toRawEvent(withValue(xdr.ScVal.scvBool(false))).data, false);
  });

  it("decodes bytes to a Buffer", () => {
    const data = toRawEvent(withValue(xdr.ScVal.scvBytes(Buffer.from([0xde, 0xad, 0xbe, 0xef])))).data;
    assert.ok(Buffer.isBuffer(data));
    assert.deepEqual([...data], [0xde, 0xad, 0xbe, 0xef]);
  });

  it("decodes a vec of mixed values to an array", () => {
    const vec = xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol("tag"),
      nativeToScVal(7, { type: "u32" }),
      xdr.ScVal.scvBool(true),
      xdr.ScVal.scvString("note"),
    ]);
    assert.deepEqual(toRawEvent(withValue(vec)).data, ["tag", 7, true, "note"]);
  });
});

describe("toRawEvent malformed XDR", () => {
  const base = () => donationMade(150, 1, DONOR_A, 1, 1n, 1n);

  it("names the event id when the value is not valid base64", () => {
    const ev = { ...base(), value: "not*base64!" };
    assert.throws(
      () => toRawEvent(ev),
      (err) => err instanceof XdrDecodeError && err.eventId === ev.id && err.message.includes(ev.id) && /invalid base64/.test(err.message),
    );
  });

  it("names the event id and topic index for a bad topic", () => {
    const ev = base();
    ev.topic = [ev.topic[0], "@@@@"];
    assert.throws(() => toRawEvent(ev), (err) => err instanceof XdrDecodeError && err.field === "topic[1]" && err.message.includes(ev.id));
  });

  it("names the event id when the XDR is truncated", () => {
    const ev = base();
    const bytes = Buffer.from(ev.value, "base64");
    const truncated = { ...ev, value: bytes.subarray(0, bytes.length - 6).toString("base64") };
    assert.throws(
      () => toRawEvent(truncated),
      (err) => err instanceof XdrDecodeError && err.eventId === ev.id && err.field === "value" && err.message.startsWith(`event ${ev.id}: cannot decode value:`),
    );
  });
});
