// Builds RPC-shaped donation events with the same XDR layout the donations
// contract publishes: topics [name, #[topic] fields...], data map of the rest.
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-base";

export const CONTRACT = "CBCHKIDRFJ4KO2DGJEP75NJPYN65YVD6QOVVHC5IU7PRTHGHW75OF2KX";
export const TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const CREATOR = Keypair.random().publicKey();
export const CHARITY = Keypair.random().publicKey();
export const DONOR_A = Keypair.random().publicKey();
export const DONOR_B = Keypair.random().publicKey();

const b64 = (v) => v.toXDR("base64");
const sym = (s) => xdr.ScVal.scvSymbol(s);
const map = (obj, types) => nativeToScVal(obj, { type: types });

let seq = 0;
function event(ledger, topics, value) {
  seq += 1;
  return {
    id: `${String(ledger).padStart(19, "0")}-${String(seq).padStart(10, "0")}`,
    type: "contract",
    ledger,
    ledgerClosedAt: new Date(Date.UTC(2026, 11, 1) + ledger * 5000).toISOString(),
    contractId: CONTRACT,
    txHash: `tx${ledger}x${seq}`,
    topic: topics.map(b64),
    value: b64(value),
  };
}

export function campaignCreated(ledger, id, goal = 1_000_0000000n) {
  return event(
    ledger,
    [sym("campaign_created"), nativeToScVal(id, { type: "u32" })],
    map(
      { beneficiary: CHARITY, creator: CREATOR, deadline: 1_900_000_000n, goal, token: TOKEN, version: 1 },
      {
        beneficiary: ["symbol", "address"],
        creator: ["symbol", "address"],
        deadline: ["symbol", "u64"],
        goal: ["symbol", "i128"],
        token: ["symbol", "address"],
        version: ["symbol", "u32"],
      },
    ),
  );
}

export function donationMade(ledger, campaignId, donor, receiptId, amount, raised) {
  return event(
    ledger,
    [sym("donation_made"), nativeToScVal(campaignId, { type: "u32" }), nativeToScVal(donor, { type: "address" })],
    map(
      { amount, raised, receipt_id: BigInt(receiptId), version: 1 },
      {
        amount: ["symbol", "i128"],
        raised: ["symbol", "i128"],
        receipt_id: ["symbol", "u64"],
        version: ["symbol", "u32"],
      },
    ),
  );
}

export function campaignClosed(ledger, campaignId, raised) {
  return event(
    ledger,
    [sym("campaign_closed"), nativeToScVal(campaignId, { type: "u32" })],
    map({ raised, version: 1 }, { raised: ["symbol", "i128"], version: ["symbol", "u32"] }),
  );
}

export function goalReached(ledger, campaignId, raised, goal) {
  return event(
    ledger,
    [sym("goal_reached"), nativeToScVal(campaignId, { type: "u32" })],
    map(
      { goal, raised, version: 1 },
      { goal: ["symbol", "i128"], raised: ["symbol", "i128"], version: ["symbol", "u32"] },
    ),
  );
}

export function tokenAllowed(ledger, token) {
  return tokenAllowlistEvent("token_allowed", ledger, token);
}

export function tokenDisallowed(ledger, token) {
  return tokenAllowlistEvent("token_disallowed", ledger, token);
}

function tokenAllowlistEvent(name, ledger, token) {
  return event(
    ledger,
    [sym(name), nativeToScVal(token, { type: "address" })],
    map({ version: 1 }, { version: ["symbol", "u32"] }),
  );
}
