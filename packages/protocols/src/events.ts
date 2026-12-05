// Raw contract event as read from Stellar RPC, after topics and data have been
// converted from XDR to native values. Decoders turn these into records.
export interface RawEvent {
  contractId: string;
  topics: unknown[];
  data: unknown;
  ledger: number;
  txHash: string;
}
