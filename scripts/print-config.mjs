// Prints the resolved configuration without secrets.
//
//   npm run build
//   node scripts/print-config.mjs
//
// Passwords in connection URLs are replaced with "***".
import { pathToFileURL } from "node:url";

const MASK = "***";

/** Mask the password in a connection URL. Other values pass through unchanged. */
export function maskUrl(value) {
  if (typeof value !== "string" || value === "") return value;
  try {
    const url = new URL(value);
    if (url.password !== "") {
      url.password = MASK;
      return url.toString();
    }
    return value;
  } catch {
    // Not a valid URL; fall back to a pattern replacement below.
  }
  return value.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@:]*):([^/@]*)@/i, `$1$2:${MASK}@`);
}

/** Mask secrets in every value of the resolved config object. */
export function maskConfig(config) {
  const masked = {};
  for (const [key, value] of Object.entries(config)) {
    masked[key] = typeof value === "string" ? maskUrl(value) : value;
  }
  return masked;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const { getConfig } = await import("../dist/packages/core/src/config.js");
  const masked = maskConfig(getConfig());
  for (const [key, value] of Object.entries(masked)) {
    console.log(`${key}: ${value === undefined ? "(unset)" : value}`);
  }
}
