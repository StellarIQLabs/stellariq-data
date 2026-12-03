// Converts RPC events from base64 XDR into the native values decoders expect:
// Symbol -> string, Address -> "G..." or "C...", u32 -> number,
// i128 and u64 -> bigint, map -> plain object keyed by field name.
import { scValToNative, xdr } from "@stellar/stellar-base";
import type { RawEvent } from "../../../packages/protocols/src/events.js";
import type { RpcEvent } from "./rpc.js";

export function decodeScVal(base64: string): unknown {
  return scValToNative(xdr.ScVal.fromXDR(base64, "base64"));
}

export function toRawEvent(event: RpcEvent): RawEvent {
  return {
    contractId: event.contractId,
    topics: event.topic.map(decodeScVal),
    data: decodeScVal(event.value),
    ledger: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    txHash: event.txHash,
  };
}
