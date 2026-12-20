import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Keypair, StrKey } from "@stellar/stellar-base";
import { crc16Xmodem, isStellarAddress } from "../../dist/packages/protocols/src/address.js";

const CONTRACT = "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX";
const ACCOUNT = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey();

/** Replace one character with a different alphabet character. */
function flip(address, index) {
  const replacement = address[index] === "A" ? "B" : "A";
  return address.slice(0, index) + replacement + address.slice(index + 1);
}

describe("isStellarAddress", () => {
  it("accepts valid account and contract strkeys", () => {
    assert.equal(isStellarAddress(ACCOUNT, "account"), true);
    assert.equal(isStellarAddress(CONTRACT, "contract"), true);
    assert.equal(isStellarAddress(StrKey.encodeContract(Buffer.alloc(32, 9)), "contract"), true);
  });

  it("rejects the wrong kind", () => {
    assert.equal(isStellarAddress(ACCOUNT, "contract"), false);
    assert.equal(isStellarAddress(CONTRACT, "account"), false);
  });

  it("rejects an address with one flipped character", () => {
    for (const index of [1, 20, 40, 55]) {
      assert.equal(isStellarAddress(flip(ACCOUNT, index), "account"), false, `account index ${index}`);
      assert.equal(isStellarAddress(flip(CONTRACT, index), "contract"), false, `contract index ${index}`);
    }
  });

  it("rejects bad length, characters and non-strings", () => {
    assert.equal(isStellarAddress(ACCOUNT.slice(0, 55), "account"), false);
    assert.equal(isStellarAddress(`${ACCOUNT}A`, "account"), false);
    assert.equal(isStellarAddress(ACCOUNT.toLowerCase(), "account"), false);
    assert.equal(isStellarAddress(`${ACCOUNT.slice(0, 55)}1`, "account"), false);
    assert.equal(isStellarAddress("", "account"), false);
    assert.equal(isStellarAddress(null, "account"), false);
    assert.equal(isStellarAddress(42, "contract"), false);
  });

  it("computes CRC16-XModem", () => {
    assert.equal(crc16Xmodem(new TextEncoder().encode("123456789")), 0x31c3);
  });
});
