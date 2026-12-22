import { Asset } from "@stellar/stellar-base";
import { withAbort } from "../../core/src/abort.js";

export interface XlmUsdPrice {
  /** Decimal USD quote units per XLM. Kept as a string for NUMERIC arithmetic. */
  usdPerXlm: string;
  source: string;
}

export interface PriceOptions {
  horizonUrl: string;
  /** USD stablecoin in CODE:ISSUER form, on the same network as Horizon. */
  quoteAsset?: string | undefined;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal | undefined;
}

const RESOLUTION_MS = 60_000;
const MAX_DISTANCE_MS = 60 * 60_000;

/**
 * Nearest nonempty one-minute XLM/stablecoin trade aggregation within one hour.
 * USD assumes the configured quote token's USD peg. Missing markets, HTTP
 * failures and timeouts return null; caller cancellation is propagated.
 */
export async function xlmUsdPriceAt(timestamp: Date | string, options: PriceOptions): Promise<XlmUsdPrice | null> {
  options.signal?.throwIfAborted();
  if (!options.quoteAsset) return null;
  const target = timestamp instanceof Date ? timestamp.getTime() : new Date(timestamp).getTime();
  if (!Number.isFinite(target)) throw new Error("A valid donation timestamp is required");
  const [code, issuer, extra] = options.quoteAsset.split(":");
  if (!code || !issuer || extra !== undefined) throw new Error("PRICE_QUOTE_ASSET must use CODE:ISSUER");
  const quote = new Asset(code, issuer);
  const bucket = Math.floor(target / RESOLUTION_MS) * RESOLUTION_MS;
  const url = new URL("trade_aggregations", options.horizonUrl.replace(/\/?$/, "/"));
  url.searchParams.set("base_asset_type", "native");
  url.searchParams.set("counter_asset_type", quote.getAssetType());
  url.searchParams.set("counter_asset_code", quote.getCode());
  url.searchParams.set("counter_asset_issuer", issuer);
  url.searchParams.set("start_time", String(Math.max(0, bucket - MAX_DISTANCE_MS)));
  url.searchParams.set("end_time", String(bucket + MAX_DISTANCE_MS + RESOLUTION_MS));
  url.searchParams.set("resolution", String(RESOLUTION_MS));
  url.searchParams.set("order", "asc");
  // At most 121 one-minute buckets; the bounded window needs no pagination.
  url.searchParams.set("limit", "200");

  const controller = new AbortController();
  const onAbort = (): void => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await withAbort((options.fetchImpl ?? fetch)(url, {
      signal: controller.signal,
      headers: { accept: "application/json" }
    }), controller.signal);
    if (!response.ok) return null;
    const body = (await withAbort(response.json(), controller.signal)) as {
      _embedded?: { records?: Array<{ timestamp?: unknown; avg?: unknown }> };
    };
    if (!Array.isArray(body?._embedded?.records)) return null;
    let nearest: { time: number; price: string } | undefined;
    for (const record of body._embedded.records) {
      if (!record || typeof record.avg !== "string" || !/^[0-9]+(?:\.[0-9]+)?$/.test(record.avg)
        || record.avg.length > 100 || !/[1-9]/.test(record.avg)) continue;
      const time = typeof record.timestamp === "string" && /^[0-9]+$/.test(record.timestamp)
        ? Number(record.timestamp) : NaN;
      if (!Number.isSafeInteger(time) || Math.abs(time - target) > MAX_DISTANCE_MS) continue;
      if (!nearest || Math.abs(time - target) < Math.abs(nearest.time - target)
        || (Math.abs(time - target) === Math.abs(nearest.time - target) && time < nearest.time)) {
        nearest = { time, price: record.avg };
      }
    }
    if (!nearest) return null;
    return {
      usdPerXlm: nearest.price,
      source: "horizon:" + url.origin + url.pathname + ";quote=" + options.quoteAsset
        + ";timestamp=" + nearest.time + ";resolution=" + RESOLUTION_MS
    };
  } catch {
    options.signal?.throwIfAborted();
    return null;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}
