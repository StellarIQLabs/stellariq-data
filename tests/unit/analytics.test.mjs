import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  averageGift,
  dailyRaised,
  donorRetention,
  topCampaigns
} from "../../dist/packages/analytics/src/donations.js";

const row = (campaignId, donor, amount, closedAt, token = "CTOKEN") => ({
  campaignId,
  donor,
  token,
  amount,
  ledgerClosedAt: closedAt === null ? null : new Date(closedAt)
});
const range = (from, to) => ({ from: new Date(from), to: new Date(to) });

const rows = [
  row(1, "A", 100n, "2026-12-01T10:00:00Z"),
  row(1, "A", 50n, "2026-12-01T23:59:59Z"),
  row(1, "B", 25n, "2026-12-02T00:00:00Z"),
  row(2, "A", 500n, "2026-12-02T12:00:00Z"),
  row(2, "C", 7n, "2026-11-20T00:00:00Z", "COTHER"),
  row(1, "D", 999n, null)
];

describe("dailyRaised", () => {
  it("sums per UTC day and token for one campaign, oldest day first", () => {
    assert.deepEqual(dailyRaised(rows, 1, range("2026-12-01T00:00:00Z", "2026-12-03T00:00:00Z")), [
      { day: "2026-12-01", token: "CTOKEN", raised: 150n },
      { day: "2026-12-02", token: "CTOKEN", raised: 25n }
    ]);
  });

  it("uses a half-open range and skips rows without a ledger close time", () => {
    assert.deepEqual(dailyRaised(rows, 1, range("2026-12-02T00:00:00Z", "2026-12-02T00:00:00Z")), []);
    assert.deepEqual(dailyRaised([row(1, "A", 5n, null)], 1, range("2000-01-01", "2100-01-01")), []);
  });
});

describe("topCampaigns", () => {
  it("ranks campaigns by raised amount within the window, grouped by token", () => {
    const top = topCampaigns(rows, range("2026-12-01", "2026-12-03"));
    assert.deepEqual(top, [
      { campaignId: 2, token: "CTOKEN", raised: 500n, donations: 1 },
      { campaignId: 1, token: "CTOKEN", raised: 175n, donations: 3 }
    ]);
  });

  it("applies the limit and breaks ties on campaign id", () => {
    const tied = [row(9, "A", 10n, "2026-12-01"), row(3, "A", 10n, "2026-12-01")];
    assert.deepEqual(
      topCampaigns(tied, range("2026-12-01", "2026-12-02"), 1).map((c) => c.campaignId),
      [3]
    );
    assert.deepEqual(
      topCampaigns(tied, range("2026-12-01", "2026-12-02")).map((c) => c.campaignId),
      [3, 9]
    );
  });
});

describe("donorRetention", () => {
  it("splits active donors into new and returning", () => {
    const history = [
      row(1, "OLD", 1n, "2026-11-01T00:00:00Z"),
      row(1, "OLD", 1n, "2026-12-02T00:00:00Z"),
      row(1, "NEW", 1n, "2026-12-02T01:00:00Z"),
      row(1, "IDLE", 1n, "2026-11-05T00:00:00Z"),
      row(1, "LATER", 1n, "2026-12-09T00:00:00Z")
    ];
    assert.deepEqual(donorRetention(history, range("2026-12-01", "2026-12-08")), {
      newDonors: 1,
      returningDonors: 1
    });
  });

  it("counts a donor once even with several donations in the window", () => {
    assert.deepEqual(donorRetention(rows, range("2026-12-01", "2026-12-03")), {
      newDonors: 2,
      returningDonors: 0
    });
  });
});

describe("averageGift", () => {
  it("returns the floored average per token for one campaign", () => {
    assert.deepEqual(averageGift(rows, 1), [{ token: "CTOKEN", donations: 4, average: 293n }]);
    assert.deepEqual(averageGift(rows, 2), [
      { token: "COTHER", donations: 1, average: 7n },
      { token: "CTOKEN", donations: 1, average: 500n }
    ]);
    assert.deepEqual(averageGift(rows, 404), []);
  });

  it("keeps tokens separate", () => {
    const mixed = [
      row(1, "A", 10n, null, "TOKEN_B"),
      row(1, "A", 20n, null, "TOKEN_A"),
      row(1, "B", 40n, null, "TOKEN_A")
    ];
    assert.deepEqual(averageGift(mixed, 1), [
      { token: "TOKEN_A", donations: 2, average: 30n },
      { token: "TOKEN_B", donations: 1, average: 10n }
    ]);
  });
});
