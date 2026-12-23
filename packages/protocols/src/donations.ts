// StellarIQ Give donations contract decoder. Turns `campaign_created`,
// `donation_made`, `campaign_closed`, `goal_reached`, `token_allowed` and
// `token_disallowed` events into normalized records the indexer stores and
// the analytics engine aggregates per campaign.
//
// Soroban `#[contractevent]` layout: topics[0] is the event name, followed by
// the fields marked `#[topic]`; the remaining fields arrive as a data map.
// Amounts are i128 in stroops (7 decimals) and are kept as integer strings.
import type { RawEvent } from "./events.js";
import { isStellarAddress, type StellarAddressKind } from "./address.js";

export const DONATIONS_PROTOCOL = "stellariq-give";

export interface CampaignCreatedRecord {
  campaignId: number;
  creator: string;
  beneficiary: string;
  token: string;
  goal: string;
  deadline: number;
  ledger: number;
  txHash: string;
}

export interface DonationRecord {
  id: string;
  receiptId: string;
  campaignId: number;
  donor: string;
  amount: string;
  raisedAfter: string;
  /** Donor memo, present only on events emitted after the contract added it. */
  memo?: string;
  ledger: number;
  ledgerClosedAt: string | null;
  txHash: string;
}

export interface CampaignClosedRecord {
  campaignId: number;
  raised: string;
  ledger: number;
  closedAt: string | null;
  txHash: string;
}

export interface GoalReachedRecord {
  campaignId: number;
  raised: string;
  goal: string;
  ledger: number;
  goalReachedAt: string | null;
  txHash: string;
}

export interface TokenAllowlistRecord {
  token: string;
  action: "allowed" | "disallowed";
  ledger: number;
  txHash: string;
}

export type IgnoreReasonCode =
  | "not_donations_contract"
  | "unknown_event"
  | "malformed"
  | "unsupported_version";

export type DonationDecodeResult =
  | { kind: "campaign_created"; record: CampaignCreatedRecord }
  | { kind: "donation"; record: DonationRecord }
  | { kind: "campaign_closed"; record: CampaignClosedRecord }
  | { kind: "goal_reached"; record: GoalReachedRecord }
  | { kind: "token_allowed"; record: TokenAllowlistRecord }
  | { kind: "token_disallowed"; record: TokenAllowlistRecord }
  | { kind: "ignored"; reasonCode: IgnoreReasonCode; reason: string };

type DataMap = Record<string, unknown>;

function field(data: DataMap, key: string): unknown {
  if (!(key in data)) {
    throw new Error(`missing field "${key}"`);
  }
  return data[key];
}

function intString(value: unknown, key: string): string {
  const s = typeof value === "bigint" ? value.toString() : String(value);
  if (!/^-?\d+$/.test(s)) {
    throw new Error(`field "${key}" is not an integer: ${s}`);
  }
  return s;
}

function positiveIntString(value: unknown, key: string): string {
  const s = intString(value, key);
  if (BigInt(s) <= 0n) {
    throw new Error(`field "${key}" must be positive: ${s}`);
  }
  return s;
}

function toNumber(value: unknown, key: string): number {
  const n = Number(intString(value, key));
  if (!Number.isSafeInteger(n)) {
    throw new Error(`field "${key}" is out of range`);
  }
  return n;
}

/** Event schema versions this decoder understands (EVENT_SCHEMA_VERSION in the contract). */
export const SUPPORTED_DONATION_EVENT_VERSIONS: readonly number[] = [1];

const KNOWN_EVENTS = new Set([
  "campaign_created",
  "donation_made",
  "campaign_closed",
  "goal_reached",
  "token_allowed",
  "token_disallowed",
]);

/**
 * Address-valued field. Accepts a G or C strkey (or only `kind` when given) and
 * rejects anything else, so a stringified object such as "[object Object]" is
 * never stored.
 */
function address(value: unknown, key: string, kind?: StellarAddressKind): string {
  const valid = kind
    ? isStellarAddress(value, kind)
    : isStellarAddress(value, "account") || isStellarAddress(value, "contract");
  if (!valid) {
    throw new Error(`field "${key}" is not a valid Stellar address`);
  }
  return value as string;
}

/** Optional string field: absent or null means not set. */
function optionalString(data: DataMap, key: string): string | undefined {
  const value = data[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`field "${key}" is not a string`);
  }
  return value;
}

/** A `#[topic]` field; missing or empty topics make the event malformed. */
function topic(topics: unknown[], index: number, key: string): unknown {
  const value = topics[index];
  if (value === undefined || value === null || value === "") {
    throw new Error(`missing topic "${key}"`);
  }
  return value;
}

/** Decodes a `campaign_created` event payload into a normalized record. */
export function decodeCampaignCreated(
  topics: unknown[],
  data: DataMap,
  event: RawEvent
): CampaignCreatedRecord {
  return {
    campaignId: toNumber(topic(topics, 0, "campaign_id"), "campaign_id"),
    creator: address(field(data, "creator"), "creator"),
    beneficiary: address(field(data, "beneficiary"), "beneficiary"),
    token: address(field(data, "token"), "token", "contract"),
    goal: positiveIntString(field(data, "goal"), "goal"),
    deadline: toNumber(field(data, "deadline"), "deadline"),
    ledger: event.ledger,
    txHash: event.txHash
  };
}

