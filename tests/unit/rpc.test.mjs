import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RPC_TIMEOUT_MS, RpcError, StellarRpcClient } from "../../dist/apps/indexer/src/rpc.js";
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

const CONTRACT = "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX";
const RPC_URL = "https://rpc.test.invalid";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A client whose fetch records each call and answers with `reply`. */
function recordingClient(reply = () => jsonResponse({ jsonrpc: "2.0", id: 1, result: { events: [], cursor: "c", latestLedger: 9, oldestLedger: 1 } })) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return reply(url, init);
  };
  return { client: new StellarRpcClient({ rpcUrl: RPC_URL, horizonUrl: "https://horizon.test.invalid", fetchImpl }), calls };
}

describe("StellarRpcClient getEvents request body", () => {
  it("sends startLedger with the contract filter and default page size", async () => {
    const { client, calls } = recordingClient();
    await client.getEvents({ contractId: CONTRACT, startLedger: 1200 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, RPC_URL);
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers["content-type"], "application/json");
    assert.equal(calls[0].init.headers["user-agent"], "stellariq-indexer/0.1.0");
    assert.deepEqual(calls[0].body, {
      jsonrpc: "2.0",
      id: 1,
      method: "getEvents",
      params: {
        startLedger: 1200,
        filters: [{ type: "contract", contractIds: [CONTRACT] }],
        pagination: { limit: 100 },
      },
    });
  });

  it("adds endLedger and a custom page size when given", async () => {
    const { client, calls } = recordingClient();
    await client.getEvents({ contractId: CONTRACT, startLedger: 1200, endLedger: 1300, limit: 25 });
    assert.deepEqual(calls[0].body.params, {
      startLedger: 1200,
      endLedger: 1300,
      filters: [{ type: "contract", contractIds: [CONTRACT] }],
      pagination: { limit: 25 },
    });
  });

  it("sends the cursor inside pagination and no ledger bounds", async () => {
    const { client, calls } = recordingClient();
    await client.getEvents({ contractId: CONTRACT, cursor: "0000005153960755200-0000000001", limit: 50 });
    const { params } = calls[0].body;
    assert.deepEqual(params, {
      filters: [{ type: "contract", contractIds: [CONTRACT] }],
      pagination: { limit: 50, cursor: "0000005153960755200-0000000001" },
    });
    assert.equal("startLedger" in params, false);
    assert.equal("endLedger" in params, false);
  });

  it("returns the page and fills missing fields with defaults", async () => {
    const { client } = recordingClient(() => jsonResponse({ jsonrpc: "2.0", id: 1, result: {} }));
    assert.deepEqual(await client.getEvents({ contractId: CONTRACT, startLedger: 1 }), {
      events: [],
      cursor: "",
      latestLedger: 0,
      oldestLedger: 0,
    });
  });
});

describe("StellarRpcClient errors", () => {
  it("retries HTTP 429 and 5xx responses up to three times and honours Retry-After", async () => {
    for (const status of [429, 503]) {
      let attempts = 0;
      const { client } = recordingClient(() => {
        attempts += 1;
        if (attempts < 3) return new Response("try again", { status, headers: { "retry-after": "0" } });
        return jsonResponse({ result: { sequence: 42 } });
      });
      assert.equal((await client.getLatestLedger()).sequence, 42);
      assert.equal(attempts, 3);
    }
  });

  it("uses the fallback endpoint when the primary fails", async () => {
    const calls = [];
    const client = new StellarRpcClient({
      rpcUrl: RPC_URL,
      rpcFallbackUrl: "https://fallback.test.invalid",
      horizonUrl: "https://horizon.test.invalid",
      fetchImpl: async (url, init) => {
        calls.push({ url, userAgent: init.headers["user-agent"] });
        if (url === RPC_URL) return new Response("unavailable", { status: 400 });
        return jsonResponse({ result: { sequence: 42 } });
      },
    });
    assert.equal((await client.getLatestLedger()).sequence, 42);
    assert.deepEqual(calls.map(({ url }) => url), [RPC_URL, "https://fallback.test.invalid"]);
    assert.ok(calls.every(({ userAgent }) => userAgent === "stellariq-indexer/0.1.0"));
  });

  it("turns a JSON-RPC error into RpcError with its code and message", async () => {
    const { client } = recordingClient(() =>
      jsonResponse({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: "startLedger must be positive" } }),
    );
    await assert.rejects(client.getEvents({ contractId: CONTRACT, startLedger: 0 }), (err) => {
      assert.ok(err instanceof RpcError);
      assert.equal(err.method, "getEvents");
      assert.equal(err.code, -32600);
      assert.equal(err.message, "RPC getEvents error: startLedger must be positive");
      return true;
    });
  });

  it("turns a non-2xx status into RpcError without reading a result", async () => {
    const { client } = recordingClient(() => new Response("bad gateway", { status: 502 }));
    await assert.rejects(client.getLatestLedger(), (err) => {
      assert.ok(err instanceof RpcError);
      assert.equal(err.method, "getLatestLedger");
      assert.equal(err.code, undefined);
      assert.equal(err.message, "RPC getLatestLedger error: HTTP 502");
      return true;
    });
  });

  it("turns a timeout (abort) into RpcError", async () => {
    for (const name of ["TimeoutError", "AbortError"]) {
      const { client, calls } = recordingClient((_url, init) => {
        assert.ok(init.signal instanceof AbortSignal);
        throw new DOMException("The operation was aborted", name);
      });
      await assert.rejects(client.getHealth(), (err) => {
        assert.ok(err instanceof RpcError);
        assert.equal(err.method, "getHealth");
        assert.equal(err.message, `RPC getHealth error: timed out after ${RPC_TIMEOUT_MS} ms`);
        return true;
      });
      assert.equal(calls.length, 1);
    }
  });

  it("does not hide other network failures", async () => {
    const { client } = recordingClient(() => {
      throw new TypeError("fetch failed");
    });
    await assert.rejects(client.getHealth(), (err) => err instanceof TypeError && !(err instanceof RpcError));
  });

});

describe("RPC caller cancellation", () => {
  it("aborts pending fetch without contacting the fallback", async () => {
    const controller = new AbortController();
    const requests = [];
    const rpc = new StellarRpcClient({
      rpcUrl: "https://primary.test", rpcFallbackUrl: "https://fallback.test", horizonUrl: "https://horizon.test",
      fetchImpl: async (url, init) => {
        requests.push({ url, signal: init.signal });
        return new Promise(() => {});
      },
    });
    const pending = rpc.getHealth(controller.signal);
    controller.abort();
    await assert.rejects(pending, /abort/i);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].signal.aborted, true);
  });
});
