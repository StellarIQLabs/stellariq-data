// Process entry point: serves the history API over the configured database.
import { createDb, closeDb } from "../../../database/client.js";
import { fromPostgresJs } from "../../../database/sql.js";
import { getConfig } from "../../../packages/core/src/config.js";
import { createHistoryServer } from "./server.js";

const port = Number(process.env.HISTORY_API_PORT ?? 4102);
const handle = createDb(getConfig().databaseUrl);
const server = createHistoryServer(fromPostgresJs(handle.client));

server.listen(port, "0.0.0.0", () => {
  console.log(`history-api listening on ${port}`);
});

async function shutdown(): Promise<void> {
  server.close();
  await closeDb(handle);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
