import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { findRaisedMismatches, findReceiptGaps } from "../../dist/apps/indexer/src/donations-indexer.js";

const row = (receiptId, campaignId, amount, raisedAfter, ledger = receiptId * 10) => ({
  receiptId, campaignId, amount, raisedAfter, ledger,
});

describe("receipt gap checks", () => {
  it("finds the ledgers on either side of each missing receipt range", () => {
    const gaps = findReceiptGaps([row(1, 1, "1", "1", 100), row(2, 1, "1", "2", 110), row(5, 1, "1", "3", 140), row(6, 1, "1", "4", 150), row(9, 1, "1", "5", 190)]);
    assert.deepEqual(gaps, [
      { fromReceipt: 2, fromLedger: 110, toReceipt: 5, toLedger: 140 },
      { fromReceipt: 6, fromLedger: 150, toReceipt: 9, toLedger: 190 },
    ]);
  });

  it("reports nothing for dense receipts", () => {
    assert.deepEqual(findReceiptGaps([row(3, 1, "1", "1"), row(4, 1, "1", "2")]), []);
    assert.deepEqual(findReceiptGaps([]), []);
  });

  it("flags raised totals that are not the previous total plus amount, per campaign", () => {
    const mismatches = findRaisedMismatches([
      row(1, 1, "10", "10"),
      row(2, 2, "4", "4"),
      row(3, 1, "5", "15"),
      row(4, 1, "5", "99"),
      row(5, 2, "6", "10"),
    ]);
    assert.deepEqual(mismatches, [4]);
  });

  it("skips donations whose raised_after is unknown", () => {
    assert.deepEqual(findRaisedMismatches([row(1, 1, "10", null), row(2, 1, "5", "15")]), []);
  });
});
