// Raw contract event as read from Stellar RPC, after topics and data have been
// converted from XDR to native values. Decoders turn these into records.
export interface RawEvent {
  contractId: string;
  topics: unknown[];
  data: unknown;
  ledger: number;
  /** ISO time the ledger closed, when the source provides it. */
  ledgerClosedAt?: string;
  txHash: string;
}
