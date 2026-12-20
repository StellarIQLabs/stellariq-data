// Stellar strkey validation without a dependency. A G (account) or C
// (contract) address is base32 (RFC 4648, no padding) of 35 bytes: one
// version byte, a 32-byte payload and a CRC16-XModem checksum of the first 33
// bytes, stored little-endian. Checking the checksum catches typos and
// single-character corruption that a regex accepts.

export type StellarAddressKind = "account" | "contract";

const VERSION_BYTES: Record<StellarAddressKind, number> = {
  account: 6 << 3, // "G"
  contract: 2 << 3, // "C"
};

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ADDRESS_LENGTH = 56;
const DECODED_LENGTH = 35;

function base32Decode(value: string): Uint8Array | null {
  const out = new Uint8Array(Math.floor((value.length * 5) / 8));
  let bits = 0;
  let acc = 0;
  let index = 0;
  for (const char of value) {
    const n = ALPHABET.indexOf(char);
    if (n < 0) {
      return null;
    }
    acc = (acc << 5) | n;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (acc >> bits) & 0xff;
    }
  }
  // Leftover bits must be zero, otherwise two strings decode to the same bytes.
  if ((acc & ((1 << bits) - 1)) !== 0) {
    return null;
  }
  return out;
}

export function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/** True only for a well-formed strkey of the given kind with a valid checksum. */
export function isStellarAddress(value: unknown, kind: StellarAddressKind): boolean {
  if (typeof value !== "string" || value.length !== ADDRESS_LENGTH) {
    return false;
  }
  const bytes = base32Decode(value);
  if (!bytes || bytes.length !== DECODED_LENGTH || bytes[0] !== VERSION_BYTES[kind]) {
    return false;
  }
  const expected = crc16Xmodem(bytes.subarray(0, 33));
  const actual = bytes[33] | (bytes[34] << 8);
  return expected === actual;
}
