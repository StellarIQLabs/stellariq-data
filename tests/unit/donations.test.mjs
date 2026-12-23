import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair, StrKey } from "@stellar/stellar-base";
import {
  DonationsDecoder,
  SUPPORTED_DONATION_EVENT_VERSIONS,
  aggregateDonations,
  decodeCampaignClosed,
  decodeCampaignCreated,
  decodeDonationMade
} from "../../dist/packages/protocols/src/donations.js";

const CONTRACT = "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX";
const CREATOR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)).publicKey();
const BENEFICIARY = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
const DONOR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3)).publicKey();
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 4));
const ev = (topics, data, contractId = CONTRACT) => ({ contractId, topics, data, ledger: 42, txHash: "tx1" });

describe("donations decoder", () => {
  const decoder = new DonationsDecoder(CONTRACT);

  it("decodes campaign_created", () => {
    const res = decoder.decode(ev(["campaign_created", 1], {
      creator: CREATOR, beneficiary: BENEFICIARY, token: TOKEN, goal: 50000000000n, deadline: 1801855462, version: 1,
    }));
    assert.equal(res.kind, "campaign_created");
    assert.equal(res.record.goal, "50000000000");
    assert.equal(res.record.campaignId, 1);
  });

  it("rejects campaign_created and donation_made with non-address values", () => {
    const base = { beneficiary: BENEFICIARY, token: TOKEN, goal: 1n, deadline: 1, version: 1 };
    for (const [field, bad] of [
      ["creator", "[object Object]"],
      ["creator", "GA"],
      ["creator", TOKEN.slice(0, 55)],
      ["beneficiary", ""],
      ["beneficiary", 42],
      ["token", CREATOR],
      ["token", "[object Object]"],
    ]) {
      const res = decoder.decode(ev(["campaign_created", 1], { ...base, creator: CREATOR, [field]: bad }));
      assert.equal(res.kind, "ignored", `${field}=${bad}`);
      assert.match(res.reason, new RegExp(`malformed campaign_created: field "${field}" is not a valid Stellar address`));
    }
    const decodedBase = { receipt_id: 7n, amount: 1n, raised: 1n, version: 1 };
    for (const donor of ["[object Object]", "GDONOR", TOKEN.slice(0, 10)]) {
      const res = decoder.decode(ev(["donation_made", 1, donor], decodedBase));
      assert.equal(res.kind, "ignored", donor);
      assert.match(res.reason, /field "donor" is not a valid Stellar address/);
    }
  });

  it("accepts G and C addresses for creator, beneficiary and donor, but only C for token", () => {
    const contractAddress = StrKey.encodeContract(Buffer.alloc(32, 9));
    const res = decoder.decode(ev(["campaign_created", 1], {
      creator: contractAddress, beneficiary: CREATOR, token: TOKEN, goal: 1n, deadline: 1, version: 1,
    }));
    assert.equal(res.kind, "campaign_created");
    assert.equal(res.record.creator, contractAddress);
    const donation = decoder.decode(ev(["donation_made", 1, contractAddress], { receipt_id: 1n, amount: 1n, raised: 1n, version: 1 }));
    assert.equal(donation.kind, "donation");
    assert.equal(donation.record.donor, contractAddress);
    const accountToken = decoder.decode(ev(["campaign_created", 1], {
      creator: CREATOR, beneficiary: BENEFICIARY, token: DONOR, goal: 1n, deadline: 1, version: 1,
    }));
    assert.equal(accountToken.kind, "ignored");
  });

  it("decodes donation_made with donor topic", () => {
    const res = decoder.decode(ev(["donation_made", 1, DONOR], {
      receipt_id: 7n, amount: 1500000000n, raised: 1500000000n, version: 1,
    }));
    assert.equal(res.kind, "donation");
    assert.equal(res.record.donor, DONOR);
    assert.equal(res.record.id, `${CONTRACT}:7`);
    assert.equal(res.record.amount, "1500000000");
  });

  it("decodes campaign_closed", () => {
    const raw = { ...ev(["campaign_closed", 3], { raised: "0", version: 1 }), ledgerClosedAt: "2026-12-19T12:00:00Z" };
    const res = decoder.decode(raw);
    assert.equal(res.kind, "campaign_closed");
    assert.equal(res.record.campaignId, 3);
    assert.equal(res.record.ledger, 42);
    assert.equal(res.record.closedAt, "2026-12-19T12:00:00Z");
  });

  it("allows campaign_closed events without a ledger close time", () => {
    const res = decoder.decode(ev(["campaign_closed", 3], { raised: "0", version: 1 }));
    assert.equal(res.kind, "campaign_closed");
    assert.equal(res.record.closedAt, null);
  });

  it("decodes the optional donor memo", () => {
    const data = { receipt_id: 7n, amount: 1n, raised: 1n, version: 1 };
    const withMemo = decoder.decode(ev(["donation_made", 1, DONOR], { ...data, memo: "for the school roof" }));
    assert.equal(withMemo.kind, "donation");
    assert.equal(withMemo.record.memo, "for the school roof");
    const without = decoder.decode(ev(["donation_made", 1, DONOR], data));
    assert.equal(without.kind, "donation");
    assert.equal("memo" in without.record, false);
    const nullMemo = decoder.decode(ev(["donation_made", 1, DONOR], { ...data, memo: null }));
    assert.equal(nullMemo.kind, "donation");
    assert.equal(nullMemo.record.memo, undefined);
    const badMemo = decoder.decode(ev(["donation_made", 1, DONOR], { ...data, memo: 5 }));
    assert.equal(badMemo.kind, "ignored");
    assert.match(badMemo.reason, /field "memo" is not a string/);
  });

  it("decodes goal_reached", () => {
    const raw = {
      ...ev(["goal_reached", 4], { raised: 1000000000n, goal: 900000000n, version: 1 }),
      ledgerClosedAt: "2026-12-19T12:00:00Z",
    };
    const res = decoder.decode(raw);
    assert.deepEqual(res, {
      kind: "goal_reached",
      record: {
        campaignId: 4,
        raised: "1000000000",
        goal: "900000000",
        ledger: 42,
        goalReachedAt: "2026-12-19T12:00:00Z",
        txHash: "tx1",
      },
    });
  });

  it("treats goal_reached with missing fields as malformed", () => {
    for (const [topics, data, reason] of [
      [["goal_reached", 4], { goal: 1n, version: 1 }, /missing field "raised"/],
      [["goal_reached", 4], { raised: 1n, version: 1 }, /missing field "goal"/],
      [["goal_reached"], { raised: 1n, goal: 1n, version: 1 }, /missing topic "campaign_id"/],
      [["goal_reached", 4], { raised: 1n, goal: 1n }, /missing field "version"/],
    ]) {
      const res = decoder.decode(ev(topics, data));
      assert.equal(res.kind, "ignored");
      assert.match(res.reason, /malformed goal_reached/);
      assert.match(res.reason, reason);
    }
  });

  it("decodes token_allowed and token_disallowed", () => {
    for (const name of ["token_allowed", "token_disallowed"]) {
      assert.deepEqual(decoder.decode(ev([name, "CTOKEN"], { version: 1 })), {
        kind: name,
        record: { token: "CTOKEN", action: name === "token_allowed" ? "allowed" : "disallowed", ledger: 42, txHash: "tx1" },
      });
      assert.equal(decoder.decode(ev([name], { token: "CDATA", version: 1 })).record.token, "CDATA");
      const missing = decoder.decode(ev([name], { version: 1 }));
      assert.equal(missing.kind, "ignored");
      assert.match(missing.reason, /missing field "token"/);
    }
  });

  it("ignores other contracts, unknown and malformed events with typed reasonCode", () => {
    const other = decoder.decode(ev(["donation_made", 1, DONOR], {}, "COTHER"));
    assert.equal(other.kind, "ignored");
    assert.equal(other.reasonCode, "not_donations_contract");

    const unknown = decoder.decode(ev(["swap"], {}));
    assert.equal(unknown.kind, "ignored");
    assert.equal(unknown.reasonCode, "unknown_event");

    const bad = decoder.decode(ev(["donation_made", 1, DONOR], { amount: "abc", receipt_id: 1, raised: 1, version: 1 }));
    assert.equal(bad.kind, "ignored");
    assert.equal(bad.reasonCode, "malformed");
    assert.match(bad.reason, /malformed/);
  });

  it("exports per-event decoder helpers", () => {
    const raw = ev(["campaign_created", 42], {
      creator: CREATOR, beneficiary: BENEFICIARY, token: TOKEN, goal: 500n, deadline: 1900, version: 1
    });
    assert.equal(decodeCampaignCreated([42], raw.data, raw).campaignId, 42);

    const donRaw = ev(["donation_made", 42, DONOR], {
      receipt_id: 9n, amount: 100n, raised: 100n, version: 1
    });
    assert.equal(decodeDonationMade(CONTRACT, [42, DONOR], donRaw.data, donRaw).id, `${CONTRACT}:9`);

    const closeRaw = ev(["campaign_closed", 42], { raised: 500n, version: 1 });
    assert.equal(decodeCampaignClosed([42], closeRaw.data, closeRaw).raised, "500");
  });

  it("treats missing topics as malformed instead of storing an empty donor", () => {
    const noDonor = decoder.decode(ev(["donation_made", 1], { receipt_id: 7n, amount: 1n, raised: 1n, version: 1 }));
    assert.equal(noDonor.kind, "ignored");
    assert.match(noDonor.reason, /missing topic "donor"/);
    const emptyDonor = decoder.decode(ev(["donation_made", 1, ""], { receipt_id: 7n, amount: 1n, raised: 1n, version: 1 }));
    assert.match(emptyDonor.reason, /missing topic "donor"/);
    for (const [name, data] of [
      ["campaign_created", { creator: CREATOR, beneficiary: BENEFICIARY, token: TOKEN, goal: 1n, deadline: 1, version: 1 }],
      ["donation_made", { receipt_id: 1n, amount: 1n, raised: 1n, version: 1 }],
      ["campaign_closed", { raised: 1n, version: 1 }],
    ]) {
      const res = decoder.decode(ev([name], data));
      assert.equal(res.kind, "ignored", name);
      assert.match(res.reason, /missing topic "campaign_id"/, name);
    }
  });

  it("checks the event schema version", () => {
    assert.deepEqual(SUPPORTED_DONATION_EVENT_VERSIONS, [1]);
    const future = decoder.decode(ev(["campaign_closed", 3], { raised: 0n, version: 2 }));
    assert.equal(future.kind, "ignored");
    assert.equal(future.reasonCode, "unsupported_version");
    assert.match(future.reason, /unsupported version 2/);
    const missing = decoder.decode(ev(["campaign_closed", 3], { raised: 0n }));
    assert.equal(missing.kind, "ignored");
    assert.match(missing.reason, /malformed campaign_closed: missing field "version"/);
    assert.equal(decoder.decode(ev(["campaign_closed", 3], { raised: 0n, version: 1 })).kind, "campaign_closed");
  });

  it("rejects campaign_created with zero or negative goal", () => {
    for (const goal of [0n, -1n, "-500"]) {
      const res = decoder.decode(
        ev(["campaign_created", 1], {
          creator: CREATOR,
          beneficiary: BENEFICIARY,
          token: TOKEN,
          goal,
          deadline: 1801855462,
          version: 1,
        }),
      );
      assert.equal(res.kind, "ignored");
      assert.match(res.reason, /malformed campaign_created: field "goal" must be positive/);
    }
  });

  it("rejects donation_made with zero or negative amount", () => {
    for (const amount of [0n, -10n, "-1"]) {
      const res = decoder.decode(
        ev(["donation_made", 1, DONOR], {
          receipt_id: 7n,
          amount,
          raised: 100n,
          version: 1,
        }),
      );
      assert.equal(res.kind, "ignored");
      assert.match(res.reason, /malformed donation_made: field "amount" must be positive/);
    }
  });

  it("rejects donation_made when raised is smaller than amount", () => {
    const res = decoder.decode(
      ev(["donation_made", 1, DONOR], {
        receipt_id: 7n,
        amount: 500n,
        raised: 499n,
        version: 1,
      }),
    );
    assert.equal(res.kind, "ignored");
    assert.match(res.reason, /malformed donation_made: field "raised" \(499\) is smaller than "amount" \(500\)/);
  });

  it("aggregates totals with unique donors per campaign", () => {
    const mk = (campaignId, donor, amount, receiptId) => ({
      id: String(receiptId), receiptId, campaignId, donor, amount, raisedAfter: "0", ledger: 1, txHash: "t",
    });
    const totals = aggregateDonations([mk(1, "A", "10", 1), mk(1, "A", "5", 2), mk(1, "B", "1", 3), mk(2, "A", "2", 4)]);
    assert.equal(totals.get(1).raised, 16n);
    assert.equal(totals.get(1).donors, 2);
    assert.equal(totals.get(1).donations, 3);
    assert.equal(totals.get(2).donors, 1);
  });
});

