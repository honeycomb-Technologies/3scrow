import { existsSync, readFileSync } from "node:fs";
import { createPublicKey, verify as nodeVerify } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ESCROW_PRIVACY_CIRCUITS,
  MIDNIGHT_ACTION_CODES,
  MIDNIGHT_DOMAIN_PREFIX_HEX,
  MidnightPrivacyEngine,
  MidnightPrivacyError,
  SelectiveDisclosureError,
  buildMidnightGateMessage,
  buildMidnightGateMessageHex,
  buildMidnightGateMessagePreimage,
  bytesToHex,
  computeDealTermsHash,
  computeVerdictCommitment,
  createDisputeEvidenceEnvelope,
  createMidnightPreprodConfig,
  createPrivateTermsBundle,
  createPublicObserverView,
  decryptBundleWithViewingKey,
  decryptEvidenceForArbiter,
  decryptEvidenceWithViewingKey,
  deriveDeterministicAttestorKeyPairs,
  deriveViewingKeyFromSecret,
  generateAttestorKeyPair,
  generateViewingKey,
  hexToBytes,
  loadCompiledCompactArtifact,
  signMidnightGateMessage,
  verifyMidnightAttestation,
  verifyMidnightGateSignature,
  verifyVerdictAttestation,
  type DisputeEvidencePayload,
  type KycCredential,
  type PrivateDealTerms,
  type VerdictRuling,
} from "./index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = resolve(__dirname, "../build/escrow_privacy");

const DEAL_ID = "11".repeat(32);
const ISSUER_ROOT = "aa".repeat(32);
const TERMS_SALT = "55".repeat(32);
const TERMS_SECRET = "66".repeat(32);
const EVIDENCE_SECRET = "77".repeat(32);
const ARBITER_SECRET = "88".repeat(32);

function sampleTerms(dealId = DEAL_ID): PrivateDealTerms {
  return {
    dealId,
    title: "Confidential M&A Asset Purchase — Domain & IP Transfer",
    description: "Transfer of premium domain portfolio, source repositories, and commercial trademark.",
    ndaText: "STRICT NDA: Neither party may disclose pricing, customer lists, or closing conditions.",
    governingLaw: "Delaware, USA",
    buyerLegalName: "Acquirer Holdings LLC",
    sellerLegalName: "Foundry Labs Inc.",
    milestones: [
      {
        index: 0,
        title: "Registrar Auth Code & DNS Control",
        deliverables: "EPP transfer completion and verified registrar ownership",
        acceptanceCriteria: "WHOIS + DNSSEC TXT proof verified by buyer",
        amountBaseUnits: "25000000000",
      },
      {
        index: 1,
        title: "Repository & Trademark Assignment",
        deliverables: "Signed USPTO assignment and private git archive",
        acceptanceCriteria: "Artifact hash verified and zero critical IP encumbrances",
        amountBaseUnits: "75000000000",
      },
    ],
    customClauses: {
      holdbackIndemnity: "15% held in linear vesting for 90 days post-close",
      arbitrationVenue: "3scrow M-of-N Commercial Arbitration Panel",
    },
    createdAtIso: "2026-12-10T12:00:00.000Z",
  };
}

function validKycCredential(subjectByte: string, overrides: Partial<KycCredential> = {}): KycCredential {
  return {
    subjectSecretHex: subjectByte.repeat(32),
    issuerRootHex: ISSUER_ROOT,
    isActive: true,
    isSanctioned: false,
    jurisdictionCode: 840,
    subjectLabel: "Verified Entity",
    ...overrides,
  };
}

