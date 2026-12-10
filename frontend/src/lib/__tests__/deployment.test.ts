import { describe, expect, it } from "vitest";
import type { EscrowDeployment } from "3scrow-off-chain";

import {
  describeStablecoin,
  FALLBACK_TUSDCX_POLICY_ID,
  getPreDeployDefaults,
  loadDeploymentManifest,
  parseEscrowDeployment,
} from "../deployment.js";

const SAMPLE_LIVE_DEPLOYMENT: EscrowDeployment = {
  network: "preprod",
  networkId: 0,
  settings: {
    seedUtxo: { txHash: "a".repeat(64), outputIndex: 0 },
    authCredential: { kind: "key", hash: "b".repeat(56) },
    applyDelay: 0,
    policyId: "c".repeat(56),
    tokenName: "53455454494e4753",
    address: "addr_test1wsettingsplaceholder",
  },
  escrowVault: {
    scriptHash: "d".repeat(56),
    policyId: "d".repeat(56),
    address: "addr_test1wvaultplaceholder",
    referenceScriptUtxo: { txHash: "e".repeat(64), outputIndex: 0 },
  },
  midnightGate: {
    attestorPks: ["1".repeat(64), "2".repeat(64), "3".repeat(64)],
    threshold: 2,
    networkId: 0,
    escrowScriptHash: "d".repeat(56),
    scriptHash: "f".repeat(56),
    rewardAddress: "stake_test17gateplaceholder",
    registered: true,
    referenceScriptUtxo: { txHash: "9".repeat(64), outputIndex: 0 },
  },
  vesting: {
    scriptHash: "8".repeat(56),
    address: "addr_test1wvestingplaceholder",
  },
  treasuryWallet: {
    walletSettingsSeedUtxo: { txHash: "7".repeat(64), outputIndex: 0 },
    walletSettingsPolicyId: "6".repeat(56),
    walletSettingsAddress: "addr_test1wtwsettings",
    walletSeedUtxo: { txHash: "5".repeat(64), outputIndex: 1 },
    walletTokenName: "337363726f775f7472656173757279",
    walletPolicyId: "4".repeat(56),
    walletAddress: "addr_test1wtreasury",
    admin: { kind: "key", hash: "b".repeat(56) },
    members: ["b".repeat(56)],
    threshold: 1,
  },
  stablecoins: {
    officialUsdcx: {
      policyId: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66",
      assetName: "5553444378",
    },
    testUsdcx: {
      policyId: FALLBACK_TUSDCX_POLICY_ID,
      assetName: "745553444378",
    },
  },
  txHashes: {
    protocolSettingsLaunch: "a".repeat(64),
    escrowRefScriptDeploy: "e".repeat(64),
    midnightGateRefScriptDeploy: "9".repeat(64),
  },
  deployedAtIso: "2026-12-10T15:00:00.000Z",
};

describe("Deployment manifest parsing and loading", () => {
  it("treats placeholder manifests as pre-deploy without throwing", () => {
    expect(parseEscrowDeployment({ deployed: false, network: "preprod" })).toBeNull();
    expect(parseEscrowDeployment(null)).toBeNull();
    expect(parseEscrowDeployment({ network: "preprod" })).toBeNull();
  });

  it("parses a full Preprod EscrowDeployment including CIP-33 reference scripts", () => {
    const parsed = parseEscrowDeployment(SAMPLE_LIVE_DEPLOYMENT);
    expect(parsed).not.toBeNull();
    expect(parsed?.escrowVault.referenceScriptUtxo).toEqual({
      txHash: "e".repeat(64),
      outputIndex: 0,
    });
    expect(parsed?.midnightGate.referenceScriptUtxo).toEqual({
      txHash: "9".repeat(64),
      outputIndex: 0,
    });
    expect(parsed?.midnightGate.threshold).toBe(2);
  });

  it("loads live manifests and degrades cleanly to pre-deploy on 404 or placeholder JSON", async () => {
    const okFetch = (async () =>
      new Response(JSON.stringify(SAMPLE_LIVE_DEPLOYMENT), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const loaded = await loadDeploymentManifest("/preprod.deployment.json", okFetch);
    expect(loaded.status).toBe("loaded");
    if (loaded.status === "loaded") {
      expect(loaded.deployment.escrowVault.address).toBe("addr_test1wvaultplaceholder");
    }

    const placeholderFetch = (async () =>
      new Response(JSON.stringify({ deployed: false, network: "preprod" }), {
        status: 200,
      })) as typeof fetch;
    const preDeploy = await loadDeploymentManifest("/preprod.deployment.json", placeholderFetch);
    expect(preDeploy.status).toBe("pre-deploy");

    const notFoundFetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
    const missing = await loadDeploymentManifest("/preprod.deployment.json", notFoundFetch);
    expect(missing.status).toBe("pre-deploy");
    expect(missing.defaults.testUsdcx.policyId).toBe(FALLBACK_TUSDCX_POLICY_ID);
  });

  it("recognizes Preprod tUSDCx and Official Preprod USDCx descriptors", () => {
    const defaults = getPreDeployDefaults();
    expect(
      describeStablecoin(
        { policyId: FALLBACK_TUSDCX_POLICY_ID, assetName: "745553444378" },
        defaults,
      ).symbol,
    ).toBe("tUSDCx");
    expect(
      describeStablecoin(
        {
          policyId: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66",
          assetName: "5553444378",
        },
        defaults,
      ).symbol,
    ).toBe("USDCx");
  });
});
