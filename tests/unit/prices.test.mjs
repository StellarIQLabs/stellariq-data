import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { xlmUsdPriceAt } from "../../dist/packages/prices/src/index.js";

const issuer = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const target = new Date("2026-12-01T12:00:20.000Z");
const options = { horizonUrl: "https://horizon.example/", quoteAsset: "USDC:" + issuer };
describe("historical XLM USD prices", () => {
  it("asks for native XLM against the configured quote and chooses the nearest bucket", async () => {
    const requests = [];
    const result = await xlmUsdPriceAt(target, {
      ...options,
      fetchImpl: async (url) => {
        requests.push(new URL(url));
        return { ok: true, json: async () => ({ _embedded: { records: [
          { timestamp: String(target.getTime() - 80_000), avg: "0.1000000" },
          { timestamp: String(target.getTime() - 20_000), avg: "0.2500000" },
          { timestamp: String(target.getTime() + 40_000), avg: "0.9000000" },
        ] } }) };
      },
    });
    assert.equal(result.usdPerXlm, "0.2500000");
    assert.match(result.source, /trade_aggregations/);
    const query = requests[0].searchParams;
    assert.equal(query.get("base_asset_type"), "native");
    assert.equal(query.get("counter_asset_type"), "credit_alphanum4");
    assert.equal(query.get("counter_asset_code"), "USDC");
    assert.equal(query.get("counter_asset_issuer"), issuer);
    assert.equal(query.get("resolution"), "60000");
    assert.equal(query.get("limit"), "200");
    assert.ok(Number(query.get("start_time")) < target.getTime());
    assert.ok(Number(query.get("end_time")) > target.getTime());
  });

  it("keeps missing, malformed, zero or distant prices null", async () => {
    for (const records of [[], [{ timestamp: String(target.getTime()), avg: "0" }],
      [{ timestamp: String(target.getTime()), avg: "NaN" }],
      [{ timestamp: String(target.getTime() - 3_600_001), avg: "1" }]]) {
      assert.equal(await xlmUsdPriceAt(target, { ...options,
        fetchImpl: async () => ({ ok: true, json: async () => ({ _embedded: { records } }) }),
      }), null);
    }
    assert.equal(await xlmUsdPriceAt(target, { ...options, fetchImpl: async () => ({ ok: false }) }), null);
    assert.equal(await xlmUsdPriceAt(target, { ...options, fetchImpl: async () => { throw new Error("offline"); } }), null);
  });

  it("does not fetch when pricing is disabled", async () => {
    assert.equal(await xlmUsdPriceAt(target, { horizonUrl: options.horizonUrl,
      fetchImpl: async () => { assert.fail("unexpected request"); },
    }), null);
  });

  it("propagates cancellation even if the fetch mock never settles", async () => {
    const controller = new AbortController();
    const pending = xlmUsdPriceAt(target, { ...options, signal: controller.signal,
      fetchImpl: () => new Promise(() => {}),
    });
    controller.abort();
    await assert.rejects(pending, /abort/i);
  });
});
