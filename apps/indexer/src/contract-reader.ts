// Reads campaign state straight from the donations contract by simulating
// `get_campaign`. Simulation needs no key, fee or funded account.
//
// The indexer uses this when a donation arrives for a campaign whose
// `campaign_created` event is older than the RPC retention window (about
// seven days on testnet), so the campaign row can still be filled in.
import { Account, Contract, Keypair, TransactionBuilder, nativeToScVal } from "@stellar/stellar-base";
import type { StellarRpcClient } from "./rpc.js";
import { decodeScVal } from "./xdr.js";

export interface ChainCampaign {
  id: number;
  creator: string;
  beneficiary: string;
  token: string;
  goal: string;
  raised: string;
  deadline: number;
  open: boolean;
  title: string | null;
  description: string | null;
}

export interface CampaignSource {
  getCampaign(id: number, signal?: AbortSignal): Promise<ChainCampaign | null>;
}

interface RawCampaign {
  id: number;
  creator: string;
  beneficiary: string;
  token: string;
  goal: bigint;
  raised: bigint;
  deadline: bigint;
  open: boolean;
  title?: unknown;
  description?: unknown;
}

export class ContractCampaignReader implements CampaignSource {
  private readonly contract: Contract;
  private readonly source = Keypair.random().publicKey();
  private readonly campaignCache = new Map<number, { expiresAt: number; value: ChainCampaign | null }>();
  private readonly pending = new Map<number, Promise<ChainCampaign | null>>();
  private static readonly CACHE_TTL_MS = 60_000;

  constructor(
    private readonly rpc: Pick<StellarRpcClient, "simulate">,
    contractId: string,
    private readonly networkPassphrase: string,
  ) {
    this.contract = new Contract(contractId);
  }

  async getCampaign(id: number, signal?: AbortSignal): Promise<ChainCampaign | null> {
    if (!Number.isInteger(id) || id < 1 || id > 0xffff_ffff) {
      throw new RangeError(`campaign id must be an integer between 1 and 4294967295; received ${id}`);
    }

    const cached = this.campaignCache.get(id);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    if (cached) this.campaignCache.delete(id);
    const inFlight = this.pending.get(id);
    if (inFlight) return inFlight;

    signal?.throwIfAborted();
    const request = this.readCampaign(id, signal);
    this.pending.set(id, request);
    try {
      const value = await request;
      const now = Date.now();
      for (const [cachedId, entry] of this.campaignCache) {
        if (entry.expiresAt <= now) this.campaignCache.delete(cachedId);
      }
      this.campaignCache.set(id, { expiresAt: now + ContractCampaignReader.CACHE_TTL_MS, value });
      return value;
    } finally {
      this.pending.delete(id);
    }
  }

  private async readCampaign(id: number, signal?: AbortSignal): Promise<ChainCampaign | null> {
    const tx = new TransactionBuilder(new Account(this.source, "0"), {
      fee: "100",
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call("get_campaign", nativeToScVal(id, { type: "u32" })))
      .setTimeout(30)
      .build();
    const sim = await this.rpc.simulate(tx.toXDR(), signal);
    if (sim.error) {
      // Error(Contract, #8) is CampaignNotFound; anything else is a real failure.
      if (/Error\(Contract, #8\)/.test(sim.error)) return null;
      throw new Error(`get_campaign(${id}) simulation failed: ${sim.error}`);
    }
    if (!sim.retval) return null;
    const raw = decodeScVal(sim.retval) as RawCampaign;
    return {
      id: Number(raw.id),
      creator: raw.creator,
      beneficiary: raw.beneficiary,
      token: raw.token,
      goal: raw.goal.toString(),
      raised: raw.raised.toString(),
      deadline: Number(raw.deadline),
      open: raw.open,
      title: typeof raw.title === "string" ? raw.title : null,
      description: typeof raw.description === "string" ? raw.description : null,
    };
  }
}
