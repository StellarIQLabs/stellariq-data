import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nativeToScVal } from "@stellar/stellar-base";
import { ContractCampaignReader } from "../../dist/apps/indexer/src/contract-reader.js";
import { CONTRACT, CHARITY, CREATOR, TOKEN } from "../helpers/events.mjs";

const PASSPHRASE = "Test SDF Network ; September 2015";

function campaignRetval() {
  return nativeToScVal(
    {
      id: 4,
      creator: CREATOR,
      beneficiary: CHARITY,
      token: TOKEN,
      goal: 500_0000000n,
      raised: 120_0000000n,
      deadline: 1_900_000_000n,
      open: true,
      title: "School roof",
      description: "Replace the leaking roof",
    },
    {
      type: {
        id: ["symbol", "u32"],
        creator: ["symbol", "address"],
        beneficiary: ["symbol", "address"],
        token: ["symbol", "address"],
        goal: ["symbol", "i128"],
        raised: ["symbol", "i128"],
        deadline: ["symbol", "u64"],
        open: ["symbol", "bool"],
      },
    },
  ).toXDR("base64");
}

const readerFor = (result) =>
  new ContractCampaignReader({ simulate: async () => result }, CONTRACT, PASSPHRASE);

describe("ContractCampaignReader", () => {
  it("maps a simulated get_campaign result to a ChainCampaign", async () => {
    const campaign = await readerFor({ retval: campaignRetval() }).getCampaign(4);
    assert.deepEqual(campaign, {
      id: 4,
      creator: CREATOR,
      beneficiary: CHARITY,
      token: TOKEN,
      goal: "5000000000",
      raised: "1200000000",
      deadline: 1_900_000_000,
      open: true,
      title: "School roof",
      description: "Replace the leaking roof",
    });
  });

  it("returns null text fields for campaigns without a title or description", async () => {
    const campaign = await readerFor({ retval: nativeToScVal({
      id: 4, creator: CREATOR, beneficiary: CHARITY, token: TOKEN, goal: 1n, raised: 0n, deadline: 1n, open: true,
    }, { type: { id: ["symbol", "u32"], creator: ["symbol", "address"], beneficiary: ["symbol", "address"], token: ["symbol", "address"], goal: ["symbol", "i128"], raised: ["symbol", "i128"], deadline: ["symbol", "u64"], open: ["symbol", "bool"] } }).toXDR("base64") }).getCampaign(4);
    assert.equal(campaign.title, null);
    assert.equal(campaign.description, null);
  });

  it("returns null for Error(Contract, #8) campaign not found", async () => {
    const campaign = await readerFor({ error: "HostError: Error(Contract, #8)" }).getCampaign(99);
    assert.equal(campaign, null);
  });

  it("throws on any other simulation error", async () => {
    await assert.rejects(
      readerFor({ error: "HostError: Error(Contract, #3)" }).getCampaign(4),
      /get_campaign\(4\) simulation failed/,
    );
  });

  it("caches a campaign simulation for repeated reads", async () => {
    let calls = 0;
    const reader = new ContractCampaignReader(
      { simulate: async () => { calls += 1; return { retval: campaignRetval() }; } },
      CONTRACT,
      PASSPHRASE,
    );
    await reader.getCampaign(4);
    await reader.getCampaign(4);
    assert.equal(calls, 1);
  });

  it("rejects campaign ids outside the contract u32 range", async () => {
    const reader = readerFor({ retval: campaignRetval() });
    await assert.rejects(reader.getCampaign(0), /between 1 and 4294967295/);
    await assert.rejects(reader.getCampaign(4_294_967_296), /between 1 and 4294967295/);
  });

  it("accepts the maximum campaign id in the contract u32 range", async () => {
    let calls = 0;
    const reader = new ContractCampaignReader(
      { simulate: async () => { calls += 1; return { error: "HostError: Error(Contract, #8)" }; } },
      CONTRACT,
      PASSPHRASE,
    );
    assert.equal(await reader.getCampaign(4_294_967_295), null);
    assert.equal(calls, 1);
  });
});
