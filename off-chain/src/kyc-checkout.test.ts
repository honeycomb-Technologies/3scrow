import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildMidnightGateMessageHex, createThresholdAttestationSignatures, generateAttestorKeyPair,
  verifyMidnightAttestation,
} from "3scrow-midnight";
import {
  assertCheckoutDatum, checkoutAttestation, checkoutCreateParams, checkoutDigest,
  checkoutTermsDigest, parseKycCheckout, type KycCheckout, type KycCheckoutPlan,
} from "./kyc-checkout.js";
import { deriveMidnightGate } from "./midnight-gate.js";
import {
  assetClassUnit, computeDealId, credentialFromAddress, hasBundledBlueprint,
  type EscrowConfig, type EscrowDatum, type EscrowDeployment,
} from "./types.js";

const hash = (n: number) => n.toString(16).padStart(64, "0");
const deployment: EscrowDeployment = JSON.parse(readFileSync(new URL("../deployments/preprod.json", import.meta.url), "utf8"));
const keys = [0, 1, 2].map(i => generateAttestorKeyPair(i));
const sign = (message: string) => createThresholdAttestationSignatures(message, keys, 2);
const gate = deployment.midnightGate;
gate.attestorPks = keys.map(k => k.publicKeyHex);
if (hasBundledBlueprint()) gate.scriptHash = deriveMidnightGate(gate).scriptHash;
const seed = { txHash: hash(9), outputIndex: 2 };
const plan: KycCheckoutPlan = {
  network: "preprod", dealId: computeDealId(seed.txHash, seed.outputIndex), seed,
  buyerAddress: deployment.feeCollectorAddress, sellerAddress: deployment.refScriptHolderAddress,
  vaultPolicyId: deployment.escrowVault.policyId, gateHash: gate.scriptHash,
  arbiterHash: deployment.multisigArbiter!.scriptHash, stablecoinUnit: assetClassUnit(deployment.stablecoins.testUsdcx),
  feeTreasury: deployment.feeCollectorAddress, protocolFeeBps: 40,
  amount: "5000000", minAda: "5000000", deadline: Date.now() + 86_400_000,
  inspectionPeriodMs: 172_800_000, disputeTimeoutMs: 300_000, vestingScriptHash: deployment.vesting.scriptHash,
  title: "Sample", deliverables: "Delivery", acceptanceCriteria: "Review",
};
const proof = {
  network: "undeployed" as const, contractAddress: hash(1), dealId: plan.dealId,
  termsDigestHex: checkoutTermsDigest(plan), termsHash: hash(2), issuerRootHex: hash(3),
  buyerNullifier: hash(4), sellerNullifier: hash(5),
  deployTxId: "00" + hash(6), termsTxId: "00" + hash(7), buyerTxId: "00" + hash(8), sellerTxId: "00" + hash(9),
};
const checkout: KycCheckout = {
  plan, proof, signatures: { checkout: sign(checkoutDigest(plan, proof)), buyer: [], seller: [] },
};
for (const role of ["buyer", "seller"] as const) {
  checkout.signatures[role] = sign(buildMidnightGateMessageHex({ ...checkoutAttestation(checkout, role), networkId: 0 }));
}
const config: EscrowConfig = {
  paused: false, minInspectionMs: 120_000, disputeTimeoutMs: plan.disputeTimeoutMs,
  allowedStablecoins: [deployment.stablecoins.testUsdcx], protocolFeeBps: 40,
  feeTreasury: plan.feeTreasury, midnightGate: { kind: "script", hash: plan.gateHash },
  vestingScriptHash: plan.vestingScriptHash,
};
const input = { input: seed, output: { address: plan.buyerAddress, amount: [{ unit: "lovelace", quantity: "6000000" }] } };
const parse = (data: unknown, d = deployment) => parseKycCheckout(JSON.stringify(data), d);

