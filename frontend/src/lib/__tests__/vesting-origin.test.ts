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
