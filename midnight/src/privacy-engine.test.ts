import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createPublicKey, verify as nodeVerify } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ESCROW_PRIVACY_CIRCUITS,
  ESCROW_PRIVACY_LEDGER_FIELDS,
  KYC_MERKLE_CAPACITY,
  KYC_MERKLE_DEPTH,
  MIDNIGHT_ACTION_CODES,
  MIDNIGHT_DOMAIN_PREFIX_HEX,
  MidnightPrivacyEngine,
  MidnightPrivacyError,
  SelectiveDisclosureError,
  buildKycMerkleTree,
  buildMidnightGateMessage,
  buildMidnightGateMessageHex,
  buildMidnightGateMessagePreimage,
  bytesToHex,
  computeCompactComplianceNullifier,
  computeCompactDealTermsCommitment,
  computeCompactDeliveryCommitment,
  computeCompactEvidenceRoot,
  computeCompactVerdictCommitment,
  computeDealTermsHash,
  computePartyCommitment,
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
  verifyKycMerkleProof,
  verifyMidnightAttestation,
  verifyMidnightGateSignature,
  verifyVerdictAttestation,
  type DisputeEvidencePayload,
  type KycLeafInput,
  type PrivateDealTerms,
  type VerdictRuling,
} from "./index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = resolve(__dirname, "../build/escrow_privacy");
const SRC_DIR = resolve(__dirname, ".");
const DIST_DIR = resolve(__dirname, "../dist");

const DEAL_ID = "11".repeat(32);
const TERMS_SALT = "55".repeat(32);
const TERMS_SECRET = "66".repeat(32);
const BUYER_SECRET = "01".repeat(32);
const SELLER_SECRET = "02".repeat(32);
const ARBITER_SECRET = "03".repeat(32);
const OUTSIDER_SECRET = "09".repeat(32);
const SANCTIONED_SECRET = "04".repeat(32);
const INACTIVE_SECRET = "05".repeat(32);
const ZERO_JURISDICTION_SECRET = "06".repeat(32);

const BUYER_COMMIT = computePartyCommitment(BUYER_SECRET);
const SELLER_COMMIT = computePartyCommitment(SELLER_SECRET);
const ARBITER_COMMIT = computePartyCommitment(ARBITER_SECRET);

const TEST_ATTESTORS = deriveDeterministicAttestorKeyPairs(3, "3scrow-test-attestor-suite-v2");

function buildTestKycTree() {
  const leaves: KycLeafInput[] = [
    {
      subjectSecretHex: BUYER_SECRET,
      isActive: true,
      isSanctioned: false,
      jurisdictionCode: 840,
      leafSaltHex: "a1".repeat(32),
    },
    {
      subjectSecretHex: SELLER_SECRET,
      isActive: true,
      isSanctioned: false,
      jurisdictionCode: 276,
      leafSaltHex: "a2".repeat(32),
    },
    {
      subjectSecretHex: SANCTIONED_SECRET,
      isActive: true,
      isSanctioned: true,
      jurisdictionCode: 840,
      leafSaltHex: "a3".repeat(32),
    },
    {
      subjectSecretHex: INACTIVE_SECRET,
      isActive: false,
      isSanctioned: false,
      jurisdictionCode: 840,
      leafSaltHex: "a4".repeat(32),
    },
    {
      subjectSecretHex: ZERO_JURISDICTION_SECRET,
      isActive: true,
      isSanctioned: false,
      jurisdictionCode: 0,
      leafSaltHex: "a5".repeat(32),
    },
    {
      subjectSecretHex: OUTSIDER_SECRET,
      isActive: true,
      isSanctioned: false,
      jurisdictionCode: 826,
      leafSaltHex: "a6".repeat(32),
    },
  ];
  return buildKycMerkleTree(leaves);
}

