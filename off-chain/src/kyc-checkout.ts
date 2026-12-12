import type { UTxO } from "@meshsdk/core";
import {
  blake2b256Hex, canonicalJsonBytes, utf8ToBytes,
  verifyMidnightAttestation, verifyMidnightGateSignature,
  type AttestorSig, type ComplianceRole, type MidnightGateRedeemerData,
} from "3scrow-midnight";
import type { CreateDealInput } from "./escrow.js";
import { deriveMidnightGate } from "./midnight-gate.js";
import {
  ACTION_KYC_COMPLIANCE, assetClassUnit, computeDealId, credentialFromAddress,
  credentialsEqual, DEFAULT_ESCROW_MIN_ADA, hasBundledBlueprint, MAX_PROTOCOL_FEE_BPS,
  type EscrowConfig, type EscrowDatum, type EscrowDeployment, type SeedUtxo,
} from "./types.js";

type MilestoneSpec = { title: string; deliverables: string; acceptanceCriteria: string };

export function hashMilestoneSpec(spec: MilestoneSpec): string {
  return blake2b256Hex(utf8ToBytes(JSON.stringify({
    title: spec.title.trim(),
    deliverables: spec.deliverables.trim(),
    acceptanceCriteria: spec.acceptanceCriteria.trim(),
  })));
}

export type KycCheckoutPlan = MilestoneSpec & {
  network: "preprod";
  seed: SeedUtxo;
  dealId: string;
  buyerAddress: string;
  sellerAddress: string;
  arbiterHash: string;
  vaultPolicyId: string;
  gateHash: string;
  stablecoinUnit: string;
  amount: string;
  minAda: string;
  deadline: number;
  inspectionPeriodMs: number;
  protocolFeeBps: number;
  feeTreasury: string;
  disputeTimeoutMs: number;
  vestingScriptHash: string;
};

export type CheckoutProof = {
  network: "undeployed";
  contractAddress: string;
  deployTxId: string;
  termsTxId: string;
  buyerTxId: string;
  sellerTxId: string;
  dealId: string;
  termsDigestHex: string;
  termsHash: string;
  issuerRootHex: string;
  buyerNullifier: string;
  sellerNullifier: string;
};

export type KycCheckout = {
  plan: KycCheckoutPlan;
  proof: CheckoutProof;
  signatures: Record<"checkout" | ComplianceRole, readonly AttestorSig[]>;
};

export function checkoutTermsDigest(plan: KycCheckoutPlan): string {
  return blake2b256Hex(canonicalJsonBytes({ domain: "3scrow-preprod-kyc-terms-v1", plan }));
}

// The gate signs a nullifier. Sign the public terms and devnet record separately
// so a recipient can verify them without the private Compact commitment witness.
export function checkoutDigest(plan: KycCheckoutPlan, proof: CheckoutProof): string {
  return blake2b256Hex(canonicalJsonBytes({ domain: "3scrow-preprod-kyc-checkout-v1", plan, proof }));
}

export function checkoutAttestation(
  { proof, signatures }: KycCheckout,
  role: ComplianceRole,
): MidnightGateRedeemerData {
  return {
    dealId: proof.dealId,
    actionCode: ACTION_KYC_COMPLIANCE,
    termsHash: proof.termsHash,
    payloadHash: role === "buyer" ? proof.buyerNullifier : proof.sellerNullifier,
    signatures: signatures[role],
  };
}

