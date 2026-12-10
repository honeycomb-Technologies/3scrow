import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  deserializeDatum,
  mConStr0,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";
import {
  authorizationParts,
  nftNameFromRef,
  SETTINGS_TOKEN_NAME,
  settingsDatumToData,
  vestingDatumToData,
} from "@contracts-library/meshjs";
import {
  blake2b256Hex,
  deriveDeterministicAttestorKeyPairs,
  generateViewingKey,
  hexToBytes,
  MidnightPrivacyEngine,
} from "3scrow-midnight";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_ARBITER_TOKEN_NAME,
  DEFAULT_TREASURY_TOKEN_NAME,
  deriveSmartWalletInfo,
} from "./arbiter-panel.js";
import { deriveEscrowScripts } from "./escrow.js";
import {
  buildMidnightGateAuthorizer,
  deriveMidnightGate,
} from "./midnight-gate.js";
import { loadEnv } from "./node.js";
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
  HOLDBACK_RECOVERY_BUFFER_MS,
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
const ADDR_TREASURY = serializeAddressObj(scriptAddress(SCRIPT_A), 0);

describe("computeDealId CBOR/Blake2b parity with Aiken", () => {
  it("matches exact Plutus V3 OutputReference CBOR tag 121 Blake2b-256 and ContractsLibrary nftNameFromRef", () => {
    const txHash = "0123456789abcdef".repeat(4);
    const outputIndex = 2;

    // Plutus Data Constr 0 [ByteArray(32), Int(2)]:
    // d8 79 = tag 121, 9f = indefinite array, 58 20 <32 bytes>, 02 = uint 2, ff = break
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

describe("Plutus Data round-trips", () => {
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
      feeTreasury: ADDR_TREASURY,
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

  it("round-trips full 19-field EscrowDatum across all 3 EscrowStatus variants", () => {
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
        { amount: 4_000_000_000n, specHash: HASH_32_B, released: false },
        { amount: 6_000_000_000n, specHash: HASH_32_C, released: false },
      ],
      currentMilestone: 0,
      deliveryDeadline: 1_900_000_000_000,
      inspectionPeriodMs: 86_400_000,
      holdbackBps: 2000,
      holdbackDurationMs: 2_592_000_000,
      requireMidnightKyc: true,
      termsHash: HASH_32_C,
      minAdaLovelace: MIN_ESCROW_ADA,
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
          { amount: 4_000_000_000n, specHash: HASH_32_B, released: true },
          { amount: 6_000_000_000n, specHash: HASH_32_C, released: false },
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
          evidenceRoot: HASH_32_A,
        },
      },
    ];

    for (const datum of variants) {
      const cbor = serializeData(escrowDatumToData(datum), "Mesh");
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

    // gross == 1 with both protocol and broker fees: ceiling protocol fee takes 1, broker caps to 0.
    const dust = calcMilestoneSplit(1n, 40, broker);
    expect(dust).toEqual({ protocolFee: 1n, brokerFee: 0n, sellerNet: 0n });

    // gross == 2 with both fees: ceiling protocol takes 1, broker takes 1, seller gets 0.
    const two = calcMilestoneSplit(2n, 40, broker);
    expect(two).toEqual({ protocolFee: 1n, brokerFee: 1n, sellerNet: 0n });
  });

  it("computes final split with 20% linear-vesting holdback accurately", () => {
    const split = calcFinalSplit(6_000_000_000n, 40, broker, 2000);
    // protocolFee = 24_000_000, brokerFee = 150_000_000, preHoldback = 5_826_000_000
    // holdback (20%) = 1_165_200_000, immediateSeller = 4_660_800_000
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

  it("conserves value exactly in dispute splits and mutual splits", () => {
    const dispute = calcDisputeSplit(5_000_000_000n, 40, { address: ADDR_BROKER, feeBps: 100 }, 7000);
    expect(
      dispute.protocolFee + dispute.brokerFee + dispute.buyerShare + dispute.sellerNet,
    ).toBe(5_000_000_000n);
    expect(dispute.protocolFee).toBe(20_000_000n);
    // distributable = 4_980_000_000 -> buyer 70% = 3_486_000_000, sellerGross = 1_494_000_000
    // broker 1% of sellerGross = 14_940_000 -> sellerNet = 1_479_060_000
    expect(dispute.buyerShare).toBe(3_486_000_000n);
    expect(dispute.brokerFee).toBe(14_940_000n);
    expect(dispute.sellerNet).toBe(1_479_060_000n);

    // 100% buyer refund under MutualOverride incurs zero fees.
    const fullRefund = calcMutualSplit(5_000_000_000n, 40, broker, 10_000);
    expect(fullRefund).toEqual({
      protocolFee: 0n,
      brokerFee: 0n,
      buyerShare: 5_000_000_000n,
      sellerNet: 0n,
    });

    // Odd amount mutual override preserves exact conservation even for gross == 1.
    const mutualDust = calcMutualSplit(1n, 40, broker, 5000);
    expect(
      mutualDust.protocolFee +
        mutualDust.brokerFee +
        mutualDust.buyerShare +
        mutualDust.sellerNet,
    ).toBe(1n);
    expect(mutualDust).toEqual({
      protocolFee: 1n,
      brokerFee: 0n,
      buyerShare: 0n,
      sellerNet: 0n,
    });
  });
});

describe("Script derivation, stablecoins, and Midnight gate wiring", () => {
  it("derives exact test_stablecoin policy hash matching blueprint/plutus.json", () => {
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

  it("derives deterministic escrow_vault, midnight_gate, and SmartWallet scripts and wires authorizationParts", async () => {
    const settingsDep = settingsDeploymentFromKey({ txHash: HASH_32_A, outputIndex: 0 }, KEY_A, 0);
    const settingsRef = settingsRefFor(settingsDep, 0);
    expect(settingsRef.tokenName).toBe(SETTINGS_TOKEN_NAME);

    const escrowScripts = deriveEscrowScripts(settingsRef, 0);
    expect(escrowScripts.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(escrowScripts.address.startsWith("addr_test1w")).toBe(true);

    const attestors = deriveDeterministicAttestorKeyPairs(3, "unit-test-seed");
    const gate = deriveMidnightGate({
      attestorPks: attestors.map((a) => a.publicKeyHex),
      threshold: 2,
      networkId: 0,
      escrowScriptHash: escrowScripts.scriptHash,
    });
    expect(gate.scriptHash).toMatch(/^[0-9a-f]{56}$/);
    expect(gate.rewardAddress.startsWith("stake_test1")).toBe(true);

    const engine = new MidnightPrivacyEngine({
      mode: "local-sim",
      networkId: 0,
      attestors,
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
      termsSaltHex: HASH_32_B,
    });
    const kyc = await engine.proveCompliance({
      dealId: HASH_32_A,
      role: "buyer",
      issuerRootHex: HASH_32_B,
      credential: {
        subjectSecretHex: HASH_32_C,
        issuerRootHex: HASH_32_B,
        isActive: true,
        isSanctioned: false,
        jurisdictionCode: 840,
      },
    });
    expect(kyc.attestation.actionCode).toBe(ACTION_KYC_COMPLIANCE);

    const authorizer = buildMidnightGateAuthorizer(gate.script, kyc.attestation);
    const parts = authorizationParts(gate.credential, authorizer);
    expect(parts.length).toBe(1);

    // Mismatched script credential must fail fast before building any tx.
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
});

describe("Browser-safety and multi-provider env resolution", () => {
  it("keeps every browser-facing module free of Node-only imports", () => {
    const srcDir = resolve(fileURLToPath(import.meta.url), "..");
    const browserModules = [
      "index.ts",
      "types.ts",
      "settings.ts",
      "arbiter-panel.ts",
      "vesting-holdback.ts",
      "midnight-gate.ts",
      "stablecoin-faucet.ts",
      "escrow.ts",
    ];
    for (const file of browserModules) {
      const content = readFileSync(resolve(srcDir, file), "utf-8");
      expect(content, `${file} must not import node:*`).not.toMatch(/["']node:/);
      expect(content, `${file} must not import dotenv`).not.toMatch(/from\s+["']dotenv["']/);
      expect(content, `${file} must not reference process.env`).not.toMatch(/\bprocess\.env\b/);
    }
  });

  it("resolves provider precedence and defaults CARDANO_NETWORK to preprod", () => {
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
        process.env.MNEMONIC = "test ".repeat(15).trim();
      };

      reset();
      process.env.BLOCKFROST_PROJECT_ID = "preprodTestKey123";
      const bf = loadEnv([]);
      expect(bf.ok).toBe(true);
      if (bf.ok) {
        expect(bf.env.network).toBe("preprod");
        expect(bf.env.provider).toEqual({
          kind: "blockfrost",
          projectId: "preprodTestKey123",
        });
      }

      reset();
      process.env.DEMETER_API_KEY = "dmtrKey";
      process.env.BLOCKFROST_PROJECT_ID = "ignoredWhenDemeterSet";
      const dm = loadEnv([]);
      expect(dm.ok).toBe(true);
      if (dm.ok) {
        expect(dm.env.provider.kind).toBe("demeter");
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
});