function sampleTerms(dealId = DEAL_ID): PrivateDealTerms {
  return {
    dealId,
    title: "Confidential M&A Asset Purchase: Domain & IP Transfer",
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

describe("Compiled Compact contract artifact (escrow_privacy.compact v0.2.0)", () => {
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

  it("executes all 5 hardened Compact circuits on compact-runtime and enforces C-4 guards", async () => {
    const rt = await import("@midnight-ntwrk/compact-runtime");
    const mod = await import("../build/escrow_privacy/contract/index.js");

    expect(Object.keys(mod.circuitSignatures).sort()).toEqual(
      [...ESCROW_PRIVACY_CIRCUITS].sort(),
    );

    const kycTree = buildTestKycTree();
    const issuerRootBytes = hexToBytes(kycTree.issuerRoot);

    interface PrivateState {
      termsSecret: Uint8Array;
      evidenceSecret: Uint8Array;
      arbiterSecret: Uint8Array;
      kyc: {
        subjectSecret: Uint8Array;
        isActive: boolean;
        isSanctioned: boolean;
        jurisdictionCode: bigint;
        leafSalt: Uint8Array;
        merkleSiblings: Uint8Array[];
        merklePathBits: boolean[];
      };
    }

    const toWitnessKyc = (credIndex: number): PrivateState["kyc"] => {
      const cred = kycTree.buildCredential(credIndex);
      return {
        subjectSecret: hexToBytes(cred.subjectSecretHex),
        isActive: cred.isActive,
        isSanctioned: cred.isSanctioned,
        jurisdictionCode: BigInt(cred.jurisdictionCode),
        leafSalt: hexToBytes(cred.leafSaltHex),
        merkleSiblings: cred.merkleSiblingsHex.map((h) => hexToBytes(h)),
        merklePathBits: [...cred.merklePathBits],
      };
    };

    const witnesses = {
      localTermsSecret: ({ privateState }: { privateState: PrivateState }): [PrivateState, Uint8Array] => [
        privateState,
        privateState.termsSecret,
      ],
      localKycCredential: ({ privateState }: { privateState: PrivateState }) =>
        [privateState, privateState.kyc] as [PrivateState, PrivateState["kyc"]],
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
    const baseState: PrivateState = {
      termsSecret: hexToBytes(TERMS_SECRET),
      evidenceSecret: hexToBytes(SELLER_SECRET),
      arbiterSecret: hexToBytes(ARBITER_SECRET),
      kyc: toWitnessKyc(0),
    };

    const init = await contract.initialState(rt.createConstructorContext(baseState, addr));
    const dealId = hexToBytes(DEAL_ID);
    const termsDigest = new Uint8Array(32).fill(0x22);
    const buyerCommitBytes = hexToBytes(BUYER_COMMIT);
    const sellerCommitBytes = hexToBytes(SELLER_COMMIT);
    const arbiterCommitBytes = hexToBytes(ARBITER_COMMIT);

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

    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", init.currentContractState, baseState),
        dealId,
        1n,
        issuerRootBytes,
      ),
    ).rejects.toThrow(/Deal terms not committed/i);

    await expect(
      contract.impureCircuits.commitDealTerms(
        makeCtx("commitDealTerms", init.currentContractState, baseState),
        dealId,
        termsDigest,
        new Uint8Array(32),
        sellerCommitBytes,
        arbiterCommitBytes,
      ),
    ).rejects.toThrow(/Buyer commitment must be non-zero/i);

    const r1 = await contract.impureCircuits.commitDealTerms(
      makeCtx("commitDealTerms", init.currentContractState, baseState),
      dealId,
      termsDigest,
      buyerCommitBytes,
      sellerCommitBytes,
      arbiterCommitBytes,
    );
    const s1 = r1.context.callContext.currentQueryContext.state;
    expect(bytesToHex(r1.result)).toBe(
      computeCompactDealTermsCommitment(DEAL_ID, bytesToHex(termsDigest), TERMS_SECRET),
    );
    const ledger1 = mod.ledger(s1);
    expect(ledger1.dealTerms.member(dealId)).toBe(true);
    expect(ledger1.dealParties.member(dealId)).toBe(true);
    expect(bytesToHex(ledger1.dealParties.lookup(dealId).buyerCommit)).toBe(BUYER_COMMIT);
    expect(bytesToHex(ledger1.dealParties.lookup(dealId).sellerCommit)).toBe(SELLER_COMMIT);
    expect(bytesToHex(ledger1.dealParties.lookup(dealId).arbiterCommit)).toBe(ARBITER_COMMIT);

    await expect(
      contract.impureCircuits.commitDealTerms(
        makeCtx("commitDealTerms", s1, baseState),
        dealId,
        termsDigest,
        buyerCommitBytes,
        sellerCommitBytes,
        arbiterCommitBytes,
      ),
    ).rejects.toThrow(/already committed/i);

    const forgedRoot = new Uint8Array(32).fill(0xfe);
    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", s1, baseState),
        dealId,
        1n,
        forgedRoot,
      ),
    ).rejects.toThrow(/not in issuer Merkle tree/i);

    const tamperedSiblingState: PrivateState = {
      ...baseState,
      kyc: {
        ...baseState.kyc,
        merkleSiblings: [
          new Uint8Array(32).fill(0xff),
          baseState.kyc.merkleSiblings[1]!,
          baseState.kyc.merkleSiblings[2]!,
          baseState.kyc.merkleSiblings[3]!,
        ],
      },
    };
    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", s1, tamperedSiblingState),
        dealId,
        1n,
        issuerRootBytes,
      ),
    ).rejects.toThrow(/not in issuer Merkle tree/i);

    const outsiderKycState: PrivateState = {
      ...baseState,
      kyc: toWitnessKyc(5),
    };
    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", s1, outsiderKycState),
        dealId,
        1n,
        issuerRootBytes,
      ),
    ).rejects.toThrow(/does not match committed deal party/i);

    const sanctionedDealId = new Uint8Array(32).fill(0x77);
    const rSanctionedDeal = await contract.impureCircuits.commitDealTerms(
      makeCtx("commitDealTerms", s1, baseState),
      sanctionedDealId,
      termsDigest,
      hexToBytes(computePartyCommitment(SANCTIONED_SECRET)),
      sellerCommitBytes,
      arbiterCommitBytes,
    );
    const sWithSanctionedDeal = rSanctionedDeal.context.callContext.currentQueryContext.state;

    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", sWithSanctionedDeal, { ...baseState, kyc: toWitnessKyc(2) }),
        sanctionedDealId,
        1n,
        issuerRootBytes,
      ),
    ).rejects.toThrow(/sanctions/i);

    // Flipping isSanctioned to false in the witness invalidates the Merkle leaf against issuerRoot.
    const liedSanctionedWitness = { ...toWitnessKyc(2), isSanctioned: false };
    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", sWithSanctionedDeal, { ...baseState, kyc: liedSanctionedWitness }),
        sanctionedDealId,
        1n,
        issuerRootBytes,
      ),
    ).rejects.toThrow(/not in issuer Merkle tree/i);

    const rBuyer = await contract.impureCircuits.proveCompliance(
      makeCtx("proveCompliance", s1, baseState),
      dealId,
      1n,
      issuerRootBytes,
    );
    const s2 = rBuyer.context.callContext.currentQueryContext.state;
    expect(bytesToHex(rBuyer.result)).toBe(
      computeCompactComplianceNullifier(DEAL_ID, "buyer", BUYER_SECRET),
    );
    expect(mod.ledger(s2).dealCompliance.lookup(dealId)).toBe(1n);
    expect(mod.ledger(s2).kycNullifiers.member(rBuyer.result)).toBe(true);

    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", s2, baseState),
        dealId,
        1n,
        issuerRootBytes,
      ),
    ).rejects.toThrow(/Compliance already proved for this deal role/i);

    const sellerKycState: PrivateState = {
      ...baseState,
      kyc: toWitnessKyc(1),
    };
    const rSeller = await contract.impureCircuits.proveCompliance(
      makeCtx("proveCompliance", s2, sellerKycState),
      dealId,
      2n,
      issuerRootBytes,
    );
    const s2b = rSeller.context.callContext.currentQueryContext.state;
    expect(bytesToHex(rSeller.result)).toBe(
      computeCompactComplianceNullifier(DEAL_ID, "seller", SELLER_SECRET),
    );
    expect(mod.ledger(s2b).dealCompliance.lookup(dealId)).toBe(3n);

    await expect(
      contract.impureCircuits.proveCompliance(
        makeCtx("proveCompliance", s2b, sellerKycState),
        dealId,
        2n,
        issuerRootBytes,
      ),
    ).rejects.toThrow(/Compliance already proved for this deal role/i);

    const artifactDigest = new Uint8Array(32).fill(0x55);
    await expect(
      contract.impureCircuits.commitDelivery(
        makeCtx("commitDelivery", s2b, { ...baseState, evidenceSecret: hexToBytes(BUYER_SECRET) }),
        dealId,
        0n,
        artifactDigest,
      ),
    ).rejects.toThrow(/Only committed seller/i);

    await expect(
      contract.impureCircuits.commitDelivery(
        makeCtx("commitDelivery", s2b, { ...baseState, evidenceSecret: hexToBytes(OUTSIDER_SECRET) }),
        dealId,
        0n,
        artifactDigest,
      ),
    ).rejects.toThrow(/Only committed seller/i);

    const r3 = await contract.impureCircuits.commitDelivery(
      makeCtx("commitDelivery", s2b, { ...baseState, evidenceSecret: hexToBytes(SELLER_SECRET) }),
      dealId,
      0n,
      artifactDigest,
    );
    const s3 = r3.context.callContext.currentQueryContext.state;
    expect(bytesToHex(r3.result)).toBe(
      computeCompactDeliveryCommitment(DEAL_ID, 0, bytesToHex(artifactDigest), SELLER_SECRET),
    );
    expect(mod.ledger(s3).deliveryCommitments.member(dealId)).toBe(true);

    const evidenceCipher1 = new Uint8Array(32).fill(0x66);
    const evidenceCipher2 = new Uint8Array(32).fill(0x67);
    await expect(
      contract.impureCircuits.submitDisputeEvidence(
        makeCtx("submitDisputeEvidence", s3, {
          ...baseState,
          evidenceSecret: hexToBytes(OUTSIDER_SECRET),
        }),
        dealId,
        evidenceCipher1,
      ),
    ).rejects.toThrow(/Only committed buyer or seller/i);

    await expect(
      contract.impureCircuits.submitDisputeEvidence(
        makeCtx("submitDisputeEvidence", s3, {
          ...baseState,
          evidenceSecret: hexToBytes(ARBITER_SECRET),
        }),
        dealId,
        evidenceCipher1,
      ),
    ).rejects.toThrow(/Only committed buyer or seller/i);

    const r4a = await contract.impureCircuits.submitDisputeEvidence(
      makeCtx("submitDisputeEvidence", s3, {
        ...baseState,
        evidenceSecret: hexToBytes(BUYER_SECRET),
      }),
      dealId,
      evidenceCipher1,
    );
    const s4a = r4a.context.callContext.currentQueryContext.state;
    const expectedRoot1 = computeCompactEvidenceRoot(
      DEAL_ID,
      "00".repeat(32),
      bytesToHex(evidenceCipher1),
      BUYER_SECRET,
    );
    expect(bytesToHex(r4a.result)).toBe(expectedRoot1);

    const r4b = await contract.impureCircuits.submitDisputeEvidence(
      makeCtx("submitDisputeEvidence", s4a, {
        ...baseState,
        evidenceSecret: hexToBytes(SELLER_SECRET),
      }),
      dealId,
      evidenceCipher2,
    );
    const s4b = r4b.context.callContext.currentQueryContext.state;
    expect(bytesToHex(r4b.result)).toBe(
      computeCompactEvidenceRoot(DEAL_ID, expectedRoot1, bytesToHex(evidenceCipher2), SELLER_SECRET),
    );

    const rulingDigest = new Uint8Array(32).fill(0xcc);
    await expect(
      contract.impureCircuits.commitVerdict(
        makeCtx("commitVerdict", s4b, { ...baseState, arbiterSecret: hexToBytes(OUTSIDER_SECRET) }),
        dealId,
        6000n,
        4000n,
        rulingDigest,
      ),
    ).rejects.toThrow(/Only committed arbiter/i);

    await expect(
      contract.impureCircuits.commitVerdict(
        makeCtx("commitVerdict", s4b, baseState),
        dealId,
        6000n,
        3999n,
        rulingDigest,
      ),
    ).rejects.toThrow(/sum to 10000/i);

    const r5 = await contract.impureCircuits.commitVerdict(
      makeCtx("commitVerdict", s4b, baseState),
      dealId,
      6000n,
      4000n,
      rulingDigest,
    );
    const s5 = r5.context.callContext.currentQueryContext.state;
    expect(bytesToHex(r5.result)).toBe(
      computeCompactVerdictCommitment(DEAL_ID, 6000, 4000, bytesToHex(rulingDigest), ARBITER_SECRET),
    );
    expect(mod.ledger(s5).disputeVerdicts.member(dealId)).toBe(true);

    await expect(
      contract.impureCircuits.submitDisputeEvidence(
        makeCtx("submitDisputeEvidence", s5, {
          ...baseState,
          evidenceSecret: hexToBytes(BUYER_SECRET),
        }),
        dealId,
        new Uint8Array(32).fill(0x68),
      ),
    ).rejects.toThrow(/locked after verdict/i);

    await expect(
      contract.impureCircuits.commitDelivery(
        makeCtx("commitDelivery", s5, { ...baseState, evidenceSecret: hexToBytes(SELLER_SECRET) }),
        dealId,
        1n,
        new Uint8Array(32).fill(0x56),
      ),
    ).rejects.toThrow(/after verdict is committed/i);

    await expect(
      contract.impureCircuits.commitVerdict(
        makeCtx("commitVerdict", s5, baseState),
        dealId,
        5000n,
        5000n,
        rulingDigest,
      ),
    ).rejects.toThrow(/Verdict already committed/i);
  });
});

