// Pure donation analytics over donation rows. Amounts stay as bigint stroops
// (7 decimals) and are grouped by token. Rows are bucketed by ledgerClosedAt
// (UTC), never by insert time. Rows without a ledgerClosedAt cannot be placed
// in time, so they are skipped.

/** One donation joined with its campaign's token. */
export interface DonationRow {
  campaignId: number;
  donor: string;
  token: string;
  amount: bigint;
  ledgerClosedAt: Date | null;
}

/** Half-open window [from, to). */
export interface DateRange {
  from: Date;
  to: Date;
}

export interface DailyRaised {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  token: string;
  raised: bigint;
}

export interface TopCampaign {
  campaignId: number;
  token: string;
  raised: bigint;
  donations: number;
}

export interface DonorRetention {
  newDonors: number;
  returningDonors: number;
}

export interface AverageGift {
  token: string;
  donations: number;
  /** Floor of total / donations, in stroops. */
  average: bigint;
}

function inRange(row: DonationRow, range: DateRange): row is DonationRow & { ledgerClosedAt: Date } {
  const at = row.ledgerClosedAt;
  return at !== null && at >= range.from && at < range.to;
}

/** Raised amount per UTC day and token for one campaign, oldest day first. */
export function dailyRaised(rows: DonationRow[], campaignId: number, range: DateRange): DailyRaised[] {
  const sums = new Map<string, DailyRaised>();
  for (const row of rows) {
    if (row.campaignId !== campaignId || !inRange(row, range)) continue;
    const day = row.ledgerClosedAt.toISOString().slice(0, 10);
    const key = `${day}\u0000${row.token}`;
    const entry = sums.get(key) ?? { day, token: row.token, raised: 0n };
    entry.raised += row.amount;
    sums.set(key, entry);
  }
  return [...sums.values()].sort((a, b) => a.day.localeCompare(b.day) || a.token.localeCompare(b.token));
}

/** Campaigns ranked by raised amount within the window, highest first. Ties break on campaign id. */
export function topCampaigns(rows: DonationRow[], range: DateRange, limit = 10): TopCampaign[] {
  const totals = new Map<string, TopCampaign>();
  for (const row of rows) {
    if (!inRange(row, range)) continue;
    const key = `${row.campaignId}\u0000${row.token}`;
    const entry = totals.get(key) ?? {
      campaignId: row.campaignId,
      token: row.token,
      raised: 0n,
      donations: 0
    };
    entry.raised += row.amount;
    entry.donations += 1;
    totals.set(key, entry);
  }
  return [...totals.values()]
    .sort((a, b) => (a.raised > b.raised ? -1 : a.raised < b.raised ? 1 : a.campaignId - b.campaignId))
    .slice(0, limit);
}

/**
 * Donors active in the window, split by whether their first donation ever
 * (in these rows) falls inside the window (new) or before it (returning).
 */
export function donorRetention(rows: DonationRow[], range: DateRange): DonorRetention {
  const firstSeen = new Map<string, Date>();
  for (const row of rows) {
    if (row.ledgerClosedAt === null) continue;
    const seen = firstSeen.get(row.donor);
    if (seen === undefined || row.ledgerClosedAt < seen) firstSeen.set(row.donor, row.ledgerClosedAt);
  }
  const active = new Set<string>();
  for (const row of rows) {
    if (inRange(row, range)) active.add(row.donor);
  }
  let newDonors = 0;
  let returningDonors = 0;
  for (const donor of active) {
    if (firstSeen.get(donor)! >= range.from) newDonors += 1;
    else returningDonors += 1;
  }
  return { newDonors, returningDonors };
}

/** Average gift per token for one campaign, over all of its donations. */
export function averageGift(rows: DonationRow[], campaignId: number): AverageGift[] {
  const totals = new Map<string, { token: string; donations: number; total: bigint }>();
  for (const row of rows) {
    if (row.campaignId !== campaignId) continue;
    const entry = totals.get(row.token) ?? { token: row.token, donations: 0, total: 0n };
    entry.donations += 1;
    entry.total += row.amount;
    totals.set(row.token, entry);
  }
  return [...totals.values()]
    .sort((a, b) => a.token.localeCompare(b.token))
    .map(({ token, donations, total }) => ({ token, donations, average: total / BigInt(donations) }));
}
