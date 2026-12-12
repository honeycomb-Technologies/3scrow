import type { CardanoProvider, EscrowDeployment, ParsedVestingHoldback } from "3scrow-off-chain";

export async function originatedInVault(
  provider: Pick<CardanoProvider, "fetchTxInfo">,
  vault: EscrowDeployment["escrowVault"],
  entry: ParsedVestingHoldback,
): Promise<boolean> {
  let hash = entry.txHash;
  const seen = new Set<string>();
  while (!seen.has(hash)) {
    seen.add(hash);
    const tx = await provider.fetchTxInfo(hash);
    if (tx.validContract === false || tx.hash !== hash) return false;
    const parents = [];
    for (const input of tx.inputs) {
      // Blockfrost returns flat inputs even when the SDK declares UTxO.
      const raw = input as unknown as { address: string; tx_hash: string; amount: typeof input.output.amount; reference?: boolean; collateral?: boolean };
      if (raw.reference || raw.collateral) continue;
      const address = input.output?.address ?? raw.address;
      const amounts = input.output?.amount ?? raw.amount;
      if (address === vault.address && amounts?.some(
        a => a.unit.startsWith(vault.policyId) && a.quantity === "1",
      )) return true;
      if (address === entry.utxo.output.address) parents.push(input.input?.txHash ?? raw.tx_hash);
    }
    if (parents.length !== 1 || !parents[0]) return false;
    hash = parents[0];
  }
  return false;
}
