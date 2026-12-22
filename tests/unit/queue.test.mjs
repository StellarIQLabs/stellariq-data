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

  it("pops pushed items in order, then null when empty", async () => {
    const queue = createQueue(undefined);
    await queue.push("jobs", { n: 1 });
    await queue.push("jobs", { n: 2 });
    await queue.push("jobs", { n: 3 });
    assert.deepEqual(await queue.pop("jobs", 0), { n: 1 });
    assert.deepEqual(await queue.pop("jobs", 0), { n: 2 });
    assert.deepEqual(await queue.pop("jobs", 0), { n: 3 });
    assert.equal(await queue.pop("jobs", 0), null);
  });
  it("closes an unused or used memory queue repeatedly as a no-op", async () => {
    const unused = createQueue(undefined);
    await unused.close();
    await unused.close();
    const queue = createQueue(undefined);
    await queue.push("jobs", { id: 1 });
    const received = [];
    const unsubscribe = await queue.subscribe(CHANNELS.donationsLive, (event) => received.push(event));
    await queue.close();
    await queue.close();
    assert.deepEqual(await queue.pop("jobs", 0), { id: 1 });
    await queue.publish(CHANNELS.donationsLive, "after close");
    assert.deepEqual(received, ["after close"]);
    unsubscribe();
  });

  it("closes unused lazy Redis clients without opening a connection", async () => {
    const queue = createQueue("redis://127.0.0.1:1");
    await queue.close();
    await queue.close();
  });

});
