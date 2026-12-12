import { KoiosProvider } from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";
import type { EscrowDeployment, ParsedVestingHoldback } from "3scrow-off-chain";
import { originatedInVault } from "../vesting-origin.js";

const vault = { address: "vault", policyId: "policy" } as EscrowDeployment["escrowVault"];
const entry = { txHash: "claim", utxo: { output: { address: "shared" } } } as ParsedVestingHoldback;
const escrowInput = { address: "vault", amount: [{ unit: "policybeacon", quantity: "1" }] };

function origin(...inputs: unknown[]) {
  const fetchTxInfo = vi.fn().mockImplementation(async (hash: string) => ({
    hash,
    inputs: hash === "claim"
      ? [{ output: { address: "shared" }, input: { txHash: "original" } }]
      : inputs,
  }));
  return originatedInVault({ fetchTxInfo }, vault, entry);
}

describe("Shared vesting contract", () => {
  it("requests spent Koios inputs and checks the scripts at each step", async () => {
    const provider = new KoiosProvider("preprod");
    const first = {
      payment_addr: { bech32: "vault" }, value: "1", tx_hash: "funding",
      asset_list: [{ policy_id: "policy", asset_name: "beacon", quantity: "1" }],
    };
    const claim = { ...first, payment_addr: { bech32: "shared" }, tx_hash: "original", asset_list: [] };
    const script = { valid_contract: true };
    const post = vi.spyOn(provider, "post").mockImplementation(async (_, body) => {
      const [hash] = (body as { _tx_hashes: string[] })._tx_hashes;
      return [{
        block_hash: "block", tx_hash: hash, plutus_contracts: [script],
        inputs: [hash === "claim" ? claim : first], outputs: [],
      }];
    });
    expect(await originatedInVault(provider, vault, entry)).toBe(true);
    expect(post).toHaveBeenCalledWith("tx_info", expect.objectContaining({
      _tx_hashes: ["original"], _inputs: true, _assets: true, _scripts: true,
    }));
    script.valid_contract = false;
    expect(await originatedInVault(provider, vault, entry)).toBe(false);
    post.mockResolvedValueOnce([{ tx_hash: "other", block_hash: "block" }]);
    await expect(originatedInVault(provider, vault, entry)).rejects.toThrow("Unconfirmed");
  });

  it("follows an earlier partial claim to a vault input with a beacon", async () => {
    expect(await origin(escrowInput)).toBe(true);
  });

  it("excludes unrelated locks, reference inputs and cycles", async () => {
    expect(await origin({ ...escrowInput, address: "other" })).toBe(false);
    expect(await origin({ ...escrowInput, amount: [] })).toBe(false);
    expect(await origin({ ...escrowInput, reference: true })).toBe(false);
    expect(await origin({ address: "shared", tx_hash: "claim" })).toBe(false);
  });
});
