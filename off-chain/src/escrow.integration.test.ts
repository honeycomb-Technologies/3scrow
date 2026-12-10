import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, toMeshUtxo, TxBuilder, YaciProvider } from "@meshsdk/core";
import {
  deriveDeterministicAttestorKeyPairs,
  generateViewingKey,
  MidnightPrivacyEngine,
} from "3scrow-midnight";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_TREASURY_TOKEN_NAME,
  launchSmartWalletConfig,
  ManagedSmartWallet,
  mintSmartWallet,
} from "./arbiter-panel.js";
import {
  deployReferenceScript,
  deriveEscrowScripts,
  EscrowContract,
} from "./escrow.js";
import { deriveMidnightGate, registerMidnightGate } from "./midnight-gate.js";
import {
  resolveNetwork,
  signAndSubmit,
  waitForTx,
  waitUntil,
} from "./node.js";
import {
  launchProtocolSettings,
  ProtocolSettingsClient,
  settingsRefFor,
} from "./settings.js";
import {
  getTestStablecoinInfo,
  mintTestStablecoin,
  OFFICIAL_PREPROD_USDCX,
} from "./stablecoin-faucet.js";
import {
  assetClassUnit,
  calcDisputeSplit,
  calcFinalSplit,
  calcMilestoneSplit,
  chainTime,
  computeDealId,
  credentialFromAddress,
  decodePayoutTag,
  DEFAULT_ESCROW_MIN_ADA,
  type EscrowConfig,
  hasBundledBlueprint,
  ROLE_BROKER,
  ROLE_BUYER,
  ROLE_SELLER,
  ROLE_TREASURY,
  TERMINAL_MILESTONE_IDX,
} from "./types.js";
import {
  getVestingScriptInfo,
  listVestingHoldbacks,
} from "./vesting-holdback.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("3scrow Plutus V3 E2E on Yaci DevKit", () => {
    it("requires a bundled blueprint when devnet is live", () => {
      throw new Error("Devnet is live but no bundled blueprint was found.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("Timed out waiting for Yaci DevKit state");
}

async function createFundedWallet(
  provider: YaciProvider,
  amountsAda: string[],
): Promise<{ wallet: MeshWallet; address: string }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  for (const ada of amountsAda) {
    await provider.addressTopup(address, ada);
  }
  await poll(
    () => provider.fetchAddressUTxOs(address),
    (utxos) => utxos.length >= amountsAda.length,
  );
  return { wallet, address };
}

(canRun ? describe : describe.skip)("3scrow Plutus V3 E2E on Yaci DevKit", () => {
  it(
    "executes SmartWallet Treasury, Settings, Midnight Gate, Happy Path with Vesting Holdback, Dispute Resolution, CancelUnfunded, MutualOverride, and Pause governance",
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const network = await resolveNetwork(
        {
          network: "preprod",
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
        },
        provider,
      );

      const buyer = await createFundedWallet(provider, ["10", "10000", "10000"]);
      const seller = await createFundedWallet(provider, ["10", "5000"]);
      const arbiter = await createFundedWallet(provider, ["10", "5000"]);
      const broker = await createFundedWallet(provider, ["100"]);

      const buyerCred = credentialFromAddress(buyer.address);
      const sellerCred = credentialFromAddress(seller.address);
      const arbiterCred = credentialFromAddress(arbiter.address);
      expect(buyerCred.kind).toBe("key");
      expect(sellerCred.kind).toBe("key");
      expect(arbiterCred.kind).toBe("key");

      // Deploy Protocol Fee Treasury via ContractsLibrary SmartWallet.
      const treasuryConfigTx = await launchSmartWalletConfig({
        provider,
        wallet: buyer.wallet,
        network,
        members: [buyerCred.hash],
        threshold: 1,
        admin: buyerCred,
      });
      await waitForTx(
        provider,
        await signAndSubmit(treasuryConfigTx.built),
        buyer.address,
      );

      const treasuryMint = await mintSmartWallet({
        provider,
        wallet: buyer.wallet,
        network,
        walletSettingsSeedUtxo: treasuryConfigTx.walletSettingsSeedUtxo,
        members: [buyerCred.hash],
        threshold: 1,
        admin: buyerCred,
        walletTokenName: DEFAULT_TREASURY_TOKEN_NAME,
        lovelaceSpendingLimit: 500_000_000,
      });
      await waitForTx(
        provider,
        await signAndSubmit(treasuryMint.built),
        buyer.address,
      );
      const treasuryWallet = new ManagedSmartWallet({
        provider,
        wallet: buyer.wallet,
        network,
        deployment: treasuryMint.deployment,
      });
      expect(
        await treasuryWallet.fetchWalletUtxo(),
        "SmartWallet Fee Treasury UTxO exists on-chain",
      ).toBeDefined();

      // Precompute deterministic Settings -> escrow_vault -> midnight_gate binding.
      const testStablecoin = getTestStablecoinInfo();
      const stablecoin = {
        policyId: testStablecoin.descriptor.policyId,
        assetName: testStablecoin.descriptor.assetName,
      };
      const stableUnit = assetClassUnit(stablecoin);
      const vestingInfo = getVestingScriptInfo(0);

      const attestors = deriveDeterministicAttestorKeyPairs(3, "3scrow-yaci-e2e");
      const midnight = new MidnightPrivacyEngine({
        mode: "local-sim",
        networkId: 0,
        attestors,
        threshold: 2,
      });

      const seedBuilder = new TxBuilder({ network, provider });
      const { utxos: buyerUtxos } = await seedBuilder.readPayer(buyer.wallet);
      const settingsSeed = toMeshUtxo(
        buyerUtxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
          buyerUtxos[0]!,
      );
      const predictedSettingsRef = settingsRefFor(
        {
          seedUtxo: {
            txHash: settingsSeed.input.txHash,
            outputIndex: settingsSeed.input.outputIndex,
          },
          authCredential: buyerCred,
          applyDelay: 0,
        },
        0,
      );
      const escrowScripts = deriveEscrowScripts(predictedSettingsRef, 0);
      const gateInfo = deriveMidnightGate({
        attestorPks: attestors.map((a) => a.publicKeyHex),
        threshold: 2,
        networkId: 0,
        escrowScriptHash: escrowScripts.scriptHash,
      });

      const initialConfig: EscrowConfig = {
        paused: false,
        protocolFeeBps: 40,
        feeTreasury: treasuryWallet.address,
        allowedStablecoins: [
          {
            policyId: OFFICIAL_PREPROD_USDCX.policyId,
            assetName: OFFICIAL_PREPROD_USDCX.assetName,
          },
          stablecoin,
        ],
        midnightGate: gateInfo.credential,
        minInspectionMs: 5_000,
        disputeTimeoutMs: 60_000,
        vestingScriptHash: vestingInfo.scriptHash,
      };

      const settingsLaunch = await launchProtocolSettings({
        provider,
        wallet: buyer.wallet,
        network,
        config: initialConfig,
        applyDelay: 0,
        authCredential: buyerCred,
        seedUtxo: settingsSeed,
      });
      await waitForTx(
        provider,
        await signAndSubmit(settingsLaunch.built),
        buyer.address,
      );
      expect(settingsLaunch.ref.policyId).toBe(predictedSettingsRef.policyId);

      const settingsClient = new ProtocolSettingsClient({
        provider,
        wallet: buyer.wallet,
        network,
        deployment: settingsLaunch.deployment,
        ttlMs: 15_000,
      });
      const settingsState = await settingsClient.read();
      expect(settingsState.current.paused).toBe(false);
      expect(settingsState.current.protocolFeeBps).toBe(40);

      // Register midnight_gate stake credential on-chain (Conway RegisterCredential).
      const regGateTx = await registerMidnightGate({
        provider,
        wallet: buyer.wallet,
        network,
        gateScript: gateInfo.script,
      });
      await waitForTx(provider, await signAndSubmit(regGateTx), buyer.address);

      // Deploy CIP-33 reference script UTxOs (keeps combined escrow + midnight_gate txs ~2 KB).
      const refHolder = await createFundedWallet(provider, ["10"]);
      const escrowRefDeploy = await deployReferenceScript({
        provider,
        wallet: buyer.wallet,
        network,
        script: escrowScripts.script,
        holderAddress: refHolder.address,
      });
      const escrowRefTxHash = await signAndSubmit(escrowRefDeploy.built);
      await waitForTx(provider, escrowRefTxHash, refHolder.address);
      const escrowRefScript = {
        txHash: escrowRefTxHash,
        outputIndex: escrowRefDeploy.outputIndex,
      };

      const gateRefDeploy = await deployReferenceScript({
        provider,
        wallet: buyer.wallet,
        network,
        script: gateInfo.script,
        holderAddress: refHolder.address,
      });
      const gateRefTxHash = await signAndSubmit(gateRefDeploy.built);
      await waitForTx(provider, gateRefTxHash, refHolder.address);
      const gateRefScript = {
        txHash: gateRefTxHash,
        outputIndex: gateRefDeploy.outputIndex,
      };

      // Mint 50,000 tUSDCx to Buyer via test_stablecoin faucet validator.
      const faucetTx = await mintTestStablecoin({
        provider,
        wallet: buyer.wallet,
        network,
        amount: 50_000_000_000n,
      });
      await waitForTx(provider, await signAndSubmit(faucetTx.built), buyer.address);

      const buyerEscrow = new EscrowContract({
        provider,
        network,
        wallet: buyer.wallet,
        settings: settingsClient.ref,
        midnightGateScript: gateInfo.script,
        escrowReferenceScript: escrowRefScript,
        midnightGateReferenceScript: gateRefScript,
        defaultTtlMs: 60_000,
      });
      const sellerEscrow = new EscrowContract({
        provider,
        network,
        wallet: seller.wallet,
        settings: settingsClient.ref,
        midnightGateScript: gateInfo.script,
        escrowReferenceScript: escrowRefScript,
        midnightGateReferenceScript: gateRefScript,
        defaultTtlMs: 60_000,
      });
      const arbiterEscrow = new EscrowContract({
        provider,
        network,
        wallet: arbiter.wallet,
        settings: settingsClient.ref,
        midnightGateScript: gateInfo.script,
        escrowReferenceScript: escrowRefScript,
        midnightGateReferenceScript: gateRefScript,
        defaultTtlMs: 60_000,
      });

      // ---------------------------------------------------------------------
      // Path 1: Happy Path (2 milestones + Broker + 20% Vesting Holdback + Midnight ZK-KYC)
      // ---------------------------------------------------------------------
      const now = await chainTime(provider);
      const spec1 = "11".repeat(32);
      const spec2 = "22".repeat(32);
      const termsSalt1 = "33".repeat(32);
      const kycIssuerRoot = "44".repeat(32);

      const deal1SeedBuilder = new TxBuilder({ network, provider });
      const { utxos: deal1Utxos } = await deal1SeedBuilder.readPayer(buyer.wallet);
      const deal1Seed = toMeshUtxo(
        deal1Utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
          deal1Utxos[0]!,
      );
      const predictedDeal1Id = computeDealId(
        deal1Seed.input.txHash,
        deal1Seed.input.outputIndex,
      );
      const viewingKeys = [
        { role: "buyer" as const, viewingKeyHex: generateViewingKey() },
        { role: "seller" as const, viewingKeyHex: generateViewingKey() },
        { role: "arbiter" as const, viewingKeyHex: generateViewingKey() },
        { role: "broker" as const, viewingKeyHex: generateViewingKey() },
      ];

      const termsCommit1 = await midnight.commitDealTerms({
        dealId: predictedDeal1Id,
        terms: {
          dealId: predictedDeal1Id,
          title: "SaaS Asset Acquisition",
          description: "Confidential source and domain transfer",
          ndaText: "Mutual NDA v1",
          governingLaw: "New York",
          milestones: [
            {
              index: 0,
              title: "Codebase Handover",
              deliverables: "Git repo + CI secrets",
              acceptanceCriteria: "Build green",
              amountBaseUnits: "4000000000",
            },
            {
              index: 1,
              title: "Domain + Customer Migration",
              deliverables: "Registrar push + billing cutover",
              acceptanceCriteria: "Zero downtime",
              amountBaseUnits: "6000000000",
            },
          ],
          createdAtIso: new Date(now).toISOString(),
        },
        viewingKeys,
        termsSaltHex: termsSalt1,
      });

      const created1 = await buyerEscrow.createDeal({
        buyerAddress: buyer.address,
        sellerAddress: seller.address,
        arbiter: arbiterCred,
        broker: { address: broker.address, feeBps: 250 },
        stablecoin,
        milestones: [
          { amount: 4_000_000_000n, specHash: spec1 },
          { amount: 6_000_000_000n, specHash: spec2 },
        ],
        deliveryDeadline: now + 600_000,
        inspectionPeriodMs: 5_000,
        holdbackBps: 2000,
        holdbackDurationMs: 30_000,
        requireMidnightKyc: true,
        termsHash: termsCommit1.termsCommitmentHex,
        minAdaLovelace: DEFAULT_ESCROW_MIN_ADA,
        seedUtxo: deal1Seed,
      });
      expect(created1.dealId).toBe(predictedDeal1Id);
      const create1TxHash = await signAndSubmit(created1.built);
      await waitForTx(provider, create1TxHash, buyer.address);

      const deal1Unfunded = await buyerEscrow.getDeal(created1.dealId);
      expect(deal1Unfunded?.datum.status.kind).toBe("AwaitingFunding");

      // Midnight ZK-KYC proof -> FundEscrow with withdraw-0 midnight_gate.
      const kycProof1 = await midnight.proveCompliance({
        dealId: created1.dealId,
        role: "buyer",
        issuerRootHex: kycIssuerRoot,
        credential: {
          subjectSecretHex: "55".repeat(32),
          issuerRootHex: kycIssuerRoot,
          isActive: true,
          isSanctioned: false,
          jurisdictionCode: 840,
        },
      });

      const funded1 = await buyerEscrow.fundEscrow(deal1Unfunded!, {
        midnightAttestation: kycProof1.attestation,
      });
      await waitForTx(provider, await signAndSubmit(funded1.built), buyer.address);

      const deal1Funded = await buyerEscrow.getDeal(created1.dealId);
      expect(deal1Funded?.datum.status.kind).toBe("Funded");
      expect(deal1Funded?.remainingStablecoin).toBe(10_000_000_000n);

      // Seller marks Milestone 1 delivered with Midnight delivery proof.
      const deliveryCommit1 = await midnight.commitDelivery({
        dealId: created1.dealId,
        milestoneIdx: 0,
        artifactDigestHex: "66".repeat(32),
      });
      const delivered1 = await sellerEscrow.markDelivered(
        deal1Funded!,
        deliveryCommit1.deliveryCommitmentHex,
      );
      await waitForTx(provider, await signAndSubmit(delivered1.built), seller.address);

      const deal1Delivered = await buyerEscrow.getDeal(created1.dealId);
      expect(deal1Delivered?.datum.status.kind).toBe("Funded");
      if (deal1Delivered?.datum.status.kind === "Funded") {
        expect(deal1Delivered.datum.status.deliveryHash).toBe(
          deliveryCommit1.deliveryCommitmentHex,
        );
      }

      // Buyer approves Milestone 1 (4,000 tUSDCx partial release + broker + fee).
      const m1Split = calcMilestoneSplit(
        4_000_000_000n,
        40,
        { address: broker.address, feeBps: 250 },
      );
      const approve1 = await buyerEscrow.approveMilestone(deal1Delivered!, {
        midnightAttestation: kycProof1.attestation,
      });
      const approve1TxHash = await signAndSubmit(approve1.built);
      await waitForTx(provider, approve1TxHash, buyer.address);

      const approve1Outputs = await provider.fetchUTxOs(approve1TxHash);
      const m1SellerOut = approve1Outputs.find(
        (u) =>
          u.output.address === seller.address &&
          u.output.plutusData !== undefined &&
          decodePayoutTag(u.output.plutusData).roleTag === ROLE_SELLER,
      );
      expect(
        BigInt(
          m1SellerOut?.output.amount.find((a) => a.unit === stableUnit)?.quantity ?? "0",
        ),
      ).toBe(m1Split.sellerNet);

      const deal1AfterM1 = await buyerEscrow.getDeal(created1.dealId);
      expect(deal1AfterM1?.datum.currentMilestone).toBe(1);
      expect(deal1AfterM1?.remainingStablecoin).toBe(6_000_000_000n);

      // Buyer approves Final Milestone (6,000 tUSDCx -> Seller + Broker + Treasury + Buyer min-ADA + 20% Vesting Holdback).
      const finalSplit = calcFinalSplit(
        6_000_000_000n,
        40,
        { address: broker.address, feeBps: 250 },
        2000,
      );
      const approveFinal = await buyerEscrow.approveFinal(deal1AfterM1!, {
        midnightAttestation: kycProof1.attestation,
      });
      expect(approveFinal.holdbackDatum).not.toBeNull();
      const approveFinalTxHash = await signAndSubmit(approveFinal.built);
      await waitForTx(provider, approveFinalTxHash, buyer.address);

      expect(
        await buyerEscrow.getDeal(created1.dealId),
        "Deal #1 beacon NFT burned on final close",
      ).toBeUndefined();

      const finalOutputs = await provider.fetchUTxOs(approveFinalTxHash);
      const hasTaggedAmount = (
        addr: string,
        roleTag: number,
        expectedStable: bigint,
        minLovelace = 0n,
      ) =>
        finalOutputs.some((u) => {
          if (u.output.address !== addr || !u.output.plutusData) return false;
          try {
            const tag = decodePayoutTag(u.output.plutusData);
            const stableQty = BigInt(
              u.output.amount.find((a) => a.unit === stableUnit)?.quantity ?? "0",
            );
            const adaQty = BigInt(
              u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0",
            );
            return (
              tag.dealId === created1.dealId &&
              tag.milestoneIdx === TERMINAL_MILESTONE_IDX &&
              tag.roleTag === roleTag &&
              stableQty === expectedStable &&
              adaQty >= minLovelace
            );
          } catch {
            return false;
          }
        });

      expect(
        hasTaggedAmount(seller.address, ROLE_SELLER, finalSplit.immediateSeller),
        "Seller received exact immediate payout with PayoutTag",
      ).toBe(true);
      expect(
        hasTaggedAmount(broker.address, ROLE_BROKER, finalSplit.brokerFee),
        "Broker received exact commission with PayoutTag",
      ).toBe(true);
      expect(
        hasTaggedAmount(treasuryWallet.address, ROLE_TREASURY, finalSplit.protocolFee),
        "SmartWallet Fee Treasury received exact protocol fee with PayoutTag",
      ).toBe(true);
      expect(
        hasTaggedAmount(buyer.address, ROLE_BUYER, 0n, DEFAULT_ESCROW_MIN_ADA),
        "Buyer reclaimed min-ADA lovelace with PayoutTag",
      ).toBe(true);

      const holdbacks = await listVestingHoldbacks(provider, 0, {
        beneficiary: sellerCred,
        locker: buyerCred,
      });
      const matchedHoldback = holdbacks.find(
        (h) =>
          h.txHash === approveFinalTxHash &&
          h.datum.vesting[0]?.total === finalSplit.holdbackAmount,
      );
      expect(
        matchedHoldback,
        "ContractsLibrary Linear Vesting holdback UTxO exists on-chain with exact VestingDatum",
      ).toBeDefined();

      // ---------------------------------------------------------------------
      // Path 2: Dispute Path (Midnight Private Evidence + 70/30 Verdict + Withdraw-0 Action 3)
      // ---------------------------------------------------------------------
      const deal2Utxos = (await seedBuilder.readPayer(buyer.wallet)).utxos;
      const deal2Seed = toMeshUtxo(
        deal2Utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
          deal2Utxos[0]!,
      );
      const predictedDeal2Id = computeDealId(
        deal2Seed.input.txHash,
        deal2Seed.input.outputIndex,
      );

      const termsCommit2 = await midnight.commitDealTerms({
        dealId: predictedDeal2Id,
        terms: {
          dealId: predictedDeal2Id,
          title: "Enterprise Integration Sprint",
          description: "API delivery milestone",
          ndaText: "Confidential B2B SLA",
          governingLaw: "Wyoming",
          milestones: [
            {
              index: 0,
              title: "Production Connector",
              deliverables: "Running connector",
              acceptanceCriteria: "Passes QA",
              amountBaseUnits: "5000000000",
            },
          ],
          createdAtIso: new Date(now).toISOString(),
        },
        viewingKeys,
        termsSaltHex: "77".repeat(32),
      });

      const created2 = await buyerEscrow.createDeal({
        buyerAddress: buyer.address,
        sellerAddress: seller.address,
        arbiter: arbiterCred,
        broker: { address: broker.address, feeBps: 100 },
        stablecoin,
        milestones: [{ amount: 5_000_000_000n, specHash: spec1 }],
        deliveryDeadline: now + 600_000,
        inspectionPeriodMs: 5_000,
        requireMidnightKyc: false,
        termsHash: termsCommit2.termsCommitmentHex,
        seedUtxo: deal2Seed,
      });
      await waitForTx(provider, await signAndSubmit(created2.built), buyer.address);

      const deal2Unfunded = await buyerEscrow.getDeal(created2.dealId);
      const funded2 = await buyerEscrow.fundEscrow(deal2Unfunded!);
      await waitForTx(provider, await signAndSubmit(funded2.built), buyer.address);

      const deal2Funded = await buyerEscrow.getDeal(created2.dealId);
      const evidenceRes = await midnight.submitDisputeEvidence({
        dealId: created2.dealId,
        evidence: {
          dealId: created2.dealId,
          submittedBy: "buyer",
          summary: "Incomplete QA deliverables",
          narrative: "Integration failed throughput criteria.",
          submittedAtIso: new Date().toISOString(),
        },
        viewingKeys,
      });

      const raised = await buyerEscrow.raiseDispute(
        deal2Funded!,
        evidenceRes.evidenceRootHex,
        { raisedBy: "buyer" },
      );
      await waitForTx(provider, await signAndSubmit(raised.built), buyer.address);

      const deal2Disputed = await buyerEscrow.getDeal(created2.dealId);
      expect(deal2Disputed?.datum.status.kind).toBe("Disputed");

      const verdictRes = await midnight.commitVerdict({
        dealId: created2.dealId,
        buyerBps: 7000,
        sellerBps: 3000,
        ruling: {
          dealId: created2.dealId,
          buyerBps: 7000,
          sellerBps: 3000,
          rationale: "Partial delivery verified by arbiter panel.",
          evidenceRootHex: evidenceRes.evidenceRootHex,
          ruledAtIso: new Date().toISOString(),
        },
      });

      const disputeSplit = calcDisputeSplit(
        5_000_000_000n,
        40,
        { address: broker.address, feeBps: 100 },
        7000,
      );
      const resolvedTx = await arbiterEscrow.resolveDispute(deal2Disputed!, {
        buyerBps: 7000,
        sellerBps: 3000,
        verdictHash: verdictRes.verdictHashHex,
        midnightAttestation: verdictRes.attestation,
      });
      const resolvedTxHash = await signAndSubmit(resolvedTx);
      await waitForTx(provider, resolvedTxHash, arbiter.address);

      expect(
        await buyerEscrow.getDeal(created2.dealId),
        "Deal #2 beacon NFT burned on dispute resolution",
      ).toBeUndefined();

      const resolvedOutputs = await provider.fetchUTxOs(resolvedTxHash);
      const findDisputeOut = (addr: string, roleTag: number) =>
        resolvedOutputs.find(
          (u) =>
            u.output.address === addr &&
            u.output.plutusData !== undefined &&
            decodePayoutTag(u.output.plutusData).roleTag === roleTag,
        );
      expect(
        BigInt(
          findDisputeOut(buyer.address, ROLE_BUYER)?.output.amount.find(
            (a) => a.unit === stableUnit,
          )?.quantity ?? "0",
        ),
      ).toBe(disputeSplit.buyerShare);
      expect(
        BigInt(
          findDisputeOut(seller.address, ROLE_SELLER)?.output.amount.find(
            (a) => a.unit === stableUnit,
          )?.quantity ?? "0",
        ),
      ).toBe(disputeSplit.sellerNet);
      expect(
        BigInt(
          findDisputeOut(broker.address, ROLE_BROKER)?.output.amount.find(
            (a) => a.unit === stableUnit,
          )?.quantity ?? "0",
        ),
      ).toBe(disputeSplit.brokerFee);
      expect(
        BigInt(
          findDisputeOut(treasuryWallet.address, ROLE_TREASURY)?.output.amount.find(
            (a) => a.unit === stableUnit,
          )?.quantity ?? "0",
        ),
      ).toBe(disputeSplit.protocolFee);

      // ---------------------------------------------------------------------
      // Path 3: Escape Hatches (CancelUnfunded + MutualOverride multi-party co-sign)
      // ---------------------------------------------------------------------
      const created3 = await buyerEscrow.createDeal({
        buyerAddress: buyer.address,
        sellerAddress: seller.address,
        arbiter: arbiterCred,
        stablecoin,
        milestones: [{ amount: 1_000_000_000n, specHash: spec1 }],
        deliveryDeadline: now + 600_000,
        inspectionPeriodMs: 5_000,
        termsHash: "88".repeat(32),
      });
      await waitForTx(provider, await signAndSubmit(created3.built), buyer.address);

      const deal3 = await buyerEscrow.getDeal(created3.dealId);
      const cancelTx = await buyerEscrow.cancelUnfunded(deal3!, { actor: "buyer" });
      const cancelTxHash = await signAndSubmit(cancelTx);
      await waitForTx(provider, cancelTxHash, buyer.address);
      expect(
        await buyerEscrow.getDeal(created3.dealId),
        "Deal #3 beacon NFT burned on CancelUnfunded",
      ).toBeUndefined();

      // Deal #4: MutualOverride 100% buyer refund co-signed by both Buyer & Seller (zero fees).
      const created4 = await buyerEscrow.createDeal({
        buyerAddress: buyer.address,
        sellerAddress: seller.address,
        arbiter: arbiterCred,
        stablecoin,
        milestones: [{ amount: 2_000_000_000n, specHash: spec2 }],
        deliveryDeadline: now + 600_000,
        inspectionPeriodMs: 5_000,
        termsHash: "99".repeat(32),
      });
      await waitForTx(provider, await signAndSubmit(created4.built), buyer.address);

      const deal4Unfunded = await buyerEscrow.getDeal(created4.dealId);
      const funded4 = await buyerEscrow.fundEscrow(deal4Unfunded!);
      await waitForTx(provider, await signAndSubmit(funded4.built), buyer.address);

      const deal4Funded = await buyerEscrow.getDeal(created4.dealId);
      const mutualTx = await buyerEscrow.mutualOverride(deal4Funded!, {
        buyerBps: 10_000,
        sellerBps: 0,
        coSigners: [buyer.wallet, seller.wallet],
      });
      await mutualTx.submit();
      await waitForTx(provider, mutualTx.txHash, buyer.address);
      expect(
        await buyerEscrow.getDeal(created4.dealId),
        "Deal #4 beacon NFT burned on MutualOverride",
      ).toBeUndefined();

      const mutualOutputs = await provider.fetchUTxOs(mutualTx.txHash);
      const buyerMutualOut = mutualOutputs.find(
        (u) =>
          u.output.address === buyer.address &&
          u.output.plutusData !== undefined &&
          decodePayoutTag(u.output.plutusData).roleTag === ROLE_BUYER,
      );
      expect(
        BigInt(
          buyerMutualOut?.output.amount.find((a) => a.unit === stableUnit)?.quantity ?? "0",
        ),
        "100% MutualOverride refunds full 2,000 tUSDCx with zero fees",
      ).toBe(2_000_000_000n);

      // ---------------------------------------------------------------------
      // Path 4: Timelocked Settings Governance (Pause with fast 15s TTL -> rejects new deals)
      // ---------------------------------------------------------------------
      const pauseProposal = await settingsClient.proposePaused(true, { ttlMs: 15_000 });
      await waitForTx(
        provider,
        await signAndSubmit(pauseProposal.built),
        buyer.address,
      );
      await waitUntil(provider, pauseProposal.applyAfter);
      await waitForTx(
        provider,
        await signAndSubmit(await settingsClient.apply()),
        buyer.address,
      );
      expect((await settingsClient.read()).current.paused).toBe(true);

      await expect(
        buyerEscrow.createDeal({
          buyerAddress: buyer.address,
          sellerAddress: seller.address,
          arbiter: arbiterCred,
          stablecoin,
          milestones: [{ amount: 500_000_000n, specHash: spec1 }],
          deliveryDeadline: now + 600_000,
          inspectionPeriodMs: 5_000,
          termsHash: "aa".repeat(32),
        }),
      ).rejects.toThrow(/paused/i);
    },
    600_000,
  );
});