describe("Depth-4 KYC Merkle tree helper", () => {
  it("builds valid depth-4 proofs for up to 16 leaves and rejects tampered witnesses", () => {
    const leaves: KycLeafInput[] = Array.from({ length: KYC_MERKLE_CAPACITY }, (_, idx) => ({
      subjectSecretHex: idx.toString(16).padStart(2, "0").repeat(32),
      isActive: true,
      isSanctioned: false,
      jurisdictionCode: 100 + idx,
      leafSaltHex: (idx + 0x20).toString(16).padStart(2, "0").repeat(32),
    }));

    const tree = buildKycMerkleTree(leaves);
    expect(tree.depth).toBe(KYC_MERKLE_DEPTH);
    expect(tree.capacity).toBe(KYC_MERKLE_CAPACITY);
    expect(tree.leafCount).toBe(16);
    expect(tree.issuerRoot).toBe(tree.issuerRootHex);
    expect(tree.issuerRoot).toHaveLength(64);

    for (let i = 0; i < leaves.length; i += 1) {
      const proof = tree.getProof(i);
      expect(proof.leafIndex).toBe(i);
      expect(proof.merkleSiblingsHex).toHaveLength(4);
      expect(proof.merklePathBits).toHaveLength(4);
      expect(verifyKycMerkleProof(leaves[i]!, proof, tree.issuerRoot)).toBe(true);
    }

    const proof3 = tree.getProof(3);
    expect(verifyKycMerkleProof({ ...leaves[3]!, isSanctioned: true }, proof3, tree.issuerRoot)).toBe(
      false,
    );
    expect(
      verifyKycMerkleProof(
        leaves[3]!,
        {
          ...proof3,
          merklePathBits: [
            !proof3.merklePathBits[0],
            proof3.merklePathBits[1],
            proof3.merklePathBits[2],
            proof3.merklePathBits[3],
          ],
        },
        tree.issuerRoot,
      ),
    ).toBe(false);

    expect(() => buildKycMerkleTree([])).toThrow(MidnightPrivacyError);
    expect(() => buildKycMerkleTree([...leaves, leaves[0]!])).toThrow(MidnightPrivacyError);
    expect(() => tree.getProof(-1)).toThrow(MidnightPrivacyError);
    expect(() => tree.getProof(16)).toThrow(MidnightPrivacyError);
  });
});

