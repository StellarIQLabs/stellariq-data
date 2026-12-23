import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkCampaignConsistency, checkOpenCampaigns } from "../../dist/apps/indexer/src/consistency.js";
import { QUEUES } from "../../dist/packages/core/src/queue.js";

const indexed = { raised: "1500000000", donationCount: 2, donorCount: 1 };

describe("checkCampaignConsistency", () => {
  it("reports no mismatches when indexed totals match the contract", () => {
    assert.deepEqual(
      checkCampaignConsistency(indexed, { raised: "1500000000", donationCount: 2, donorCount: 1 }),
      []
    );
    assert.deepEqual(checkCampaignConsistency(indexed, { raised: "1500000000" }), []);
  });

  it("flags raised, donation_count and donor_count drift exactly", () => {
    assert.deepEqual(checkCampaignConsistency(indexed, { raised: "1500000001" }), [
      "raised: indexed 1500000000, onchain 1500000001"
    ]);
    assert.deepEqual(
      checkCampaignConsistency(indexed, { raised: "1500000000", donationCount: 3, donorCount: 2 }),
      ["donation_count: indexed 2, onchain 3", "donor_count: indexed 1, onchain 2"]
    );
  });

  it("compares raised as integers, so equal values with different text still match", () => {
    assert.deepEqual(checkCampaignConsistency({ ...indexed, raised: "0" }, { raised: "00" }), []);
  });
});

describe("checkOpenCampaigns", () => {
  const logger = {
    warnings: [],
    warn(message) {
      this.warnings.push(message);
    }
  };
  const sqlWith = (rows) => ({ query: async () => rows });
  const source = (campaigns) => ({ getCampaign: async (id) => campaigns[id] ?? null });

  it("pushes nothing for healthy open campaigns and counts drifted ones", async () => {
    const pushed = [];
    const queue = { push: async (queue, payload) => pushed.push({ queue, payload }) };
    const rows = [
      { id: 1, raised: "100", donation_count: 1, donor_count: 1 },
      { id: 2, raised: "200", donation_count: 1, donor_count: 1 }
    ];
    const chain = { 1: { raised: "100" }, 2: { raised: "250" } };
    const drifted = await checkOpenCampaigns({
      sql: sqlWith(rows),
      source: source(chain),
      contractId: "C",
      queue,
      logger
    });
    assert.equal(drifted, 1);
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].queue, QUEUES.signals);
    assert.deepEqual(pushed[0].payload, {
      kind: "campaign_drift",
      contractId: "C",
      campaignId: 2,
      mismatches: ["raised: indexed 200, onchain 250"]
    });
    assert.match(logger.warnings.at(-1), /campaign 2 drifted/);
  });

  it("reports a campaign the contract does not have", async () => {
    const pushed = [];
    const queue = { push: async (_q, payload) => pushed.push(payload) };
    const drifted = await checkOpenCampaigns({
      sql: sqlWith([{ id: 9, raised: "0", donation_count: 0, donor_count: 0 }]),
      source: source({}),
      contractId: "C",
      queue,
      logger
    });
    assert.equal(drifted, 1);
    assert.deepEqual(pushed[0].mismatches, ["campaign not found on contract"]);
  });
});