describe("aggregateDonations edge cases", () => {
  const mk = (campaignId, donor, amount, receiptId) => ({
    id: `${CONTRACT}:${receiptId}`, receiptId: String(receiptId), campaignId, donor, amount, raisedAfter: amount,
    ledger: 1, txHash: "t",
  });

  it("returns no totals for empty input", () => {
    assert.equal(aggregateDonations([]).size, 0);
  });

  it("sums an i128 max donation without losing precision", () => {
    const i128Max = "170141183460469231731687303715884105727";
    const totals = aggregateDonations([mk(1, "A", i128Max, 1)]);
    assert.equal(totals.get(1).raised, BigInt(i128Max));
    assert.equal(totals.get(1).donations, 1);
    assert.equal(totals.get(1).donors, 1);
    const two = aggregateDonations([mk(1, "A", i128Max, 1), mk(1, "B", "9007199254740993", 2)]);
    assert.equal(two.get(1).raised, BigInt(i128Max) + 9007199254740993n);
  });

  it("counts unique donors per campaign across many campaigns", () => {
    const records = [];
    let receipt = 1;
    for (let campaign = 1; campaign <= 500; campaign += 1) {
      for (const donor of ["A", "B", "C"]) {
        records.push(mk(campaign, donor, "10", receipt));
        records.push(mk(campaign, donor, "10", receipt + 1));
        receipt += 2;
      }
    }
    const totals = aggregateDonations(records);
    assert.equal(totals.size, 500);
    for (const t of totals.values()) {
      assert.equal(t.donors, 3);
      assert.equal(t.donations, 6);
      assert.equal(t.raised, 60n);
    }
  });

  it("throws on a negative amount instead of subtracting it", () => {
    assert.throws(() => aggregateDonations([mk(1, "A", "10", 1), mk(1, "A", "-5", 2)]), /negative donation amount for receipt 2: -5/);
  });

  it("accepts a zero amount", () => {
    assert.equal(aggregateDonations([mk(1, "A", "0", 1)]).get(1).raised, 0n);
  });
});

