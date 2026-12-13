import { KoiosProvider } from "@meshsdk/core";
import {
  assetClassUnit, credentialsEqual, decodeEscrowDatum, decodePayoutTag, decodeVestingDatum,
  ROLE_BROKER, ROLE_BUYER, ROLE_SELLER, ROLE_TREASURY, TERMINAL_MILESTONE_IDX,
  type CardanoProvider, type EscrowDeployment,
} from "3scrow-off-chain";
import { readKoiosTransaction } from "./koios.js";
import type { PreDeployDefaults } from "./deployment.js";
import type { DealParties } from "./deal-actions.js";

export interface Receipt {
  parties: DealParties;
  disputed: boolean;
  hash: string;
  dealId: string;
  symbol: string;
  total: bigint;
  payments: { role: string; amount: bigint }[];
  deposit: bigint;
  inspectionPeriodMs: number;
  holdbackDurationMs: number;
  requireMidnightKyc: boolean;
}

type Vault = Pick<EscrowDeployment["escrowVault"], "address" | "policyId">;
interface Output {
  address: string;
  amount: { unit: string; quantity: string }[];
  inline_datum?: string;
  reference?: boolean;
  collateral?: boolean;
}

function quantity(output: Output, unit: string) {
  return BigInt(output.amount.find(a => a.unit === unit)?.quantity ?? 0);
}

function settlement(
  hash: string, vault: Vault, defaults: PreDeployDefaults, inputs: Output[], outputs: Output[],
): Receipt | null {
  const input = inputs.find(i => !i.reference && !i.collateral && i.address === vault.address &&
    i.amount.some(a => a.unit.startsWith(vault.policyId) && a.quantity === "1"));
  if (!input?.inline_datum) return null;
  const deal = decodeEscrowDatum(input.inline_datum, 0);
  const beacon = vault.policyId + deal.dealId;
  if (quantity(input, beacon) !== 1n || outputs.some(o => quantity(o, beacon) !== 0n)) return null;

  const unit = assetClassUnit(deal.stablecoin);
  const token = [defaults.testUsdcx, defaults.officialUsdcx].find(t => t.unit === unit);
  const total = quantity(input, unit);
  if (!token || total <= 0n) return null;

  const roles = {
    [ROLE_SELLER]: ["Seller", deal.sellerAddress],
    [ROLE_BUYER]: ["Buyer", deal.buyerAddress],
    [ROLE_BROKER]: ["Broker", deal.broker?.address],
    [ROLE_TREASURY]: ["Protocol", deal.feeTreasury],
  } as const;
  const payments: Receipt["payments"] = [];
  const seen = new Set<string>();
  let deposit = 0n;
  for (const output of outputs) {
    if (output.collateral || !output.inline_datum) continue;
    const amount = quantity(output, unit);
    if (output.address === defaults.vesting.address) {
      const hold = decodeVestingDatum(output.inline_datum);
      if (deal.holdbackBps > 0 && amount > 0n && credentialsEqual(hold.beneficiary, deal.seller) &&
        credentialsEqual(hold.locker, deal.buyer) &&
        hold.vesting.some(a => assetClassUnit(a) === unit && a.total === amount)) {
        payments.push({ role: "Vesting", amount });
      }
      continue;
    }
    if (!Object.values(roles).some(([, address]) => address === output.address)) continue;
    const tag = decodePayoutTag(output.inline_datum);
    if (tag.dealId !== deal.dealId || tag.milestoneIdx !== TERMINAL_MILESTONE_IDX) continue;
    const [role, address] = roles[tag.roleTag];
    if (address !== output.address || seen.has(role)) return null;
    seen.add(role);
    if (tag.roleTag === ROLE_BUYER) deposit = quantity(output, "lovelace");
    if (amount > 0n) payments.push({ role, amount });
  }
  if (deposit < deal.minAdaLovelace || payments.reduce((sum, p) => sum + p.amount, 0n) !== total) return null;
  return {
    hash, dealId: deal.dealId, total, symbol: token.symbol, payments, deposit,
    parties: { buyer: deal.buyer, seller: deal.seller, arbiter: deal.arbiter, broker: deal.broker },
    disputed: deal.status.kind === "Disputed",
    inspectionPeriodMs: deal.inspectionPeriodMs, holdbackDurationMs: deal.holdbackDurationMs,
    requireMidnightKyc: deal.requireMidnightKyc,
  };
}

export const historyLimit = 8;

export function createSettlementReader(
  provider: Pick<CardanoProvider, "get">, vault: Vault, defaults: PreDeployDefaults,
) {
  const cache = new Map<string, Receipt | null>();

  async function read(hash: string) {
    if (provider instanceof KoiosProvider) {
      const tx = await readKoiosTransaction(provider, hash);
      return tx && settlement(hash, vault, defaults, tx.inputs, tx.outputs);
    }
    const utxos = await provider.get("txs/" + hash + "/utxos");
    if (utxos.hash !== hash) throw new Error("Transaction mismatch");
    const receipt = settlement(hash, vault, defaults, utxos.inputs, utxos.outputs);
    if (!receipt) return null;
    const tx = await provider.get("txs/" + hash);
    if (tx.hash !== hash || !tx.block || tx.valid_contract !== true) throw new Error("Unconfirmed settlement");
    return receipt;
  }

  return async (signal: AbortSignal, pages = 1) => {
    const hashes = new Set<string>();
    let incomplete = false;
    let hasMore = false;
    for (let page = 1; page <= pages; page++) {
      signal.throwIfAborted();
      try {
        const history = provider instanceof KoiosProvider
          ? await provider.post(`address_txs?order=block_height.desc&limit=${historyLimit}&offset=${(page - 1) * historyLimit}`,
            { _addresses: [vault.address] })
          : await provider.get(`addresses/${vault.address}/transactions?order=desc&count=${historyLimit}&page=${page}`);
        if (!Array.isArray(history)) throw new Error("Invalid transaction history");
        for (const { tx_hash } of history.slice(0, historyLimit)) {
          if (typeof tx_hash === "string" && /^[0-9a-f]{64}$/.test(tx_hash)) hashes.add(tx_hash);
          else incomplete = true;
        }
        hasMore = history.length >= historyLimit;
        if (!hasMore) break;
      } catch {
        incomplete = true;
        hasMore = false;
        break;
      }
    }
    const receipts: Receipt[] = [];
    for (const hash of hashes) {
      signal.throwIfAborted();
      try {
        let receipt = cache.get(hash);
        if (receipt === undefined) {
          receipt = await read(hash);
          cache.set(hash, receipt);
        }
        if (receipt) receipts.push(receipt);
      } catch {
        incomplete = true;
      }
    }
    for (const hash of cache.keys()) if (!hashes.has(hash)) cache.delete(hash);
    return { receipts, incomplete, hasMore, scanned: hashes.size };
  };
}
