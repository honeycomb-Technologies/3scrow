import { KoiosProvider } from "@meshsdk/core";
import type { CardanoProvider, EscrowDeployment, ParsedVestingHoldback } from "3scrow-off-chain";
import { readKoiosTransaction } from "./koios.js";

type Provider = Pick<CardanoProvider, "fetchTxInfo">;

async function spentInputs(provider: Provider, hash: string) {
  if (provider instanceof KoiosProvider) return (await readKoiosTransaction(provider, hash))?.inputs ?? [];
  const tx = await provider.fetchTxInfo(hash);
  if (tx.validContract === false || tx.hash !== hash) return [];
  return tx.inputs.flatMap(input => {
    // Blockfrost returns flat inputs even when the SDK declares UTxO.
    const raw = input as unknown as { address: string; tx_hash: string; amount: typeof input.output.amount; reference?: boolean; collateral?: boolean };
    if (raw.reference || raw.collateral) return [];
    return [input.output ? { ...input.output, tx_hash: input.input.txHash } : raw];
  });
}

export async function originatedInVault(
  provider: Provider,
  vault: EscrowDeployment["escrowVault"],
  entry: ParsedVestingHoldback,
): Promise<boolean> {
  let hash = entry.txHash;
  const seen = new Set<string>();
  while (!seen.has(hash)) {
    seen.add(hash);
    const parents = [];
    for (const input of await spentInputs(provider, hash)) {
      if (input.address === vault.address && input.amount?.some(
        a => a.unit.startsWith(vault.policyId) && a.quantity === "1",
      )) return true;
      if (input.address === entry.utxo.output.address) parents.push(input.tx_hash);
    }
    if (parents.length !== 1 || !parents[0]) return false;
    hash = parents[0];
  }
  return false;
}
