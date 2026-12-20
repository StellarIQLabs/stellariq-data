import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { StellarRpcClient } from "../../dist/apps/indexer/src/rpc.js";
import { getConfig } from "../../dist/packages/core/src/config.js";

function mockRpcFetch(handler) {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    const payload = handler(body.method, body.params);
    return {
      ok: true,
      status: 200,
      async json() {
        return payload;
      },
    };
  };
}

describe("StellarRpcClient.ledgerAtOrAfter", () => {
  const BASE_SECS = 1_700_000_000;
  // Ledger sequence 100..200, each closing 5 seconds apart.
  const closeSecsFor = (seq) => BASE_SECS + (seq - 100) * 5;

  const makeClient = (onMethod) =>
    new StellarRpcClient({
      rpcUrl: "https://rpc.test",
      horizonUrl: "https://horizon.test",
      fetchImpl: mockRpcFetch((method, params) => {
        if (onMethod) onMethod(method, params);
        if (method === "getHealth") {
          return { result: { status: "healthy", oldestLedger: 100, latestLedger: 200 } };
        }
        if (method === "getLedgers") {
          const seq = params.startLedger;
          return {
            result: {
              ledgers: [{ sequence: seq, hash: `h${seq}`, ledgerCloseTime: String(closeSecsFor(seq)) }],
              oldestLedger: 100,
              latestLedger: 200,
              cursor: "",
            },
          };
        }
        throw new Error(`unexpected method ${method}`);
      }),
    });

  it("binary-searches getLedgers for exact and between-ledger dates", async () => {
    let calls = 0;
    const rpc = makeClient((method) => {
      if (method === "getLedgers") calls += 1;
    });

    // Exact match on ledger 142
    const exact = await rpc.ledgerAtOrAfter(new Date(closeSecsFor(142) * 1000));
    assert.equal(exact, 142);
    assert.ok(calls <= 10, `expected binary search (<= 10 calls), got ${calls}`);

    // 1 second after ledger 142 -> first ledger at or after is 143
    const between = await rpc.ledgerAtOrAfter(new Date((closeSecsFor(142) + 1) * 1000).toISOString());
    assert.equal(between, 143);
  });

  it("clamps dates outside the retention window to oldestLedger or latestLedger", async () => {
    const rpc = makeClient();
    assert.equal(await rpc.ledgerAtOrAfter(new Date((closeSecsFor(100) - 60) * 1000)), 100);
    assert.equal(await rpc.ledgerAtOrAfter(new Date((closeSecsFor(200) + 60) * 1000)), 200);
  });

  it("falls back to getLatestLedger and 5s close time when getLedgers is unsupported", async () => {
    const rpc = new StellarRpcClient({
      rpcUrl: "https://rpc.test",
      horizonUrl: "https://horizon.test",
      fetchImpl: mockRpcFetch((method) => {
        if (method === "getHealth") {
          return { result: { status: "healthy", oldestLedger: 100, latestLedger: 200 } };
        }
        if (method === "getLedgers") {
          return { error: { code: -32601, message: "Method not found" } };
        }
        if (method === "getLatestLedger") {
          return {
            result: {
              sequence: 200,
              hash: "h200",
              closedAt: new Date(closeSecsFor(200) * 1000).toISOString(),
            },
          };
        }
        throw new Error(`unexpected method ${method}`);
      }),
    });

    const seq = await rpc.ledgerAtOrAfter(new Date(closeSecsFor(160) * 1000));
    assert.equal(seq, 160);
  });

  it("rejects invalid dates", async () => {
    const rpc = makeClient();
    await assert.rejects(() => rpc.ledgerAtOrAfter("not-a-date"), /Invalid date/);
  });
});

describe("INDEXER_START_DATE config", () => {
  const withEnv = (vars, fn) => {
    const saved = {};
    for (const key of Object.keys(vars)) {
      saved[key] = process.env[key];
      if (vars[key] === undefined) delete process.env[key];
      else process.env[key] = vars[key];
    }
    try {
      return fn();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };

  it("parses INDEXER_START_DATE as a Date", () => {
    const cfg = withEnv(
      { INDEXER_START_LEDGER: undefined, INDEXER_START_DATE: "2026-01-15T00:00:00Z" },
      () => getConfig(),
    );
    assert.equal(cfg.indexerStartLedger, undefined);
    assert.equal(cfg.indexerStartDate?.toISOString(), "2026-01-15T00:00:00.000Z");
  });

  it("rejects invalid INDEXER_START_DATE and setting both start ledger and date", () => {
    assert.throws(
      () => withEnv({ INDEXER_START_LEDGER: undefined, INDEXER_START_DATE: "nope" }, () => getConfig()),
      /INDEXER_START_DATE must be a valid ISO date/,
    );
    assert.throws(
      () =>
        withEnv(
          { INDEXER_START_LEDGER: "100", INDEXER_START_DATE: "2026-01-15T00:00:00Z" },
          () => getConfig(),
        ),
      /Cannot set both INDEXER_START_LEDGER and INDEXER_START_DATE/,
    );
  });
});
