import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CHANNELS, createQueue } from "../../dist/packages/core/src/queue.js";

describe("CHANNELS", () => {
  it("exports donationsLive and removes old DEX channels", () => {
    assert.deepEqual(CHANNELS, { donationsLive: "stellariq:donations-live" });
    assert.equal("prices" in CHANNELS, false);
    assert.equal("swapsLive" in CHANNELS, false);
    assert.equal("signalsLive" in CHANNELS, false);
  });

  it("publishes and delivers payloads on donationsLive in memory", async () => {
    const queue = createQueue(undefined);
    const received = [];
    const unsubscribe = await queue.subscribe(CHANNELS.donationsLive, (payload) => received.push(payload));
    const event = {
      campaignId: 1,
      receiptId: 7,
      donor: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      amount: "50000000",
      txHash: "abc123",
    };
    await queue.publish(CHANNELS.donationsLive, event);
    unsubscribe();
    await queue.publish(CHANNELS.donationsLive, event);
    assert.deepEqual(received, [event]);
  });
});
