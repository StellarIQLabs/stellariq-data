// Read queries over the indexer's campaigns and donations tables.
import type { SqlClient } from "../../../database/sql.js";

export interface DonationItem {
  receiptId: string;
  campaignId: number;
  donor: string;
  /** Decimal string with 7 fractional digits, e.g. "150.0000000". */
  amount: string;
  ledger: number;
  ledgerClosedAt: string | null;
  txHash: string;
}

export interface DonationPage {
  data: DonationItem[];
  page: number;
  limit: number;
  total: number;
}

const STROOPS_PER_UNIT = 10_000_000n;

/** Formats an integer stroop amount as a 7-decimal string. */
export function formatStroops(value: bigint): string {
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  const whole = abs / STROOPS_PER_UNIT;
  const fraction = (abs % STROOPS_PER_UNIT).toString().padStart(7, "0");
  return `${sign}${whole}.${fraction}`;
}

function toItem(row: Record<string, unknown>): DonationItem {
  const closedAt = row.ledger_closed_at;
  return {
    receiptId: String(row.receipt_id),
    campaignId: Number(row.campaign_id),
    donor: String(row.donor),
    amount: formatStroops(BigInt(String(row.amount))),
    ledger: Number(row.ledger),
    ledgerClosedAt:
      typeof closedAt === "string" ? closedAt : closedAt instanceof Date ? closedAt.toISOString() : null,
    txHash: String(row.tx_hash)
  };
}

export async function campaignExists(client: SqlClient, campaignId: number): Promise<boolean> {
  const rows = await client.query("SELECT 1 FROM campaigns WHERE id = $1", [campaignId]);
  return rows.length > 0;
}

// The filter is always one of these constant fragments, never user input.
const BY_CAMPAIGN = "campaign_id = $1";
const BY_DONOR = "donor = $1";

async function pagedDonations(
  client: SqlClient,
  filter: string,
  value: number | string,
  page: number,
  limit: number
): Promise<DonationPage> {
  const offset = (page - 1) * limit;
  const rows = await client.query(
    `SELECT receipt_id, campaign_id, donor, amount, ledger, ledger_closed_at, tx_hash
       FROM donations WHERE ${filter}
       ORDER BY receipt_id DESC LIMIT $2 OFFSET $3`,
    [value, limit, offset]
  );
  const [count] = await client.query<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM donations WHERE ${filter}`,
    [value]
  );
  return { data: rows.map(toItem), page, limit, total: Number(count?.total ?? 0) };
}

export function donationsByCampaign(client: SqlClient, campaignId: number, page: number, limit: number) {
  return pagedDonations(client, BY_CAMPAIGN, campaignId, page, limit);
}

export function donationsByDonor(client: SqlClient, donor: string, page: number, limit: number) {
  return pagedDonations(client, BY_DONOR, donor, page, limit);
}
