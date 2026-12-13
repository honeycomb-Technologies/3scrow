import { describe, expect, it, vi } from "vitest";
import {
  KYC_MERKLE_DEPTH,
  MIDNIGHT_ACTION_CODES,
  MidnightPrivacyError,
  verifyVerdictAttestation,
} from "3scrow-midnight";

import { getPreDeployDefaults } from "../deployment.js";
import {
  buildDealKycRegistry,
  createPrivacyEngine,
  digestAttachment,
  getKycAttestation,
  loadStoredPrivateVaults,
  openDealVault,
  readPrivateTerms,
  prepareLiveDeal,
  PROOF_STATUS_METADATA,
  saveStoredPrivateVaults,
  verifyDealPartyAuthenticity,
} from "../midnight-store.js";
import { createSeededSandbox } from "./sandbox.js";

const VALID_PROOF_STATUSES = new Set([
  "local-sim",
  "compact-runtime-verified",
  "live-proof-server",
]);

describe("Midnight v0.2.0 privacy store and seeded sandbox", () => {
  it("requires explicit attestors in live mode and opts into demo attestors in demo mode", () => {
    const demoEngine = createPrivacyEngine(
      {
        mode: "local-sim",
        blockfrostProjectId: "",
        proofServerUrl: "http://localhost:6300",
        attestorSeed: "",
      },
      "demo",
    );
    expect(demoEngine.getAttestorPublicKeys()).toHaveLength(3);

    expect(() =>
      createPrivacyEngine(
        {
          mode: "local-sim",
          blockfrostProjectId: "",
          proofServerUrl: "http://localhost:6300",
          attestorSeed: "",
        },
        "live",
      ),
    ).toThrow(MidnightPrivacyError);
  });

  it("seeds deals with monotonic per-milestone deadlines, snapshotted terms, depth-4 Merkle KYC, and authentic party commitments", async () => {
    const engine = createPrivacyEngine(
      {
        mode: "local-sim",
        blockfrostProjectId: "",
        proofServerUrl: "http://localhost:6300",
        attestorSeed: "test-seed",
      },
      "demo",
    );
    const defaults = getPreDeployDefaults();
    const seeded = await createSeededSandbox(engine, defaults);

    expect(seeded.deals).toHaveLength(2);

    for (const deal of seeded.deals) {
      expect(deal.datum.protocolFeeBps).toBe(40);
      expect(deal.datum.feeTreasury).toMatch(/^addr_test1/);
      expect(deal.datum.disputeTimeoutMs).toBe(604_800_000);
      expect(deal.datum.milestones.length).toBeGreaterThanOrEqual(2);

      for (let i = 1; i < deal.datum.milestones.length; i += 1) {
        expect(deal.datum.milestones[i]!.deadline).toBeGreaterThanOrEqual(
          deal.datum.milestones[i - 1]!.deadline,
        );
      }

      expect(deal.privateVault).not.toBeNull();
      const vault = deal.privateVault!;
      expect(vault.kycMerkle.depth).toBe(KYC_MERKLE_DEPTH);
      expect(vault.kycMerkle.capacity).toBe(16);

      const authCheck = verifyDealPartyAuthenticity(
        vault.partySecrets,
        vault.partyCommitments,
      );
      expect(authCheck.allValid).toBe(true);

      const rebuilt = buildDealKycRegistry({
        dealIdHex: deal.dealId,
        partySecrets: vault.partySecrets,
      });
      expect(rebuilt.buyerProofVerified).toBe(true);
      expect(rebuilt.sellerProofVerified).toBe(true);
      expect(rebuilt.tree.issuerRootHex).toBe(vault.kycMerkle.issuerRootHex);

      for (const att of vault.attestations) {
        expect(VALID_PROOF_STATUSES.has(att.proofStatus)).toBe(true);
        expect(PROOF_STATUS_METADATA[att.proofStatus].label).toBe(att.proofStatus);
      }
    }

    const disputedDeal = seeded.deals[1]!;
    expect(disputedDeal.datum.status.kind).toBe("Disputed");
    if (disputedDeal.datum.status.kind === "Disputed") {
      expect(disputedDeal.datum.status.wasDelivered).toBe(true);
    }

    // Arbiter commits verdict authenticated with arbiterSecretHex and verifiable against engine attestors.
    const vault2 = disputedDeal.privateVault!;
    const verdict = await engine.commitVerdict({
      dealId: disputedDeal.dealId,
      buyerBps: 2500,
      sellerBps: 7500,
      ruling: {
        dealId: disputedDeal.dealId,
        buyerBps: 2500,
        sellerBps: 7500,
        rationale: "Verified QA seal defect variance.",
        evidenceRootHex:
          disputedDeal.datum.status.kind === "Disputed"
            ? disputedDeal.datum.status.evidenceRoot
            : "00".repeat(32),
        ruledAtIso: new Date().toISOString(),
      },
      arbiterSecretHex: vault2.partySecrets.arbiterSecretHex,
      termsHashHex: disputedDeal.datum.termsHash,
    });

    expect(verdict.attestation.actionCode).toBe(MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT);
    expect(verdict.attestation.proofStatus).toBe("local-sim");

    const verified = verifyVerdictAttestation(
      verdict.attestation,
      {
        buyerBps: 2500,
        sellerBps: 7500,
        verdictHashHex: verdict.verdictHashHex,
      },
      engine.getAttestorPublicKeys(),
      engine.threshold,
    );
    expect(verified.valid).toBe(true);
  });

  it("checks a sample seed against the expected attestor public keys", async () => {
    const { checkAttestorSeedMatch } = await import("../midnight-store.js");
    const { deriveDeterministicAttestorKeyPairs } = await import("3scrow-midnight");

    const expectedPks = deriveDeterministicAttestorKeyPairs(3, "matching-seed-v1").map(
      (p) => p.publicKeyHex,
    );
    expect(checkAttestorSeedMatch("matching-seed-v1", expectedPks)).toBe(true);
    expect(checkAttestorSeedMatch("wrong-seed-v1", expectedPks)).toBe(false);
    expect(checkAttestorSeedMatch("", expectedPks)).toBe(false);
  });
});

