import { KoiosProvider } from "@meshsdk/core";
import {
  assetClassUnit, credentialsEqual, decodeEscrowDatum, decodePayoutTag, decodeVestingDatum,
  ROLE_BROKER, ROLE_BUYER, ROLE_SELLER, ROLE_TREASURY, TERMINAL_MILESTONE_IDX,
  type CardanoProvider, type EscrowDeployment,
} from "3scrow-off-chain";
import { readKoiosTransaction } from "./koios.js";
import type { PreDeployDefaults } from "./deployment.js";

interface FeaturedSettlement {
  name: string;
  checkout?: {
    dealId: string;
    midnightTermsHash?: string;
    steps: { Create: string; Fund: string; Deliver: string };
  };
}

export const featured = new Map<string, FeaturedSettlement>([
  ["4a0c322498a3caa1b56e6e2c6ec702d0db493fa6f0c419724e184988291af7db", {
    name: "VESPR checkout with Midnight KYC",
    checkout: {
      dealId: "14ff027db72a0bdd2657cc37ec80dbcd44512f3e4101490844cb6b0cce58aac4",
      midnightTermsHash: "6ea90ac523092d79b33c63dac7034e84c7316da00aa9fe9bbe67d21d03725a1b",
      steps: {
        Create: "09a47905922f447a5977025455dc866f9af72b16289665013b88344d72763d3e",
        Fund: "3a31c88714a9f2fe8b4c5363f23d3cb5afbc1017c16f3960d10da56a86508542",
        Deliver: "a3e3212ad7f1effc7e5f61bcadead50e1edd2a357567bff0ae2155ff098e1ed4",
      },
    },
  }],
  ["277f9c8d836c5efa348d9a0a1c06ec56b037225e1be348feb65cf0deb1ba778a", {
    name: "VESPR Preprod checkout",
    checkout: {
      dealId: "d8126b6026cd13eeb1f316badf093b062d95395145ac34792ec35618f9b1524c",
      steps: {
        Create: "925ecffebb0c9c919416e7ace7bddef0d4f79f51746317b87c8e6339a72002ba",
        Fund: "ef7084f74a01442416bdd7143e8c06dce9fd1225b7f333b4cebc15ac514a591a",
        Deliver: "561afa0b386c20655a017df09c9c0b1afeb189fcffbf3758397e68c667e32c2e",
      },
    },
  }],
  ["ee8862a79a3a6a0618916650f0beaba3701e3c1a698d75b889754112c1b8c10a", { name: "Mutual split" }],
  ["f1c3bc8d20d5fe125494277a513f17583bc11812d3ec2a0966203e91290aacfa", { name: "Final release with vesting" }],
]);

export interface Receipt {
  hash: string;
  dealId: string;
  symbol: string;
  total: bigint;
  payments: { role: string; amount: bigint }[];
  deposit: bigint;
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
  const checkout = featured.get(hash)?.checkout;
  if (checkout && (deal.dealId !== checkout.dealId ||
    deal.requireMidnightKyc !== Boolean(checkout.midnightTermsHash) ||
    (checkout.midnightTermsHash && deal.termsHash !== checkout.midnightTermsHash))) return null;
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
  return { hash, dealId: deal.dealId, total, symbol: token.symbol, payments, deposit };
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

  return async (signal: AbortSignal) => {
    const hashes = new Set<string>();
    let incomplete = false;
    try {
      const history = provider instanceof KoiosProvider
        ? await provider.post("address_txs?order=block_height.desc&limit=" + historyLimit, { _addresses: [vault.address] })
        : await provider.get("addresses/" + vault.address + "/transactions?order=desc&count=" + historyLimit);
      for (const { tx_hash } of history.slice(0, historyLimit)) {
        if (typeof tx_hash === "string" && /^[0-9a-f]{64}$/.test(tx_hash)) hashes.add(tx_hash);
      }
    } catch {
      incomplete = true;
    }
    for (const hash of featured.keys()) hashes.add(hash);
    const receipts: Receipt[] = [];
    for (const hash of hashes) {
      signal.throwIfAborted();
      try {
        let receipt = cache.get(hash);
        if (receipt === undefined) {
          receipt = await read(hash);
          if (receipt || !featured.has(hash)) cache.set(hash, receipt);
        }
        if (receipt) receipts.push(receipt);
        else if (featured.has(hash)) incomplete = true;
      } catch {
        incomplete = true;
      }
    }
    for (const hash of cache.keys()) if (!hashes.has(hash)) cache.delete(hash);
    return { receipts, incomplete };
  };
}
