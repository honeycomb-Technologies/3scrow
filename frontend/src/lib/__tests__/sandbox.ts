import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import {
  buildHoldbackDatum,
  type Credential,
  DEFAULT_ESCROW_MIN_ADA,
  type EscrowConfig,
  type EscrowDatum,
} from "3scrow-off-chain";
import {
  blake2b256Hex,
  type DisputeEvidencePayload,
  type MidnightPrivacyEngine,
  type PrivateDealTerms,
  utf8ToBytes,
} from "3scrow-midnight";

import type { PreDeployDefaults } from "../deployment.js";
import type {
  DealPrivateVault,
  UnifiedDeal,
  UnifiedVestingHoldback,
  WalletBalances,
} from "../domain.js";
import {
  buildDealKycRegistry,
  computeDealPartyCommitments,
  deriveDealPartySecrets,
  deriveDealViewingKeys,
  hashMilestoneSpec,
} from "../midnight-store.js";

function demoKeyHash(label: string): string {
  return blake2b256Hex(utf8ToBytes(`3scrow-demo-key:${label}`)).slice(0, 56);
}

function demoPreprodAddress(label: string): { address: string; credential: Credential } {
  const hash = demoKeyHash(label);
  const stakeHash = demoKeyHash(`${label}:stake`);
  const address = serializeAddressObj(pubKeyAddress(hash, stakeHash, false), 0);
  return { address, credential: { kind: "key", hash } };
}

export interface DemoParties {
  readonly buyer: { readonly address: string; readonly credential: Credential; readonly label: string };
  readonly seller: { readonly address: string; readonly credential: Credential; readonly label: string };
  readonly arbiter: { readonly address: string; readonly credential: Credential; readonly label: string };
  readonly broker: { readonly address: string; readonly credential: Credential; readonly label: string };
  readonly treasury: { readonly address: string; readonly credential: Credential; readonly label: string };
}

export function getDemoParties(): DemoParties {
  return {
    buyer: {
      ...demoPreprodAddress("meridian-acquisitions-buyer"),
      label: "Meridian Acquisitions LLC",
    },
    seller: {
      ...demoPreprodAddress("apexcloud-labs-seller"),
      label: "ApexCloud Systems GmbH",
    },
    arbiter: {
      ...demoPreprodAddress("cardano-commercial-panel-arbiter"),
      label: "3scrow 2-of-3 Arbiter Panel",
    },
    broker: {
      ...demoPreprodAddress("nordic-mna-advisory-broker"),
      label: "Nordic M&A Advisory",
    },
    treasury: {
      ...demoPreprodAddress("3scrow-protocol-treasury"),
      label: "3scrow Fee Collector / Treasury",
    },
  };
}

export function buildDemoProtocolConfig(
  defaults: PreDeployDefaults,
  parties: DemoParties,
): EscrowConfig {
  return {
    paused: false,
    protocolFeeBps: 40,
    feeTreasury: parties.treasury.address,
    allowedStablecoins: [
      {
        policyId: defaults.officialUsdcx.policyId,
        assetName: defaults.officialUsdcx.assetName,
      },
      {
        policyId: defaults.testUsdcx.policyId,
        assetName: defaults.testUsdcx.assetName,
      },
    ],
    midnightGate: {
      kind: "script",
      hash: demoKeyHash("midnight-gate-withdraw-zero"),
    },
    minInspectionMs: 60_000,
    disputeTimeoutMs: 604_800_000,
    vestingScriptHash: defaults.vesting.scriptHash,
  };
}

export interface SeededSandboxState {
  readonly deals: readonly UnifiedDeal[];
  readonly holdbacks: readonly UnifiedVestingHoldback[];
  readonly balances: WalletBalances;
}

