import { describe, expect, it } from "vitest";
import {
  blake2b256Hex, canonicalJson, createDisputeEvidenceEnvelope, deriveViewingKeyFromSecret,
  utf8ToBytes,
} from "3scrow-midnight";
import {
  MAX_DISPUTE_FILE_BYTES, openDisputeEvidence, sealDisputeEvidence,
} from "./dispute-evidence.js";
import type { ParsedEscrowUtxo } from "./types.js";

const hash = (n: number) => n.toString(16).padStart(64, "0");
const draft = {
  summary: "Missing source files",
  narrative: "The archive contained only the final PDF.",
  attachmentDigests: [{ filename: "invoice.pdf", mimeType: "application/pdf", sha256Hex: hash(9) }],
};

function funded(kyc = true, delivered = true): ParsedEscrowUtxo {
  const source = { txHash: hash(1), outputIndex: 2 };
  const buyer = { kind: "key" as const, hash: "1".repeat(56) };
  const seller = { kind: "key" as const, hash: "2".repeat(56) };
  const script = { kind: "script" as const, hash: "3".repeat(56) };
  return {
    ...source,
    utxo: { input: { ...source }, output: { address: "addr_test1vault", amount: [] } },
    remainingStablecoin: 5_000_000n, lovelace: 5_000_000n,
    datum: {
      dealId: hash(2), termsHash: hash(3), buyer, seller, arbiter: script, broker: null,
      buyerAddress: "addr_test1buyer", sellerAddress: "addr_test1seller", midnightGate: script,
      stablecoin: { policyId: "4".repeat(56), assetName: "01" }, totalAmount: 5_000_000n,
      milestones: [{ amount: 5_000_000n, deadline: 100, released: false, specHash: hash(4) }],
      currentMilestone: 0, holdbackBps: 0, holdbackDurationMs: 0, inspectionPeriodMs: 120_000,
      disputeTimeoutMs: 600_000, protocolFeeBps: 40, feeTreasury: "addr_test1treasury",
      requireMidnightKyc: kyc, minAdaLovelace: 5_000_000n, vestingScriptHash: script.hash,
      status: { kind: "Funded", fundedAt: 1, deliveredAt: delivered ? 2 : null,
        deliveryHash: delivered ? hash(5) : null },
    },
  };
}

function disputed(input: ParsedEscrowUtxo, evidenceRoot: string, raisedByBuyer: boolean) {
  const next = structuredClone(input);
  next.txHash = next.utxo.input.txHash = hash(6);
  next.outputIndex = next.utxo.input.outputIndex = 0;
  next.datum.status = {
    kind: "Disputed", disputedAt: 3, evidenceRoot, raisedByBuyer,
    wasDelivered: input.datum.status.kind === "Funded" && input.datum.status.deliveredAt !== null,
  };
  return next;
}

