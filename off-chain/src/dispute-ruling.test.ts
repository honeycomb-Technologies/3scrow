import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import {
  blake2b256Hex, canonicalJson, computePartyCommitment, generateAttestorKeyPair,
  generateViewingKey, MidnightPrivacyEngine, utf8ToBytes, type MidnightAttestation,
} from "3scrow-midnight";
import {
  disputeVerdictHash, encodeDisputeRuling, MAX_RULING_FILE_BYTES, verifyDisputeRuling,
} from "./dispute-ruling.js";
import { deriveMidnightGate } from "./midnight-gate.js";
import {
  credentialFromAddress, hasBundledBlueprint, type EscrowDeployment, type ParsedEscrowUtxo,
} from "./types.js";

const deployment: EscrowDeployment = JSON.parse(
  readFileSync(new URL("../deployments/preprod.json", import.meta.url), "utf8"),
);
const gate = deployment.midnightGate;
const dealId = "11".repeat(32);
const evidenceRoot = "22".repeat(32);
const rationale = "The final invoice was missing.";
const rationaleDigest = blake2b256Hex(utf8ToBytes(rationale));
const buyerBps = 6500, sellerBps = 3500;

function disputed(termsHash: string): ParsedEscrowUtxo {
  const ref = { txHash: "33".repeat(32), outputIndex: 1 };
  const { escrowVault, feeCollectorAddress: buyerAddress, refScriptHolderAddress: sellerAddress } = deployment;
  return {
    ...ref,
    utxo: { input: ref, output: { address: escrowVault.address,
      amount: [{ unit: escrowVault.policyId + dealId, quantity: "1" }] } },
    remainingStablecoin: 5_000_000n, lovelace: 5_000_000n,
    datum: {
      dealId, termsHash, buyerAddress, sellerAddress, buyer: credentialFromAddress(buyerAddress),
      seller: credentialFromAddress(sellerAddress), arbiter: { kind: "script", hash: deployment.multisigArbiter!.scriptHash },
      broker: null, stablecoin: deployment.stablecoins.testUsdcx, totalAmount: 5_000_000n,
      milestones: [{ amount: 5_000_000n, deadline: 100, released: false, specHash: "44".repeat(32) }],
      currentMilestone: 0, holdbackBps: 0, holdbackDurationMs: 0, inspectionPeriodMs: 120_000,
      disputeTimeoutMs: 600_000, protocolFeeBps: 40, feeTreasury: buyerAddress,
      requireMidnightKyc: false, minAdaLovelace: 5_000_000n, vestingScriptHash: deployment.vesting.scriptHash,
      midnightGate: { kind: "script", hash: gate.scriptHash },
      status: { kind: "Disputed", disputedAt: 3, evidenceRoot, raisedByBuyer: true, wasDelivered: true },
    },
  };
}

