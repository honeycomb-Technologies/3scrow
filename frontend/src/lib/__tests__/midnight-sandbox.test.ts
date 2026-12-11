import { describe, expect, it } from "vitest";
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
  PROOF_STATUS_METADATA,
  verifyDealPartyAuthenticity,
} from "../midnight-store.js";
import { createSeededSandbox } from "../sandbox.js";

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

  it("verifies Midnight attestor seed parity against deployed midnight_gate public keys", async () => {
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
