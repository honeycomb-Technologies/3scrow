import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type BuiltTx,
  deserializeAddress,
  deserializeDatum,
  mConStr0,
  MeshWallet,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import {
  authorizationParts,
  nftNameFromRef,
  SETTINGS_TOKEN_NAME,
  settingsDatumToData,
  spendingWindowStateToData,
  vestingDatumToData,
  type WalletDatum,
  walletDatumToData,
} from "@contracts-library/meshjs";
import {
  blake2b256Hex,
  buildKycMerkleTree,
  computePartyCommitment,
  deriveDeterministicAttestorKeyPairs,
  generateViewingKey,
  hexToBytes,
  MidnightPrivacyEngine,
} from "3scrow-midnight";
import { describe, expect, it } from "vitest";

import {
  buildMultisigArbiterAuthorizer,
  decodeWalletDatum,
  DEFAULT_ARBITER_TOKEN_NAME,
  DEFAULT_TREASURY_TOKEN_NAME,
  deriveMultisigArbiter,
  deriveSmartWalletInfo,
  multisigArbiterAuthorizationParts,
} from "./arbiter-panel.js";
import {
  DEFAULT_DEVNET_APPLY_DELAY_MS,
  DEFAULT_MAINNET_APPLY_DELAY_MS,
  DEFAULT_PREPROD_APPLY_DELAY_MS,
  resolveDefaultApplyDelayMs,
  resolveDeployAttestorPks,
} from "./deploy-preprod.js";
import {
  computeBoundedValidityWindow,
  deriveEscrowScripts,
  EscrowContract,
} from "./escrow.js";
import * as midnightGateModule from "./midnight-gate.js";
import {
  buildMidnightGateAuthorizer,
  deriveMidnightGate,
} from "./midnight-gate.js";
import { loadEnv, waitForTx } from "./node.js";
import {
  decodeProtocolSettingsUtxo,
  settingsDeploymentFromKey,
  settingsRefFor,
} from "./settings.js";
import {
  formatStablecoinUnits,
  getTestStablecoinInfo,
  OFFICIAL_MAINNET_USDCX,
  OFFICIAL_MAINNET_USDM,
  OFFICIAL_PREPROD_USDCX,
  parseStablecoinUnits,
  TEST_STABLECOIN_ASSET_NAME,
} from "./stablecoin-faucet.js";
import {
  ACTION_DISPUTE_VERDICT,
  ACTION_KYC_COMPLIANCE,
  addressToData,
  assetClassToData,
  type BrokerConfig,
  bundledBlueprint,
  calcDisputeSplit,
  calcFinalSplit,
  calcMilestoneSplit,
  calcMutualSplit,
  type CardanoProvider,
  computeDealId,
  decodeAddress,
  decodeAssetClass,
  decodeEscrowDatum,
  decodeEscrowMintRedeemer,
  decodeEscrowSpendRedeemer,
  decodeMidnightGateRedeemer,
  decodePayoutTag,
  decodeProtocolSettings,
  type EscrowConfig,
  type EscrowDatum,
  type EscrowMintRedeemer,
  type EscrowSpendRedeemer,
  escrowDatumToData,
  escrowMintRedeemerToData,
  escrowSpendRedeemerToData,
  getBundledValidators,
  HOLDBACK_RECOVERY_BUFFER_MS,
  isStakeCredentialRegistered,
  MAX_TX_WINDOW_MS,
  type MidnightGateRedeemer,
  midnightGateRedeemerToData,
  MIN_ESCROW_ADA,
  type PayoutTag,
  payoutTagToData,
  type PlutusJson,
  protocolSettingsToData,
  ROLE_BROKER,
  ROLE_BUYER,
  ROLE_SELLER,
  ROLE_TREASURY,
  TERMINAL_MILESTONE_IDX,
} from "./types.js";
import {
  buildHoldbackDatum,
  buildHoldbackOutputParts,
  decodeVestingDatum,
  getVestingScriptInfo,
} from "./vesting-holdback.js";

const KEY_A = "11".repeat(28);
const KEY_B = "22".repeat(28);
const KEY_C = "33".repeat(28);
const SCRIPT_A = "aa".repeat(28);
const SCRIPT_B = "bb".repeat(28);
const HASH_32_A = "ab".repeat(32);
const HASH_32_B = "cd".repeat(32);
const HASH_32_C = "ef".repeat(32);
const SIG_64 = "99".repeat(64);

const ADDR_BUYER = serializeAddressObj(pubKeyAddress(KEY_A, KEY_C, false), 0);
const ADDR_SELLER = serializeAddressObj(pubKeyAddress(KEY_B, KEY_C, false), 0);
const ADDR_BROKER = serializeAddressObj(pubKeyAddress(KEY_C), 0);
const ADDR_FEE_COLLECTOR = serializeAddressObj(pubKeyAddress(KEY_C), 0);

describe("computeDealId CBOR/Blake2b parity with Aiken", () => {
  it("matches exact Plutus V3 OutputReference CBOR tag 121 Blake2b-256 and ContractsLibrary nftNameFromRef", () => {
    const txHash = "0123456789abcdef".repeat(4);
    const outputIndex = 2;

    const expectedCborHex = `d8799f5820${txHash}02ff`;
    const meshCborHex = serializeData(mConStr0([txHash, outputIndex]), "Mesh");
    expect(meshCborHex).toBe(expectedCborHex);

    const expectedHash = blake2b256Hex(hexToBytes(expectedCborHex));
    const dealId = computeDealId(txHash, outputIndex);
    expect(dealId).toBe(expectedHash);
    expect(dealId).toBe(nftNameFromRef({ txHash, outputIndex }));
    expect(dealId).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects malformed txHash or negative outputIndex", () => {
    expect(() => computeDealId("abcd", 0)).toThrow();
    expect(() => computeDealId(HASH_32_A, -1)).toThrow();
  });
});