/** Decodes a `donation_made` event payload into a normalized record. */
export function decodeDonationMade(
  contractId: string,
  topics: unknown[],
  data: DataMap,
  event: RawEvent
): DonationRecord {
  const receiptId = positiveIntString(field(data, "receipt_id"), "receipt_id");
  const amount = positiveIntString(field(data, "amount"), "amount");
  const raisedAfter = intString(field(data, "raised"), "raised");
  if (BigInt(raisedAfter) < BigInt(amount)) {
    throw new Error(`field "raised" (${raisedAfter}) is smaller than "amount" (${amount})`);
  }
  const memo = optionalString(data, "memo");
  return {
    id: `${contractId}:${receiptId}`,
    receiptId,
    campaignId: toNumber(topic(topics, 0, "campaign_id"), "campaign_id"),
    donor: address(topic(topics, 1, "donor"), "donor"),
    amount,
    raisedAfter,
    ...(memo === undefined ? {} : { memo }),
    ledger: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt ?? null,
    txHash: event.txHash
  };
}

/** Decodes a `campaign_closed` event payload into a normalized record. */
export function decodeCampaignClosed(
  topics: unknown[],
  data: DataMap,
  event: RawEvent
): CampaignClosedRecord {
  return {
    campaignId: toNumber(topic(topics, 0, "campaign_id"), "campaign_id"),
    raised: intString(field(data, "raised"), "raised"),
    ledger: event.ledger,
    closedAt: event.ledgerClosedAt ?? null,
    txHash: event.txHash
  };
}

export class DonationsDecoder {
  readonly protocol = DONATIONS_PROTOCOL;

  constructor(private readonly contractId: string) {}

  canDecode(event: RawEvent): boolean {
    return event.contractId === this.contractId;
  }

  decode(event: RawEvent): DonationDecodeResult {
    if (!this.canDecode(event)) {
      return {
        kind: "ignored",
        reasonCode: "not_donations_contract",
        reason: "not the donations contract"
      };
    }
    const [name, ...topics] = event.topics;
    const data = (event.data ?? {}) as DataMap;
    try {
      if (KNOWN_EVENTS.has(String(name))) {
        const version = toNumber(field(data, "version"), "version");
        if (!SUPPORTED_DONATION_EVENT_VERSIONS.includes(version)) {
          return {
            kind: "ignored",
            reasonCode: "unsupported_version",
            reason: `unsupported version ${version} for ${String(name)}`
          };
        }
      }
      switch (name) {
        case "campaign_created":
          return {
            kind: "campaign_created",
            record: decodeCampaignCreated(topics, data, event)
          };
        case "donation_made":
          return {
            kind: "donation",
            record: decodeDonationMade(this.contractId, topics, data, event)
          };
        case "campaign_closed":
          return {
            kind: "campaign_closed",
            record: decodeCampaignClosed(topics, data, event)
          };
        case "goal_reached":
          return {
            kind: "goal_reached",
            record: {
              campaignId: toNumber(topic(topics, 0, "campaign_id"), "campaign_id"),
              raised: intString(field(data, "raised"), "raised"),
              goal: intString(field(data, "goal"), "goal"),
              ledger: event.ledger,
              goalReachedAt: event.ledgerClosedAt ?? null,
              txHash: event.txHash,
            },
          };
        case "token_allowed":
        case "token_disallowed": {
          // The token is a `#[topic]` in the contract; fall back to the data map.
          const action: TokenAllowlistRecord["action"] = name === "token_allowed" ? "allowed" : "disallowed";
          const record = {
            token: String(topics[0] ?? field(data, "token")),
            action,
            ledger: event.ledger,
            txHash: event.txHash,
          };
          return name === "token_allowed" ? { kind: "token_allowed", record } : { kind: "token_disallowed", record };
        }
        default:
          return {
            kind: "ignored",
            reasonCode: "unknown_event",
            reason: `unknown event "${String(name)}"`
          };
      }
    } catch (err) {
      return {
        kind: "ignored",
        reasonCode: "malformed",
        reason: `malformed ${String(name)}: ${(err as Error).message}`
      };
    }
  }
}

export interface CampaignTotals {
  campaignId: number;
  raised: bigint;
  donations: number;
  donors: number;
}

/**
 * Folds decoded donations into per-campaign totals (unique donors per campaign).
 * Amounts are i128 strings and are summed as BigInt. Negative amounts throw:
 * the decoder already rejects them, so one here means the input is corrupt.
 */
export function aggregateDonations(records: DonationRecord[]): Map<number, CampaignTotals> {
  const totals = new Map<number, CampaignTotals>();
  const seen = new Map<number, Set<string>>();
  for (const r of records) {
    if (BigInt(r.amount) < 0n) {
      throw new Error(`negative donation amount for receipt ${r.receiptId}: ${r.amount}`);
    }
    const t = totals.get(r.campaignId) ?? { campaignId: r.campaignId, raised: 0n, donations: 0, donors: 0 };
    const donors = seen.get(r.campaignId) ?? new Set<string>();
    t.raised += BigInt(r.amount);
    t.donations += 1;
    if (!donors.has(r.donor)) {
      donors.add(r.donor);
      t.donors += 1;
    }
    totals.set(r.campaignId, t);
    seen.set(r.campaignId, donors);
  }
  return totals;
}
