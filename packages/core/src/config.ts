// Central environment configuration for the data layer.
// Connection strings for Postgres/Redis are provisioned by stellariq-infra;
// the data layer only reads them from the environment.
export interface DataLayerConfig {
  databaseUrl: string;
  redisUrl: string;
  stellarRpcUrl: string;
  stellarRpcFallbackUrl: string | undefined;
  horizonUrl: string;
  networkPassphrase: string;
  /** Donations contract the indexer follows. */
  donationsContractId: string;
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

function optionalInt(name: string): number | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return n;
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
  const indexerStartLedger = optionalInt("INDEXER_START_LEDGER");
  const indexerStartDate = optionalDate("INDEXER_START_DATE");
  if (indexerStartLedger !== undefined && indexerStartDate !== undefined) {
    throw new Error("Cannot set both INDEXER_START_LEDGER and INDEXER_START_DATE");
  }
  return {
    databaseUrl: required("DATABASE_URL", "postgres://stellariq:stellariq@localhost:5432/stellariq"),
    redisUrl: required("REDIS_URL", "redis://localhost:6379"),
    stellarRpcUrl: required("STELLAR_RPC_URL", "https://soroban-testnet.stellar.org"),
    stellarRpcFallbackUrl: process.env.STELLAR_RPC_FALLBACK_URL || undefined,
    horizonUrl: required("HORIZON_URL", "https://horizon-testnet.stellar.org"),
    networkPassphrase: required("NETWORK_PASSPHRASE", "Test SDF Network ; September 2015"),
    donationsContractId: required(
      "DONATIONS_CONTRACT_ID",
      "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX",
    ),
    indexerStartLedger,
    indexerStartDate,
    indexerPollMs: Number(required("INDEXER_POLL_MS", "5000")),
    indexerPort: Number(required("INDEXER_PORT", "4101")),
    indexerHealthMaxSyncAgeSeconds: optionalInt("INDEXER_HEALTH_MAX_SYNC_AGE_SECONDS") ?? 120,
    logLevel: required("LOG_LEVEL", "info"),
  };
}
