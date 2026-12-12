import type { UTxO } from "@meshsdk/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { deployPreprod } from "./deploy-preprod.js";
import {
  createWalletFromEnv,
  type EscrowEnv,
  loadEscrowDeployment,
  saveEscrowDeployment,
  signAndSubmit,
  topupOnDevnet,
} from "./node.js";
import { hasBundledBlueprint } from "./types.js";

vi.mock("./node.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("./node.js")>(),
  createWalletFromEnv: vi.fn(),
  resolveNetwork: vi.fn().mockResolvedValue("preprod"),
  topupOnDevnet: vi.fn().mockRejectedValue(new Error("reached first write")),
  signAndSubmit: vi.fn(),
  saveEscrowDeployment: vi.fn(),
}));

const env: EscrowEnv = {
  network: "preprod",
  networkId: 0,
  provider: { kind: "koios", network: "preprod" },
  mnemonic: [],
};

describe.skipIf(!hasBundledBlueprint())("Preprod deployment checks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each<Partial<EscrowEnv>>([
    { network: "mainnet", networkId: 1 },
    { network: "preview" },
    { networkId: 1 },
    { provider: { kind: "blockfrost", projectId: "previewTest" } },
    { provider: { kind: "koios", network: "api" } },
    { provider: { kind: "demeter", network: "preview", url: "https://example.invalid" } },
  ])("rejects an incompatible network or provider before wallet setup (%#)", async (override) => {
    await expect(deployPreprod({ env: { ...env, ...override } })).rejects.toThrow(/requires.*Preprod/);
    expect(createWalletFromEnv).not.toHaveBeenCalled();
  });

  it("rejects a Preprod manifest on Yaci before opening the wallet", async () => {
    await expect(deployPreprod({
      env: { ...env, provider: { kind: "yaci", url: "http://localhost" } },
      deploymentPath: "deployments/preprod.json",
    })).rejects.toThrow(/manifest does not match devnet/);
    expect(createWalletFromEnv).not.toHaveBeenCalled();
  });

  const deployment = loadEscrowDeployment()!;
  function mockProvider() {
    const references = [
      deployment.escrowVault, deployment.midnightGate, deployment.multisigArbiter!,
    ].map((record): UTxO => ({
      input: record.referenceScriptUtxo!,
      output: {
        address: deployment.refScriptHolderAddress,
        amount: [],
        scriptHash: record.scriptHash,
      },
    }));
    const provider = {
      fetchAddressUTxOs: async (address: string) =>
        address === deployment.refScriptHolderAddress ? references : [],
    };
    const wallet = { getChangeAddress: async () => deployment.feeCollectorAddress };
    vi.mocked(createWalletFromEnv).mockResolvedValue({
      wallet, provider,
    } as Awaited<ReturnType<typeof createWalletFromEnv>>);
    return references;
  }

  it.each([0, 1, 2])("rejects stale reference %i before any write", async (index) => {
    const refs = mockProvider();
    refs[index]!.output.scriptHash = refs[(index + 1) % refs.length]!.output.scriptHash;
    await expect(deployPreprod({ env })).rejects.toThrow(/CIP-33 script hash mismatch/);
    expect(topupOnDevnet).not.toHaveBeenCalled();
    expect(signAndSubmit).not.toHaveBeenCalled();
    expect(saveEscrowDeployment).not.toHaveBeenCalled();
  });

  it("rejects mismatched arbiter parameters before any write", async () => {
    mockProvider();
    await expect(deployPreprod({ env, arbiterMembers: ["12".repeat(28)] }))
      .rejects.toThrow(/Deployment script hash differs/);
    expect(topupOnDevnet).not.toHaveBeenCalled();
  });

  it("accepts a new local Yaci deployment", async () => {
    mockProvider();
    await expect(deployPreprod({
      env: { ...env, provider: { kind: "yaci", url: "http://localhost" } },
      deploymentPath: "deployments/nonexistent-yaci-test.json",
    })).rejects.toThrow("reached first write");
  });

  it("accepts matching deployed references and the current blueprint", async () => {
    mockProvider();
    await expect(deployPreprod({ env })).rejects.toThrow("reached first write");
  });
});