function fields(value: unknown, names: string): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = names.split(" ");
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function digest(value: string): boolean {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function paymentKey(address: string) {
  if (typeof address === "string" && address.startsWith("addr_test1")) {
    try {
      const key = credentialFromAddress(address);
      if (key.kind === "key") return key;
    } catch {
    }
  }
  throw new Error("The checkout needs two valid Preprod payment addresses.");
}

export function assertCheckoutPlan(plan: KycCheckoutPlan, deployment: EscrowDeployment): void {
  if (!fields(plan, "network seed dealId buyerAddress sellerAddress arbiterHash vaultPolicyId gateHash stablecoinUnit amount minAda deadline inspectionPeriodMs protocolFeeBps feeTreasury disputeTimeoutMs vestingScriptHash title deliverables acceptanceCriteria") ||
      !fields(plan.seed, "txHash outputIndex") || !digest(plan.seed.txHash) ||
      !Number.isSafeInteger(plan.seed.outputIndex) || plan.seed.outputIndex < 0 ||
      plan.dealId !== computeDealId(plan.seed.txHash, plan.seed.outputIndex) ||
      ![plan.title, plan.deliverables, plan.acceptanceCriteria].every(value =>
        typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 512) ||
      typeof plan.amount !== "string" || !/^[1-9][0-9]{0,17}$/.test(plan.amount) ||
      plan.minAda !== DEFAULT_ESCROW_MIN_ADA.toString() ||
      ![plan.deadline, plan.inspectionPeriodMs, plan.disputeTimeoutMs].every(n => Number.isSafeInteger(n) && n > 0) ||
      plan.deadline > 8_640_000_000_000_000 ||
      !Number.isInteger(plan.protocolFeeBps) || plan.protocolFeeBps < 0 || plan.protocolFeeBps > MAX_PROTOCOL_FEE_BPS) {
    throw new Error("Invalid KYC checkout terms.");
  }
  if (credentialsEqual(paymentKey(plan.buyerAddress), paymentKey(plan.sellerAddress))) {
    throw new Error("Use different buyer and seller payment keys.");
  }
  const { midnightGate: gate, escrowVault: vault, multisigArbiter: arbiter } = deployment;
  if (plan.network !== "preprod" || deployment.network !== "preprod" || deployment.networkId !== 0 ||
      plan.vaultPolicyId !== vault.policyId || vault.policyId !== vault.scriptHash ||
      plan.gateHash !== gate.scriptHash || gate.escrowScriptHash !== vault.scriptHash ||
      !gate.registered || gate.networkId !== 0 || gate.threshold !== 2 || gate.attestorPks.length !== 3 ||
      !arbiter?.registered || arbiter.networkId !== 0 || plan.arbiterHash !== arbiter.scriptHash ||
      plan.stablecoinUnit !== assetClassUnit(deployment.stablecoins.testUsdcx) ||
      plan.feeTreasury !== deployment.feeCollectorAddress || plan.vestingScriptHash !== deployment.vesting.scriptHash ||
      !hasBundledBlueprint() || deriveMidnightGate(gate).scriptHash !== gate.scriptHash) {
    throw new Error("This checkout does not match the Preprod deployment.");
  }
}

export function assertCheckoutProof(plan: KycCheckoutPlan, proof: CheckoutProof): void {
  if (!fields(proof, "network contractAddress deployTxId termsTxId buyerTxId sellerTxId dealId termsDigestHex termsHash issuerRootHex buyerNullifier sellerNullifier") ||
      proof.network !== "undeployed" || proof.dealId !== plan.dealId ||
      proof.termsDigestHex !== checkoutTermsDigest(plan) ||
      ![proof.contractAddress, proof.termsHash, proof.issuerRootHex, proof.buyerNullifier, proof.sellerNullifier].every(digest) ||
      proof.buyerNullifier === proof.sellerNullifier) {
    throw new Error("The Midnight proof record does not match this checkout.");
  }
  const ids = [proof.deployTxId, proof.termsTxId, proof.buyerTxId, proof.sellerTxId];
  if (new Set(ids).size !== ids.length || !ids.every(id => typeof id === "string" && /^00[a-f0-9]{64}$/.test(id))) {
    throw new Error("Invalid Midnight devnet transaction references.");
  }
}

export function parseKycCheckout(text: string, deployment: EscrowDeployment): KycCheckout {
  let checkout: KycCheckout;
  try {
    if (text.length > 16384 || utf8ToBytes(text).length > 16384) throw new Error();
    checkout = JSON.parse(text);
    if (!fields(checkout, "plan proof signatures") || !fields(checkout.signatures, "checkout buyer seller")) {
      throw new Error();
    }
  } catch {
    throw new Error("Choose a signed KYC checkout JSON file up to 16 KiB.");
  }
  const { plan, proof, signatures } = checkout;
  assertCheckoutPlan(plan, deployment);
  assertCheckoutProof(plan, proof);
  const { attestorPks, threshold } = deployment.midnightGate;
  for (const group of Object.values(signatures)) {
    if (!Array.isArray(group) || group.length !== threshold ||
        new Set(group.map(sig => sig?.pkIndex)).size !== threshold ||
        !group.every(sig => fields(sig, "pkIndex signatureHex") &&
          Number.isInteger(sig.pkIndex) && sig.pkIndex >= 0 && sig.pkIndex < attestorPks.length &&
          typeof sig.signatureHex === "string" && /^[a-f0-9]{128}$/.test(sig.signatureHex))) {
      throw new Error("The checkout requires two distinct signatures per check.");
    }
  }
  const hash = checkoutDigest(plan, proof);
  if (!signatures.checkout.every(sig => verifyMidnightGateSignature(hash, sig.signatureHex, attestorPks[sig.pkIndex]))) {
    throw new Error("Invalid signature on the KYC checkout.");
  }
  for (const role of ["buyer", "seller"] as const) {
    const attestation = { ...checkoutAttestation(checkout, role), networkId: 0 as const };
    if (!verifyMidnightAttestation(attestation, attestorPks, threshold).valid) {
      throw new Error(`Invalid ${role} KYC attestation.`);
    }
  }
  return checkout;
}

function matchesSettings(p: KycCheckoutPlan, config: EscrowConfig | EscrowDatum): boolean {
  return config.midnightGate.kind === "script" && config.midnightGate.hash === p.gateHash &&
    config.protocolFeeBps === p.protocolFeeBps && config.feeTreasury === p.feeTreasury &&
    config.disputeTimeoutMs === p.disputeTimeoutMs && config.vestingScriptHash === p.vestingScriptHash;
}

export function assertCheckoutSettings({ plan }: Pick<KycCheckout, "plan">, config: EscrowConfig): void {
  if (config.paused || !matchesSettings(plan, config) || plan.inspectionPeriodMs < config.minInspectionMs ||
      !config.allowedStablecoins.some(coin => assetClassUnit(coin) === plan.stablecoinUnit)) {
    throw new Error("Current Preprod settings do not allow this checkout.");
  }
}

export function checkoutCreateParams(
  checkout: KycCheckout, config: EscrowConfig, buyerAddress: string, utxos: readonly UTxO[],
): CreateDealInput {
  assertCheckoutSettings(checkout, config);
  const { plan: p, proof } = checkout;
  if (p.buyerAddress !== buyerAddress) throw new Error("Connect the buyer wallet listed on this checkout.");
  if (Date.now() >= p.deadline) throw new Error("The checkout delivery deadline has passed.");
  const seedUtxo = utxos.find(u => u.input.txHash === p.seed.txHash && u.input.outputIndex === p.seed.outputIndex);
  if (!seedUtxo || seedUtxo.output.address !== buyerAddress || seedUtxo.output.scriptRef ||
      seedUtxo.output.plutusData || seedUtxo.output.dataHash ||
      seedUtxo.output.amount.length !== 1 || seedUtxo.output.amount[0].unit !== "lovelace") {
    throw new Error("The buyer input is unavailable. Request a fresh checkout if it was spent.");
  }
  return {
    buyerAddress, sellerAddress: p.sellerAddress, seedUtxo,
    arbiter: { kind: "script", hash: p.arbiterHash },
    stablecoin: { policyId: p.stablecoinUnit.slice(0, 56), assetName: p.stablecoinUnit.slice(56) },
    milestones: [{ amount: BigInt(p.amount), deadline: p.deadline, specHash: hashMilestoneSpec(p) }],
    inspectionPeriodMs: p.inspectionPeriodMs, minAdaLovelace: BigInt(p.minAda),
    requireMidnightKyc: true, termsHash: proof.termsHash,
  };
}

export function assertCheckoutDatum({ plan: p, proof }: KycCheckout, d: EscrowDatum): void {
  const [milestone] = d.milestones;
  if (!d.requireMidnightKyc || d.dealId !== p.dealId || d.termsHash !== proof.termsHash ||
      d.buyerAddress !== p.buyerAddress || !credentialsEqual(d.buyer, paymentKey(p.buyerAddress)) ||
      d.sellerAddress !== p.sellerAddress || !credentialsEqual(d.seller, paymentKey(p.sellerAddress)) ||
      d.arbiter.kind !== "script" || d.arbiter.hash !== p.arbiterHash ||
      d.broker !== null || d.holdbackBps !== 0 || d.holdbackDurationMs !== 0 ||
      assetClassUnit(d.stablecoin) !== p.stablecoinUnit || d.totalAmount !== BigInt(p.amount) ||
      d.minAdaLovelace !== BigInt(p.minAda) || d.inspectionPeriodMs !== p.inspectionPeriodMs ||
      d.milestones.length !== 1 || d.currentMilestone !== 0 || milestone.released ||
      milestone.amount !== d.totalAmount || milestone.deadline !== p.deadline ||
      milestone.specHash !== hashMilestoneSpec(p) || !matchesSettings(p, d)) {
    throw new Error("The Preprod deal does not match the signed KYC checkout.");
  }
}
