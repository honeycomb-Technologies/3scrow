import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  type BuiltTx,
  MeshWallet,
  toMeshUtxo,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";
import {
  blake2b256Hex,
  buildKycMerkleTree,
  computePartyCommitment,
  deriveDeterministicAttestorKeyPairs,
  generateViewingKey,
  MidnightPrivacyEngine,
  utf8ToBytes,
} from "3scrow-midnight";
import { describe, expect, it } from "vitest";

import {
  buildMultisigArbiterAuthorizer,
  DEFAULT_TREASURY_TOKEN_NAME,
  deriveMultisigArbiter,
  isMultisigArbiterRegistered,
  launchSmartWalletConfig,
  ManagedSmartWallet,
  mintSmartWallet,
  registerMultisigArbiter,
} from "./arbiter-panel.js";
import { openDisputeEvidence, sealDisputeEvidence } from "./dispute-evidence.js";
import { disputeVerdictHash, encodeDisputeRuling, verifyDisputeRuling } from "./dispute-ruling.js";
import {
  deployReferenceScript,
  deriveEscrowScripts,
  EscrowContract,
} from "./escrow.js";
import {
  deriveMidnightGate,
  isMidnightGateRegistered,
  registerMidnightGate,
} from "./midnight-gate.js";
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
  type EscrowDeployment,
  hasBundledBlueprint,
  type ParsedEscrowUtxo,
  type PayoutRoleTag,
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
  describe("3scrow v0.2.0 Plutus V3 E2E on Yaci DevKit", () => {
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

(canRun ? describe : describe.skip)("3scrow v0.2.0 Plutus V3 E2E on Yaci DevKit", () => {
  it(
    "executes spendable Fee Collector + SmartWallet sweep, 2-of-2 multisig_arbiter withdraw-0, Depth-4 Merkle KYC, Vesting Holdback, portable evidence and ruling, Settings freeze isolation, and both arbiter timeout outcomes",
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
      const arbiter1 = await createFundedWallet(provider, ["10", "5000"]);
      const arbiter2 = await createFundedWallet(provider, ["10", "100"]);
      const broker = await createFundedWallet(provider, ["100"]);
      const feeCollector = await createFundedWallet(provider, ["10", "500"]);
      const refHolder = await createFundedWallet(provider, ["10"]);

      const buyerCred = credentialFromAddress(buyer.address);
      const sellerCred = credentialFromAddress(seller.address);
      const arbiter1Cred = credentialFromAddress(arbiter1.address);
      const arbiter2Cred = credentialFromAddress(arbiter2.address);
      expect(buyerCred.kind).toBe("key");
      expect(sellerCred.kind).toBe("key");
      expect(arbiter1Cred.kind).toBe("key");
      expect(arbiter2Cred.kind).toBe("key");

      const treasuryConfigTx = await launchSmartWalletConfig({
        provider,
        wallet: buyer.wallet,
        network,
        members: [buyerCred.hash],
        threshold: 1,
        admin: buyerCred,
      });
      await signAndSubmit(treasuryConfigTx.built);
      await waitForTx(provider, treasuryConfigTx.built, buyer.address);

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
      await signAndSubmit(treasuryMint.built);
      await waitForTx(provider, treasuryMint.built, buyer.address);
      const treasuryWallet = new ManagedSmartWallet({
        provider,
        wallet: feeCollector.wallet,
        network,
        deployment: treasuryMint.deployment,
      });
      expect(
        await treasuryWallet.fetchWalletUtxo(),
        "governed SmartWallet treasury UTxO exists on-chain",
      ).toBeDefined();

      const multisigArbiter = deriveMultisigArbiter(
        [arbiter1Cred.hash, arbiter2Cred.hash],
        2,
        0,
      );
      expect(
        await isMultisigArbiterRegistered(provider, multisigArbiter.rewardAddress),
        "multisig_arbiter starts unregistered",
      ).toBe(false);
      const regArbiterTx = await registerMultisigArbiter({
        provider,
        wallet: buyer.wallet,
        network,
        arbiterScript: multisigArbiter.script,
      });
      await signAndSubmit(regArbiterTx);
      await waitForTx(provider, regArbiterTx, buyer.address);
      expect(
        await isMultisigArbiterRegistered(provider, multisigArbiter.rewardAddress),
        "multisig_arbiter 2-of-2 withdraw-0 credential registered on-chain",
      ).toBe(true);

      const testStablecoin = getTestStablecoinInfo();
      const stablecoin = {
        policyId: testStablecoin.descriptor.policyId,
        assetName: testStablecoin.descriptor.assetName,
      };
      const stableUnit = assetClassUnit(stablecoin);
      const vestingInfo = getVestingScriptInfo(0);

      const attestors = deriveDeterministicAttestorKeyPairs(3, "3scrow-yaci-e2e-v2");
      const midnight = new MidnightPrivacyEngine({
        mode: "local-sim",
        networkId: 0,
        attestorKeyPairs: attestors,
        threshold: 2,
      });

      const buyerSecret = "51".repeat(32);
      const sellerSecret = "52".repeat(32);
      const arbiterSecret = "53".repeat(32);
      const buyerCommitHex = computePartyCommitment(buyerSecret);
      const sellerCommitHex = computePartyCommitment(sellerSecret);
      const arbiterCommitHex = computePartyCommitment(arbiterSecret);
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
        feeTreasury: feeCollector.address,
        allowedStablecoins: [
          {
            policyId: OFFICIAL_PREPROD_USDCX.policyId,
            assetName: OFFICIAL_PREPROD_USDCX.assetName,
          },
          stablecoin,
        ],
        midnightGate: gateInfo.credential,
        minInspectionMs: 5_000,
        disputeTimeoutMs: 5_000,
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
      await signAndSubmit(settingsLaunch.built);
      await waitForTx(provider, settingsLaunch.built, buyer.address);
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
      expect(settingsState.current.feeTreasury).toBe(feeCollector.address);

      const regGateTx = await registerMidnightGate({
        provider,
        wallet: buyer.wallet,
        network,
        gateScript: gateInfo.script,
      });
      await signAndSubmit(regGateTx);
      await waitForTx(provider, regGateTx, buyer.address);
      expect(
        await isMidnightGateRegistered(provider, gateInfo.rewardAddress),
        "midnight_gate stake credential registered on-chain",
      ).toBe(true);

      const escrowRefDeploy = await deployReferenceScript({
        provider,
        wallet: buyer.wallet,
        network,
        script: escrowScripts.script,
        holderAddress: refHolder.address,
      });
      await signAndSubmit(escrowRefDeploy.built);
      const escrowRefTxHash = await waitForTx(
        provider,
        escrowRefDeploy.built,
        refHolder.address,
      );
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
      await signAndSubmit(gateRefDeploy.built);
      const gateRefTxHash = await waitForTx(
        provider,
        gateRefDeploy.built,
        refHolder.address,
      );
      const gateRefScript = {
        txHash: gateRefTxHash,
        outputIndex: gateRefDeploy.outputIndex,
      };

      const arbiterRefDeploy = await deployReferenceScript({
        provider,
        wallet: buyer.wallet,
        network,
        script: multisigArbiter.script,
        holderAddress: refHolder.address,
      });
      await signAndSubmit(arbiterRefDeploy.built);
      const arbiterRefTxHash = await waitForTx(
        provider,
        arbiterRefDeploy.built,
        refHolder.address,
      );
      const arbiterRefUtxos = await provider.fetchUTxOs(
        arbiterRefTxHash,
        arbiterRefDeploy.outputIndex,
      );
      const arbiterRefUtxo =
        arbiterRefUtxos.find((u) => u.input.outputIndex === arbiterRefDeploy.outputIndex) ??
        arbiterRefUtxos[0]!;

      const faucetTx = await mintTestStablecoin({
        provider,
        wallet: buyer.wallet,
        network,
        amount: 50_000_000_000n,
      });
      await signAndSubmit(faucetTx.built);
      await waitForTx(provider, faucetTx.built, buyer.address);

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
      const arbiter1Escrow = new EscrowContract({
        provider,
        network,
        wallet: arbiter1.wallet,
        settings: settingsClient.ref,
        midnightGateScript: gateInfo.script,
        escrowReferenceScript: escrowRefScript,
        midnightGateReferenceScript: gateRefScript,
        defaultTtlMs: 60_000,
      });

      const now = await chainTime(provider);
      const spec1 = "11".repeat(32);
      const spec2 = "22".repeat(32);
      const viewingKeys = [
        { role: "buyer" as const, viewingKeyHex: generateViewingKey() },
        { role: "seller" as const, viewingKeyHex: generateViewingKey() },
        { role: "arbiter" as const, viewingKeyHex: generateViewingKey() },
        { role: "broker" as const, viewingKeyHex: generateViewingKey() },
      ];

      const { utxos: deal1Utxos } = await seedBuilder.readPayer(buyer.wallet);
      const deal1Seed = toMeshUtxo(
        deal1Utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
          deal1Utxos[0]!,
      );
      const predictedDeal1Id = computeDealId(
        deal1Seed.input.txHash,
        deal1Seed.input.outputIndex,
      );

      const termsCommit1 = await midnight.commitDealTerms({
        dealId: predictedDeal1Id,
        terms: {
          dealId: predictedDeal1Id,
          title: "SaaS Asset Acquisition",
          description: "Confidential source and domain transfer",
          ndaText: "Mutual NDA v2",
          governingLaw: "New York",
          milestones: [
            {
              index: 0,
              title: "Codebase Handover",
              deliverables: "Git repo and CI secrets",
              acceptanceCriteria: "Build green",
              amountBaseUnits: "4000000000",
            },
            {
              index: 1,
              title: "Domain and Customer Migration",
              deliverables: "Registrar push and billing cutover",
              acceptanceCriteria: "Zero downtime",
              amountBaseUnits: "6000000000",
            },
          ],
          createdAtIso: new Date(now).toISOString(),
        },
        viewingKeys,
        buyerCommitHex,
        sellerCommitHex,
        arbiterCommitHex,
        termsSaltHex: "33".repeat(32),
      });

      const created1 = await buyerEscrow.createDeal({
        buyerAddress: buyer.address,
        sellerAddress: seller.address,
        arbiter: multisigArbiter.credential,
        broker: { address: broker.address, feeBps: 250 },
        stablecoin,
        milestones: [
          { amount: 4_000_000_000n, specHash: spec1, deadline: now + 600_000 },
          { amount: 6_000_000_000n, specHash: spec2, deadline: now + 1_200_000 },
        ],
        inspectionPeriodMs: 5_000,
        holdbackBps: 2000,
        holdbackDurationMs: 30_000,
        requireMidnightKyc: true,
        termsHash: termsCommit1.termsCommitmentHex,
        minAdaLovelace: DEFAULT_ESCROW_MIN_ADA,
        seedUtxo: deal1Seed,
      });
      expect(created1.dealId).toBe(predictedDeal1Id);
      expect(created1.datum.protocolFeeBps).toBe(40);
      expect(created1.datum.feeTreasury).toBe(feeCollector.address);
      await signAndSubmit(created1.built);
      await waitForTx(provider, created1.built, buyer.address);

      const deal1Unfunded = await buyerEscrow.getDeal(created1.dealId);
      expect(deal1Unfunded?.datum.status.kind).toBe("AwaitingFunding");

      const kycProof1 = await midnight.proveCompliance({
        dealId: created1.dealId,
        role: "buyer",
        issuerRootHex: kycTree.issuerRootHex,
        credential: kycTree.buildCredential(0),
      });

      const funded1 = await buyerEscrow.fundEscrow(deal1Unfunded!, {
        midnightAttestation: kycProof1.attestation,
      });
      await signAndSubmit(funded1.built);
      await waitForTx(provider, funded1.built, buyer.address);

      const deal1Funded = await buyerEscrow.getDeal(created1.dealId);
      expect(deal1Funded?.datum.status.kind).toBe("Funded");
      expect(deal1Funded?.remainingStablecoin).toBe(10_000_000_000n);

      const deliveryCommit1 = await midnight.commitDelivery({
        dealId: created1.dealId,
        milestoneIdx: 0,
        artifactDigestHex: "66".repeat(32),
        sellerSecretHex: sellerSecret,
      });
      const delivered1 = await sellerEscrow.markDelivered(
        deal1Funded!,
        deliveryCommit1.deliveryCommitmentHex,
      );
      await signAndSubmit(delivered1.built);
      await waitForTx(provider, delivered1.built, seller.address);

      const deal1Delivered = await buyerEscrow.getDeal(created1.dealId);
      expect(deal1Delivered?.datum.status.kind).toBe("Funded");
      if (deal1Delivered?.datum.status.kind === "Funded") {
        expect(deal1Delivered.datum.status.deliveryHash).toBe(
          deliveryCommit1.deliveryCommitmentHex,
        );
      }

      const m1Split = calcMilestoneSplit(
        4_000_000_000n,
        40,
        { address: broker.address, feeBps: 250 },
      );
      const approve1 = await buyerEscrow.approveMilestone(deal1Delivered!, {
        midnightAttestation: kycProof1.attestation,
      });
      await signAndSubmit(approve1.built);
      const approve1TxHash = await waitForTx(provider, approve1.built, buyer.address);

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
        "milestone 1 seller payout matches calcMilestoneSplit",
      ).toBe(m1Split.sellerNet);

      const deal1AfterM1 = await buyerEscrow.getDeal(created1.dealId);
      expect(deal1AfterM1?.datum.currentMilestone).toBe(1);
      expect(deal1AfterM1?.remainingStablecoin).toBe(6_000_000_000n);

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
      await signAndSubmit(approveFinal.built);
      const approveFinalTxHash = await waitForTx(
        provider,
        approveFinal.built,
        buyer.address,
      );

      expect(
        await buyerEscrow.getDeal(created1.dealId),
        "deal 1 beacon NFT burned on final close",
      ).toBeUndefined();

      const finalOutputs = await provider.fetchUTxOs(approveFinalTxHash);
      function expectTerminalPayouts(
        dealId: string,
        outputs: UTxO[],
        amounts: Record<PayoutRoleTag, bigint>,
      ) {
        const recipients = [
          [ROLE_BUYER, buyer.address],
          [ROLE_SELLER, seller.address],
          [ROLE_BROKER, broker.address],
          [ROLE_TREASURY, feeCollector.address],
        ] as const;
        for (const [roleTag, address] of recipients) {
          const payouts = outputs.filter(({ output }) => {
            if (output.address !== address || !output.plutusData) return false;
            const tag = decodePayoutTag(output.plutusData);
            return (
              tag.dealId === dealId &&
              tag.milestoneIdx === TERMINAL_MILESTONE_IDX &&
              tag.roleTag === roleTag
            );
          });
          const expected = amounts[roleTag];
          const required = roleTag === ROLE_BUYER || expected > 0n;
          expect(payouts, `deal ${dealId}, terminal role ${roleTag}`).toHaveLength(required ? 1 : 0);
          if (!required) continue;
          const quantity = (unit: string) =>
            BigInt(payouts[0]!.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
          expect(quantity(stableUnit)).toBe(expected);
          if (roleTag === ROLE_BUYER) {
            expect(quantity("lovelace")).toBeGreaterThanOrEqual(DEFAULT_ESCROW_MIN_ADA);
          }
        }
      }

      expectTerminalPayouts(created1.dealId, finalOutputs, {
        [ROLE_BUYER]: 0n,
        [ROLE_SELLER]: finalSplit.immediateSeller,
        [ROLE_BROKER]: finalSplit.brokerFee,
        [ROLE_TREASURY]: finalSplit.protocolFee,
      });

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
        "linear vesting holdback UTxO exists on-chain with exact VestingDatum",
      ).toBeDefined();

      const totalDeal1Fees = m1Split.protocolFee + finalSplit.protocolFee;
      const sweepTx = await treasuryWallet.deposit([
        { unit: "lovelace", quantity: "500000" },
        { unit: stableUnit, quantity: totalDeal1Fees.toString() },
      ]);
      await signAndSubmit(sweepTx);
      await waitForTx(provider, sweepTx, feeCollector.address);

      const sweptTreasuryUtxo = await treasuryWallet.fetchWalletUtxo();
      const sweptStable = BigInt(
        sweptTreasuryUtxo?.output.amount.find((a) => a.unit === stableUnit)?.quantity ?? "0",
      );
      expect(
        sweptStable,
        "SmartWallet treasury received swept protocol fees via live-datum deposit",
      ).toBe(totalDeal1Fees);
      const liveTreasuryDatum = await treasuryWallet.fetchLiveDatum();
      expect(
        liveTreasuryDatum.spenders.length,
        "SmartWallet live WalletDatum preserved spender scripts after deposit",
      ).toBe(1);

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
        buyerCommitHex,
        sellerCommitHex,
        arbiterCommitHex,
        termsSaltHex: "77".repeat(32),
      });

      const created2 = await buyerEscrow.createDeal({
        buyerAddress: buyer.address,
        sellerAddress: seller.address,
        arbiter: multisigArbiter.credential,
        broker: { address: broker.address, feeBps: 100 },
        stablecoin,
        milestones: [
          { amount: 5_000_000_000n, specHash: spec1, deadline: now + 600_000 },
        ],
        inspectionPeriodMs: 5_000,
        requireMidnightKyc: false,
        termsHash: termsCommit2.termsCommitmentHex,
        seedUtxo: deal2Seed,
      });
      await signAndSubmit(created2.built);
      await waitForTx(provider, created2.built, buyer.address);

      const deal2Unfunded = await buyerEscrow.getDeal(created2.dealId);
      const funded2 = await buyerEscrow.fundEscrow(deal2Unfunded!);
      await signAndSubmit(funded2.built);
      await waitForTx(provider, funded2.built, buyer.address);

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
        partySecretHex: buyerSecret,
      });

      const raised = await buyerEscrow.raiseDispute(
        deal2Funded!,
        evidenceRes.evidenceRootHex,
        { raisedBy: "buyer" },
      );
      await signAndSubmit(raised.built);
      await waitForTx(provider, raised.built, buyer.address);

      const deal2Disputed = await buyerEscrow.getDeal(created2.dealId);
      expect(deal2Disputed?.datum.status.kind).toBe("Disputed");
      if (deal2Disputed?.datum.status.kind === "Disputed") {
        expect(
          deal2Disputed.datum.status.wasDelivered,
          "pre-delivery dispute recorded wasDelivered=false on-chain",
        ).toBe(false);
      }

      const verdictRes = await midnight.commitVerdict({
        dealId: created2.dealId,
        buyerBps: 7000,
        sellerBps: 3000,
        arbiterSecretHex: arbiterSecret,
        ruling: {
          dealId: created2.dealId,
          buyerBps: 7000,
          sellerBps: 3000,
          rationale: "Partial delivery verified by 2-of-2 arbiter panel.",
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
      const arbiterAuth = buildMultisigArbiterAuthorizer(
        multisigArbiter,
        [arbiter1Cred.hash, arbiter2Cred.hash],
        arbiterRefUtxo,
      );
      const resolvedTx = await arbiter1Escrow.resolveDispute(deal2Disputed!, {
        buyerBps: 7000,
        sellerBps: 3000,
        verdictHash: verdictRes.verdictHashHex,
        arbiterAuthorizer: arbiterAuth,
        coSigners: [arbiter1.wallet, arbiter2.wallet],
        midnightAttestation: verdictRes.attestation,
      });
      await resolvedTx.submit();
      const resolvedTxHash = await waitForTx(provider, resolvedTx, arbiter1.address);

      expect(
        await buyerEscrow.getDeal(created2.dealId),
        "deal 2 beacon NFT burned after 2-of-2 multisig_arbiter + Midnight verdict withdraw-0",
      ).toBeUndefined();

      const resolvedOutputs = await provider.fetchUTxOs(resolvedTxHash);
      expectTerminalPayouts(created2.dealId, resolvedOutputs, {
        [ROLE_BUYER]: disputeSplit.buyerShare,
        [ROLE_SELLER]: disputeSplit.sellerNet,
        [ROLE_BROKER]: disputeSplit.brokerFee,
        [ROLE_TREASURY]: disputeSplit.protocolFee,
      });

      const rulingEngine = new MidnightPrivacyEngine({
        executeCompiledContract: true, allowFallbackToLocalSim: false,
        networkId: gateInfo.params.networkId, attestorKeyPairs: attestors, threshold: gateInfo.params.threshold,
      });
      async function prepareKycDispute() {
        const { utxos } = await seedBuilder.readPayer(buyer.wallet);
        const seedUtxo = toMeshUtxo(
          utxos.find(u => Object.keys(u.value).every(k => k === "lovelace")) ?? utxos[0]!,
        );
        const dealId = computeDealId(seedUtxo.input.txHash, seedUtxo.input.outputIndex);
        const terms = await rulingEngine.commitDealTerms({
          dealId, buyerCommitHex, sellerCommitHex, arbiterCommitHex, viewingKeys,
          terms: {
            dealId, title: "Design handover", description: "Transfer brand files", ndaText: "",
            governingLaw: "", createdAtIso: new Date(now).toISOString(),
            milestones: [{
              index: 0, title: "Handover", deliverables: "Four exports",
              acceptanceCriteria: "All four open", amountBaseUnits: "1000000000",
            }],
          },
        });
        const proof = await rulingEngine.proveCompliance({
          dealId, role: "buyer", issuerRootHex: kycTree.issuerRootHex, credential: kycTree.buildCredential(0),
        });
        expect(proof.attestation.proofStatus).toBe("compact-runtime-verified");
        return { seedUtxo, termsHash: terms.termsCommitmentHex, attestation: proof.attestation };
      }

      async function openDispute(
        delivered: boolean,
        raisedBy: "buyer" | "seller" = "buyer",
        kyc?: Awaited<ReturnType<typeof prepareKycDispute>>,
      ) {
        const created = await buyerEscrow.createDeal({
          buyerAddress: buyer.address,
          sellerAddress: seller.address,
          arbiter: multisigArbiter.credential,
          broker: { address: broker.address, feeBps: 100 },
          stablecoin,
          milestones: [{ amount: 1_000_000_000n, specHash: spec1, deadline: now + 600_000 }],
          inspectionPeriodMs: 5_000,
          requireMidnightKyc: !!kyc,
          seedUtxo: kyc?.seedUtxo,
          termsHash: kyc?.termsHash ?? (delivered ? "bb" : "cc").repeat(32),
        });

        async function submitAndRead(built: BuiltTx): Promise<ParsedEscrowUtxo> {
          await signAndSubmit(built);
          await waitForTx(provider, built, escrowScripts.address);
          const deal = await buyerEscrow.getDeal(created.dealId);
          if (!deal) throw new Error(`Missing continuing escrow ${created.dealId}`);
          return deal;
        }

        const draft = await submitAndRead(created.built);
        const funding = await buyerEscrow.fundEscrow(draft, { midnightAttestation: kyc?.attestation });
        let current = await submitAndRead(funding.built);
        expect(current.datum.requireMidnightKyc).toBe(!!kyc);
        expect(current.remainingStablecoin).toBe(1_000_000_000n);
        if (delivered) {
          const delivery = await sellerEscrow.markDelivered(current, "dd".repeat(32));
          current = await submitAndRead(delivery.built);
        }
        const client = raisedBy === "buyer" ? buyerEscrow : sellerEscrow;
        const evidence = {
          summary: delivered ? "Delivery incomplete" : "Delivery delayed",
          narrative: delivered ? "Three of four files open." : "The seller has asked to delay delivery.",
        };
        const { fileText, code, evidenceRoot } = await sealDisputeEvidence(current, raisedBy, evidence);
        const fresh = await client.getDeal(created.dealId);
        if (!fresh) throw new Error("Missing funded escrow");
        const saved = await openDisputeEvidence(fresh, fileText, code);
        expect(saved.evidenceRoot).toBe(evidenceRoot);
        expect(saved.evidence.submittedBy).toBe(raisedBy);
        const dispute = await client.raiseDispute(fresh, saved.evidenceRoot, {
          raisedBy,
          ttlMs: 30_000,
        });
        const deal = await submitAndRead(dispute.built);
        const { status, disputeTimeoutMs } = deal.datum;
        if (status.kind !== "Disputed") throw new Error(`Expected dispute for ${created.dealId}`);
        expect(status.wasDelivered).toBe(delivered);
        expect(status.raisedByBuyer).toBe(raisedBy === "buyer");
        expect(status.evidenceRoot).toBe(evidenceRoot);
        expect(deal.remainingStablecoin).toBe(current.remainingStablecoin);
        expect(deal.lovelace).toBe(current.lovelace);
        const opened = await openDisputeEvidence(deal, fileText, code);
        expect(opened.evidence).toMatchObject({ ...evidence, submittedBy: raisedBy, dealId: created.dealId });
        expect(disputeTimeoutMs).toBe(initialConfig.disputeTimeoutMs);
        return { deal, evidenceRoot: opened.evidenceRoot, eligibleAt: status.disputedAt + disputeTimeoutMs };
      }

      const undelivered = await openDispute(false);
      const delivered = await openDispute(true);

      const deployment: EscrowDeployment = {
        network: "devnet", networkId: 0, deployedAtIso: new Date(now).toISOString(),
        settings: { ...settingsLaunch.deployment, ...settingsLaunch.ref },
        escrowVault: { ...escrowScripts, referenceScriptUtxo: escrowRefScript },
        midnightGate: {
          ...gateInfo.params, attestorPks: [...gateInfo.params.attestorPks], scriptHash: gateInfo.scriptHash,
          rewardAddress: gateInfo.rewardAddress, registered: true, referenceScriptUtxo: gateRefScript,
        },
        multisigArbiter: { ...multisigArbiter, registered: true, referenceScriptUtxo: arbiterRefUtxo.input },
        vesting: vestingInfo, treasuryWallet: treasuryMint.deployment, feeCollectorAddress: feeCollector.address,
        refScriptHolderAddress: refHolder.address, txHashes: {},
        stablecoins: { officialUsdcx: OFFICIAL_PREPROD_USDCX, testUsdcx: stablecoin },
      };
      const portable = await openDispute(true, "seller", await prepareKycDispute());
      const portableId = portable.deal.datum.dealId;
      const buyerBps = 2500, sellerBps = 7500;
      const rationale = "Three of the four exports were usable.";
      const rationaleDigest = blake2b256Hex(utf8ToBytes(rationale));
      const verdictHashHex = disputeVerdictHash(portable.deal, deployment, buyerBps, sellerBps, rationaleDigest);
      const decision = await rulingEngine.commitVerdict({
        dealId: portableId, buyerBps, sellerBps, arbiterSecretHex: arbiterSecret, verdictHashHex,
        ruling: {
          dealId: portableId, buyerBps, sellerBps, rationale, evidenceRootHex: portable.evidenceRoot,
          ruledAtIso: new Date().toISOString(),
        },
      });
      expect(decision.attestation.proofStatus).toBe("compact-runtime-verified");
      const file = encodeDisputeRuling(
        portable.deal, deployment, buyerBps, sellerBps, rationaleDigest, decision.attestation,
      );
      expect(file).not.toContain(rationale);
      expect(() => verifyDisputeRuling(delivered.deal, deployment, file)).toThrow();
      const liveCase = await arbiter1Escrow.getDeal(portableId);
      if (!liveCase) throw new Error("Missing disputed escrow");
      const approved = verifyDisputeRuling(liveCase, deployment, file);
      expect(approved).toMatchObject({ buyerBps, sellerBps, verdictHash: verdictHashHex });
      const close = await arbiter1Escrow.resolveDispute(liveCase, {
        ...approved,
        arbiterAuthorizer: arbiterAuth,
        coSigners: [arbiter1.wallet, arbiter2.wallet],
      });
      const balances = () => Promise.all([buyer, seller, broker, feeCollector].map(async ({ address }) => {
        const utxos = await provider.fetchAddressUTxOs(address);
        return utxos.reduce((sum, u) =>
          sum + BigInt(u.output.amount.find(a => a.unit === stableUnit)?.quantity ?? "0"), 0n);
      }));
      const before = await balances();
      await close.submit();
      const closeHash = await waitForTx(provider, close, arbiter1.address);
      const payouts = await provider.fetchUTxOs(closeHash);
      expect(await buyerEscrow.getDeal(portableId)).toBeUndefined();
      expect(payouts.flatMap(u => u.output.amount.map(a => a.unit))).not.toContain(escrowScripts.policyId + portableId);
      const expected = {
        [ROLE_BUYER]: 249_000_000n, [ROLE_SELLER]: 739_530_000n,
        [ROLE_BROKER]: 7_470_000n, [ROLE_TREASURY]: 4_000_000n,
      };
      expectTerminalPayouts(portableId, payouts, expected);
      const changes = (await balances()).map((amount, i) => amount - before[i]!);
      expect(changes).toEqual([expected[ROLE_BUYER], expected[ROLE_SELLER], expected[ROLE_BROKER], expected[ROLE_TREASURY]]);
      expect(changes.reduce((total, amount) => total + amount, 0n)).toBe(liveCase.remainingStablecoin);

      const created3 = await buyerEscrow.createDeal({
        buyerAddress: buyer.address,
        sellerAddress: seller.address,
        arbiter: multisigArbiter.credential,
        stablecoin,
        milestones: [
          { amount: 1_000_000_000n, specHash: spec1, deadline: now + 600_000 },
        ],
        inspectionPeriodMs: 5_000,
        termsHash: "88".repeat(32),
      });
      await signAndSubmit(created3.built);
      await waitForTx(provider, created3.built, buyer.address);

      const deal3 = await buyerEscrow.getDeal(created3.dealId);
      const cancelTx = await buyerEscrow.cancelUnfunded(deal3!, { actor: "buyer" });
      await signAndSubmit(cancelTx);
      await waitForTx(provider, cancelTx, buyer.address);
      expect(
        await buyerEscrow.getDeal(created3.dealId),
        "deal 3 beacon NFT burned on CancelUnfunded",
      ).toBeUndefined();

      const created4 = await buyerEscrow.createDeal({
        buyerAddress: buyer.address,
        sellerAddress: seller.address,
        arbiter: multisigArbiter.credential,
        stablecoin,
        milestones: [
          { amount: 2_000_000_000n, specHash: spec2, deadline: now + 600_000 },
        ],
        inspectionPeriodMs: 5_000,
        termsHash: "99".repeat(32),
      });
      await signAndSubmit(created4.built);
      await waitForTx(provider, created4.built, buyer.address);

      const deal4Unfunded = await buyerEscrow.getDeal(created4.dealId);
      const funded4 = await buyerEscrow.fundEscrow(deal4Unfunded!);
      await signAndSubmit(funded4.built);
      await waitForTx(provider, funded4.built, buyer.address);

      const pauseProposal = await settingsClient.proposePaused(true, { ttlMs: 15_000 });
      await signAndSubmit(pauseProposal.built);
      await waitForTx(provider, pauseProposal.built, buyer.address);
      await waitUntil(provider, pauseProposal.applyAfter);
      const applyPauseTx = await settingsClient.apply();
      await signAndSubmit(applyPauseTx);
      await waitForTx(provider, applyPauseTx, buyer.address);
      expect((await settingsClient.read()).current.paused).toBe(true);

      await expect(
        buyerEscrow.createDeal({
          buyerAddress: buyer.address,
          sellerAddress: seller.address,
          arbiter: multisigArbiter.credential,
          stablecoin,
          milestones: [
            { amount: 500_000_000n, specHash: spec1, deadline: now + 600_000 },
          ],
          inspectionPeriodMs: 5_000,
          termsHash: "aa".repeat(32),
        }),
      ).rejects.toThrow(/paused/i);

      const deal4Funded = await buyerEscrow.getDeal(created4.dealId);
      const mutualTx = await buyerEscrow.mutualOverride(deal4Funded!, {
        buyerBps: 10_000,
        sellerBps: 0,
        coSigners: [buyer.wallet, seller.wallet],
      });
      await mutualTx.submit();
      const mutualTxHash = await waitForTx(provider, mutualTx, buyer.address);
      expect(
        await buyerEscrow.getDeal(created4.dealId),
        "in-flight deal 4 settled cleanly via MutualOverride even while protocol is paused",
      ).toBeUndefined();

      const mutualOutputs = await provider.fetchUTxOs(mutualTxHash);
      expectTerminalPayouts(created4.dealId, mutualOutputs, {
        [ROLE_BUYER]: 2_000_000_000n,
        [ROLE_SELLER]: 0n,
        [ROLE_BROKER]: 0n,
        [ROLE_TREASURY]: 0n,
      });

      async function settleFallback(
        { deal, eligibleAt }: Awaited<ReturnType<typeof openDispute>>,
        actor: "buyer" | "seller",
        amounts: Record<PayoutRoleTag, bigint>,
      ) {
        const client = actor === "buyer" ? buyerEscrow : sellerEscrow;
        await waitUntil(provider, eligibleAt, 60_000);
        const fallback = await client.arbiterTimeoutFallback(deal, { actor });
        await signAndSubmit(fallback);
        const txHash = await waitForTx(provider, fallback, buyer.address);
        const outputs = await provider.fetchUTxOs(txHash);
        const { dealId } = deal.datum;
        expect(await buyerEscrow.getDeal(dealId)).toBeUndefined();
        expect(outputs.flatMap((u) => u.output.amount.map((a) => a.unit)))
          .not.toContain(escrowScripts.policyId + dealId);
        expectTerminalPayouts(dealId, outputs, amounts);
      }

      await settleFallback(undelivered, "buyer", {
        [ROLE_BUYER]: 1_000_000_000n,
        [ROLE_SELLER]: 0n,
        [ROLE_BROKER]: 0n,
        [ROLE_TREASURY]: 0n,
      });
      await settleFallback(delivered, "seller", {
        [ROLE_BUYER]: 500_000_000n,
        [ROLE_SELLER]: 493_000_000n,
        [ROLE_BROKER]: 5_000_000n,
        [ROLE_TREASURY]: 2_000_000n,
      });
    },
    600_000,
  );
});
