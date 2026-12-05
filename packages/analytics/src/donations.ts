import type { Donation } from "@stellariq/models";

/** A donation row joined with its campaign token. */
export type AnalyticsDonation = Pick<
  Donation,
  "campaignId" | "donor" | "amount" | "ledgerClosedAt"
> & {
  token: string;
};

export interface TimeRange {
  /** Inclusive lower bound, using ledger close time. */
  from: Date | string;
  /** Exclusive upper bound, using ledger close time. */
  to: Date | string;
}

export interface DailyRaised {
  date: string;
  token: string;
  amount: bigint;
  donations: number;
}

export interface CampaignTotal {
  campaignId: number;
  token: string;
  amount: bigint;
  donations: number;
  donors: number;
}

export interface DonorRetention {
  token: string;
  newDonors: number;
  returningDonors: number;
  totalDonors: number;
  /** Returning donors divided by all donors in the selected range. */
  returningRate: number;
}

export interface AverageGift {
  token: string;
  amount: bigint;
  donations: number;
  /** Integer stroop average, rounded down. */
  average: bigint;
}

type TimedDonation = AnalyticsDonation & { time: number };

function timeOf(value: Date | string): number {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(time)) {
    throw new RangeError("invalid donation time range");
  }
  return time;
}

function inRange(row: AnalyticsDonation, range: TimeRange): TimedDonation | null {
  if (row.ledgerClosedAt == null) return null;
  const time = row.ledgerClosedAt.getTime();
  const from = timeOf(range.from);
  const to = timeOf(range.to);
  if (from > to) throw new RangeError("range.from must not be after range.to");
  return time >= from && time < to ? { ...row, time } : null;
}

function sumByToken(rows: readonly AnalyticsDonation[]): Map<string, { amount: bigint; donations: number }> {
  const totals = new Map<string, { amount: bigint; donations: number }>();
  for (const row of rows) {
    const total = totals.get(row.token) ?? { amount: 0n, donations: 0 };
    total.amount += BigInt(row.amount);
    total.donations += 1;
    totals.set(row.token, total);
  }
  return totals;
}

function compareTokens(a: string, b: string): number {
  return a.localeCompare(b);
}

/**
 * Sums one campaign's donations by UTC calendar day and token.
 * Rows without a ledger close time and rows outside the range are omitted.
 */
export function dailyRaised(
  rows: readonly AnalyticsDonation[],
  campaignId: number,
  range: TimeRange,
): DailyRaised[] {
  const days = new Map<string, DailyRaised>();
  for (const row of rows) {
    if (row.campaignId !== campaignId) continue;
    const timed = inRange(row, range);
    if (!timed) continue;
    const date = new Date(timed.time).toISOString().slice(0, 10);
    const key = `${date}\0${row.token}`;
    const day = days.get(key) ?? { date, token: row.token, amount: 0n, donations: 0 };
    day.amount += BigInt(row.amount);
    day.donations += 1;
    days.set(key, day);
  }
  return [...days.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || compareTokens(a.token, b.token),
  );
}

/** Ranks campaigns by raised amount for donations whose ledger close time is in the range. */
export function topCampaigns(rows: readonly AnalyticsDonation[], range: TimeRange): CampaignTotal[] {
  const totals = new Map<string, CampaignTotal & { donorSet: Set<string> }>();
  for (const row of rows) {
    if (!inRange(row, range)) continue;
    const key = `${row.campaignId}\0${row.token}`;
    const total = totals.get(key) ?? {
      campaignId: row.campaignId,
      token: row.token,
      amount: 0n,
      donations: 0,
      donors: 0,
      donorSet: new Set<string>(),
    };
    total.amount += BigInt(row.amount);
    total.donations += 1;
    total.donorSet.add(row.donor);
    totals.set(key, total);
  }
  return [...totals.values()]
    .map(({ donorSet, ...total }) => ({ ...total, donors: donorSet.size }))
    .sort(
      (a, b) =>
        a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : a.campaignId - b.campaignId || compareTokens(a.token, b.token),
    );
}

/**
 * Classifies donors in the range as new or returning for each token.
 * A returning donor has an earlier donation for the same token before range.from.
 */
export function donorRetention(rows: readonly AnalyticsDonation[], range: TimeRange): DonorRetention[] {
  const from = timeOf(range.from);
  const to = timeOf(range.to);
  if (from > to) throw new RangeError("range.from must not be after range.to");
  const current = new Map<string, Set<string>>();
  const earlier = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.ledgerClosedAt == null) continue;
    const time = row.ledgerClosedAt.getTime();
    if (time >= from && time < to) {
      const donors = current.get(row.token) ?? new Set<string>();
      donors.add(row.donor);
      current.set(row.token, donors);
    } else if (time < from) {
      const donors = earlier.get(row.token) ?? new Set<string>();
      donors.add(row.donor);
      earlier.set(row.token, donors);
    }
  }
  return [...current.entries()]
    .map(([token, donors]) => {
      const previous = earlier.get(token) ?? new Set<string>();
      let returningDonors = 0;
      for (const donor of donors) if (previous.has(donor)) returningDonors += 1;
      const totalDonors = donors.size;
      return {
        token,
        newDonors: totalDonors - returningDonors,
        returningDonors,
        totalDonors,
        returningRate: totalDonors === 0 ? 0 : returningDonors / totalDonors,
      };
    })
    .sort((a, b) => compareTokens(a.token, b.token));
}

/** Calculates each token's total, donation count, and integer average for one campaign. */
export function averageGift(rows: readonly AnalyticsDonation[], campaignId: number): AverageGift[] {
  const campaignRows = rows.filter((row) => row.campaignId === campaignId);
  return [...sumByToken(campaignRows).entries()]
    .map(([token, total]) => ({
      token,
      amount: total.amount,
      donations: total.donations,
      average: total.amount / BigInt(total.donations),
    }))
    .sort((a, b) => compareTokens(a.token, b.token));
}