describe.skipIf(!hasBundledBlueprint())("signed sample KYC checkout", () => {
  it("verifies the settled VESPR record without treating the archive as a new checkout", () => {
    const manifest = JSON.parse(readFileSync(new URL("../deployments/preprod.json", import.meta.url), "utf8"));
    const raw = readFileSync(new URL("../deployments/vespr-kyc.json", import.meta.url), "utf8");
    const { checkout, cardano } = JSON.parse(raw);
    const verified = parse(checkout, manifest);
    expect(verified.plan.dealId).toBe(cardano.id);
    expect(verified.proof.termsHash).toBe(cardano.termsHash);
    expect([cardano.fund.gate, cardano.final.gate]).toEqual([verified.plan.gateHash, verified.plan.gateHash]);
    expect(() => parseKycCheckout(raw, manifest)).toThrow(/signed KYC checkout JSON/);
    checkout.proof.sellerNullifier = hash(99);
    expect(() => parse(checkout, manifest)).toThrow();
  });

  it("verifies a pair of independent gate authorizations and pins the buyer input", () => {
    const checked = parse(checkout);
    for (const role of ["buyer", "seller"] as const) {
      const auth = checkoutAttestation(checked, role);
      expect(verifyMidnightAttestation({ ...auth, networkId: 0 }, gate.attestorPks, 2).valid).toBe(true);
      expect(auth.payloadHash).toBe(role === "buyer" ? proof.buyerNullifier : proof.sellerNullifier);
    }
    const params = checkoutCreateParams(checked, config, plan.buyerAddress, [input]);
    expect(params).toMatchObject({ seedUtxo: input, requireMidnightKyc: true, termsHash: proof.termsHash });
    const datum: EscrowDatum = {
      ...config, ...params, dealId: plan.dealId, buyer: credentialFromAddress(plan.buyerAddress),
      seller: credentialFromAddress(plan.sellerAddress), totalAmount: 5_000_000n,
      milestones: [{ ...params.milestones[0], released: false }], currentMilestone: 0,
      holdbackBps: 0, holdbackDurationMs: 0, broker: null, minAdaLovelace: 5_000_000n,
      requireMidnightKyc: true, status: { kind: "AwaitingFunding" },
    };
    expect(() => assertCheckoutDatum(checked, datum)).not.toThrow();
    for (const changed of [
      { totalAmount: 1n }, { sellerAddress: plan.buyerAddress }, { seller: datum.buyer },
      { termsHash: hash(10) }, { minAdaLovelace: 6_000_000n }, { protocolFeeBps: 50 },
      { requireMidnightKyc: false }, { holdbackBps: 5 }, { broker: { address: plan.sellerAddress, feeBps: 10 } },
      { milestones: [{ ...datum.milestones[0], deadline: plan.deadline + 1 }] },
      { midnightGate: { kind: "script" as const, hash: "0".repeat(56) } },
    ]) expect(() => assertCheckoutDatum(checked, { ...datum, ...changed })).toThrow();
  });

  it("rejects altered records, unexpected fields, copied signatures and invalid signers", () => {
    const { signatures } = checkout;
    for (const changed of [
      { extra: true }, { plan: { ...plan, amount: "1" } }, { plan: { ...plan, sellerAddress: plan.buyerAddress } },
      { proof: { ...proof, termsHash: hash(10) } }, { proof: { ...proof, sellerTxId: "00" + hash(11) } },
      { proof: { ...proof, extra: "unrecognized" } }, { proof: { ...proof, issuerRootHex: null } },
      { signatures: { ...signatures, checkout: signatures.buyer } },
      { signatures: { ...signatures, seller: signatures.buyer } },
      { signatures: { ...signatures, buyer: [signatures.buyer[0], signatures.buyer[0]] } },
      { signatures: { ...signatures, buyer: [signatures.buyer[0]] } },
      { signatures: { ...signatures, seller: [null, null] } },
    ]) expect(() => parse({ ...checkout, ...changed })).toThrow();
    expect(() => parseKycCheckout("{invalid", deployment)).toThrow(/checkout JSON/);
    expect(() => parseKycCheckout(" ".repeat(16384) + JSON.stringify(checkout), deployment)).toThrow(/16 KiB/);
    expect(() => parse(checkout, { ...deployment, network: "preview" })).toThrow();
    expect(() => parse(checkout, { ...deployment, midnightGate: { ...gate, threshold: 1 } })).toThrow();
    expect(() => parse(checkout, { ...deployment, midnightGate: { ...gate, attestorPks: [...gate.attestorPks].reverse() } })).toThrow();
  });

  it("blocks a wrong wallet, spent input, stale settings and expired creation", () => {
    expect(() => checkoutCreateParams(checkout, config, plan.sellerAddress, [input])).toThrow(/buyer wallet/);
    expect(() => checkoutCreateParams(checkout, config, plan.buyerAddress, [])).toThrow(/buyer input/);
    for (const change of [{ paused: true }, { protocolFeeBps: 50 }, { allowedStablecoins: [] }]) {
      expect(() => checkoutCreateParams(checkout, { ...config, ...change }, plan.buyerAddress, [input])).toThrow(/settings/);
    }
    const expired = { ...checkout, plan: { ...plan, deadline: Date.now() - 1 } };
    expect(() => checkoutCreateParams(expired, config, plan.buyerAddress, [input])).toThrow(/deadline/);
  });
});