describe("Plutus Data round-trips (v0.2.0 schema)", () => {
  it("round-trips all 6 Cardano address forms on testnet and mainnet", () => {
    for (const networkId of [0, 1] as const) {
      const addresses = [
        serializeAddressObj(pubKeyAddress(KEY_A), networkId),
        serializeAddressObj(pubKeyAddress(KEY_A, KEY_B, false), networkId),
        serializeAddressObj(pubKeyAddress(KEY_A, SCRIPT_A, true), networkId),
        serializeAddressObj(scriptAddress(SCRIPT_A), networkId),
        serializeAddressObj(scriptAddress(SCRIPT_A, KEY_B, false), networkId),
        serializeAddressObj(scriptAddress(SCRIPT_A, SCRIPT_B, true), networkId),
      ];
      for (const addr of addresses) {
        const cbor = serializeData(addressToData(addr), "Mesh");
        const decoded = decodeAddress(deserializeDatum<PlutusJson>(cbor), networkId);
        expect(decoded).toBe(addr);
      }
    }
  });

  it("encodes ProtocolSettings as single-field Constr(0, [EscrowConfig]) for settings_typed", () => {
    const config: EscrowConfig = {
      paused: false,
      protocolFeeBps: 40,
      feeTreasury: ADDR_FEE_COLLECTOR,
      allowedStablecoins: [
        {
          policyId: OFFICIAL_PREPROD_USDCX.policyId,
          assetName: OFFICIAL_PREPROD_USDCX.assetName,
        },
      ],
      midnightGate: { kind: "script", hash: SCRIPT_B },
      minInspectionMs: 60_000,
      disputeTimeoutMs: 604_800_000,
      vestingScriptHash: getVestingScriptInfo(0).scriptHash,
    };

    const data = protocolSettingsToData({ config });
    const cbor = serializeData(data, "Mesh");
    const raw = deserializeDatum<PlutusJson>(cbor);
    expect(Number(raw.constructor)).toBe(0);
    expect(raw.fields?.length).toBe(1);

    expect(decodeProtocolSettings(cbor, 0)).toEqual({ config });

    const nextConfig: EscrowConfig = { ...config, paused: true, protocolFeeBps: 100 };
    const settingsDatumCbor = serializeData(
      settingsDatumToData({
        current: protocolSettingsToData({ config }),
        next: protocolSettingsToData({ config: nextConfig }),
        nextApply: 1_800_000_000_000,
      }),
      "Mesh",
    );
    const decodedUtxo = decodeProtocolSettingsUtxo(settingsDatumCbor, 0);
    expect(decodedUtxo.state.current).toEqual(config);
    expect(decodedUtxo.state.pending).toEqual({
      config: nextConfig,
      applyAfter: 1_800_000_000_000,
    });
  });

  it("round-trips AssetClass and PayoutTag including negative terminal milestone index", () => {
    const asset = {
      policyId: OFFICIAL_PREPROD_USDCX.policyId,
      assetName: OFFICIAL_PREPROD_USDCX.assetName,
    };
    const assetCbor = serializeData(assetClassToData(asset), "Mesh");
    expect(decodeAssetClass(deserializeDatum<PlutusJson>(assetCbor))).toEqual(asset);

    const tags: PayoutTag[] = [
      { dealId: HASH_32_A, milestoneIdx: 0, roleTag: ROLE_SELLER },
      { dealId: HASH_32_A, milestoneIdx: TERMINAL_MILESTONE_IDX, roleTag: ROLE_BUYER },
      { dealId: HASH_32_A, milestoneIdx: 2, roleTag: ROLE_BROKER },
      { dealId: HASH_32_A, milestoneIdx: TERMINAL_MILESTONE_IDX, roleTag: ROLE_TREASURY },
    ];
    for (const tag of tags) {
      const cbor = serializeData(payoutTagToData(tag), "Mesh");
      expect(decodePayoutTag(cbor)).toEqual(tag);
    }
  });

  it("round-trips full 23-field v0.2.0 EscrowDatum with per-milestone deadlines, snapshotted settings, and Disputed.wasDelivered", () => {
    const vestingHash = getVestingScriptInfo(0).scriptHash;
    const baseDatum: EscrowDatum = {
      dealId: HASH_32_A,
      buyer: { kind: "key", hash: KEY_A },
      buyerAddress: ADDR_BUYER,
      seller: { kind: "key", hash: KEY_B },
      sellerAddress: ADDR_SELLER,
      arbiter: { kind: "script", hash: SCRIPT_A },
      broker: { address: ADDR_BROKER, feeBps: 250 },
      stablecoin: {
        policyId: OFFICIAL_PREPROD_USDCX.policyId,
        assetName: OFFICIAL_PREPROD_USDCX.assetName,
      },
      totalAmount: 10_000_000_000n,
      milestones: [
        {
          amount: 4_000_000_000n,
          specHash: HASH_32_B,
          deadline: 1_900_000_000_000,
          released: false,
        },
        {
          amount: 6_000_000_000n,
          specHash: HASH_32_C,
          deadline: 1_905_000_000_000,
          released: false,
        },
      ],
      currentMilestone: 0,
      inspectionPeriodMs: 86_400_000,
      holdbackBps: 2000,
      holdbackDurationMs: 2_592_000_000,
      requireMidnightKyc: true,
      termsHash: HASH_32_C,
      minAdaLovelace: MIN_ESCROW_ADA,
      protocolFeeBps: 40,
      feeTreasury: ADDR_FEE_COLLECTOR,
      midnightGate: { kind: "script", hash: SCRIPT_B },
      disputeTimeoutMs: 604_800_000,
      vestingScriptHash: vestingHash,
      status: { kind: "AwaitingFunding" },
    };

    const variants: EscrowDatum[] = [
      baseDatum,
      {
        ...baseDatum,
        broker: null,
        status: {
          kind: "Funded",
          fundedAt: 1_750_000_000_000,
          deliveredAt: null,
          deliveryHash: null,
        },
      },
      {
        ...baseDatum,
        milestones: [
          {
            amount: 4_000_000_000n,
            specHash: HASH_32_B,
            deadline: 1_900_000_000_000,
            released: true,
          },
          {
            amount: 6_000_000_000n,
            specHash: HASH_32_C,
            deadline: 1_905_000_000_000,
            released: false,
          },
        ],
        currentMilestone: 1,
        status: {
          kind: "Funded",
          fundedAt: 1_750_000_000_000,
          deliveredAt: 1_750_100_000_000,
          deliveryHash: HASH_32_B,
        },
      },
      {
        ...baseDatum,
        status: {
          kind: "Disputed",
          disputedAt: 1_750_200_000_000,
          raisedByBuyer: true,
          wasDelivered: false,
          evidenceRoot: HASH_32_A,
        },
      },
      {
        ...baseDatum,
        status: {
          kind: "Disputed",
          disputedAt: 1_750_300_000_000,
          raisedByBuyer: false,
          wasDelivered: true,
          evidenceRoot: HASH_32_B,
        },
      },
    ];

    for (const datum of variants) {
      const cbor = serializeData(escrowDatumToData(datum), "Mesh");
      const raw = deserializeDatum<PlutusJson>(cbor);
      expect(Number(raw.constructor)).toBe(0);
      expect(raw.fields?.length).toBe(23);
      expect(decodeEscrowDatum(cbor, 0)).toEqual(datum);
    }
  });

  it("round-trips every EscrowMintRedeemer, EscrowSpendRedeemer (Constr 0..10), and MidnightGateRedeemer", () => {
    const mintRedeemers: EscrowMintRedeemer[] = [
      { kind: "CreateDeal", seedUtxo: { txHash: HASH_32_A, outputIndex: 4 } },
      { kind: "BurnDeal", dealId: HASH_32_B },
    ];
    for (const r of mintRedeemers) {
      expect(decodeEscrowMintRedeemer(serializeData(escrowMintRedeemerToData(r), "Mesh"))).toEqual(r);
    }

    const spendRedeemers: EscrowSpendRedeemer[] = [
      { kind: "FundEscrow" },
      { kind: "CancelUnfunded" },
      { kind: "MarkDelivered", deliveryHash: HASH_32_A },
      { kind: "ApproveMilestone" },
      { kind: "ApproveFinal" },
      { kind: "AutoRelease" },
      { kind: "RaiseDispute", evidenceRoot: HASH_32_B },
      { kind: "ResolveDispute", buyerBps: 7000, sellerBps: 3000, verdictHash: HASH_32_C },
      { kind: "MutualOverride", buyerBps: 10_000, sellerBps: 0 },
      { kind: "TimeoutRefund" },
      { kind: "ArbiterTimeoutFallback" },
    ];
    for (const r of spendRedeemers) {
      expect(
        decodeEscrowSpendRedeemer(serializeData(escrowSpendRedeemerToData(r), "Mesh")),
      ).toEqual(r);
    }

    const gateRedeemer: MidnightGateRedeemer = {
      dealId: HASH_32_A,
      actionCode: ACTION_DISPUTE_VERDICT,
      termsHash: HASH_32_B,
      payloadHash: HASH_32_C,
      signatures: [
        { pkIndex: 0, signatureHex: SIG_64 },
        { pkIndex: 2, signatureHex: SIG_64 },
      ],
    };
    expect(
      decodeMidnightGateRedeemer(serializeData(midnightGateRedeemerToData(gateRedeemer), "Mesh")),
    ).toEqual(gateRedeemer);
  });

  it("round-trips ContractsLibrary VestingDatum holdback structure", () => {
    const startTime = 1_760_000_000_000;
    const holdbackDurationMs = 86_400_000;
    const datum = buildHoldbackDatum({
      seller: { kind: "key", hash: KEY_B },
      buyer: { kind: "key", hash: KEY_A },
      stablecoin: {
        policyId: OFFICIAL_PREPROD_USDCX.policyId,
        assetName: OFFICIAL_PREPROD_USDCX.assetName,
      },
      holdbackAmount: 1_200_000_000n,
      startTime,
      holdbackDurationMs,
    });
    expect(datum.endTime).toBe(startTime + holdbackDurationMs);
    expect(datum.recoveryTime).toBe(
      startTime + holdbackDurationMs + HOLDBACK_RECOVERY_BUFFER_MS,
    );
    const cbor = serializeData(vestingDatumToData(datum), "Mesh");
    expect(decodeVestingDatum(cbor)).toEqual(datum);

    const { parts, targetAddress } = buildHoldbackOutputParts({
      vestingScriptHash: getVestingScriptInfo(0).scriptHash,
      seller: datum.beneficiary,
      buyer: datum.locker,
      stablecoin: {
        policyId: OFFICIAL_PREPROD_USDCX.policyId,
        assetName: OFFICIAL_PREPROD_USDCX.assetName,
      },
      holdbackAmount: 1_200_000_000n,
      startTime,
      holdbackDurationMs,
      networkId: 0,
    });
    expect(parts.length).toBe(1);
    expect(targetAddress).toBe(getVestingScriptInfo(0).address);
  });

  it("decodes live SmartWallet WalletDatum preserving non-zero spendingWindow state and depositors byte-for-byte", () => {
    const liveDatum: WalletDatum = {
      spenders: [
        { scriptHash: SCRIPT_A, data: 0 },
        {
          scriptHash: SCRIPT_B,
          data: spendingWindowStateToData({ lastUpper: 1_775_000_123_000 }),
        },
      ],
      depositors: [
        { scriptHash: KEY_C, data: mConStr0(["deadbeef", 42]) },
      ],
    };
    const originalCbor = serializeData(walletDatumToData(liveDatum), "Mesh");
    const decoded = decodeWalletDatum(originalCbor);
    expect(decoded.spenders.length).toBe(2);
    expect(decoded.depositors.length).toBe(1);
    expect(decoded.depositors[0]!.scriptHash).toBe(KEY_C);
    const reencodedCbor = serializeData(walletDatumToData(decoded), "Mesh");
    expect(reencodedCbor).toBe(originalCbor);
  });
});

