import { delay, withAbort } from "../../../packages/core/src/abort.js";
// Minimal Stellar RPC client (JSON-RPC over fetch) used by the indexer.

export interface RpcClientOptions {
  rpcUrl: string;
  rpcFallbackUrl?: string | undefined;
  horizonUrl: string;
  /** Injected in tests. Defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export interface LedgerInfo {
  sequence: number;
  hash: string;
  closedAt: string;
}

/** One ledger entry as returned by `getLedgers`. */
export interface RpcLedger {
  sequence: number;
  hash: string;
  /** Unix timestamp in seconds (string) or ISO-8601 timestamp. */
  ledgerCloseTime: string;
}

export interface LedgersPage {
  ledgers: RpcLedger[];
  latestLedger: number;
  oldestLedger: number;
  cursor: string;
}

export interface LedgersQuery {
  startLedger: number;
  limit?: number;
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
  private rpcFallbackUrl: string | undefined;
  readonly horizonUrl: string;
  private fetchImpl: typeof fetch;

  constructor(options: RpcClientOptions) {
    this.rpcUrl = options.rpcUrl;
    this.rpcFallbackUrl = options.rpcFallbackUrl;
    this.horizonUrl = options.horizonUrl;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async rpcCall<T>(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    try {
      return await this.requestWithRetries<T>(this.rpcUrl, method, params, signal);
    } catch (primaryError) {
      signal?.throwIfAborted();
      if (!this.rpcFallbackUrl) throw primaryError;
      return this.requestWithRetries<T>(this.rpcFallbackUrl, method, params, signal);
    }
  }

  private async requestWithRetries<T>(
    url: string,
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      signal?.throwIfAborted();
      const controller = new AbortController();
      const onAbort = (): void => controller.abort(signal?.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
      const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
      let retryAfter: string | null = null;
      try {
        const response = await withAbort(this.fetchImpl(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": "stellariq-indexer/0.1.0",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          signal: controller.signal,
        }), controller.signal);
        if (!response.ok) {
          if (attempt >= 3 || (response.status !== 429 && response.status < 500)) {
            throw new RpcError(method, `HTTP ${response.status}`);
          }
          retryAfter = response.headers.get("retry-after");
        } else {
          const body = (await withAbort(response.json(), controller.signal)) as {
            result?: T; error?: { code?: number; message: string };
          };
          if (body.error) throw new RpcError(method, body.error.message, body.error.code);
          return body.result as T;
        }
      } catch (error) {
        signal?.throwIfAborted();
        const name = error instanceof Error ? error.name : "";
        if (controller.signal.aborted || name === "AbortError" || name === "TimeoutError") {
          throw new RpcError(method, `timed out after ${RPC_TIMEOUT_MS} ms`);
        }
        throw error;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
      await waitForRetry(retryAfter, attempt, signal);
    }
  }

  async getHealth(signal?: AbortSignal): Promise<RpcHealth> {
    return this.rpcCall<RpcHealth>("getHealth", {}, signal);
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
  async getEvents(query: EventsQuery, signal?: AbortSignal): Promise<EventsPage> {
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
    const result = await this.rpcCall<Partial<EventsPage>>("getEvents", params, signal);
    return {
      events: result.events ?? [],
      cursor: result.cursor ?? "",
      latestLedger: result.latestLedger ?? 0,
      oldestLedger: result.oldestLedger ?? 0,
    };
  }

  /** Simulates a base64 transaction envelope; returns the base64 return value or the error. */
  async simulate(txXdr: string, signal?: AbortSignal): Promise<{ retval?: string; error?: string }> {
    const result = await this.rpcCall<{ error?: string; results?: { xdr: string }[] }>(
      "simulateTransaction",
      { transaction: txXdr },
      signal,
    );
    if (result.error) return { error: result.error };
    const retval = result.results?.[0]?.xdr;
    return retval === undefined ? {} : { retval };
  }

  /** Reads ledger metadata starting at `startLedger`. */
  async getLedgers(query: LedgersQuery): Promise<LedgersPage> {
    const result = await this.rpcCall<Partial<LedgersPage>>("getLedgers", {
      startLedger: query.startLedger,
      pagination: { limit: query.limit ?? 1 },
    });
    return {
      ledgers: result.ledgers ?? [],
      cursor: result.cursor ?? "",
      latestLedger: result.latestLedger ?? 0,
      oldestLedger: result.oldestLedger ?? 0,
    };
  }

  /**
   * Returns the earliest retained ledger whose close time is at or after `date`.
   * Uses `getLedgers` with binary search over the RPC retention window, falling
   * back to `getLatestLedger` and the 5-second average close time if `getLedgers`
   * is unavailable.
   */
  async ledgerAtOrAfter(date: Date | string): Promise<number> {
    const targetMs = (date instanceof Date ? date : new Date(date)).getTime();
    if (Number.isNaN(targetMs)) {
      throw new Error(`Invalid date for ledgerAtOrAfter: ${String(date)}`);
    }

    const { oldestLedger, latestLedger } = await this.getHealth();
    if (oldestLedger >= latestLedger) return latestLedger;

    const closeTimeMs = async (seq: number): Promise<number> => {
      const page = await this.getLedgers({ startLedger: seq, limit: 1 });
      const ledger = page.ledgers[0];
      if (!ledger) {
        throw new RpcError("getLedgers", `no ledger returned for sequence ${seq}`);
      }
      return parseCloseTimeMs(ledger.ledgerCloseTime);
    };

    try {
      const oldestMs = await closeTimeMs(oldestLedger);
      if (targetMs <= oldestMs) return oldestLedger;

      const latestMs = await closeTimeMs(latestLedger);
      if (targetMs >= latestMs) return latestLedger;

      // Invariant: closeTime(lo) < targetMs < closeTime(hi)
      let lo = oldestLedger;
      let hi = latestLedger;
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const midMs = await closeTimeMs(mid);
        if (midMs < targetMs) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      return hi;
    } catch (err) {
      if (!(err instanceof RpcError)) throw err;
      const latest = await this.getLatestLedger();
      const latestMs = parseCloseTimeMs(latest.closedAt);
      const diffLedgers = Math.floor((latestMs - targetMs) / AVG_LEDGER_CLOSE_MS);
      const estimated = latest.sequence - diffLedgers;
      return Math.max(oldestLedger, Math.min(latestLedger, estimated));
    }
  }
}

const AVG_LEDGER_CLOSE_MS = 5_000;

async function waitForRetry(retryAfter: string | null, attempt: number, signal?: AbortSignal): Promise<void> {
  let delayMs = attempt * 250;
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(seconds)) delayMs = Math.max(0, seconds * 1000);
    else if (!Number.isNaN(parsedDate)) delayMs = Math.max(0, parsedDate - Date.now());
  }
  await delay(delayMs, signal);
}

function parseCloseTimeMs(value: string): number {
  if (/^\d+$/.test(value)) {
    return Number(value) * 1000;
  }
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid ledger close time: ${value}`);
  }
  return ms;
}
