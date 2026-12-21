// Export the receipts recorded for one campaign as CSV.
// Usage: npm run build && node scripts/export-donations.mjs <campaign-id> > file.csv
import { getConfig } from "../dist/packages/core/src/config.js";
import { createDb, closeDb } from "../dist/database/client.js";
import { fromPostgresJs } from "../dist/database/sql.js";

function csv(value) {
  const text = value instanceof Date ? value.toISOString() : String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function formatXlm(stroops) {
  const value = BigInt(stroops);
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  const whole = absolute / 10_000_000n;
  const fraction = (absolute % 10_000_000n).toString().padStart(7, "0");
  return `${sign}${whole}.${fraction}`;
}

const campaignId = Number(process.argv[2]);
if (
  process.argv.length !== 3 ||
  !Number.isInteger(campaignId) ||
  campaignId < 1 ||
  campaignId > 0xffff_ffff
) {
  console.error("usage: node scripts/export-donations.mjs <campaign-id>");
  process.exitCode = 1;
} else {
  const handle = createDb(getConfig().databaseUrl);
  try {
    const sql = fromPostgresJs(handle.client);
    const rows = await sql.query(
      `SELECT receipt_id, ledger_closed_at AS ledger_time, donor, amount, tx_hash
       FROM donations
       WHERE campaign_id = $1
       ORDER BY receipt_id ASC`,
      [campaignId],
    );
    process.stdout.write("receipt_id,ledger_time,donor,amount_xlm,tx_hash\n");
    for (const row of rows) {
      process.stdout.write(
        [row.receipt_id, row.ledger, row.donor, formatXlm(row.amount), row.tx_hash].map(csv).join(",") + "\n",
      );
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await closeDb(handle);
  }
}
