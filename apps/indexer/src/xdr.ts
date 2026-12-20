// Converts RPC events from base64 XDR into the native values decoders expect:
// Symbol -> string, Address -> "G..." or "C...", u32 -> number,
// i128 and u64 -> bigint, map -> plain object keyed by field name.
import { scValToNative, xdr } from "@stellar/stellar-base";
import type { RawEvent } from "../../../packages/protocols/src/events.js";
import type { RpcEvent } from "./rpc.js";

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** A topic or value in an RPC event could not be decoded. */
export class XdrDecodeError extends Error {
  constructor(
    readonly eventId: string,
    readonly field: string,
    reason: string,
  ) {
    super(`event ${eventId}: cannot decode ${field}: ${reason}`);
    this.name = "XdrDecodeError";
  }
}

export function decodeScVal(base64: string): unknown {
  return scValToNative(xdr.ScVal.fromXDR(base64, "base64"));
}

function decodeField(event: RpcEvent, field: string, base64: string): unknown {
  if (typeof base64 !== "string" || base64.length === 0 || !BASE64.test(base64)) {
    throw new XdrDecodeError(event.id, field, "invalid base64");
  }
  try {
    return decodeScVal(base64);
  } catch (error) {
    throw new XdrDecodeError(event.id, field, error instanceof Error ? error.message : String(error));
  }
}

export function toRawEvent(event: RpcEvent): RawEvent {
  return {
    contractId: event.contractId,
    topics: event.topic.map((topic, i) => decodeField(event, `topic[${i}]`, topic)),
    data: decodeField(event, "value", event.value),
    ledger: event.ledger,
    ledgerClosedAt: event.ledgerClosedAt,
    txHash: event.txHash,
  };
}