describe("Compiled Compact contract artifact (escrow_privacy.compact)", () => {
  it("produces compiled contract JS, types, manifest, and all 5 ZKIR circuit files", () => {
    expect(existsSync(resolve(BUILD_DIR, "contract/index.js"))).toBe(true);
    expect(existsSync(resolve(BUILD_DIR, "contract/index.d.ts"))).toBe(true);
    expect(existsSync(resolve(BUILD_DIR, "compiler/contract-manifest.json"))).toBe(true);

    for (const circuit of ESCROW_PRIVACY_CIRCUITS) {
      expect(existsSync(resolve(BUILD_DIR, `zkir/${circuit}.zkir`))).toBe(true);
    }

    const manifest = JSON.parse(
      readFileSync(resolve(BUILD_DIR, "compiler/contract-manifest.json"), "utf8"),
    ) as { "compiler-version": string; "language-version": string };
    expect(manifest["compiler-version"]).toBe("0.36.1");
    expect(manifest["language-version"]).toBe("0.28.0");
  });

  it("executes all 5 compiled Compact circuits on compact-runtime and enforces ZK assertions", async () => {
    const rt = await import("@midnight-ntwrk/compact-runtime");
    const mod = await import("../build/escrow_privacy/contract/index.js");

    expect(Object.keys(mod.circuitSignatures).sort()).toEqual(
      [...ESCROW_PRIVACY_CIRCUITS].sort(),
    );

    interface PrivateState {
      termsSecret: Uint8Array;
      evidenceSecret: Uint8Array;
      arbiterSecret: Uint8Array;
      kyc: {
        subjectSecret: Uint8Array;
        issuerRoot: Uint8Array;
        isActive: boolean;
        isSanctioned: boolean;
        jurisdictionCode: bigint;
      };
    }

    const witnesses = {
      localTermsSecret: ({ privateState }: { privateState: PrivateState }): [PrivateState, Uint8Array] => [
        privateState,
        privateState.termsSecret,
      ],
      localKycCredential: ({ privateState }: { privateState: PrivateState }) => [
        privateState,
        privateState.kyc,
      ] as [PrivateState, PrivateState["kyc"]],
      localEvidenceSecret: ({ privateState }: { privateState: PrivateState }): [PrivateState, Uint8Array] => [
        privateState,
        privateState.evidenceSecret,
      ],
      localArbiterSecret: ({ privateState }: { privateState: PrivateState }): [PrivateState, Uint8Array] => [
        privateState,
        privateState.arbiterSecret,
      ],
    };

    const contract = new mod.Contract<PrivateState>(witnesses);
    const addr = "0".repeat(64);
    const issuerRoot = new Uint8Array(32).fill(0xaa);
    const baseState: PrivateState = {
      termsSecret: new Uint8Array(32).fill(1),
      evidenceSecret: new Uint8Array(32).fill(2),
      arbiterSecret: new Uint8Array(32).fill(3),
      kyc: {
        subjectSecret: new Uint8Array(32).fill(4),
        issuerRoot,
        isActive: true,
        isSanctioned: false,
        jurisdictionCode: 840n,
      },
    };

    const init = await contract.initialState(rt.createConstructorContext(baseState, addr));
    const dealId = new Uint8Array(32).fill(0x11);
    const termsDigest = new Uint8Array(32).fill(0x22);

    const makeCtx = (
      circuitId: string,
      contractState: Parameters<typeof rt.createCircuitContext>[0]["contractState"],
      privateState: PrivateState,
    ) =>
      rt.createCircuitContext({
        circuitId,
        contractAddress: addr,
        coinPublicKeyOrZswapState: addr,
        contractState,
        privateState,
      });

    // 1. commitDealTerms
    const r1 = await contract.impureCircuits.commitDealTerms(
      makeCtx("commitDealTerms", init.currentContractState, baseState),
      dealId,
      termsDigest,
    );
    const s1 = r1.context.callContext.currentQueryContext.state;
    expect(r1.result.length).toBe(32);
    expect(mod.ledger(s1).dealTerms.member(dealId)).toBe(true);

    // 2. proveCompliance rejects sanctioned credential inside the Compact circuit
    const sanctionedState: PrivateState = {
      ...baseState,
      kyc: { ...baseState.kyc, isSanctioned: true },
    };
    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", s1, sanctionedState),
        dealId,
        1n,
        issuerRoot,
      ),
    ).rejects.toThrow(/sanctions/i);

    // 3. proveCompliance succeeds for buyer (bit 1), then rejects duplicate nullifier replay
    const r2 = await contract.impureCircuits.proveCompliance(
      makeCtx("proveCompliance", s1, baseState),
      dealId,
      1n,
      issuerRoot,
    );
    const s2 = r2.context.callContext.currentQueryContext.state;
    expect(mod.ledger(s2).dealCompliance.lookup(dealId)).toBe(1n);
    expect(mod.ledger(s2).kycNullifiers.member(r2.result)).toBe(true);

    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", s2, baseState),
        dealId,
        1n,
        issuerRoot,
      ),
    ).rejects.toThrow(/nullifier already used/i);

    // 4. proveCompliance for seller (bit 2) updates bitmask to 3 (both)
    const sellerState: PrivateState = {
      ...baseState,
      kyc: { ...baseState.kyc, subjectSecret: new Uint8Array(32).fill(5) },
    };
    const r2Seller = await contract.impureCircuits.proveCompliance(
      makeCtx("proveCompliance", s2, sellerState),
      dealId,
      2n,
      issuerRoot,
    );
    const s2b = r2Seller.context.callContext.currentQueryContext.state;
    expect(mod.ledger(s2b).dealCompliance.lookup(dealId)).toBe(3n);

    // 5. commitDelivery & submitDisputeEvidence
    const r3 = await contract.impureCircuits.commitDelivery(
      makeCtx("commitDelivery", s2b, baseState),
      dealId,
      0n,
      new Uint8Array(32).fill(0x55),
    );
    const s3 = r3.context.callContext.currentQueryContext.state;
    expect(mod.ledger(s3).deliveryCommitments.member(dealId)).toBe(true);

    const r4 = await contract.impureCircuits.submitDisputeEvidence(
      makeCtx("submitDisputeEvidence", s3, baseState),
      dealId,
      new Uint8Array(32).fill(0x66),
    );
    const s4 = r4.context.callContext.currentQueryContext.state;
    expect(mod.ledger(s4).evidenceRoots.member(dealId)).toBe(true);

    // 6. commitVerdict rejects BPS != 10000 inside the Compact circuit, then accepts 6000 + 4000
    await expect(
      contract.impureCircuits.commitVerdict(
        makeCtx("commitVerdict", s4, baseState),
        dealId,
        6000n,
        3999n,
        new Uint8Array(32).fill(0xcc),
      ),
    ).rejects.toThrow(/sum to 10000/i);

    const r5 = await contract.impureCircuits.commitVerdict(
      makeCtx("commitVerdict", s4, baseState),
      dealId,
      6000n,
      4000n,
      new Uint8Array(32).fill(0xcc),
    );
    const s5 = r5.context.callContext.currentQueryContext.state;
    expect(mod.ledger(s5).disputeVerdicts.member(dealId)).toBe(true);
  });
});