export async function createSeededSandbox(
  engine: MidnightPrivacyEngine,
  defaults: PreDeployDefaults,
): Promise<SeededSandboxState> {
  const parties = getDemoParties();
  const protocolConfig = buildDemoProtocolConfig(defaults, parties);
  const now = Date.now();
  const dayMs = 86_400_000;

  // Deal 1: Funded, Milestone 1 released, Milestone 2 delivered and in buyer inspection.
  const deal1Id = blake2b256Hex(utf8ToBytes("3scrow-seed-deal-apexcloud-domain-v2"));
  const deal1Keys = deriveDealViewingKeys(deal1Id, "fixture");
  const deal1Secrets = deriveDealPartySecrets(deal1Id, "fixture");
  const deal1Commitments = computeDealPartyCommitments(deal1Secrets);
  const deal1Kyc = buildDealKycRegistry({
    dealIdHex: deal1Id,
    partySecrets: deal1Secrets,
    buyerLabel: parties.buyer.label,
    sellerLabel: parties.seller.label,
  });

  const deal1Milestones = [
    {
      title: "IP Assignment & Source Code Audit",
      deliverables:
        "Signed IP assignment deed, clean SPDX license audit, and private repo snapshot.",
      acceptanceCriteria: "Zero GPL copyleft conflicts verified by buyer outside counsel.",
      amount: 25_000_000_000n,
      deadline: now + 7 * dayMs,
    },
    {
      title: "Registrar Transfer (apexcloud.ai) & DNS Cutover",
      deliverables:
        "EPP auth transfer confirmation for apexcloud.ai and AWS Route53 zone handover.",
      acceptanceCriteria:
        "WHOIS registrant reflects Meridian Acquisitions LLC with zero downtime.",
      amount: 35_000_000_000n,
      deadline: now + 14 * dayMs,
    },
    {
      title: "30-Day Transition Engineering & Customer Handover",
      deliverables:
        "Production runbooks, SOC2 artifacts, and enterprise customer migration sign-off.",
      acceptanceCriteria: "All 14 enterprise tenants operating cleanly post-cutover.",
      amount: 25_000_000_000n,
      deadline: now + 21 * dayMs,
    },
  ];

  const deal1Terms: PrivateDealTerms = {
    dealId: deal1Id,
    title: "ApexCloud.ai Asset Purchase & Domain Transfer",
    description:
      "Confidential cross-border acquisition of apexcloud.ai domain portfolio, core inference API codebase, and enterprise customer contracts.",
    ndaText:
      "MUTUAL NON-DISCLOSURE & EXCLUSIVITY COVENANT: Parties agree that purchase price allocation, customer schedules, source repositories, and commercial warranty terms remain strictly confidential under Delaware law for 5 years. Public blockchain state exposes only 32-byte cryptographic commitments.",
    governingLaw: "State of Delaware, United States (ICC Arbitration Rules)",
    buyerLegalName: "Meridian Acquisitions LLC (Delaware)",
    sellerLegalName: "ApexCloud Systems GmbH (Munich, DE)",
    milestones: deal1Milestones.map((m, index) => ({
      index,
      title: m.title,
      deliverables: m.deliverables,
      acceptanceCriteria: m.acceptanceCriteria,
      amountBaseUnits: m.amount.toString(),
    })),
    customClauses: {
      indemnityHoldback:
        "15% of Milestone 3 settles into ContractsLibrary Linear Vesting over 30 days.",
      compliancePolicy:
        "Both parties verified via depth-4 Merkle Midnight ZK-KYC/OFAC nullifiers without disclosing PII on Cardano.",
    },
    createdAtIso: new Date(now - 5 * dayMs).toISOString(),
  };

  const deal1Committed = await engine.commitDealTerms({
    dealId: deal1Id,
    terms: deal1Terms,
    viewingKeys: deal1Keys.list,
    buyerCommitHex: deal1Commitments.buyerCommitHex,
    sellerCommitHex: deal1Commitments.sellerCommitHex,
    arbiterCommitHex: deal1Commitments.arbiterCommitHex,
    createdAtIso: deal1Terms.createdAtIso,
  });

  const deal1BuyerKyc = await engine.proveCompliance({
    dealId: deal1Id,
    role: "buyer",
    issuerRootHex: deal1Kyc.tree.issuerRootHex,
    credential: deal1Kyc.buyerCredential,
  });
  const deal1SellerKyc = await engine.proveCompliance({
    dealId: deal1Id,
    role: "seller",
    issuerRootHex: deal1Kyc.tree.issuerRootHex,
    credential: deal1Kyc.sellerCredential,
  });

  const deliveryArtifactDigest = blake2b256Hex(
    utf8ToBytes("epp-transfer-receipt:apexcloud.ai:route53-verified"),
  );
  const deal1Delivery = await engine.commitDelivery({
    dealId: deal1Id,
    milestoneIdx: 1,
    artifactDigestHex: deliveryArtifactDigest,
    sellerSecretHex: deal1Secrets.sellerSecretHex,
  });

  const deal1Datum: EscrowDatum = {
    dealId: deal1Id,
    buyer: parties.buyer.credential,
    buyerAddress: parties.buyer.address,
    seller: parties.seller.credential,
    sellerAddress: parties.seller.address,
    arbiter: parties.arbiter.credential,
    broker: { address: parties.broker.address, feeBps: 150 },
    stablecoin: {
      policyId: defaults.testUsdcx.policyId,
      assetName: defaults.testUsdcx.assetName,
    },
    totalAmount: 85_000_000_000n,
    milestones: deal1Milestones.map((m, idx) => ({
      amount: m.amount,
      specHash: hashMilestoneSpec(m),
      deadline: m.deadline,
      released: idx === 0,
    })),
    currentMilestone: 1,
    inspectionPeriodMs: 48 * 3_600_000,
    holdbackBps: 1500,
    holdbackDurationMs: 30 * dayMs,
    requireMidnightKyc: true,
    termsHash: deal1Committed.termsCommitmentHex,
    minAdaLovelace: DEFAULT_ESCROW_MIN_ADA,
    protocolFeeBps: protocolConfig.protocolFeeBps,
    feeTreasury: protocolConfig.feeTreasury,
    midnightGate: protocolConfig.midnightGate,
    disputeTimeoutMs: protocolConfig.disputeTimeoutMs,
    vestingScriptHash: protocolConfig.vestingScriptHash,
    status: {
      kind: "Funded",
      fundedAt: now - 4 * dayMs,
      deliveredAt: now - 6 * 3_600_000,
      deliveryHash: deal1Delivery.deliveryCommitmentHex,
    },
  };

  const deal1Vault: DealPrivateVault = {
    dealId: deal1Id,
    bundle: deal1Committed.bundle,
    viewingKeys: deal1Keys.record,
    partySecrets: deal1Secrets,
    partyCommitments: deal1Commitments,
    kycMerkle: deal1Kyc.audit,
    evidenceEnvelopes: [],
    verdictRuling: null,
    attestations: [
      deal1BuyerKyc.attestation,
      deal1SellerKyc.attestation,
      deal1Delivery.attestation,
    ],
    ledgerSnapshot: engine.getDealLedgerSnapshot(deal1Id),
  };

  // Deal 2: Post-delivery QA dispute (wasDelivered = true) with Arbiter-only AES-256-GCM evidence.
  const deal2Id = blake2b256Hex(utf8ToBytes("3scrow-seed-deal-hardware-batch-402-v2"));
  const deal2Keys = deriveDealViewingKeys(deal2Id, "fixture");
  const deal2Secrets = deriveDealPartySecrets(deal2Id, "fixture");
  const deal2Commitments = computeDealPartyCommitments(deal2Secrets);
  const deal2Kyc = buildDealKycRegistry({
    dealIdHex: deal2Id,
    partySecrets: deal2Secrets,
    buyerLabel: "Meridian Industrial IoT AG",
    sellerLabel: "Shenzhen Precision Assemblies Ltd.",
  });

  const deal2Milestones = [
    {
      title: "CNC Enclosure Tooling & Pre-Production Sign-Off",
      deliverables: "ISO-9001 dimensional report and 5 golden engineering samples.",
      acceptanceCriteria: "Tolerance <= 0.05mm across anodized aluminum chassis.",
      amount: 18_000_000_000n,
      deadline: now + 7 * dayMs,
    },
    {
      title: "Batch #402 Shipment & Bill of Lading (500 Units)",
      deliverables:
        "Air freight bill of lading, QA burn-in logs, and customs commercial invoice.",
      acceptanceCriteria: "Defect rate below 1.0% on AQL Level II incoming inspection.",
      amount: 24_000_000_000n,
      deadline: now + 14 * dayMs,
    },
  ];

  const deal2Terms: PrivateDealTerms = {
    dealId: deal2Id,
    title: "Industrial Sensor Manufacturing Batch #402 (500 Units)",
    description:
      "Contract manufacturing escrow for 500 ruggedized telemetry gateways with staged tooling and bill-of-lading inspection milestones.",
    ndaText:
      "CONFIDENTIAL MANUFACTURING & BOM AGREEMENT: Schematics, PCB gerbers, supplier pricing, and QA failure tolerances are trade secrets restricted to Buyer, Manufacturer, and designated Arbitrator.",
    governingLaw: "Canton of Zurich, Switzerland (Swiss Rules of International Arbitration)",
    buyerLegalName: "Meridian Industrial IoT AG",
    sellerLegalName: "Shenzhen Precision Assemblies Ltd.",
    milestones: deal2Milestones.map((m, index) => ({
      index,
      title: m.title,
      deliverables: m.deliverables,
      acceptanceCriteria: m.acceptanceCriteria,
      amountBaseUnits: m.amount.toString(),
    })),
    createdAtIso: new Date(now - 9 * dayMs).toISOString(),
  };

  const deal2Committed = await engine.commitDealTerms({
    dealId: deal2Id,
    terms: deal2Terms,
    viewingKeys: deal2Keys.list,
    buyerCommitHex: deal2Commitments.buyerCommitHex,
    sellerCommitHex: deal2Commitments.sellerCommitHex,
    arbiterCommitHex: deal2Commitments.arbiterCommitHex,
    createdAtIso: deal2Terms.createdAtIso,
  });

  const deal2BuyerKyc = await engine.proveCompliance({
    dealId: deal2Id,
    role: "buyer",
    issuerRootHex: deal2Kyc.tree.issuerRootHex,
    credential: deal2Kyc.buyerCredential,
  });

  const deal2EvidencePayload: DisputeEvidencePayload = {
    dealId: deal2Id,
    submittedBy: "buyer",
    summary: "Incoming AQL QA Inspection Report: 38/500 units failed IP67 seal pressure test",
    narrative:
      "Independent lab SGS conducted AQL Level II inspection upon customs clearance in Rotterdam. 38 of 500 enclosures failed IP67 pressure sealing due to gasket seating variance (7.6% defect rate vs 1.0% contract cap). Buyer requests a 25% purchase price reduction ($6,000 refund) to fund local rework while releasing 75% to Seller.",
    attachmentDigests: [
      {
        filename: "SGS-Rotterdam-IP67-Lab-Report-402.pdf",
        sha256Hex: blake2b256Hex(utf8ToBytes("sgs-report-402-pdf")),
        mimeType: "application/pdf",
      },
      {
        filename: "Rework-Quote-Rotterdam-Assembly.pdf",
        sha256Hex: blake2b256Hex(utf8ToBytes("rework-quote-rotterdam")),
        mimeType: "application/pdf",
      },
    ],
    submittedAtIso: new Date(now - 14 * 3_600_000).toISOString(),
  };

  // Wrap dispute evidence strictly for the Arbiter viewing key and authenticate via Buyer party secret.
  const deal2Evidence = await engine.submitDisputeEvidence({
    dealId: deal2Id,
    evidence: deal2EvidencePayload,
    viewingKeys: [{ role: "arbiter", viewingKeyHex: deal2Keys.record.arbiter }],
    partySecretHex: deal2Secrets.buyerSecretHex,
    createdAtIso: deal2EvidencePayload.submittedAtIso,
  });

  const deal2Datum: EscrowDatum = {
    dealId: deal2Id,
    buyer: parties.buyer.credential,
    buyerAddress: parties.buyer.address,
    seller: parties.seller.credential,
    sellerAddress: parties.seller.address,
    arbiter: parties.arbiter.credential,
    broker: null,
    stablecoin: {
      policyId: defaults.officialUsdcx.policyId,
      assetName: defaults.officialUsdcx.assetName,
    },
    totalAmount: 42_000_000_000n,
    milestones: deal2Milestones.map((m, idx) => ({
      amount: m.amount,
      specHash: hashMilestoneSpec(m),
      deadline: m.deadline,
      released: idx === 0,
    })),
    currentMilestone: 1,
    inspectionPeriodMs: 72 * 3_600_000,
    holdbackBps: 1000,
    holdbackDurationMs: 14 * dayMs,
    requireMidnightKyc: true,
    termsHash: deal2Committed.termsCommitmentHex,
    minAdaLovelace: DEFAULT_ESCROW_MIN_ADA,
    protocolFeeBps: protocolConfig.protocolFeeBps,
    feeTreasury: protocolConfig.feeTreasury,
    midnightGate: protocolConfig.midnightGate,
    disputeTimeoutMs: protocolConfig.disputeTimeoutMs,
    vestingScriptHash: protocolConfig.vestingScriptHash,
    status: {
      kind: "Disputed",
      disputedAt: now - 14 * 3_600_000,
      raisedByBuyer: true,
      wasDelivered: true,
      evidenceRoot: deal2Evidence.evidenceRootHex,
    },
  };

  const deal2Vault: DealPrivateVault = {
    dealId: deal2Id,
    bundle: deal2Committed.bundle,
    viewingKeys: deal2Keys.record,
    partySecrets: deal2Secrets,
    partyCommitments: deal2Commitments,
    kycMerkle: deal2Kyc.audit,
    evidenceEnvelopes: [deal2Evidence.envelope],
    verdictRuling: null,
    attestations: [deal2BuyerKyc.attestation],
    ledgerSnapshot: engine.getDealLedgerSnapshot(deal2Id),
  };

  const holdbackDatum = buildHoldbackDatum({
    seller: parties.seller.credential,
    buyer: parties.buyer.credential,
    stablecoin: {
      policyId: defaults.testUsdcx.policyId,
      assetName: defaults.testUsdcx.assetName,
    },
    holdbackAmount: 12_000_000_000n,
    startTime: now - 16 * dayMs,
    holdbackDurationMs: 30 * dayMs,
  });

  const holdbackTxHash = blake2b256Hex(utf8ToBytes("3scrow-demo-holdback-tx-1"));

  return {
    deals: [
      {
        dealId: deal1Id,
        datum: deal1Datum,
        remainingStablecoin: 60_000_000_000n,
        lovelace: DEFAULT_ESCROW_MIN_ADA,
        txHash: blake2b256Hex(utf8ToBytes("3scrow-demo-deal-1-tx")),
        outputIndex: 0,
        source: "demo",
        privateVault: deal1Vault,
      },
      {
        dealId: deal2Id,
        datum: deal2Datum,
        remainingStablecoin: 24_000_000_000n,
        lovelace: DEFAULT_ESCROW_MIN_ADA,
        txHash: blake2b256Hex(utf8ToBytes("3scrow-demo-deal-2-tx")),
        outputIndex: 0,
        source: "demo",
        privateVault: deal2Vault,
      },
    ],
    holdbacks: [
      {
        id: `${holdbackTxHash}#2`,
        txHash: holdbackTxHash,
        outputIndex: 2,
        datum: holdbackDatum,
        currentLockedAmount: 12_000_000_000n,
        source: "demo",
        dealTitle: "CloudEdge Enterprise SDK Acquisition (15% Warranty Holdback)",
      },
    ],
    balances: {
      lovelace: 485_000_000n,
      tUsdcx: 150_000_000_000n,
      usdcx: 45_000_000_000n,
    },
  };
}