describe("Canonical Cardano midnight_gate.ak crypto vectors (spec/3scrow.md §2.4)", () => {
  it("matches independent Python Blake2b-256 reference vectors byte-for-byte", () => {
    const dealId = "11".repeat(32);
    const termsHash = "22".repeat(32);
    const payloadHash = "33".repeat(32);
    const verdictHash = "44".repeat(32);

    const verdictCommitment = computeVerdictCommitment(dealId, 6000, 4000, verdictHash);
    expect(verdictCommitment).toBe(
      "5065348ccf0dea8e740f57e91e786934598505a7a5fe2aa11fe544c0064ad517",
    );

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

    const msgBytes = buildMidnightGateMessage({
      networkId: 0,
      dealId: DEAL_ID,
      actionCode: MIDNIGHT_ACTION_CODES.DELIVERY_PROOF,
      termsHash: "22".repeat(32),
      payloadHash: "99".repeat(32),
    });
    const sigHex = signMidnightGateMessage(msgBytes, kp.privateKeyHex);
    expect(verifyMidnightGateSignature(msgBytes, sigHex, kp.publicKeyHex)).toBe(true);

    // ASN.1 SPKI header for raw 32-byte Ed25519 public key.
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

  it("rejects duplicate signer indices, duplicate public keys, and cross-domain replays", () => {
    const attestors = deriveDeterministicAttestorKeyPairs(3, "3scrow-verify-test-v2");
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

    const replayIndex = verifyMidnightAttestation(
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
    expect(replayIndex.valid).toBe(false);

    // Distinct indices backed by the same Ed25519 public key bytes must not count twice.
    const duplicateKeyList = [pks[0]!, pks[0]!, pks[1]!];
    const replayDuplicateKey = verifyMidnightAttestation(
      {
        networkId: 0,
        dealId: DEAL_ID,
        actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
        termsHash: "22".repeat(32),
        payloadHash: "33".repeat(32),
        messageHashHex: msgHex,
        signatures: [
          { pkIndex: 0, signatureHex: sig0 },
          { pkIndex: 1, signatureHex: sig0 },
        ],
      },
      duplicateKeyList,
      2,
    );
    expect(replayDuplicateKey.valid).toBe(false);
    expect(replayDuplicateKey.reason).toMatch(/Duplicate attestor public key/i);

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
  it("allows Buyer, Seller, and Arbiter to decrypt deal terms while rejecting outsiders and tampering", async () => {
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

    const publicView = createPublicObserverView(bundle);
    expect(publicView.visibility).toBe("public-cardano-observer");
    expect(publicView.termsHashHex).toBe(bundle.termsHashHex);
    const serializedPublic = JSON.stringify(publicView);
    expect(serializedPublic).not.toContain("STRICT NDA");
    expect(serializedPublic).not.toContain("Acquirer Holdings LLC");
    expect(serializedPublic).not.toContain("Foundry Labs Inc.");

    const buyerOpen = await decryptBundleWithViewingKey(bundle, buyerVk);
    expect(buyerOpen.decryptedAsRole).toBe("buyer");
    expect(buyerOpen.terms).toEqual(terms);

    const sellerOpen = await decryptBundleWithViewingKey(bundle, sellerVk);
    expect(sellerOpen.decryptedAsRole).toBe("seller");
    expect(sellerOpen.terms.ndaText).toBe(terms.ndaText);

    const arbiterOpen = await decryptBundleWithViewingKey(bundle, arbiterVk, "arbiter");
    expect(arbiterOpen.decryptedAsRole).toBe("arbiter");
    expect(arbiterOpen.terms.title).toBe(terms.title);

    await expect(decryptBundleWithViewingKey(bundle, outsiderVk)).rejects.toMatchObject({
      name: "SelectiveDisclosureError",
      code: "UNAUTHORIZED_VIEWING_KEY",
    });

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

    expect(await decryptEvidenceForArbiter(envelope, arbiterVk)).toEqual(evidence);
    expect((await decryptEvidenceWithViewingKey(envelope, buyerVk, "buyer")).evidence.summary).toBe(
      evidence.summary,
    );

    await expect(decryptEvidenceForArbiter(envelope, buyerVk)).rejects.toMatchObject({
      code: "UNAUTHORIZED_VIEWING_KEY",
    });
    await expect(decryptEvidenceForArbiter(envelope, outsiderVk)).rejects.toMatchObject({
      code: "UNAUTHORIZED_VIEWING_KEY",
    });
  });
});

describe("MidnightPrivacyEngine v0.2.0 (H-4 & C-4 hardening)", () => {
  it("requires explicit attestorKeyPairs unless allowDemoAttestors is true", () => {
    expect(() => new MidnightPrivacyEngine()).toThrowError(MidnightPrivacyError);
    try {
      new MidnightPrivacyEngine({ mode: "local-sim" });
    } catch (err) {
      expect(err).toBeInstanceOf(MidnightPrivacyError);
      expect((err as MidnightPrivacyError).code).toBe("MISSING_ATTESTORS");
    }

    expect(() => new MidnightPrivacyEngine({ attestorKeyPairs: [] })).toThrowError(
      /empty attestorKeyPairs/i,
    );

    const dupKey = TEST_ATTESTORS[0]!;
    expect(
      () =>
        new MidnightPrivacyEngine({
          attestorKeyPairs: [dupKey, { ...dupKey, pkIndex: 1 }],
        }),
    ).toThrowError(/Duplicate attestor publicKeyHex/i);

    const demoEngine = new MidnightPrivacyEngine({ allowDemoAttestors: true });
    expect(demoEngine.getAttestorPublicKeys()).toHaveLength(3);
    expect(ESCROW_PRIVACY_LEDGER_FIELDS).toContain("dealParties");
  });

  it("produces byte-for-byte identical commitments in local-sim and compact-runtime-verified modes", async () => {
    const kycTree = buildTestKycTree();
    const buyerVk = generateViewingKey();
    const sellerVk = generateViewingKey();
    const arbiterVk = generateViewingKey();
    const viewingKeys = [
      { role: "buyer" as const, viewingKeyHex: buyerVk },
      { role: "seller" as const, viewingKeyHex: sellerVk },
      { role: "arbiter" as const, viewingKeyHex: arbiterVk },
    ];

    const simEngine = new MidnightPrivacyEngine({
      mode: "local-sim",
      networkId: 0,
      attestorKeyPairs: TEST_ATTESTORS,
      threshold: 2,
    });
    const compactEngine = new MidnightPrivacyEngine({
      mode: "local-sim",
      executeCompiledContract: true,
      networkId: 0,
      attestorKeyPairs: TEST_ATTESTORS,
      threshold: 2,
    });
    const pks = simEngine.getAttestorPublicKeys();

    const simTerms = await simEngine.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      buyerCommitHex: BUYER_COMMIT,
      sellerCommitHex: SELLER_COMMIT,
      arbiterCommitHex: ARBITER_COMMIT,
      termsSaltHex: TERMS_SALT,
      termsSecretHex: TERMS_SECRET,
      viewingKeys,
    });
    const compactTerms = await compactEngine.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      buyerCommitHex: BUYER_COMMIT,
      sellerCommitHex: SELLER_COMMIT,
      arbiterCommitHex: ARBITER_COMMIT,
      termsSaltHex: TERMS_SALT,
      termsSecretHex: TERMS_SECRET,
      viewingKeys,
    });
    expect(simTerms.proofStatus).toBe("local-sim");
    expect(compactTerms.proofStatus).toBe("compact-runtime-verified");
    expect(compactTerms.termsCommitmentHex).toBe(simTerms.termsCommitmentHex);

    const buyerCred = kycTree.buildCredential(0, { subjectLabel: "Buyer LLC" });
    const sellerCred = kycTree.buildCredential(1, { subjectLabel: "Seller Inc" });

    const simBuyerKyc = await simEngine.proveCompliance({
      dealId: DEAL_ID,
      role: "buyer",
      issuerRootHex: kycTree.issuerRoot,
      credential: buyerCred,
    });
    const compactBuyerKyc = await compactEngine.proveCompliance({
      dealId: DEAL_ID,
      role: "buyer",
      issuerRootHex: kycTree.issuerRoot,
      credential: buyerCred,
    });
    expect(simBuyerKyc.attestation.proofStatus).toBe("local-sim");
    expect(compactBuyerKyc.attestation.proofStatus).toBe("compact-runtime-verified");
    expect(compactBuyerKyc.complianceNullifierHex).toBe(simBuyerKyc.complianceNullifierHex);
    expect(compactBuyerKyc.complianceMask).toBe(1);
    expect(verifyMidnightAttestation(compactBuyerKyc.attestation, pks, 2).valid).toBe(true);

    const simSellerKyc = await simEngine.proveCompliance({
      dealId: DEAL_ID,
      role: "seller",
      issuerRootHex: kycTree.issuerRoot,
      credential: sellerCred,
    });
    const compactSellerKyc = await compactEngine.proveCompliance({
      dealId: DEAL_ID,
      role: "seller",
      issuerRootHex: kycTree.issuerRoot,
      credential: sellerCred,
    });
    expect(compactSellerKyc.complianceNullifierHex).toBe(simSellerKyc.complianceNullifierHex);
    expect(compactSellerKyc.complianceMask).toBe(3);

    const artifactDigest = "cd".repeat(32);
    const simDelivery = await simEngine.commitDelivery({
      dealId: DEAL_ID,
      milestoneIdx: 0,
      artifactDigestHex: artifactDigest,
      sellerSecretHex: SELLER_SECRET,
    });
    const compactDelivery = await compactEngine.commitDelivery({
      dealId: DEAL_ID,
      milestoneIdx: 0,
      artifactDigestHex: artifactDigest,
      sellerSecretHex: SELLER_SECRET,
    });
    expect(compactDelivery.deliveryCommitmentHex).toBe(simDelivery.deliveryCommitmentHex);
    expect(compactDelivery.attestation.actionCode).toBe(MIDNIGHT_ACTION_CODES.DELIVERY_PROOF);
    expect(verifyMidnightAttestation(compactDelivery.attestation, pks, 2).valid).toBe(true);

    const evidencePayload: DisputeEvidencePayload = {
      dealId: DEAL_ID,
      submittedBy: "buyer",
      summary: "Milestone 1 incomplete",
      narrative: "Trademark assignment missing notarization.",
      submittedAtIso: "2026-12-11T09:00:00.000Z",
    };
    const compactEv1 = await compactEngine.submitDisputeEvidence({
      dealId: DEAL_ID,
      evidence: evidencePayload,
      viewingKeys,
      partySecretHex: BUYER_SECRET,
    });
    expect(compactEv1.proofStatus).toBe("compact-runtime-verified");

    const compactEv2 = await compactEngine.submitDisputeEvidence({
      dealId: DEAL_ID,
      evidence: {
        ...evidencePayload,
        submittedBy: "seller",
        summary: "Notarized filing submitted",
      },
      viewingKeys,
      partySecretHex: SELLER_SECRET,
    });
    expect(compactEv2.evidenceRootHex).not.toBe(compactEv1.evidenceRootHex);

    const ruling: VerdictRuling = {
      dealId: DEAL_ID,
      buyerBps: 6500,
      sellerBps: 3500,
      rationale: "Partial delivery accepted; 65% refunded to buyer.",
      evidenceRootHex: compactEv2.evidenceRootHex,
      ruledAtIso: "2026-12-11T14:00:00.000Z",
    };
    const simVerdict = await simEngine.commitVerdict({
      dealId: DEAL_ID,
      buyerBps: 6500,
      sellerBps: 3500,
      ruling,
      arbiterSecretHex: ARBITER_SECRET,
    });
    const compactVerdict = await compactEngine.commitVerdict({
      dealId: DEAL_ID,
      buyerBps: 6500,
      sellerBps: 3500,
      ruling,
      arbiterSecretHex: ARBITER_SECRET,
    });
    expect(compactVerdict.verdictCommitmentHex).toBe(simVerdict.verdictCommitmentHex);
    expect(compactVerdict.midnightVerdictCommitmentHex).toBe(
      simVerdict.midnightVerdictCommitmentHex,
    );
    expect(
      verifyVerdictAttestation(
        compactVerdict.attestation,
        { buyerBps: 6500, sellerBps: 3500, verdictHashHex: compactVerdict.verdictHashHex },
        pks,
        2,
      ).valid,
    ).toBe(true);

    const snapshot = compactEngine.getDealLedgerSnapshot(DEAL_ID);
    expect(snapshot.partyCommitments).toEqual({
      buyerCommitHex: BUYER_COMMIT,
      sellerCommitHex: SELLER_COMMIT,
      arbiterCommitHex: ARBITER_COMMIT,
    });
    expect(snapshot.buyerCompliant).toBe(true);
    expect(snapshot.sellerCompliant).toBe(true);
    expect(snapshot.verdictCommitmentHex).toBe(compactVerdict.midnightVerdictCommitmentHex);
  });

  it("enforces C-4 Merkle, role uniqueness, party authentication, and post-verdict evidence lock", async () => {
    const kycTree = buildTestKycTree();
    const buyerVk = generateViewingKey();
    const engine = new MidnightPrivacyEngine({
      mode: "local-sim",
      executeCompiledContract: true,
      attestorKeyPairs: TEST_ATTESTORS,
    });

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: kycTree.issuerRoot,
        credential: kycTree.buildCredential(0),
      }),
    ).rejects.toMatchObject({ code: "DEAL_NOT_COMMITTED" });

    await engine.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      buyerCommitHex: BUYER_COMMIT,
      sellerCommitHex: SELLER_COMMIT,
      arbiterCommitHex: ARBITER_COMMIT,
      viewingKeys: [{ role: "buyer", viewingKeyHex: buyerVk }],
    });

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: kycTree.issuerRoot,
        credential: kycTree.buildCredential(5),
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED_PARTY" });

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: "ff".repeat(32),
        credential: kycTree.buildCredential(0),
      }),
    ).rejects.toMatchObject({ code: "KYC_MERKLE_PROOF_INVALID" });

    const badFlagsDealId = "22".repeat(32);
    await engine.commitDealTerms({
      dealId: badFlagsDealId,
      terms: sampleTerms(badFlagsDealId),
      buyerCommitHex: computePartyCommitment(SANCTIONED_SECRET),
      sellerCommitHex: computePartyCommitment(INACTIVE_SECRET),
      arbiterCommitHex: ARBITER_COMMIT,
      viewingKeys: [{ role: "buyer", viewingKeyHex: buyerVk }],
    });

    await expect(
      engine.proveCompliance({
        dealId: badFlagsDealId,
        role: "buyer",
        issuerRootHex: kycTree.issuerRoot,
        credential: kycTree.buildCredential(2),
      }),
    ).rejects.toMatchObject({ code: "KYC_SANCTIONED" });

    await expect(
      engine.proveCompliance({
        dealId: badFlagsDealId,
        role: "seller",
        issuerRootHex: kycTree.issuerRoot,
        credential: kycTree.buildCredential(3),
      }),
    ).rejects.toMatchObject({ code: "KYC_INACTIVE" });

    const zeroJurDealId = "33".repeat(32);
    await engine.commitDealTerms({
      dealId: zeroJurDealId,
      terms: sampleTerms(zeroJurDealId),
      buyerCommitHex: computePartyCommitment(ZERO_JURISDICTION_SECRET),
      sellerCommitHex: SELLER_COMMIT,
      arbiterCommitHex: ARBITER_COMMIT,
      viewingKeys: [{ role: "buyer", viewingKeyHex: buyerVk }],
    });

    await expect(
      engine.proveCompliance({
        dealId: zeroJurDealId,
        role: "buyer",
        issuerRootHex: kycTree.issuerRoot,
        credential: kycTree.buildCredential(4),
      }),
    ).rejects.toMatchObject({ code: "KYC_INVALID_JURISDICTION" });

    await engine.proveCompliance({
      dealId: DEAL_ID,
      role: "buyer",
      issuerRootHex: kycTree.issuerRoot,
      credential: kycTree.buildCredential(0),
    });

    await expect(
      engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: kycTree.issuerRoot,
        credential: kycTree.buildCredential(0),
      }),
    ).rejects.toMatchObject({ code: "ROLE_ALREADY_COMPLIANT" });

    await expect(
      engine.commitDelivery({
        dealId: DEAL_ID,
        milestoneIdx: 0,
        artifactDigestHex: "ab".repeat(32),
        sellerSecretHex: BUYER_SECRET,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED_PARTY" });

    await expect(
      engine.submitDisputeEvidence({
        dealId: DEAL_ID,
        evidence: {
          dealId: DEAL_ID,
          submittedBy: "buyer",
          summary: "Forged",
          narrative: "Outsider attempting injection",
          submittedAtIso: "2026-12-11T00:00:00.000Z",
        },
        viewingKeys: [{ role: "buyer", viewingKeyHex: buyerVk }],
        partySecretHex: OUTSIDER_SECRET,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED_PARTY" });

    const ruling: VerdictRuling = {
      dealId: DEAL_ID,
      buyerBps: 10000,
      sellerBps: 0,
      rationale: "Full buyer refund",
      evidenceRootHex: "00".repeat(32),
      ruledAtIso: "2026-12-11T00:00:00.000Z",
    };

    await expect(
      engine.commitVerdict({
        dealId: DEAL_ID,
        buyerBps: 10000,
        sellerBps: 0,
        ruling,
        arbiterSecretHex: BUYER_SECRET,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED_PARTY" });

    await engine.commitVerdict({
      dealId: DEAL_ID,
      buyerBps: 10000,
      sellerBps: 0,
      ruling,
      arbiterSecretHex: ARBITER_SECRET,
    });

    await expect(
      engine.submitDisputeEvidence({
        dealId: DEAL_ID,
        evidence: {
          dealId: DEAL_ID,
          submittedBy: "buyer",
          summary: "Late evidence",
          narrative: "Submitted after verdict",
          submittedAtIso: "2026-12-11T01:00:00.000Z",
        },
        viewingKeys: [{ role: "buyer", viewingKeyHex: buyerVk }],
        partySecretHex: BUYER_SECRET,
      }),
    ).rejects.toMatchObject({ code: "VERDICT_ALREADY_COMMITTED" });

    await expect(
      engine.commitDelivery({
        dealId: DEAL_ID,
        milestoneIdx: 1,
        artifactDigestHex: "cd".repeat(32),
        sellerSecretHex: SELLER_SECRET,
      }),
    ).rejects.toMatchObject({ code: "VERDICT_ALREADY_COMMITTED" });
  });

  it("reports an offline proof server and respects strict mode", async () => {
    const cfg = createMidnightPreprodConfig({ blockfrostProjectId: "midnightpreprodTEST123" });
    expect(cfg.indexerHttpUrl).toBe(
      "https://midnight-preprod.blockfrost.io/api/v0?project_id=midnightpreprodTEST123",
    );
    expect(cfg.proofServerUrl).toBe("http://localhost:6300");

    const notFoundFetch: typeof fetch = async () => new Response("Not Found", { status: 404 });
    const live404 = new MidnightPrivacyEngine({
      mode: "live",
      attestorKeyPairs: TEST_ATTESTORS,
      allowFallbackToLocalSim: true,
      fetchFn: notFoundFetch,
    });
    const diag404 = await live404.checkLiveConnectivity();
    expect(diag404.proofServerReachable).toBe(false);
    expect(diag404.proofServerStatusText).toContain("HTTP 404");

    const commit404 = await live404.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      buyerCommitHex: BUYER_COMMIT,
      sellerCommitHex: SELLER_COMMIT,
      arbiterCommitHex: ARBITER_COMMIT,
      viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
    });
    expect(commit404.proofStatus).toBe("compact-runtime-verified");

    const live404Strict = new MidnightPrivacyEngine({
      mode: "live",
      attestorKeyPairs: TEST_ATTESTORS,
      allowFallbackToLocalSim: false,
      fetchFn: notFoundFetch,
    });
    await expect(
      live404Strict.commitDealTerms({
        dealId: DEAL_ID,
        terms: sampleTerms(),
        buyerCommitHex: BUYER_COMMIT,
        sellerCommitHex: SELLER_COMMIT,
        arbiterCommitHex: ARBITER_COMMIT,
        viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
      }),
    ).rejects.toMatchObject({ code: "PROOF_SERVER_OFFLINE" });
  });

  it.each(["/health", "/version"])(
    "reports only local Compact execution when %s responds but no proof is generated",
    async (endpoint) => {
      const engine = new MidnightPrivacyEngine({
        mode: "live",
        attestorKeyPairs: TEST_ATTESTORS,
        fetchFn: async (input) => {
          const url = input instanceof Request ? input.url : String(input);
          return url.endsWith(endpoint)
            ? new Response("ok")
            : new Response("Not Found", { status: 404 });
        },
      });
      expect((await engine.checkLiveConnectivity()).proofServerReachable).toBe(true);
      const terms = await engine.commitDealTerms({
        dealId: DEAL_ID,
        terms: sampleTerms(),
        buyerCommitHex: BUYER_COMMIT,
        sellerCommitHex: SELLER_COMMIT,
        arbiterCommitHex: ARBITER_COMMIT,
        viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
      });
      expect(terms.proofStatus).toBe("compact-runtime-verified");

      const tree = buildTestKycTree();
      const { attestation } = await engine.proveCompliance({
        dealId: DEAL_ID,
        role: "buyer",
        issuerRootHex: tree.issuerRootHex,
        credential: tree.buildCredential(0),
      });
      expect(attestation.proofStatus).toBe("compact-runtime-verified");
    },
  );

  it("reports simulation or fails in strict mode when Compact is missing", async () => {
    const healthOkFetch: typeof fetch = async () => new Response("ok", { status: 200 });
    const liveMissingArtifact = new MidnightPrivacyEngine({
      mode: "live",
      attestorKeyPairs: TEST_ATTESTORS,
      allowFallbackToLocalSim: true,
      compiledContractUrl: "file:///nonexistent/contract/index.js",
      fetchFn: healthOkFetch,
    });
    const commitNoRuntime = await liveMissingArtifact.commitDealTerms({
      dealId: DEAL_ID,
      terms: sampleTerms(),
      buyerCommitHex: BUYER_COMMIT,
      sellerCommitHex: SELLER_COMMIT,
      arbiterCommitHex: ARBITER_COMMIT,
      viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
    });
    expect(commitNoRuntime.proofStatus).toBe("local-sim");

    const liveMissingArtifactStrict = new MidnightPrivacyEngine({
      mode: "live",
      attestorKeyPairs: TEST_ATTESTORS,
      allowFallbackToLocalSim: false,
      compiledContractUrl: "file:///nonexistent/contract/index.js",
      fetchFn: healthOkFetch,
    });
    await expect(
      liveMissingArtifactStrict.commitDealTerms({
        dealId: DEAL_ID,
        terms: sampleTerms(),
        buyerCommitHex: BUYER_COMMIT,
        sellerCommitHex: SELLER_COMMIT,
        arbiterCommitHex: ARBITER_COMMIT,
        viewingKeys: [{ role: "buyer", viewingKeyHex: generateViewingKey() }],
      }),
    ).rejects.toMatchObject({ code: "COMPACT_RUNTIME_UNAVAILABLE" });

    const missingArtifact = await loadCompiledCompactArtifact("file:///nonexistent/contract/index.js");
    expect(missingArtifact.loaded).toBe(false);
    expect(missingArtifact.exportedCircuits).toEqual([]);
  });

  it("keeps shipped browser bundle sources and dist/ free of Node-only globals and imports", () => {
    const forbiddenPatterns = [/["'`]node:/, /\bprocess\./, /\bBuffer\./, /\brequire\(/];
    const srcFiles = readdirSync(SRC_DIR)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => resolve(SRC_DIR, name));

    for (const file of srcFiles) {
      const contents = readFileSync(file, "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(contents, `${file} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
      }
    }

    if (existsSync(DIST_DIR)) {
      const distFiles = readdirSync(DIST_DIR)
        .filter((name) => name.endsWith(".js"))
        .map((name) => resolve(DIST_DIR, name));
      expect(distFiles.length).toBeGreaterThan(0);
      for (const file of distFiles) {
        const contents = readFileSync(file, "utf8");
        for (const pattern of forbiddenPatterns) {
          expect(contents, `${file} matched forbidden pattern ${pattern}`).not.toMatch(pattern);
        }
      }
    }
  });
});