describe("Browser privacy on Cardano Preprod", () => {
  const config = {
    mode: "local-sim" as const,
    blockfrostProjectId: "",
    proofServerUrl: "http://localhost:6300",
    attestorSeed: "unit-test",
  };
  const terms = {
    dealId: "ab".repeat(32),
    title: "Sample deal",
    description: "Sample deliverables",
    ndaText: "Sample NDA",
    governingLaw: "Sample",
    milestones: [],
    createdAtIso: "2026-12-11T00:00:00.000Z",
  };
  const newEngine = () => createPrivacyEngine(config, "live");

  it("hashes the file bytes using SHA-256 independently of filename and timestamp", async () => {
    const first = new File(["abc"], "first.txt", { type: "text/plain", lastModified: 1 });
    const second = new File(["abc"], "second.txt", { lastModified: 2 });
    const digest = await digestAttachment(first);
    expect(digest).toEqual({
      filename: "first.txt",
      mimeType: "text/plain",
      sha256Hex: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    });
    expect((await digestAttachment(second)).sha256Hex).toBe(digest.sha256Hex);
  });

  it("allows a discarded creation to retry the same deal ID with fresh keys", async () => {
    const first = await prepareLiveDeal(config, terms, false);
    const retry = await prepareLiveDeal(config, terms, false);
    expect(retry.vault.partySecrets).not.toEqual(first.vault.partySecrets);
    expect(retry.vault.viewingKeys).not.toEqual(first.vault.viewingKeys);
    expect(retry.committed.termsCommitmentHex).not.toBe(first.committed.termsCommitmentHex);
    expect(retry.vault.bundle.envelope.wrappedKeys.map((key) => key.role))
      .toEqual(["buyer", "seller", "arbiter"]);
  });

  it("restores a saved vault only for matching terms and propagates failed KYC", async () => {
    const { vault, committed } = await prepareLiveDeal(config, terms, true);
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key),
      setItem: (key: string, value: string) => store.set(key, value),
    });
    try {
      expect(saveStoredPrivateVaults({ [terms.dealId]: vault })).toBe(true);
      const deal = {
        source: "live" as const,
        dealId: terms.dealId,
        datum: { termsHash: committed.termsCommitmentHex },
        privateVault: loadStoredPrivateVaults()[terms.dealId]!,
      };
      await expect(openDealVault(newEngine(), deal)).resolves.toEqual(vault);
      for (const role of ["buyer", "seller", "arbiter", "broker"] as const) {
        await expect(readPrivateTerms(deal, role)).resolves.toMatchObject({ terms });
      }
      await expect(readPrivateTerms({ ...deal, datum: { termsHash: "00".repeat(32) } }, "buyer"))
        .rejects.toThrow(/match/);
      await expect(openDealVault(newEngine(), {
        ...deal, datum: { termsHash: "00".repeat(32) },
      })).rejects.toThrow(/verify/);
      await expect(openDealVault(newEngine(), { ...deal, privateVault: null }))
        .rejects.toThrow(/private keys/);
      await expect(getKycAttestation(newEngine(), {
        ...deal,
        privateVault: {
          ...vault, kycMerkle: { ...vault.kycMerkle, issuerRootHex: "00".repeat(32) },
        },
      }, "buyer")).rejects.toMatchObject({ code: "KYC_MERKLE_PROOF_INVALID" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reuses only a signed attestation for the requested role and terms", async () => {
    const { vault, committed } = await prepareLiveDeal(config, terms, false);
    const deal = {
      source: "live" as const,
      dealId: terms.dealId,
      datum: { termsHash: committed.termsCommitmentHex },
      privateVault: vault,
    };
    const { attestation, vault: buyerVault } = await getKycAttestation(newEngine(), deal, "buyer");
    const funded = { ...deal, privateVault: buyerVault };
    expect((await getKycAttestation(newEngine(), funded, "buyer")).newlyProved).toBe(false);
    const seller = await getKycAttestation(newEngine(), funded, "seller");
    expect(seller.newlyProved).toBe(true);
    expect(seller.vault.ledgerSnapshot.complianceMask).toBe(3);
    expect(seller.attestation.payloadHash).not.toBe(attestation.payloadHash);
    await expect(getKycAttestation(newEngine(), {
      ...funded, privateVault: { ...vault, attestations: [{ ...attestation, signatures: [] }] },
    }, "buyer")).rejects.toThrow(/invalid/);
  });
});
