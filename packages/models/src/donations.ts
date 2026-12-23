// StellarIQ Give tables: campaigns and the donation receipts indexed from the
// donations contract. Amounts are stored in stroops (7 decimals) as numerics.
import { pgTable, text, numeric, integer, bigint, boolean, timestamp, primaryKey, foreignKey } from "drizzle-orm/pg-core";

export type TokenEventAction = "allowed" | "disallowed";

export const campaigns = pgTable("campaigns", {
  id: bigint("id", { mode: "number" }).notNull(),
  contractId: text("contract_id").notNull(),
  creator: text("creator").notNull(),
  beneficiary: text("beneficiary").notNull(),
  token: text("token").notNull(),
  goal: numeric("goal", { precision: 38, scale: 0 }).notNull(),
  raised: numeric("raised", { precision: 38, scale: 0 }).notNull().default("0"),
  donorCount: bigint("donor_count", { mode: "number" }).notNull().default(0),
  donationCount: bigint("donation_count", { mode: "number" }).notNull().default(0),
  deadline: bigint("deadline", { mode: "number" }).notNull(),
  open: boolean("open").notNull().default(true),
  createdLedger: integer("created_ledger").notNull(),
  closedLedger: integer("closed_ledger"),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  goalReachedAt: timestamp("goal_reached_at", { withTimezone: true }),
  goalReachedLedger: integer("goal_reached_ledger"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.contractId, table.id] })]);

export const tokenEvents = pgTable(
  "token_events",
  {
    token: text("token").notNull(),
    action: text("action").$type<TokenEventAction>().notNull(),
    ledger: integer("ledger").notNull(),
    txHash: text("tx_hash").notNull(),
  },
  (table) => [primaryKey({ columns: [table.ledger, table.txHash, table.token, table.action] })],
);

export const donations = pgTable("donations", {
  id: text("id").primaryKey(),
  contractId: text("contract_id").notNull(),
  receiptId: bigint("receipt_id", { mode: "bigint" }).notNull(),
  campaignId: bigint("campaign_id", { mode: "number" }).notNull(),
  donor: text("donor").notNull(),
  amount: numeric("amount", { precision: 38, scale: 0 }).notNull(),
  ledger: integer("ledger").notNull(),
  txHash: text("tx_hash").notNull(),
  usdValue: numeric("usd_value"),
  priceSource: text("price_source"),
  raisedAfter: numeric("raised_after", { precision: 38, scale: 0 }),
  ledgerClosedAt: timestamp("ledger_closed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ columns: [table.contractId, table.campaignId], foreignColumns: [campaigns.contractId, campaigns.id] }),
]);

export const indexerState = pgTable("indexer_state", {
  contractId: text("contract_id").primaryKey(),
  cursor: text("cursor"),
  lastLedger: integer("last_ledger").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Campaign = typeof campaigns.$inferSelect;
export type TokenEvent = typeof tokenEvents.$inferSelect;
export type Donation = typeof donations.$inferSelect;
export type NewDonation = typeof donations.$inferInsert;
export type IndexerState = typeof indexerState.$inferSelect;
