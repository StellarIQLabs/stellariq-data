import { Asset } from "@stellar/stellar-base";

// Central environment configuration for the data layer.
// Connection strings for Postgres/Redis are provisioned by stellariq-infra;
// the data layer only reads them from the environment.
export interface DataLayerConfig {
  databaseUrl: string;
  redisUrl: string;
  stellarRpcUrl: string;
  stellarRpcFallbackUrl: string | undefined;
  horizonUrl: string;
  /** CODE:ISSUER of the USD stablecoin used to price native XLM; unset disables pricing. */
  priceQuoteAsset: string | undefined;
  networkPassphrase: string;
  /** Donations contract the indexer follows. */
  donationsContractId: string;
  /** Donations contracts the indexer follows. */
  donationsContractIds: string[];
  /** First ledger to read when the indexer has no saved cursor. */
  indexerStartLedger: number | undefined;
  /** Alternative to indexerStartLedger: resolve the first ledger at or after this ISO date. */
  indexerStartDate: Date | undefined;
  /** Delay between polls once the indexer has caught up. */
  indexerPollMs: number;
  indexerPort: number;
  /** Maximum seconds without a successful sync before /health returns 503. */
  indexerHealthMaxSyncAgeSeconds: number;
  logLevel: string;
}

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

function positiveInt(name: string, fallback: number, min?: number, max?: number): number;
function positiveInt(name: string): number | undefined;
function positiveInt(name: string, fallback?: number, min = 1, max = Number.MAX_SAFE_INTEGER): number | undefined {
  const raw = process.env[name] ?? (fallback === undefined ? undefined : String(fallback));
  if (raw === undefined || (raw === "" && fallback === undefined)) return undefined;
  const value = raw.trim();
  const number = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be a positive integer between ${min} and ${max}, got "${raw}"`);
  }
  return number;
}

function optionalDate(name: string): Date | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${name} must be a valid ISO date, got "${value}"`);
  }
  return parsed;
}

export function getConfig(): DataLayerConfig {
  const indexerStartLedger = positiveInt("INDEXER_START_LEDGER");
  const indexerStartDate = optionalDate("INDEXER_START_DATE");
  if (indexerStartLedger !== undefined && indexerStartDate !== undefined) {
    throw new Error("Cannot set both INDEXER_START_LEDGER and INDEXER_START_DATE");
  }
  const priceQuoteAsset = process.env.PRICE_QUOTE_ASSET?.trim() || undefined;
  if (priceQuoteAsset) {
    const [code, issuer, extra] = priceQuoteAsset.split(":");
    try {
      if (!code || !issuer || extra !== undefined) throw new Error("Expected CODE:ISSUER");
      new Asset(code, issuer);
    } catch {
      throw new Error("PRICE_QUOTE_ASSET must be a credit asset in CODE:ISSUER form");
    }
  }
  const donationsContractIds = required(
    "DONATIONS_CONTRACT_ID",
    "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX",
  )
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  if (donationsContractIds.length === 0) {
    throw new Error("DONATIONS_CONTRACT_ID must include at least one contract id");
  }
  return {
    databaseUrl: required("DATABASE_URL", "postgres://stellariq:stellariq@localhost:5432/stellariq"),
    redisUrl: required("REDIS_URL", "redis://localhost:6379"),
    stellarRpcUrl: required("STELLAR_RPC_URL", "https://soroban-testnet.stellar.org"),
    stellarRpcFallbackUrl: process.env.STELLAR_RPC_FALLBACK_URL || undefined,
    horizonUrl: required("HORIZON_URL", "https://horizon-testnet.stellar.org"),
    priceQuoteAsset,
    networkPassphrase: required("NETWORK_PASSPHRASE", "Test SDF Network ; September 2015"),
    donationsContractId: donationsContractIds.join(","),
    donationsContractIds,
    indexerStartLedger,
    indexerStartDate,
    indexerPollMs: positiveInt("INDEXER_POLL_MS", 5000, 1000, 2_147_483_647),
    indexerPort: positiveInt("INDEXER_PORT", 4101, 1, 65535),
    indexerHealthMaxSyncAgeSeconds: positiveInt("INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS") ?? 120,
    logLevel: required("LOG_LEVEL", "info"),
  };
}
