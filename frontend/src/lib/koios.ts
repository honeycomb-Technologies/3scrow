import type { KoiosProvider } from "@meshsdk/core";

interface KoiosOutput {
  tx_hash: string;
  payment_addr: { bech32: string };
  value: string;
  asset_list: { policy_id: string; asset_name: string; quantity: string }[];
  inline_datum?: { bytes: string };
}

function fromKoios(o: KoiosOutput) {
  return {
    tx_hash: o.tx_hash,
    address: o.payment_addr.bech32,
    amount: [
      { unit: "lovelace", quantity: o.value },
      ...o.asset_list.map(a => ({ unit: a.policy_id + a.asset_name, quantity: String(a.quantity) })),
    ],
    inline_datum: o.inline_datum?.bytes,
  };
}

// Mesh fetchTxInfo on Koios omits spent inputs. Request them explicitly for both receipt and vesting checks.
export async function readKoiosTransaction(provider: KoiosProvider, hash: string) {
  const [tx] = await provider.post("tx_info", {
    _tx_hashes: [hash], _inputs: true, _assets: true, _scripts: true, _bytecode: true,
  });
  if (tx?.tx_hash !== hash || !tx.block_hash) throw new Error("Unconfirmed transaction");
  if (!tx.plutus_contracts?.length || !tx.plutus_contracts.every(
    (s: { valid_contract: boolean }) => s.valid_contract === true,
  )) return null;
  const inputs: KoiosOutput[] = tx.inputs;
  const outputs: KoiosOutput[] = tx.outputs;
  return { inputs: inputs.map(fromKoios), outputs: outputs.map(fromKoios) };
}
