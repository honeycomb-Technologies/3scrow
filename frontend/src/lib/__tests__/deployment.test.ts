import { describe, expect, it } from "vitest";
import { deriveDeterministicAttestorKeyPairs } from "3scrow-midnight";
import { canAttest } from "../midnight-store.js";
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
  multisigArbiter: {
    members: ["a".repeat(56), "b".repeat(56), "c".repeat(56)],
    threshold: 2,
    networkId: 0,
    scriptHash: "5".repeat(56),
    rewardAddress: "stake_test17arbiterplaceholder",
    registered: true,
    referenceScriptUtxo: { txHash: "4".repeat(64), outputIndex: 0 },
  },
  vesting: {
    scriptHash: "8".repeat(56),
    address: "addr_test1wvestingplaceholder",
  },
  feeCollectorAddress: "addr_test1qfeecollectorplaceholder",
  refScriptHolderAddress: "addr_test1qrefholderplaceholder",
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
    multisigArbiterRegister: "2".repeat(64),
    multisigArbiterRefScriptDeploy: "4".repeat(64),
  },
  deployedAtIso: "2026-12-10T15:00:00.000Z",
};

describe("Deployment manifest parsing and loading", () => {
  it("treats placeholder manifests as pre-deploy without throwing", () => {
    expect(parseEscrowDeployment({ deployed: false, network: "preprod" })).toBeNull();
    expect(parseEscrowDeployment(null)).toBeNull();
    expect(parseEscrowDeployment({ network: "preprod" })).toBeNull();
  });

  it("parses a full v0.2.0 Preprod EscrowDeployment including feeCollectorAddress, refScriptHolderAddress, and multisigArbiter", () => {
    const parsed = parseEscrowDeployment(SAMPLE_LIVE_DEPLOYMENT);
    expect(parsed).not.toBeNull();
    expect(parsed?.feeCollectorAddress).toBe("addr_test1qfeecollectorplaceholder");
    expect(parsed?.refScriptHolderAddress).toBe("addr_test1qrefholderplaceholder");
    expect(parsed?.multisigArbiter?.scriptHash).toBe("5".repeat(56));
    expect(parsed?.multisigArbiter?.threshold).toBe(2);
    expect(parsed?.multisigArbiter?.referenceScriptUtxo).toEqual({
      txHash: "4".repeat(64),
      outputIndex: 0,
    });
    expect(parsed?.escrowVault.referenceScriptUtxo).toEqual({
      txHash: "e".repeat(64),
      outputIndex: 0,
    });
    expect(parsed?.midnightGate.referenceScriptUtxo).toEqual({
      txHash: "9".repeat(64),
      outputIndex: 0,
    });
    expect(parsed?.txHashes.multisigArbiterRegister).toBe("2".repeat(64));
    expect(parsed?.txHashes.multisigArbiterRefScriptDeploy).toBe("4".repeat(64));
  });

  it("rejects manifests missing v0.2.0 required addresses or containing malformed multisigArbiter", () => {
    const withoutFeeCollector = { ...SAMPLE_LIVE_DEPLOYMENT, feeCollectorAddress: "" };
    expect(parseEscrowDeployment(withoutFeeCollector)).toBeNull();

    const withoutRefHolder = { ...SAMPLE_LIVE_DEPLOYMENT, refScriptHolderAddress: undefined };
    expect(parseEscrowDeployment(withoutRefHolder)).toBeNull();

    const invalidArbiterThreshold = {
      ...SAMPLE_LIVE_DEPLOYMENT,
      multisigArbiter: {
        ...SAMPLE_LIVE_DEPLOYMENT.multisigArbiter!,
        threshold: 5,
      },
    };
    expect(parseEscrowDeployment(invalidArbiterThreshold)).toBeNull();

    const withoutOptionalArbiter = { ...SAMPLE_LIVE_DEPLOYMENT };
    delete withoutOptionalArbiter.multisigArbiter;
    const parsedWithoutArbiter = parseEscrowDeployment(withoutOptionalArbiter);
    expect(parsedWithoutArbiter).not.toBeNull();
    expect(parsedWithoutArbiter?.multisigArbiter).toBeUndefined();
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
      expect(loaded.deployment.feeCollectorAddress).toBe("addr_test1qfeecollectorplaceholder");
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

it("binds test attestations to the registered Preprod gate and its vault", () => {
  const seed = "test-only";
  const attestorPks = deriveDeterministicAttestorKeyPairs(3, seed).map(p => p.publicKeyHex);
  const gate = { ...SAMPLE_LIVE_DEPLOYMENT.midnightGate, attestorPks };
  const deployment = { ...SAMPLE_LIVE_DEPLOYMENT, midnightGate: gate };
  const credential = { kind: "script", hash: gate.scriptHash } as const;
  expect(canAttest(seed, deployment, credential)).toBe(true);
  expect(canAttest("wrong", deployment, credential)).toBe(false);
  expect(canAttest(seed, deployment, { ...credential, hash: "0".repeat(56) })).toBe(false);
  for (const change of [{ registered: false }, { networkId: 1 as const }, { threshold: 3 },
    { escrowScriptHash: "0".repeat(56) }]) {
    expect(canAttest(seed, { ...deployment, midnightGate: { ...gate, ...change } }, credential)).toBe(false);
  }
});
