import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function parseEnvExample(text) {
  const names = new Set();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match) names.add(match[1]);
  }
  return names;
}

function configVariables() {
  const source = readFileSync(resolve(root, "packages/core/src/config.ts"), "utf8");
  const names = new Set();
  for (const match of source.matchAll(/\b(?:required|positiveInt|optionalDate)\(\s*["']([A-Z0-9_]+)["']/g)) {
    names.add(match[1]);
  }
  for (const match of source.matchAll(
    /process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["']([A-Z0-9_]+)["']\s*\])/g,
  )) {
    names.add(match[1] ?? match[2]);
  }
  return names;
}

describe(".env.example", () => {
  it("lists exactly the variables getConfig reads", () => {
    const listed = parseEnvExample(readFileSync(resolve(root, ".env.example"), "utf8"));
    const read = configVariables();

    const missing = [...read].filter((name) => !listed.has(name)).sort();
    assert.deepEqual(missing, [], `variables read by getConfig but missing from .env.example: ${missing.join(", ")}`);

    const extra = [...listed].filter((name) => !read.has(name)).sort();
    assert.deepEqual(extra, [], `variables in .env.example that getConfig does not read: ${extra.join(", ")}`);
  });
});
