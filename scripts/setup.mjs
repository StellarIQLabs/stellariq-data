// Prepares a local development workspace in one command.
// 1. Copy .env.example to .env if it is missing.
// 2. Install dependencies with `npm install`.
// 3. Start Postgres with `docker compose up -d postgres`, waiting until healthy.
// 4. Build the workspace with `npm run build` and apply migrations with
//    `node dist/database/migrate.js`.
// Safe to run repeatedly.
import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import { access, copyFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const envPath = join(root, ".env");
const envExamplePath = join(root, ".env.example");

async function exists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status ?? "unknown"}`);
  }
}

export async function setup() {
  if (await exists(envPath)) {
    console.log(".env already exists; leaving it unchanged");
  } else {
    await copyFile(envExamplePath, envPath);
    console.log("Created .env from .env.example");
  }

  if (typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  }

  run("npm", ["install"]);
  run("docker", ["compose", "up", "-d", "--wait", "postgres"]);
  run("npm", ["run", "build"]);
  run("node", ["dist/database/migrate.js"]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await setup();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