describe("Canonical Cardano midnight_gate.ak crypto vectors (spec/3scrow.md §2.4)", () => {
  it("matches independent Python Blake2b-256 reference vectors byte-for-byte", () => {
    const dealId = "11".repeat(32);
    const termsHash = "22".repeat(32);
    const payloadHash = "33".repeat(32);
    const verdictHash = "44".repeat(32);

    // Reference vector from Python hashlib.blake2b(deal_id || be4(6000) || be4(4000) || verdict_hash, digest_size=32)
    const verdictCommitment = computeVerdictCommitment(dealId, 6000, 4000, verdictHash);
    expect(verdictCommitment).toBe(
      "5065348ccf0dea8e740f57e91e786934598505a7a5fe2aa11fe544c0064ad517",
    );

    // Exact 116-byte preimage layout check
    const preimage = buildMidnightGateMessagePreimage({
      networkId: 0,
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
      termsHash,
      payloadHash,
    });
    expect(preimage.length).toBe(116);
    expect(bytesToHex(preimage.slice(0, 18))).toBe(MIDNIGHT_DOMAIN_PREFIX_HEX);
    expect(preimage[18]).toBe(0);
    expect(bytesToHex(preimage.slice(19, 51))).toBe(dealId);
    expect(preimage[51]).toBe(1);
    expect(bytesToHex(preimage.slice(52, 84))).toBe(termsHash);
    expect(bytesToHex(preimage.slice(84, 116))).toBe(payloadHash);

    // Reference vector from Python hashlib.blake2b(preimage, digest_size=32)
    const kycMsgHex = buildMidnightGateMessageHex({
      networkId: 0,
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
      termsHash,
      payloadHash,
    });
    expect(kycMsgHex).toBe(
      "02962a7ddbbbcfe7eebf7b8e1f44f4fc2eb2e58862423f3bea3359a74e7df185",
    );

    // Reference vector for mainnet (networkId=1) DISPUTE_VERDICT (actionCode=3)
    const verdictMsgHex = buildMidnightGateMessageHex({
      networkId: 1,
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT,
      termsHash,
      payloadHash: verdictCommitment,
    });
    expect(verdictMsgHex).toBe(
      "2274e91216feff4c6544697d9a402aed2e09de44053422604479e04ce25928e4",
    );
  });

  it("matches RFC 8032 §7.1 Ed25519 Test Vector 1 and verifies with Node OpenSSL", () => {
    const rfcSecret = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
    const rfcExpectedPk = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
    const rfcExpectedSig =
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155" +
      "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b";

    const kp = generateAttestorKeyPair(0, rfcSecret);
    expect(kp.publicKeyHex).toBe(rfcExpectedPk);

    const emptySig = signMidnightGateMessage(new Uint8Array(0), kp.privateKeyHex);
    expect(emptySig).toBe(rfcExpectedSig);
    expect(verifyMidnightGateSignature(new Uint8Array(0), emptySig, kp.publicKeyHex)).toBe(true);

    // Cross-verify a 32-byte Midnight gate message signature using independent Node OpenSSL Ed25519
    const msgBytes = buildMidnightGateMessage({
      networkId: 0,
      dealId: DEAL_ID,
      actionCode: MIDNIGHT_ACTION_CODES.DELIVERY_PROOF,
      termsHash: "22".repeat(32),
      payloadHash: "99".repeat(32),
    });
    const sigHex = signMidnightGateMessage(msgBytes, kp.privateKeyHex);
    expect(verifyMidnightGateSignature(msgBytes, sigHex, kp.publicKeyHex)).toBe(true);

    // ASN.1 SPKI header for 32-byte raw Ed25519 public key: 302a300506032b6570032100 + 32B pubkey
    const spkiDer = Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(hexToBytes(kp.publicKeyHex)),
    ]);
    const nodePubKey = createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    const opensslOk = nodeVerify(null, Buffer.from(msgBytes), nodePubKey, Buffer.from(hexToBytes(sigHex)));
    expect(opensslOk).toBe(true);
  });

  it("computes deterministic terms hash independent of JSON key order", () => {
    const termsA = sampleTerms();
    const termsB: PrivateDealTerms = {
      createdAtIso: termsA.createdAtIso,
      milestones: termsA.milestones,
      governingLaw: termsA.governingLaw,
      ndaText: termsA.ndaText,
      description: termsA.description,
      title: termsA.title,
      dealId: termsA.dealId,
      sellerLegalName: termsA.sellerLegalName,
      buyerLegalName: termsA.buyerLegalName,
      customClauses: {
        arbitrationVenue: termsA.customClauses!.arbitrationVenue!,
        holdbackIndemnity: termsA.customClauses!.holdbackIndemnity!,
      },
    };
    expect(computeDealTermsHash(termsA, TERMS_SALT)).toBe(computeDealTermsHash(termsB, TERMS_SALT));
    expect(computeDealTermsHash(termsA, TERMS_SALT)).not.toBe(
      computeDealTermsHash(termsA, "99".repeat(32)),
    );
  });

  it("rejects duplicate signer replay and below-threshold signatures in verifyMidnightAttestation", () => {
    const attestors = deriveDeterministicAttestorKeyPairs(3);
    const pks = attestors.map((a) => a.publicKeyHex);
    const msgHex = buildMidnightGateMessageHex({
      networkId: 0,
      dealId: DEAL_ID,
      actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
      termsHash: "22".repeat(32),
      payloadHash: "33".repeat(32),
    });

    const sig0 = signMidnightGateMessage(msgHex, attestors[0]!.privateKeyHex);
    const sig1 = signMidnightGateMessage(msgHex, attestors[1]!.privateKeyHex);

    // Duplicate signer pkIndex 0 repeated twice must NOT satisfy threshold=2
    const replayAttempt = verifyMidnightAttestation(
      {
        networkId: 0,
        dealId: DEAL_ID,
        actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
        termsHash: "22".repeat(32),
        payloadHash: "33".repeat(32),
        messageHashHex: msgHex,
        signatures: [
          { pkIndex: 0, signatureHex: sig0 },
          { pkIndex: 0, signatureHex: sig0 },
        ],
      },
      pks,
      2,
    );
    expect(replayAttempt.valid).toBe(false);
    expect(replayAttempt.validSignerIndices).toEqual([0]);

    // 2 distinct valid signers satisfy threshold=2
    const valid = verifyMidnightAttestation(
      {
        networkId: 0,
        dealId: DEAL_ID,
        actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
        termsHash: "22".repeat(32),
        payloadHash: "33".repeat(32),
        messageHashHex: msgHex,
        signatures: [
          { pkIndex: 0, signatureHex: sig0 },
          { pkIndex: 1, signatureHex: sig1 },
        ],
      },
      pks,
      2,
    );
    expect(valid.valid).toBe(true);
    expect(valid.validSignerIndices).toEqual([0, 1]);

    // Strict parity with midnight_gate.ak: duplicate pkIndex fails even if 2 valid signers already passed
    const trailingDuplicate = verifyMidnightAttestation(
      {
        networkId: 0,
        dealId: DEAL_ID,
        actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
        termsHash: "22".repeat(32),
        payloadHash: "33".repeat(32),
        messageHashHex: msgHex,
        signatures: [
          { pkIndex: 0, signatureHex: sig0 },
          { pkIndex: 1, signatureHex: sig1 },
          { pkIndex: 0, signatureHex: sig0 },
        ],
      },
      pks,
      2,
    );
    expect(trailingDuplicate.valid).toBe(false);

    // Cross-network replay (testnet signature replayed on mainnet) fails
    const crossNetwork = verifyMidnightAttestation(
      {
        networkId: 1,
        dealId: DEAL_ID,
        actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
        termsHash: "22".repeat(32),
        payloadHash: "33".repeat(32),
        signatures: [
          { pkIndex: 0, signatureHex: sig0 },
          { pkIndex: 1, signatureHex: sig1 },
        ],
      },
      pks,
      2,
    );
    expect(crossNetwork.valid).toBe(false);

    // Cross-deal replay (dealId changed) fails
    const crossDeal = verifyMidnightAttestation(
      {
        networkId: 0,
        dealId: "99".repeat(32),
        actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
        termsHash: "22".repeat(32),
        payloadHash: "33".repeat(32),
        signatures: [
          { pkIndex: 0, signatureHex: sig0 },
          { pkIndex: 1, signatureHex: sig1 },
        ],
      },
      pks,
      2,
    );
    expect(crossDeal.valid).toBe(false);
  });
});

