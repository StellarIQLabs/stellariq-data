// Minimal Stellar RPC client (JSON-RPC over fetch) used by the indexer.

export interface RpcClientOptions {
  rpcUrl: string;
  horizonUrl: string;
  /** Injected in tests. Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export interface LedgerInfo {
  sequence: number;
  hash: string;
  closedAt: string;
}

export interface RpcHealth {
  status: string;
  latestLedger: number;
  oldestLedger: number;
}

/** One event as returned by `getEvents`. Topics and value are base64 XDR. */
export interface RpcEvent {
  id: string;
  type: string;
  ledger: number;
  ledgerClosedAt: string;
  contractId: string;
  txHash: string;
  topic: string[];
  value: string;
}

export interface EventsPage {
  events: RpcEvent[];
  /** Pass back as `cursor` to continue after the last scanned position. */
  cursor: string;
  latestLedger: number;
  oldestLedger: number;
}

export type EventsQuery =
  | { contractId: string; startLedger: number; endLedger?: number; limit?: number }
  | { contractId: string; cursor: string; limit?: number };

/** How long one RPC call may take before it is aborted. */
export const RPC_TIMEOUT_MS = 30_000;

export class RpcError extends Error {
  constructor(
    readonly method: string,
    message: string,
    readonly code?: number,
  ) {
    super(`RPC ${method} error: ${message}`);
    this.name = "RpcError";
  }
}

export class StellarRpcClient {
  private rpcUrl: string;
  readonly horizonUrl: string;
  private fetchImpl: typeof fetch;

  constructor(options: RpcClientOptions) {
    this.rpcUrl = options.rpcUrl;
    this.horizonUrl = options.horizonUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async rpcCall<T>(method: string, params: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new RpcError(method, `timed out after ${RPC_TIMEOUT_MS} ms`);
      }
      throw error;
    }
    if (!response.ok) throw new RpcError(method, `HTTP ${response.status}`);
    const body = (await response.json()) as { result?: T; error?: { code?: number; message: string } };
    if (body.error) throw new RpcError(method, body.error.message, body.error.code);
    return body.result as T;
  }

  async getHealth(): Promise<RpcHealth> {
    return this.rpcCall<RpcHealth>("getHealth", {});
  }

  async getLatestLedger(): Promise<LedgerInfo> {
    const result = await this.rpcCall<{ sequence: number; hash?: string; closedAt?: string }>(
      "getLatestLedger",
      {},
    );
    return {
      sequence: result.sequence,
      hash: result.hash ?? "",
      closedAt: result.closedAt ?? new Date().toISOString(),
    };
  }

  /**
   * Contract events for one contract only. Start from a ledger the first
   * time, then pass the returned cursor to continue without gaps.
   */
  async getEvents(query: EventsQuery): Promise<EventsPage> {
    const pagination: Record<string, unknown> = { limit: query.limit ?? 100 };
    const params: Record<string, unknown> = {
      filters: [{ type: "contract", contractIds: [query.contractId] }],
      pagination,
    };
    if ("cursor" in query) {
      pagination.cursor = query.cursor;
    } else {
      params.startLedger = query.startLedger;
      if (query.endLedger !== undefined) params.endLedger = query.endLedger;
    }
    const result = await this.rpcCall<Partial<EventsPage>>("getEvents", params);
    return {
      events: result.events ?? [],
      cursor: result.cursor ?? "",
      latestLedger: result.latestLedger ?? 0,
      oldestLedger: result.oldestLedger ?? 0,
    };
  }

  /** Simulates a base64 transaction envelope; returns the base64 return value or the error. */
  async simulate(txXdr: string): Promise<{ retval?: string; error?: string }> {
    const result = await this.rpcCall<{ error?: string; results?: { xdr: string }[] }>(
      "simulateTransaction",
      { transaction: txXdr },
    );
    if (result.error) return { error: result.error };
    return { retval: result.results?.[0]?.xdr };
  }
}
