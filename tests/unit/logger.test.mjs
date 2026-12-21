import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLogger } from "../../dist/packages/core/src/logger.js";

function capture(method, fn) {
  const lines = [];
  const original = console[method];
  console[method] = (line) => lines.push(line);
  try {
    fn();
  } finally {
    console[method] = original;
  }
  return lines;
}

describe("createLogger", () => {
  it("writes one JSON object per line to console.log", () => {
    const log = createLogger("indexer");
    const lines = capture("log", () => {
      log.info("started");
      log.warn("slow rpc");
    });
    assert.equal(lines.length, 2);
    const [first, second] = lines.map((l) => JSON.parse(l));
    assert.equal(first.level, "info");
    assert.equal(first.service, "indexer");
    assert.equal(first.message, "started");
    assert.ok(!Number.isNaN(Date.parse(first.ts)));
    assert.equal(second.level, "warn");
    assert.equal(second.message, "slow rpc");
  });

  it("writes errors to console.error as JSON with level error", () => {
    const log = createLogger("indexer");
    const lines = capture("error", () => log.error("boom"));
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.deepEqual(Object.keys(entry).sort(), ["level", "message", "service", "ts"]);
    assert.equal(entry.level, "error");
    assert.equal(entry.message, "boom");
  });

  it("drops debug and info at warn", () => {
    const log = createLogger("indexer", "warn");
    const lines = capture("log", () => {
      log.debug("details");
      log.info("started");
      log.warn("slow rpc");
    });
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0]).level, "warn");
  });
});