describe("Exact integer split math parity with on-chain/lib/threescrow/value.ak", () => {
  const broker: BrokerConfig = { address: ADDR_BROKER, feeBps: 250 };

  it("handles ceiling fees and exact gross == 1 cap without underflow", () => {
    const normal = calcMilestoneSplit(4_000_000_000n, 40, broker);
    expect(normal).toEqual({
      protocolFee: 16_000_000n,
      brokerFee: 100_000_000n,
      sellerNet: 3_884_000_000n,
    });
    expect(normal.protocolFee + normal.brokerFee + normal.sellerNet).toBe(4_000_000_000n);

    expect(calcMilestoneSplit(1n, 40, broker)).toEqual({
      protocolFee: 1n,
      brokerFee: 0n,
      sellerNet: 0n,
    });
    expect(calcMilestoneSplit(2n, 40, broker)).toEqual({
      protocolFee: 1n,
      brokerFee: 1n,
      sellerNet: 0n,
    });
  });

  it("computes final split with 20% linear-vesting holdback accurately", () => {
    const split = calcFinalSplit(6_000_000_000n, 40, broker, 2000);
    expect(split).toEqual({
      protocolFee: 24_000_000n,
      brokerFee: 150_000_000n,
      holdbackAmount: 1_165_200_000n,
      immediateSeller: 4_660_800_000n,
    });
    expect(
      split.protocolFee + split.brokerFee + split.holdbackAmount + split.immediateSeller,
    ).toBe(6_000_000_000n);

    expect(calcFinalSplit(1n, 40, broker, 2000)).toEqual({
      protocolFee: 1n,
      brokerFee: 0n,
      holdbackAmount: 0n,
      immediateSeller: 0n,
    });
  });

  it("conserves value exactly in dispute splits and mutual splits (including 50/50 post-delivery arbiter timeout)", () => {
    const dispute = calcDisputeSplit(5_000_000_000n, 40, { address: ADDR_BROKER, feeBps: 100 }, 7000);
    expect(
      dispute.protocolFee + dispute.brokerFee + dispute.buyerShare + dispute.sellerNet,
    ).toBe(5_000_000_000n);
    expect(dispute.protocolFee).toBe(20_000_000n);
    expect(dispute.buyerShare).toBe(3_486_000_000n);
    expect(dispute.brokerFee).toBe(14_940_000n);
    expect(dispute.sellerNet).toBe(1_479_060_000n);

    const fullRefund = calcMutualSplit(5_000_000_000n, 40, broker, 10_000);
    expect(fullRefund).toEqual({
      protocolFee: 0n,
      brokerFee: 0n,
      buyerShare: 5_000_000_000n,
      sellerNet: 0n,
    });

    const deliveredFallback = calcMutualSplit(5_000_000_000n, 40, broker, 5_000);
    expect(deliveredFallback.buyerShare).toBe(2_500_000_000n);
    expect(
      deliveredFallback.buyerShare +
        deliveredFallback.protocolFee +
        deliveredFallback.brokerFee +
        deliveredFallback.sellerNet,
    ).toBe(5_000_000_000n);

    const mutualDust = calcMutualSplit(1n, 40, broker, 5000);
    expect(mutualDust).toEqual({
      protocolFee: 1n,
      brokerFee: 0n,
      buyerShare: 0n,
      sellerNet: 0n,
    });
  });
});