describe("AES-256-GCM Selective Disclosure Envelopes", () => {
  it("allows Buyer, Seller, and Arbiter to decrypt deal terms while rejecting unauthorized viewers and tampering", async () => {
    const buyerVk = deriveViewingKeyFromSecret("buyer-wallet-seed", "buyer", DEAL_ID);
    const sellerVk = deriveViewingKeyFromSecret("seller-wallet-seed", "seller", DEAL_ID);
    const arbiterVk = deriveViewingKeyFromSecret("arbiter-panel-seed", "arbiter", DEAL_ID);
    const outsiderVk = generateViewingKey();

    const terms = sampleTerms();
    const bundle = await createPrivateTermsBundle({
      terms,
      termsSaltHex: TERMS_SALT,
      viewingKeys: [
        { role: "buyer", viewingKeyHex: buyerVk },
        { role: "seller", viewingKeyHex: sellerVk },
        { role: "arbiter", viewingKeyHex: arbiterVk },
      ],
    });

    // Public observer sees zero plaintext NDA / names
    const publicView = createPublicObserverView(bundle);
    expect(publicView.visibility).toBe("public-cardano-observer");
    expect(publicView.termsHashHex).toBe(bundle.termsHashHex);
    const serializedPublic = JSON.stringify(publicView);
    expect(serializedPublic).not.toContain("STRICT NDA");
    expect(serializedPublic).not.toContain("Acquirer Holdings LLC");
    expect(serializedPublic).not.toContain("Foundry Labs Inc.");

    // Authorized parties succeed
    const buyerOpen = await decryptBundleWithViewingKey(bundle, buyerVk);
    expect(buyerOpen.decryptedAsRole).toBe("buyer");
    expect(buyerOpen.terms).toEqual(terms);

    const sellerOpen = await decryptBundleWithViewingKey(bundle, sellerVk);
    expect(sellerOpen.decryptedAsRole).toBe("seller");
    expect(sellerOpen.terms.ndaText).toBe(terms.ndaText);

    const arbiterOpen = await decryptBundleWithViewingKey(bundle, arbiterVk, "arbiter");
    expect(arbiterOpen.decryptedAsRole).toBe("arbiter");
    expect(arbiterOpen.terms.title).toBe(terms.title);

    // Unauthorized outsider fails
    await expect(decryptBundleWithViewingKey(bundle, outsiderVk)).rejects.toMatchObject({
      name: "SelectiveDisclosureError",
      code: "UNAUTHORIZED_VIEWING_KEY",
    });

    // Tampered ciphertext fails integrity check
    const tamperedCiphertext =
      (bundle.envelope.ciphertextHex.startsWith("00") ? "ff" : "00") +
      bundle.envelope.ciphertextHex.slice(2);
    await expect(
      decryptBundleWithViewingKey(
        {
          ...bundle,
          envelope: { ...bundle.envelope, ciphertextHex: tamperedCiphertext },
        },
        buyerVk,
      ),
    ).rejects.toThrow(SelectiveDisclosureError);

    // Tampered termsHashHex fails commitment re-verification after decryption
    await expect(
      decryptBundleWithViewingKey(
        {
          ...bundle,
          termsHashHex: "ff".repeat(32),
        },
        buyerVk,
      ),
    ).rejects.toMatchObject({
      name: "SelectiveDisclosureError",
      code: "ENVELOPE_TAMPERED",
    });
  });

  it("restricts decryptEvidenceForArbiter strictly to the arbiter viewing key", async () => {
    const buyerVk = generateViewingKey();
    const arbiterVk = generateViewingKey();
    const outsiderVk = generateViewingKey();

    const evidence: DisputeEvidencePayload = {
      dealId: DEAL_ID,
      submittedBy: "buyer",
      summary: "EPP transfer failed with registrar lock error",
      narrative: "Attached notarized registrar transcript proving domain remained locked past deadline.",
      attachmentDigests: [
        {
          filename: "registrar-transcript.pdf",
          sha256Hex: "ef".repeat(32),
          mimeType: "application/pdf",
        },
      ],
      submittedAtIso: "2026-12-11T08:30:00.000Z",
    };

    const envelope = await createDisputeEvidenceEnvelope({
      evidence,
      viewingKeys: [
        { role: "buyer", viewingKeyHex: buyerVk },
        { role: "arbiter", viewingKeyHex: arbiterVk },
      ],
    });

    const arbiterView = await decryptEvidenceForArbiter(envelope, arbiterVk);
    expect(arbiterView).toEqual(evidence);

    const buyerView = await decryptEvidenceWithViewingKey(envelope, buyerVk, "buyer");
    expect(buyerView.evidence.summary).toBe(evidence.summary);

    // Buyer viewing key cannot impersonate arbiter
    await expect(decryptEvidenceForArbiter(envelope, buyerVk)).rejects.toMatchObject({
      code: "UNAUTHORIZED_VIEWING_KEY",
    });

    // Outsider fails
    await expect(decryptEvidenceForArbiter(envelope, outsiderVk)).rejects.toMatchObject({
      code: "UNAUTHORIZED_VIEWING_KEY",
    });
  });
});