describe("portable dispute evidence", () => {
  for (const role of ["buyer", "seller"] as const) {
    for (const kyc of [true, false]) for (const delivered of [true, false]) {
      it(`opens a ${role} case across devices (KYC ${kyc}, delivered ${delivered})`, async () => {
        const input = funded(kyc, delivered);
        const { fileText, code, evidenceRoot } = await sealDisputeEvidence(input, role, draft);
        expect(code).toMatch(/^[a-f0-9]{64}$/);
        expect(fileText).toBe(canonicalJson(JSON.parse(fileText)));
        for (const secret of [code, draft.summary, draft.narrative, draft.attachmentDigests[0].filename]) {
          expect(fileText).not.toContain(secret);
        }
        expect(evidenceRoot).toBe(blake2b256Hex(utf8ToBytes(fileText)));
        const result = await openDisputeEvidence(input, fileText, code);
        expect(result).toMatchObject({ evidenceRoot, evidence: { ...draft, submittedBy: role, dealId: hash(2) } });
        const next = disputed(input, evidenceRoot, role === "buyer");
        expect(await openDisputeEvidence(next, fileText, " " + code.toUpperCase() + " ")).toEqual(result);
      });
    }
  }

  it("gives each file a separate recovery code and rejects mismatched codes", async () => {
    const input = funded();
    const a = await sealDisputeEvidence(input, "seller", { summary: "  Missing  ", narrative: " 私の記録 " });
    const b = await sealDisputeEvidence(input, "seller", draft);
    expect(a.code).not.toBe(b.code);
    expect((await openDisputeEvidence(input, a.fileText, a.code)).evidence)
      .toMatchObject({ summary: "Missing", narrative: "私の記録" });
    await expect(openDisputeEvidence(input, a.fileText, b.code)).rejects.toThrow(/code/i);
  });

  it("pins the funded output and verifies the dispute against the live role and root", async () => {
    const input = funded();
    const { fileText, code, evidenceRoot } = await sealDisputeEvidence(input, "buyer", draft);
    const stale = funded();
    stale.outputIndex = stale.utxo.input.outputIndex = 7;
    const rewritten = canonicalJson({ ...JSON.parse(fileText), outputIndex: 7 });
    await expect(openDisputeEvidence(stale, rewritten, code)).rejects.toThrow();
    const otherParty = funded();
    otherParty.datum.buyer = input.datum.seller;
    for (const other of [
      stale, otherParty, disputed(input, hash(7), true), disputed(input, evidenceRoot, false),
      { ...input, datum: { ...input.datum, dealId: hash(8) } },
      { ...input, datum: { ...input.datum, termsHash: hash(8) } },
    ]) await expect(openDisputeEvidence(other, fileText, code)).rejects.toThrow();
    await expect(sealDisputeEvidence(disputed(input, evidenceRoot, true), "buyer", draft)).rejects.toThrow();
    input.datum.status = { kind: "AwaitingFunding" };
    await expect(openDisputeEvidence(input, fileText, code)).rejects.toThrow();
    await expect(sealDisputeEvidence(input, "buyer", draft)).rejects.toThrow();
  });

  it("rejects malformed, oversized, ambiguous and altered files", async () => {
    const input = funded();
    const { fileText, code } = await sealDisputeEvidence(input, "buyer", draft);
    const file = JSON.parse(fileText);
    const envelope = file.envelope;
    for (const invalid of [
      "{", "null", "[]", " ".repeat(MAX_DISPUTE_FILE_BYTES + 1), fileText + " ",
      fileText.replace("{", '{"network":"preview",'),
      ...[
        { network: "preview" }, { code }, { domain: "another" }, { outputIndex: -1 },
        { submittedBy: "seller" }, { envelope: { ...envelope, code } },
        { envelope: { ...envelope, wrappedKeys: [...envelope.wrappedKeys, ...envelope.wrappedKeys] } },
        { envelope: { ...envelope, ciphertextHex: hash(3) } },
        { envelope: { ...envelope, ivHex: "a".repeat(24) } },
      ].map(changes => canonicalJson({ ...file, ...changes })),
    ]) await expect(openDisputeEvidence(input, invalid, code)).rejects.toThrow();
  });

  it("validates private fields even when the envelope and on-chain commitment agree", async () => {
    const input = funded();
    const { fileText, code } = await sealDisputeEvidence(input, "buyer", draft);
    const { envelope: original, ...header } = JSON.parse(fileText);
    const viewingKeyHex = deriveViewingKeyFromSecret(
      canonicalJson({ header, party: input.datum.buyer, code }), "arbiter", input.datum.dealId,
    );
    for (const changes of [
      { submittedBy: "seller" as const }, { attachmentDigests: [{ ...draft.attachmentDigests[0], sha256Hex: "bad" }] },
      { submittedAtIso: "invalid" }, { summary: "" }, { unexpected: "field" },
    ]) {
      const { envelope } = await createDisputeEvidenceEnvelope({
        evidence: { ...draft, dealId: header.dealId, submittedBy: "buyer", submittedAtIso: original.createdAtIso, ...changes },
        viewingKeys: [{ role: "arbiter", viewingKeyHex }], createdAtIso: original.createdAtIso,
      });
      const forged = canonicalJson({ ...header, envelope });
      const next = disputed(input, blake2b256Hex(utf8ToBytes(forged)), true);
      await expect(openDisputeEvidence(next, forged, code)).rejects.toThrow(/decrypted evidence/);
    }
  });

  it("rejects a non-testnet address or mismatched raw output before sealing", async () => {
    const input = funded();
    input.utxo.output.address = "addr1vault";
    await expect(sealDisputeEvidence(input, "buyer", draft)).rejects.toThrow(/Preprod/);
    const stale = funded();
    stale.utxo.input.txHash = hash(99);
    await expect(sealDisputeEvidence(stale, "buyer", draft)).rejects.toThrow(/changed/);
  });

  it("limits free text and accepts only file digests", async () => {
    const attachment = draft.attachmentDigests[0];
    for (const invalid of [
      { summary: " " }, { summary: "a".repeat(257) }, { narrative: "" },
      { narrative: "a".repeat(8193) }, { attachmentDigests: Array(9).fill(attachment) },
      { attachmentDigests: Array(1) },
      { attachmentDigests: [{ ...attachment, sha256Hex: "invalid" }] },
      { attachmentDigests: [{ ...attachment, filename: "../invoice.pdf" }] },
      { attachmentDigests: [{ ...attachment, contents: "raw data" }] },
    ]) await expect(sealDisputeEvidence(funded(), "seller", { ...draft, ...invalid }).then(() => "accepted")).rejects.toThrow();
  });
});
