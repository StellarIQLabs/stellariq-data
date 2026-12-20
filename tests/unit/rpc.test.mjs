import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RPC_TIMEOUT_MS, RpcError, StellarRpcClient } from "../../dist/apps/indexer/src/rpc.js";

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
