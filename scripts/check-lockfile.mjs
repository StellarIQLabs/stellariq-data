// Fail when package-lock.json resolves a package from outside the npm registry,
// or when a package declares install scripts (hasInstallScript).
// Usage: node scripts/check-lockfile.mjs [path/to/package-lock.json]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const REGISTRY_PREFIX = "https://registry.npmjs.org/";

// Packages that are allowed to run install scripts. Keep this empty unless a maintainer agrees.
export const INSTALL_SCRIPT_ALLOWLIST = new Set();

export function checkLockfile(lock, allowlist = INSTALL_SCRIPT_ALLOWLIST) {
  const problems = [];
  for (const [name, entry] of Object.entries(lock.packages ?? {})) {
    if (name === "" || entry.link) continue;
    if (typeof entry.resolved !== "string" || !entry.resolved.startsWith(REGISTRY_PREFIX)) {
      problems.push(`${name}: resolved URL is not on registry.npmjs.org (${entry.resolved ?? "missing"})`);
    }
    if (entry.hasInstallScript && !allowlist.has(name)) {
      problems.push(`${name}: has an install script (hasInstallScript)`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? "package-lock.json";
  const problems = checkLockfile(JSON.parse(readFileSync(file, "utf8")));
  if (problems.length > 0) {
    console.error(`${file} failed the lockfile check:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(`${file}: all packages resolve from ${REGISTRY_PREFIX} and none run install scripts`);
}