describe("Validators, multisig_arbiter, midnight_gate hardening, and bounded validity windows", () => {
  it("bundles all 4 v0.2.0 validators and matches test_stablecoin policy hash", () => {
    const validators = getBundledValidators();
    expect(validators.escrowVault.length).toBeGreaterThan(0);
    expect(validators.midnightGate.length).toBeGreaterThan(0);
    expect(validators.multisigArbiter.length).toBeGreaterThan(0);
    expect(validators.testStablecoin.length).toBeGreaterThan(0);

    const bpTestCoin = bundledBlueprint?.validators.find(
      (v) => v.title === "test_stablecoin.test_stablecoin.mint",
    );
    expect(bpTestCoin).toBeDefined();

    const { descriptor } = getTestStablecoinInfo();
    expect(descriptor.policyId).toBe(bpTestCoin!.hash);
    expect(descriptor.assetName).toBe(TEST_STABLECOIN_ASSET_NAME);
    expect(descriptor.decimals).toBe(6);

    expect(OFFICIAL_PREPROD_USDCX.policyId).toBe(
      "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66",
    );
    expect(OFFICIAL_PREPROD_USDCX.assetName).toBe("5553444378");
    expect(OFFICIAL_MAINNET_USDCX.assetName).toBe("5553444378");
    expect(OFFICIAL_MAINNET_USDM.assetName).toBe("0014df105553444d");
    expect(parseStablecoinUnits("1250.5")).toBe(1_250_500_000n);
    expect(formatStablecoinUnits(1_250_500_000n)).toBe("1250.500000");
  });

  it("derives multisig_arbiter withdraw-0 script, rejects duplicate/invalid members, and builds authorizer parts", () => {
    const arbiter = deriveMultisigArbiter([KEY_A, KEY_B, KEY_C], 2, 0);
    expect(arbiter.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    expect(arbiter.credential).toEqual({ kind: "script", hash: arbiter.scriptHash });
    expect(arbiter.rewardAddress.startsWith("stake_test1")).toBe(true);

    expect(() => deriveMultisigArbiter([], 1, 0)).toThrow(/at least one member/i);
    expect(() => deriveMultisigArbiter([KEY_A, KEY_A.toUpperCase()], 1, 0)).toThrow(
      /duplicate/i,
    );
    expect(() => deriveMultisigArbiter([KEY_A, KEY_B], 0, 0)).toThrow(/threshold/i);
    expect(() => deriveMultisigArbiter([KEY_A, KEY_B], 3, 0)).toThrow(/threshold/i);

    const auth = buildMultisigArbiterAuthorizer(arbiter, [KEY_A, KEY_C]);
    expect(auth.requiredSignerHashes).toEqual([KEY_A, KEY_C]);
    expect(auth.signerParts.length).toBe(2);
    expect(authorizationParts(arbiter.credential, auth.authorizer).length).toBe(1);
    expect(multisigArbiterAuthorizationParts(arbiter, [KEY_A, KEY_C]).length).toBe(3);

    expect(() => buildMultisigArbiterAuthorizer(arbiter, [KEY_A])).toThrow(
      /at least 2 member signers/i,
    );
    expect(() => buildMultisigArbiterAuthorizer(arbiter, [KEY_A, KEY_A])).toThrow(
      /duplicate/i,
    );
    expect(() => buildMultisigArbiterAuthorizer(arbiter, [KEY_A, "44".repeat(28)])).toThrow(
      /not a member/i,
    );
  });

  it("rejects duplicate Ed25519 attestor keys in deriveMidnightGate and omits deregister helpers", () => {
    const attestors = deriveDeterministicAttestorKeyPairs(3, "unit-test-dup-check");
    const settingsDep = settingsDeploymentFromKey({ txHash: HASH_32_A, outputIndex: 0 }, KEY_A, 0);
    const escrowScripts = deriveEscrowScripts(settingsRefFor(settingsDep, 0), 0);

    expect(() =>
      deriveMidnightGate({
        attestorPks: [attestors[0]!.publicKeyHex, attestors[0]!.publicKeyHex.toUpperCase()],
        threshold: 2,
        networkId: 0,
        escrowScriptHash: escrowScripts.scriptHash,
      }),
    ).toThrow(/duplicate/i);

    expect("deregisterMidnightGate" in midnightGateModule).toBe(false);
    expect("deregisterMidnightGateParts" in midnightGateModule).toBe(false);
  });

  it("wires escrow_vault enterprise address, depth-4 Merkle KYC attestation, and SmartWallet derivation", async () => {
    const settingsDep = settingsDeploymentFromKey({ txHash: HASH_32_A, outputIndex: 0 }, KEY_A, 0);
    const settingsRef = settingsRefFor(settingsDep, 0);
    expect(settingsRef.tokenName).toBe(SETTINGS_TOKEN_NAME);

    const escrowScripts = deriveEscrowScripts(settingsRef, 0);
    expect(escrowScripts.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(escrowScripts.address.startsWith("addr_test1w")).toBe(true);
    expect(deserializeAddress(escrowScripts.address).stakeCredentialHash).toBe("");

    const attestors = deriveDeterministicAttestorKeyPairs(3, "unit-test-seed");
    const gate = deriveMidnightGate({
      attestorPks: attestors.map((a) => a.publicKeyHex),
      threshold: 2,
      networkId: 0,
      escrowScriptHash: escrowScripts.scriptHash,
    });
    expect(gate.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    expect(gate.rewardAddress.startsWith("stake_test1")).toBe(true);

    const buyerSecret = "51".repeat(32);
    const sellerSecret = "52".repeat(32);
    const arbiterSecret = "53".repeat(32);
    const kycTree = buildKycMerkleTree([
      {
        subjectSecretHex: buyerSecret,
        isActive: true,
        isSanctioned: false,
        jurisdictionCode: 840,
        leafSaltHex: "61".repeat(32),
      },
      {
        subjectSecretHex: sellerSecret,
        isActive: true,
        isSanctioned: false,
        jurisdictionCode: 826,
        leafSaltHex: "62".repeat(32),
      },
    ]);

    const engine = new MidnightPrivacyEngine({
      mode: "local-sim",
      networkId: 0,
      attestorKeyPairs: attestors,
      threshold: 2,
    });
    await engine.commitDealTerms({
      dealId: HASH_32_A,
      terms: {
        dealId: HASH_32_A,
        title: "Domain Acquisition",
        description: "Transfer of example.io",
        ndaText: "Strictly confidential",
        governingLaw: "Delaware",
        milestones: [
          {
            index: 0,
            title: "Transfer",
            deliverables: "Auth code",
            acceptanceCriteria: "DNS live",
            amountBaseUnits: "5000000000",
          },
        ],
        createdAtIso: "2026-12-10T00:00:00.000Z",
      },
      viewingKeys: [
        { role: "buyer", viewingKeyHex: generateViewingKey() },
        { role: "seller", viewingKeyHex: generateViewingKey() },
        { role: "arbiter", viewingKeyHex: generateViewingKey() },
      ],
      buyerCommitHex: computePartyCommitment(buyerSecret),
      sellerCommitHex: computePartyCommitment(sellerSecret),
      arbiterCommitHex: computePartyCommitment(arbiterSecret),
      termsSaltHex: HASH_32_B,
    });

    const kyc = await engine.proveCompliance({
      dealId: HASH_32_A,
      role: "buyer",
      issuerRootHex: kycTree.issuerRootHex,
      credential: kycTree.buildCredential(0),
    });
    expect(kyc.attestation.actionCode).toBe(ACTION_KYC_COMPLIANCE);

    const authorizer = buildMidnightGateAuthorizer(gate.script, kyc.attestation);
    expect(authorizationParts(gate.credential, authorizer).length).toBe(1);
    expect(() =>
      authorizationParts({ kind: "script", hash: SCRIPT_A }, authorizer),
    ).toThrow(/does not match/);

    const walletInfo = deriveSmartWalletInfo(
      {
        walletSettingsSeedUtxo: { txHash: HASH_32_A, outputIndex: 1 },
        walletSeedUtxo: { txHash: HASH_32_B, outputIndex: 0 },
        walletTokenName: DEFAULT_TREASURY_TOKEN_NAME,
        admin: { kind: "key", hash: KEY_A },
        lovelaceSpendingLimit: 500_000_000,
        spendingWindowMs: 60_000,
      },
      0,
    );
    expect(walletInfo.walletAddress.startsWith("addr_test1w")).toBe(true);
    expect(walletInfo.spenderScripts.length).toBe(2);
    expect(walletInfo.initialDatum.spenders.length).toBe(2);
    expect(DEFAULT_ARBITER_TOKEN_NAME).toMatch(/^[0-9a-f]+$/);
  });

  it("enforces bounded 30-minute validity windows and deadline clamping", () => {
    const nowMs = 1_770_000_000_450;
    const win = computeBoundedValidityWindow({
      network: "preprod",
      nowMs,
      ttlMs: 300_000,
    });
    expect(win.validFrom).toBe(1_770_000_000_000);
    expect(win.validUntil).toBe(1_770_000_300_000);
    expect(win.validUntil - win.validFrom).toBeLessThanOrEqual(MAX_TX_WINDOW_MS);

    const clamped = computeBoundedValidityWindow({
      network: "preprod",
      nowMs,
      ttlMs: 300_000,
      maxUntilMs: 1_770_000_045_500,
    });
    expect(clamped.validUntil).toBe(1_770_000_045_000);
    expect(clamped.validUntil).toBeLessThanOrEqual(1_770_000_045_500);

    const delayed = computeBoundedValidityWindow({
      network: "preprod",
      nowMs,
      ttlMs: 300_000,
      minFromMs: 1_770_000_500_200,
    });
    expect(delayed.validFrom).toBe(1_770_000_501_000);
    expect(delayed.validUntil - delayed.validFrom).toBe(300_000);

    expect(() =>
      computeBoundedValidityWindow({
        network: "preprod",
        nowMs,
        ttlMs: MAX_TX_WINDOW_MS + 1,
      }),
    ).toThrow(/MAX_TX_WINDOW_MS|1800000/);

    expect(() =>
      computeBoundedValidityWindow({
        network: "preprod",
        nowMs,
        ttlMs: 300_000,
        maxUntilMs: nowMs - 5_000,
      }),
    ).toThrow(/empty|deadline/i);
  });

  it("rejects buyerAddress stake-credential hijack on fundEscrow and enforces KYC on autoRelease", async () => {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const buyerWallet = new MeshWallet({
      networkId: 0,
      key: { type: "mnemonic", words },
    });
    await buyerWallet.init();
    const realBuyerAddress = await buyerWallet.getChangeAddress();
    const realBuyerPkh = deserializeAddress(realBuyerAddress).pubKeyHash;
    const hijackedBuyerAddress = serializeAddressObj(
      pubKeyAddress(realBuyerPkh, KEY_B, false),
      0,
    );
    expect(hijackedBuyerAddress).not.toBe(realBuyerAddress);

    const settingsDep = settingsDeploymentFromKey({ txHash: HASH_32_A, outputIndex: 0 }, KEY_A, 0);
    const settingsRef = settingsRefFor(settingsDep, 0);
    const escrowScripts = deriveEscrowScripts(settingsRef, 0);
    const stubProvider = {
      fetchAddressUTxOs: async () => [],
      fetchUTxOs: async () => [],
      fetchProtocolParameters: async () => ({}) as never,
      fetchLatestBlock: async () => ({ time: Math.floor(Date.now() / 1000) }) as never,
      get: async () => ({ time: Math.floor(Date.now() / 1000) }),
      submitTx: async () => "",
    } as unknown as CardanoProvider;

    const escrow = new EscrowContract({
      provider: stubProvider,
      network: "preprod",
      wallet: buyerWallet,
      settings: settingsRef,
    });

    const hijackedDatum: EscrowDatum = {
      dealId: HASH_32_A,
      buyer: { kind: "key", hash: realBuyerPkh },
      buyerAddress: hijackedBuyerAddress,
      seller: { kind: "key", hash: KEY_B },
      sellerAddress: ADDR_SELLER,
      arbiter: { kind: "script", hash: SCRIPT_A },
      broker: null,
      stablecoin: {
        policyId: OFFICIAL_PREPROD_USDCX.policyId,
        assetName: OFFICIAL_PREPROD_USDCX.assetName,
      },
      totalAmount: 1_000_000_000n,
      milestones: [
        {
          amount: 1_000_000_000n,
          specHash: HASH_32_B,
          deadline: Date.now() + 600_000,
          released: false,
        },
      ],
      currentMilestone: 0,
      inspectionPeriodMs: 60_000,
      holdbackBps: 0,
      holdbackDurationMs: 0,
      requireMidnightKyc: true,
      termsHash: HASH_32_C,
      minAdaLovelace: MIN_ESCROW_ADA,
      protocolFeeBps: 40,
      feeTreasury: ADDR_FEE_COLLECTOR,
      midnightGate: { kind: "script", hash: SCRIPT_B },
      disputeTimeoutMs: 604_800_000,
      vestingScriptHash: getVestingScriptInfo(0).scriptHash,
      status: { kind: "AwaitingFunding" },
    };

    const makeMockUtxo = (datum: EscrowDatum): UTxO => ({
      input: { txHash: HASH_32_B, outputIndex: 0 },
      output: {
        address: escrowScripts.address,
        amount: [
          { unit: "lovelace", quantity: datum.minAdaLovelace.toString() },
          { unit: escrowScripts.policyId + datum.dealId, quantity: "1" },
          ...(datum.status.kind !== "AwaitingFunding"
            ? [
                {
                  unit:
                    datum.stablecoin.policyId + datum.stablecoin.assetName,
                  quantity: datum.totalAmount.toString(),
                },
              ]
            : []),
        ],
        plutusData: serializeData(escrowDatumToData(datum), "Mesh"),
      },
    });

    await expect(
      escrow.fundEscrow(makeMockUtxo(hijackedDatum)),
    ).rejects.toThrow(/does not match funding wallet address/i);

    const deliveredKycDatum: EscrowDatum = {
      ...hijackedDatum,
      buyerAddress: realBuyerAddress,
      status: {
        kind: "Funded",
        fundedAt: 1_770_000_000_000,
        deliveredAt: 1_770_000_010_000,
        deliveryHash: HASH_32_B,
      },
    };
    await expect(
      escrow.autoRelease(makeMockUtxo(deliveredKycDatum), {
        now: 1_770_000_100_000,
      }),
    ).rejects.toThrow(/Midnight gate authorization/i);
    expect(
      await isStakeCredentialRegistered(
        {
          get: async (path: string) => {
            if (path.endsWith("/registrations")) {
              return [{ tx_hash: HASH_32_A, action: "registered" }];
            }
            throw new Error("404");
          },
          fetchAccountInfo: async () => ({
            active: false,
            balance: "0",
            rewards: "0",
            withdrawals: "0",
          }),
        } as unknown as CardanoProvider,
        "stake_test1script",
      ),
      "detects undelegated registered withdraw-0 script via Blockfrost /registrations",
    ).toBe(true);

    expect(
      await isStakeCredentialRegistered(
        {
          get: async (path: string) => {
            if (path === "stake/registrations?count=100") return [];
            if (path.startsWith("accounts/stake_test1")) {
              return { stake_address: "stake_test1unreg", controlled_amount: "0" };
            }
            throw new Error("404");
          },
          fetchAccountInfo: async () => ({
            active: true,
            balance: "0",
            rewards: "0",
            withdrawals: "0",
          }),
        } as unknown as CardanoProvider,
        "stake_test1unreg",
      ),
      "does not false-positive on Yaci Store unregistered reward address",
    ).toBe(false);

    expect(
      await isStakeCredentialRegistered(
        {
          get: async (path: string) => {
            if (path === "stake/registrations?count=100") {
              return [{ address: "stake_test1reg", slot: 12, cert_index: 0 }];
            }
            if (path === "stake/deregistrations?count=100") return [];
            throw new Error("404");
          },
          fetchAccountInfo: async () => ({
            active: false,
            balance: "0",
            rewards: "0",
            withdrawals: "0",
          }),
        } as unknown as CardanoProvider,
        "stake_test1reg",
      ),
      "detects registered withdraw-0 script via Yaci Store /stake/registrations",
    ).toBe(true);
  });
});

describe("Browser-safety, deployment hardening, and multi-provider env resolution", () => {
  it("keeps every browser-facing source and compiled module free of Node-only imports", () => {
    const srcDir = resolve(fileURLToPath(import.meta.url), "..");
    const distDir = resolve(srcDir, "..", "dist");
    const browserModules = [
      "index",
      "types",
      "settings",
      "arbiter-panel",
      "vesting-holdback",
      "midnight-gate",
      "stablecoin-faucet",
      "escrow",
    ];
    for (const base of browserModules) {
      const tsContent = readFileSync(resolve(srcDir, `${base}.ts`), "utf-8");
      expect(tsContent, `${base}.ts must not import node:*`).not.toMatch(/["']node:/);
      expect(tsContent, `${base}.ts must not import dotenv`).not.toMatch(/from\s+["']dotenv["']/);
      expect(tsContent, `${base}.ts must not reference process.env`).not.toMatch(/\bprocess\.env\b/);

      const distPath = resolve(distDir, `${base}.js`);
      if (existsSync(distPath)) {
        const jsContent = readFileSync(distPath, "utf-8");
        expect(jsContent, `dist/${base}.js must not import node:*`).not.toMatch(/["']node:/);
        expect(jsContent, `dist/${base}.js must not import dotenv`).not.toMatch(
          /from\s+["']dotenv["']/,
        );
        expect(jsContent, `dist/${base}.js must not reference process.env`).not.toMatch(
          /\bprocess\.env\b/,
        );
      }
    }
  });

  it("enforces non-zero Preprod/Mainnet timelocks and requires explicit attestor configuration", () => {
    expect(resolveDefaultApplyDelayMs("devnet")).toBe(DEFAULT_DEVNET_APPLY_DELAY_MS);
    expect(resolveDefaultApplyDelayMs("preprod")).toBe(DEFAULT_PREPROD_APPLY_DELAY_MS);
    expect(resolveDefaultApplyDelayMs("preview")).toBe(DEFAULT_PREPROD_APPLY_DELAY_MS);
    expect(resolveDefaultApplyDelayMs("mainnet")).toBe(DEFAULT_MAINNET_APPLY_DELAY_MS);
    expect(DEFAULT_PREPROD_APPLY_DELAY_MS).toBeGreaterThan(0);

    expect(() =>
      resolveDeployAttestorPks({ networkLabel: "preprod" }),
    ).toThrow(/MIDNIGHT_ATTESTOR_SEED/);
    expect(() =>
      resolveDeployAttestorPks({ networkLabel: "mainnet", allowDemoAttestors: true }),
    ).toThrow(/forbidden on mainnet/i);

    const fromDemo = resolveDeployAttestorPks({
      networkLabel: "preprod",
      allowDemoAttestors: true,
      attestorCount: 3,
    });
    expect(fromDemo.length).toBe(3);

    const fromSeed = resolveDeployAttestorPks({
      networkLabel: "preprod",
      attestorSeed: "high-entropy-operator-seed-9f8e7d",
      attestorCount: 3,
    });
    expect(fromSeed.length).toBe(3);
    expect(fromSeed).not.toEqual(fromDemo);
  });

  it("resolves provider precedence, defaults CARDANO_NETWORK to preprod, and does not fabricate attestorSeed", () => {
    const saved = { ...process.env };
    try {
      const reset = () => {
        delete process.env.CARDANO_NETWORK;
        delete process.env.INDEXER_URL;
        delete process.env.YACI_ADMIN_URL;
        delete process.env.DEMETER_API_KEY;
        delete process.env.BLOCKFROST_PROJECT_ID;
        delete process.env.KOIOS_API_KEY;
        delete process.env.KOIOS_NETWORK;
        delete process.env.MIDNIGHT_ATTESTOR_SEED;
        delete process.env.FEE_COLLECTOR_ADDRESS;
        delete process.env.REF_SCRIPT_HOLDER_ADDRESS;
        process.env.MNEMONIC = "test ".repeat(15).trim();
      };

      reset();
      process.env.BLOCKFROST_PROJECT_ID = "preprodTestKey123";
      const bf = loadEnv([]);
      expect(bf.ok).toBe(true);
      if (bf.ok) {
        expect(bf.env.network).toBe("preprod");
        expect(bf.env.attestorSeed).toBeUndefined();
        expect(bf.env.provider).toEqual({
          kind: "blockfrost",
          projectId: "preprodTestKey123",
        });
      }

      reset();
      process.env.DEMETER_API_KEY = "dmtrKey";
      process.env.BLOCKFROST_PROJECT_ID = "ignoredWhenDemeterSet";
      process.env.MIDNIGHT_ATTESTOR_SEED = "custom-seed-value";
      const dm = loadEnv([]);
      expect(dm.ok).toBe(true);
      if (dm.ok) {
        expect(dm.env.provider.kind).toBe("demeter");
        expect(dm.env.attestorSeed).toBe("custom-seed-value");
      }

      reset();
      process.env.KOIOS_API_KEY = "koiosToken";
      const ko = loadEnv([]);
      expect(ko.ok).toBe(true);
      if (ko.ok) {
        expect(ko.env.provider).toEqual({
          kind: "koios",
          network: "preprod",
          apiKey: "koiosToken",
        });
      }

      reset();
      process.env.INDEXER_URL = "http://localhost:8080/api/v1/";
      process.env.DEMETER_API_KEY = "ignoredWhenYaciSet";
      const yaci = loadEnv([]);
      expect(yaci.ok).toBe(true);
      if (yaci.ok) {
        expect(yaci.env.provider.kind).toBe("yaci");
      }
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in saved)) delete process.env[k];
      }
      Object.assign(process.env, saved);
    }
  });

  it("waitForTx resolves a Yaci DevKit re-hashed transaction via exact spent-input match", async () => {
    const submittedHash = "fa".repeat(32);
    const rehashedOnChain = "49".repeat(32);
    const unrelatedHash = "11".repeat(32);
    const addr = ADDR_BUYER;

    const mockYaci = Object.create(YaciProvider.prototype) as YaciProvider & {
      fetchUTxOs: (hash: string) => Promise<UTxO[]>;
      fetchAddressUTxOs: (address: string) => Promise<UTxO[]>;
      get: (path: string) => Promise<unknown>;
    };
    mockYaci.fetchUTxOs = async (hash: string) => {
      if (hash === rehashedOnChain) {
        return [
          {
            input: { txHash: rehashedOnChain, outputIndex: 0 },
            output: { address: addr, amount: [{ unit: "lovelace", quantity: "5000000" }] },
          },
        ];
      }
      throw new Error("404 Transaction not found");
    };
    mockYaci.fetchAddressUTxOs = async () => [
      {
        input: { txHash: unrelatedHash, outputIndex: 0 },
        output: { address: addr, amount: [{ unit: "lovelace", quantity: "1000000" }] },
      },
      {
        input: { txHash: rehashedOnChain, outputIndex: 0 },
        output: { address: addr, amount: [{ unit: "lovelace", quantity: "5000000" }] },
      },
    ];
    mockYaci.get = async (path: string) => {
      if (path === `txs/${unrelatedHash}/utxos`) {
        return { inputs: [{ tx_hash: HASH_32_A, output_index: 0 }] };
      }
      if (path === `txs/${rehashedOnChain}/utxos`) {
        return {
          inputs: [
            { tx_hash: HASH_32_A, output_index: 0 },
            { tx_hash: HASH_32_B, output_index: 1 },
          ],
        };
      }
      throw new Error("404");
    };

    const fakeBuilt = {
      txHash: submittedHash,
      inputs: [
        { txHash: HASH_32_A, outputIndex: 0 },
        { txHash: HASH_32_B, outputIndex: 1 },
      ],
      outputs: [{ address: addr }],
    } as unknown as BuiltTx;

    const confirmedHash = await waitForTx(mockYaci, fakeBuilt, addr, 5_000);
    expect(confirmedHash).toBe(rehashedOnChain);
  });
});