describe.skipIf(!hasBundledBlueprint())("signed dispute rulings", () => {
  let input: ParsedEscrowUtxo;
  let attestation: MidnightAttestation;
  let verdictHash: string;
  let text: string;

  beforeAll(async () => {
    const engine = new MidnightPrivacyEngine({
      executeCompiledContract: true, allowFallbackToLocalSim: false, networkId: 0,
      attestorKeyPairs: [0, 1, 2].map(i => generateAttestorKeyPair(i)), threshold: 2,
    });
    gate.attestorPks = [...engine.getAttestorPublicKeys()];
    const derived = deriveMidnightGate(gate);
    gate.scriptHash = derived.scriptHash;
    gate.rewardAddress = derived.rewardAddress;
    const arbiterSecretHex = generateViewingKey();
    const createdAtIso = new Date().toISOString();
    const terms = await engine.commitDealTerms({
      dealId, buyerCommitHex: computePartyCommitment(generateViewingKey()),
      sellerCommitHex: computePartyCommitment(generateViewingKey()),
      arbiterCommitHex: computePartyCommitment(arbiterSecretHex),
      viewingKeys: [{ role: "arbiter", viewingKeyHex: generateViewingKey() }],
      terms: { dealId, title: "Design", description: "Brand assets", ndaText: "", governingLaw: "",
        milestones: [], createdAtIso },
    });
    input = disputed(terms.termsCommitmentHex);
    verdictHash = disputeVerdictHash(input, deployment, buyerBps, sellerBps, rationaleDigest);
    const result = await engine.commitVerdict({
      dealId, buyerBps, sellerBps, arbiterSecretHex, verdictHashHex: verdictHash,
      ruling: { dealId, buyerBps, sellerBps, rationale, evidenceRootHex: evidenceRoot, ruledAtIso: createdAtIso },
    });
    attestation = result.attestation;
    expect(attestation.proofStatus).toBe("compact-runtime-verified");
    text = encodeDisputeRuling(input, deployment, buyerBps, sellerBps, rationaleDigest, attestation);
    expect(text).not.toContain(arbiterSecretHex);
  });

  it("verifies a Compact verdict and returns just the public resolution arguments", () => {
    expect(text).toBe(canonicalJson(JSON.parse(text)));
    expect(text).not.toContain(rationale);
    const { actionCode, termsHash, payloadHash, signatures } = attestation;
    expect(verifyDisputeRuling(input, deployment, text)).toEqual({
      buyerBps, sellerBps, verdictHash,
      midnightAttestation: { dealId, actionCode, termsHash, payloadHash, signatures },
    });
  });

  it("rejects the same ruling against a different disputed output or evidence root", () => {
    const other = structuredClone(input);
    other.outputIndex = other.utxo.input.outputIndex = 2;
    expect(() => verifyDisputeRuling(other, deployment, text)).toThrow();
    const changed = structuredClone(input);
    if (changed.datum.status.kind !== "Disputed") throw new Error("Missing dispute");
    changed.datum.status.evidenceRoot = "aa".repeat(32);
    expect(() => verifyDisputeRuling(changed, deployment, text)).toThrow();
  });

  it("refuses to export a simulated or unrelated circuit response", () => {
    for (const mismatch of [
      { proofStatus: "local-sim" as const }, { circuitName: "proveCompliance" as const },
      { networkId: 1 as const }, { actionCode: 1 as const }, { termsHash: "aa".repeat(32) },
      { messageHashHex: "00".repeat(32) }, { midnightCommitmentHex: "" },
      { signatures: attestation.signatures.slice(0, 1) },
    ]) {
      expect(() => encodeDisputeRuling(input, deployment, buyerBps, sellerBps, rationaleDigest,
        { ...attestation, ...mismatch })).toThrow();
    }
  });

  it("requires a verdict transaction reference for ledger issuance and excludes it from the public file", () => {
    const ledger = { ...attestation, mode: "live" as const, proofStatus: "live-proof-server" as const };
    const issue = (a: MidnightAttestation & { verdictTxId?: string }) =>
      encodeDisputeRuling(input, deployment, buyerBps, sellerBps, rationaleDigest, a);
    expect(() => issue(ledger)).toThrow();
    expect(() => issue({ ...ledger, verdictTxId: "invalid" })).toThrow();
    const verdictTxId = "00" + "bc".repeat(32);
    expect(() => issue({ ...ledger, mode: "local-sim", verdictTxId })).toThrow();
    expect(issue({ ...ledger, verdictTxId })).toEqual(text);
  });

  it("checks the exact snapshotted gate, quorum, network, beacon, vault and disputed status", () => {
    for (const change of [
      { registered: false }, { threshold: 1 }, { networkId: 1 as const },
      { attestorPks: [...gate.attestorPks].reverse() }, { escrowScriptHash: "00".repeat(28) },
    ]) {
      const other = { ...deployment, midnightGate: { ...gate, ...change } };
      expect(() => verifyDisputeRuling(input, other, text)).toThrow();
    }
    for (const network of ["devnet", "preview", "mainnet"] as const) {
      expect(() => verifyDisputeRuling(input, { ...deployment, network }, text)).toThrow();
    }
    const changes: ((other: ParsedEscrowUtxo) => void)[] = [
      other => { other.datum.midnightGate = { kind: "script", hash: "00".repeat(28) }; },
      other => { other.datum.midnightGate = { kind: "key", hash: gate.scriptHash }; },
      other => { other.datum.termsHash = "55".repeat(32); },
      other => { other.datum.status = { kind: "AwaitingFunding" }; },
      other => { other.utxo.output.amount = []; },
      other => { other.utxo.output.address = deployment.feeCollectorAddress; },
      other => { other.utxo.input.txHash = "ff".repeat(32); },
    ];
    for (const change of changes) {
      const other = structuredClone(input);
      change(other);
      expect(() => verifyDisputeRuling(other, deployment, text)).toThrow();
    }
  });

  it("checks the signed split, rationale, action, deal and distinct signers", () => {
    const file = JSON.parse(text);
    const [a, b] = file.midnightAttestation.signatures;
    const replace = (change: object) => ({ midnightAttestation: { ...file.midnightAttestation, ...change } });
    for (const change of [
      { buyerBps: 5000, sellerBps: 5000 }, { buyerBps: -1, sellerBps: 10001 },
      { buyerBps: 0 }, { buyerBps: "6500" }, { buyerBps: 6500.1, sellerBps: 3499.9 },
      { rationaleDigest: "cc".repeat(32) }, { rationaleDigest: "AB".repeat(32) },
      replace({ actionCode: 1 }), replace({ dealId: "bb".repeat(32) }),
      replace({ termsHash: "aa".repeat(32) }), replace({ payloadHash: "dd".repeat(32) }),
      replace({ signatures: [a, a] }), replace({ signatures: [a] }),
      replace({ signatures: [a, { ...b, pkIndex: 4 }] }),
      replace({ signatures: [a, { ...b, signatureHex: "00".repeat(64) }] }),
    ]) {
      expect(() => verifyDisputeRuling(input, deployment, canonicalJson({ ...file, ...change }))).toThrow();
    }
  });

  it("requires a bounded, unambiguous public file", () => {
    const file = JSON.parse(text);
    const extra = { ...file.midnightAttestation, diagnostic: "Private data" };
    for (const bad of [
      "", "null", "{}", "[]", "{", text + " ".repeat(MAX_RULING_FILE_BYTES),
      text + "\u3000".repeat(MAX_RULING_FILE_BYTES / 2),
      text.replace(/^{/, '{"buyerBps":6500,'), canonicalJson({ ...file, domain: "unknown" }),
      canonicalJson({ ...file, unexpected: true }), canonicalJson({ ...file, midnightAttestation: extra }),
    ]) {
      expect(() => verifyDisputeRuling(input, deployment, bad)).toThrow();
    }
  });
});