describe("MidnightPrivacyEngine (dual-mode local-sim & live Preprod)", () => {
  it("runs complete private escrow lifecycle with verified threshold attestations", async () => {
    const engine = new MidnightPrivacyEngine({ mode: "local-sim", networkId: 0, threshold: 2 });
    const pks = engine.getAttestorPublicKeys();
    const buyerVk = generateViewingKey();
    const sellerVk = generateViewingKey();
    const arbiterVk = generateViewingKey();

    // 1. Commit private deal terms
    const termsCommit = await engine.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      termsSaltHex: TERMS_SALT,
      termsSecretHex: TERMS_SECRET,
      viewingKeys: [
        { role: "buyer", viewingKeyHex: buyerVk },
        { role: "seller", viewingKeyHex: sellerVk },
        { role: "arbiter", viewingKeyHex: arbiterVk },
      ],
    });
    expect(termsCommit.proofStatus).toBe("simulated-zk");
    expect(termsCommit.termsCommitmentHex).toHaveLength(64);

    // Duplicate deal commit rejected
    await expect(
      engine.commitDealTerms({
        dealId: DEAL_ID,
        terms: sampleTerms(),
        viewingKeys: [{ role: "buyer", viewingKeyHex: buyerVk }],
      }),
    ).rejects.toMatchObject({ code: "DEAL_ALREADY_COMMITTED" });

    // 2. Buyer + Seller ZK-KYC compliance proofs
    const buyerKyc = await engine.proveCompliance({
      dealId: DEAL_ID,
      role: "buyer",
      issuerRootHex: ISSUER_ROOT,
      credential: validKycCredential("01"),
    });
    expect(buyerKyc.complianceMask).toBe(1);
    expect(buyerKyc.attestation.actionCode).toBe(MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE);
    expect(verifyMidnightAttestation(buyerKyc.attestation, pks, 2).valid).toBe(true);

    const sellerKyc = await engine.proveCompliance({
      dealId: DEAL_ID,
      role: "seller",
      issuerRootHex: ISSUER_ROOT,
      credential: validKycCredential("02"),
    });
    expect(sellerKyc.complianceMask).toBe(3);
    expect(verifyMidnightAttestation(sellerKyc.attestation, pks, 2).valid).toBe(true);

    // 3. Delivery commitment + Cardano attestation
    const delivery = await engine.commitDelivery({
      dealId: DEAL_ID,
      milestoneIdx: 0,
      artifactDigestHex: "cd".repeat(32),
      evidenceSecretHex: EVIDENCE_SECRET,
    });
    expect(delivery.attestation.actionCode).toBe(MIDNIGHT_ACTION_CODES.DELIVERY_PROOF);
    expect(delivery.attestation.payloadHash).toBe(delivery.deliveryCommitmentHex);
    expect(verifyMidnightAttestation(delivery.attestation, pks, 2).valid).toBe(true);

    // 4. Two chained encrypted dispute evidence submissions
    const ev1 = await engine.submitDisputeEvidence({
      dealId: DEAL_ID,
      evidence: {
        dealId: DEAL_ID,
        submittedBy: "buyer",
        summary: "Milestone 1 incomplete",
        narrative: "Trademark assignment missing notarization.",
        submittedAtIso: "2026-12-11T09:00:00.000Z",
      },
      viewingKeys: [
        { role: "buyer", viewingKeyHex: buyerVk },
        { role: "seller", viewingKeyHex: sellerVk },
        { role: "arbiter", viewingKeyHex: arbiterVk },
      ],
      evidenceSecretHex: EVIDENCE_SECRET,
    });
    const ev2 = await engine.submitDisputeEvidence({
      dealId: DEAL_ID,
      evidence: {
        dealId: DEAL_ID,
        submittedBy: "seller",
        summary: "Updated notarized filing submitted",
        narrative: "USPTO filing receipt attached.",
        submittedAtIso: "2026-12-11T10:00:00.000Z",
      },
      viewingKeys: [
        { role: "buyer", viewingKeyHex: buyerVk },
        { role: "seller", viewingKeyHex: sellerVk },
        { role: "arbiter", viewingKeyHex: arbiterVk },
      ],
      evidenceSecretHex: EVIDENCE_SECRET,
    });
    expect(ev2.evidenceRootHex).not.toBe(ev1.evidenceRootHex);

    // 5. Arbiter commits verdict (65% buyer / 35% seller)
    const ruling: VerdictRuling = {
      dealId: DEAL_ID,
      buyerBps: 6500,
      sellerBps: 3500,
      rationale: "Partial delivery accepted; 65% refunded to buyer for missed notarization deadline.",
      evidenceRootHex: ev2.evidenceRootHex,
      ruledAtIso: "2026-12-11T14:00:00.000Z",
    };
    const verdict = await engine.commitVerdict({
      dealId: DEAL_ID,
      buyerBps: 6500,
      sellerBps: 3500,
      ruling,
      arbiterSecretHex: ARBITER_SECRET,
    });

    expect(verdict.attestation.actionCode).toBe(MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT);
    expect(verdict.attestation.payloadHash).toBe(verdict.verdictCommitmentHex);
    expect(
      verifyVerdictAttestation(
        verdict.attestation,
        { buyerBps: 6500, sellerBps: 3500, verdictHashHex: verdict.verdictHashHex },
        pks,
        2,
      ).valid,
    ).toBe(true);

    const snapshot = engine.getDealLedgerSnapshot(DEAL_ID);
    expect(snapshot.buyerCompliant).toBe(true);
    expect(snapshot.sellerCompliant).toBe(true);
    expect(snapshot.deliveryCommitmentHex).toBe(delivery.deliveryCommitmentHex);
    expect(snapshot.evidenceRootHex).toBe(ev2.evidenceRootHex);
    expect(snapshot.verdictCommitmentHex).toBe(verdict.midnightVerdictCommitmentHex);
  });

  it("enforces ZK-KYC sanctions rejection, issuer check, and nullifier deduplication", async () => {
    const engine = new MidnightPrivacyEngine({ mode: "local-sim" });
    await engine.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
    });

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: ISSUER_ROOT,
        credential: validKycCredential("09", { isSanctioned: true }),
      }),
    ).rejects.toMatchObject({ code: "KYC_SANCTIONED" });

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: ISSUER_ROOT,
        credential: validKycCredential("09", { isActive: false }),
      }),
    ).rejects.toMatchObject({ code: "KYC_INACTIVE" });

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: ISSUER_ROOT,
        credential: validKycCredential("09", { issuerRootHex: "ff".repeat(32) }),
      }),
    ).rejects.toMatchObject({ code: "KYC_ISSUER_MISMATCH" });

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: ISSUER_ROOT,
        credential: validKycCredential("09", { jurisdictionCode: 0 }),
      }),
    ).rejects.toMatchObject({ code: "KYC_INVALID_JURISDICTION" });

    // First proof succeeds; replaying identical nullifier is rejected
    const cred = validKycCredential("0a");
    const first = await engine.proveCompliance({
      dealId: DEAL_ID,
      role: "buyer",
      issuerRootHex: ISSUER_ROOT,
      credential: cred,
    });
    expect(engine.hasNullifier(first.complianceNullifierHex)).toBe(true);

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: ISSUER_ROOT,
        credential: cred,
      }),
    ).rejects.toMatchObject({ code: "NULLIFIER_REUSED" });
  });

  it("enforces verdict BPS invariant (buyerBps + sellerBps == 10000) and immutability", async () => {
    const engine = new MidnightPrivacyEngine({ mode: "local-sim" });
    await engine.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
    });

    const invalidCases: Array<[number, number]> = [
      [5000, 4999],
      [6000, 4001],
      [-100, 10100],
      [10001, -1],
      [5000.5, 4999.5],
    ];

    for (const [buyerBps, sellerBps] of invalidCases) {
      await expect(
        engine.commitVerdict({
          dealId: DEAL_ID,
          buyerBps,
          sellerBps,
          ruling: {
            dealId: DEAL_ID,
            buyerBps,
            sellerBps,
            rationale: "Invalid split test",
            evidenceRootHex: "00".repeat(32),
            ruledAtIso: "2026-12-11T00:00:00.000Z",
          },
        }),
      ).rejects.toMatchObject({ code: "INVALID_BPS" });
    }

    // Valid 100% buyer refund succeeds once, then second verdict is rejected
    await engine.commitVerdict({
      dealId: DEAL_ID,
      buyerBps: 10000,
      sellerBps: 0,
      ruling: {
        dealId: DEAL_ID,
        buyerBps: 10000,
        sellerBps: 0,
        rationale: "Full refund",
        evidenceRootHex: "00".repeat(32),
        ruledAtIso: "2026-12-11T00:00:00.000Z",
      },
    });

    await expect(
      engine.commitVerdict({
        dealId: DEAL_ID,
        buyerBps: 0,
        sellerBps: 10000,
        ruling: {
          dealId: DEAL_ID,
          buyerBps: 0,
          sellerBps: 10000,
          rationale: "Conflicting second verdict",
          evidenceRootHex: "00".repeat(32),
          ruledAtIso: "2026-12-11T01:00:00.000Z",
        },
      }),
    ).rejects.toMatchObject({ code: "VERDICT_ALREADY_COMMITTED" });
  });

  it("configures Midnight Preprod Blockfrost endpoints and handles live proof-server online/offline modes", async () => {
    const cfg = createMidnightPreprodConfig({ blockfrostProjectId: "midnightpreprodTEST123" });
    expect(cfg.indexerHttpUrl).toBe(
      "https://midnight-preprod.blockfrost.io/api/v0?project_id=midnightpreprodTEST123",
    );
    expect(cfg.indexerWsUrl).toBe(
      "wss://midnight-preprod.blockfrost.io/api/v0/ws?project_id=midnightpreprodTEST123",
    );
    expect(cfg.nodeRpcUrl).toBe(
      "https://rpc.midnight-preprod.blockfrost.io?project_id=midnightpreprodTEST123",
    );
    expect(cfg.proofServerUrl).toBe("http://localhost:6300");

    // Live mode with reachable proof server
    const okFetch: typeof fetch = async () => new Response("ok", { status: 200 });
    const liveOnline = new MidnightPrivacyEngine({
      mode: "live",
      preprodConfig: { blockfrostProjectId: "midnightpreprodTEST123" },
      fetchFn: okFetch,
    });
    const diagOnline = await liveOnline.checkLiveConnectivity();
    expect(diagOnline.proofServerReachable).toBe(true);
    expect(diagOnline.indexerReachable).toBe(true);
    expect(diagOnline.compactArtifactLoaded).toBe(true);
    expect([...diagOnline.compactArtifactCircuits].sort()).toEqual(
      [...ESCROW_PRIVACY_CIRCUITS].sort(),
    );

    const missingArtifact = await loadCompiledCompactArtifact("file:///nonexistent/contract/index.js");
    expect(missingArtifact.loaded).toBe(false);
    expect(missingArtifact.exportedCircuits).toEqual([]);

    const liveCommit = await liveOnline.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
    });
    expect(liveCommit.proofStatus).toBe("live-zk-proven");

    // Live mode with offline proof server + graceful fallback
    const offlineFetch: typeof fetch = async () => {
      throw new Error("ECONNREFUSED 127.0.0.1:6300");
    };
    const liveFallback = new MidnightPrivacyEngine({
      mode: "live",
      allowFallbackToLocalSim: true,
      fetchFn: offlineFetch,
    });
    const diagOffline = await liveFallback.checkLiveConnectivity();
    expect(diagOffline.proofServerReachable).toBe(false);
    expect(diagOffline.proofServerStatusText).toContain("proof-server");

    const fallbackCommit = await liveFallback.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
    });
    expect(fallbackCommit.proofStatus).toBe("live-fallback-sim");
    expect(fallbackCommit.diagnostic).toContain("proof-server:9.0.2");

    // Live mode with strict failure when fallback is disabled
    const liveStrict = new MidnightPrivacyEngine({
      mode: "live",
      allowFallbackToLocalSim: false,
      fetchFn: offlineFetch,
    });
    await expect(
      liveStrict.commitDealTerms({
        dealId: DEAL_ID,
        terms: sampleTerms(),
        viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
      }),
    ).rejects.toThrow(MidnightPrivacyError);
  });
});
