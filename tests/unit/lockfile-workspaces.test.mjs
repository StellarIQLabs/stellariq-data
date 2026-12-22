import { it } from "node:test";
import assert from "node:assert/strict";
import { checkLockfile } from "../../scripts/check-lockfile.mjs";

it("permits declared local workspace metadata while rejecting undeclared or remote packages", () => {
  const packages = {
    "": { workspaces: ["apps/*", "packages/*"] },
    "packages/prices": { name: "@stellariq/prices", version: "0.1.0" },
    "node_modules/@stellariq/prices": { resolved: "packages/prices", link: true },
  };
  assert.deepEqual(checkLockfile({ packages }), []);
  assert.equal(checkLockfile({ packages: { ...packages, "other/local": {} } }).length, 1);
  assert.equal(checkLockfile({ packages: {
    "": { workspaces: ["node_modules/*"] }, "node_modules/bad": {},
  } }).length, 1);
  assert.equal(checkLockfile({ packages: {
    ...packages, "packages/prices": { resolved: "https://untrusted.example/prices.tgz" },
  } }).length, 1);
  assert.equal(checkLockfile({ packages: {
    ...packages, "packages/prices": { hasInstallScript: true },
  } }).length, 1);
  assert.equal(checkLockfile({ packages: {
    ...packages, "node_modules/bad": { resolved: "file:../bad" },
  } }).length, 1);
});
