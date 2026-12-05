import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  averageGift,
  dailyRaised,
  donorRetention,
  topCampaigns,
} from "../../dist/packages/analytics/src/donations.js";

const donation = ({
  campaignId = 1,
  donor = "A",
  amount = "10",
  token = "USDC",
  time = "2026-01-02T12:00:00.000Z",
}) => ({
  campaignId,
  donor,
  amount,
  token,
  ledgerClosedAt: time == null ? null : new Date(time),
  // A later insert time must never control time-window bucketing.
  createdAt: new Date("2030-02-01T00:00:00.000Z"),
});

const january = {
  from: "2026-01-01T00:00:00.000Z",
  to: "2026-01-03T00:00:00.000Z",
};

describe("donation analytics", () => {
  it("dailyRaised buckets by ledger close day and token", () => {
    const rows = [
      donation({ time: "2026-01-01T23:59:59.999Z", amount: "5" }),
      donation({ time: "2026-01-02T00:00:00.000Z", amount: "7", donor: "B" }),
      donation({ time: "2026-01-02T23:00:00.000Z", amount: "3" }),
      donation({ time: "2026-01-02T12:00:00.000Z", amount: "100", token: "XLM" }),
      donation({ time: "2026-01-03T00:00:00.000Z", amount: "999" }),
      donation({ time: null, amount: "999" }),
      donation({ campaignId: 2, amount: "999" }),
    ];
    assert.deepEqual(dailyRaised(rows, 1, january), [
      { date: "2026-01-01", token: "USDC", amount: 5n, donations: 1 },
      { date: "2026-01-02", token: "USDC", amount: 10n, donations: 2 },
      { date: "2026-01-02", token: "XLM", amount: 100n, donations: 1 },
    ]);
  });

  it("topCampaigns sums bigint amounts, counts unique donors, and ranks them", () => {
    const rows = [
      donation({ campaignId: 1, amount: "10", donor: "A" }),
      donation({ campaignId: 1, amount: "20", donor: "A" }),
      donation({ campaignId: 1, amount: "5", donor: "B" }),
      donation({ campaignId: 2, amount: "40", donor: "C" }),
      donation({ campaignId: 1, amount: "100", token: "XLM", donor: "D" }),
      donation({ campaignId: 2, amount: "999", time: "2025-12-01T00:00:00.000Z" }),
    ];
    assert.deepEqual(topCampaigns(rows, january), [
      { campaignId: 1, token: "XLM", amount: 100n, donations: 1, donors: 1 },
      { campaignId: 2, token: "USDC", amount: 40n, donations: 1, donors: 1 },
      { campaignId: 1, token: "USDC", amount: 35n, donations: 3, donors: 2 },
    ]);
  });

  it("donorRetention distinguishes earlier donors from new donors per token", () => {
    const rows = [
      donation({ donor: "A", time: "2025-12-15T00:00:00.000Z" }),
      donation({ donor: "A", time: "2026-01-02T00:00:00.000Z" }),
      donation({ donor: "B", time: "2026-01-02T00:00:00.000Z" }),
      donation({ donor: "C", time: "2025-12-20T00:00:00.000Z" }),
      donation({ donor: "A", token: "XLM", time: "2026-01-02T00:00:00.000Z" }),
      donation({ donor: "D", time: "2026-01-03T00:00:00.000Z" }),
    ];
    assert.deepEqual(donorRetention(rows, january), [
      { token: "USDC", newDonors: 1, returningDonors: 1, totalDonors: 2, returningRate: 0.5 },
      { token: "XLM", newDonors: 1, returningDonors: 0, totalDonors: 1, returningRate: 0 },
    ]);
  });

  it("averageGift keeps token totals and floors the stroop average", () => {
    const rows = [
      donation({ amount: "10" }),
      donation({ amount: "15", donor: "B" }),
      donation({ amount: "7", token: "XLM" }),
      donation({ amount: "500", campaignId: 2 }),
    ];
    assert.deepEqual(averageGift(rows, 1), [
      { token: "USDC", amount: 25n, donations: 2, average: 12n },
      { token: "XLM", amount: 7n, donations: 1, average: 7n },
    ]);
    assert.deepEqual(averageGift(rows, 99), []);
  });
});
