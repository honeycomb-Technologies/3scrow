import {
  type AttestorKeyPair,
  blake2b256Hex,
  buildKycMerkleTree,
  computePartyCommitment,
  type DealPartyCommitments,
  deriveDeterministicAttestorKeyPairs,
  deriveViewingKeyFromSecret,
  type KycCredential,
  type KycLeafInput,
  type KycMerkleTree,
  MidnightPrivacyEngine,
  type MidnightProofStatus,
  type PartyRole,
  type PartyViewingKey,
  utf8ToBytes,
  verifyKycMerkleProof,
} from "3scrow-midnight";

import type {
  AppMode,
  DealKycMerkleAudit,
  DealPartySecrets,
  DealPrivateVault,
} from "./domain.js";
import type { MidnightRuntimeConfig } from "./provider.js";

export const MIDNIGHT_VAULT_STORAGE_KEY = "3scrow:midnight-vault:v2";
export const DEFAULT_PARTY_MASTER_SEED = "3scrow-demo-vault-seed-v2";

export interface ProofStatusDisplay {
  readonly status: MidnightProofStatus;
  readonly label: string;
  readonly description: string;
  readonly badgeClasses: string;
}

export const PROOF_STATUS_METADATA: Readonly<Record<MidnightProofStatus, ProofStatusDisplay>> = {
  "local-sim": {
    status: "local-sim",
    label: "local-sim",
    description: "Deterministic TypeScript simulator matching Compact persistentHash",
    badgeClasses: "border-indigo-500/35 bg-indigo-500/15 text-indigo-200",
  },
  "compact-runtime-verified": {
    status: "compact-runtime-verified",
    label: "compact-runtime-verified",
    description: "Executed directly on compiled Compact contract via compact-runtime",
    badgeClasses: "border-cyan-500/40 bg-cyan-500/15 text-cyan-200",
  },
  "live-proof-server": {
    status: "live-proof-server",
    label: "live-proof-server",
    description: "Compiled Compact circuit verified with live Midnight ZK proof server",
    badgeClasses: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
  },
};

export function createPrivacyEngine(
  config: MidnightRuntimeConfig,
  appMode: AppMode = "demo",
): MidnightPrivacyEngine {
  const preprodConfig = {
    blockfrostProjectId: config.blockfrostProjectId || undefined,
    proofServerUrl: config.proofServerUrl,
  };

  if (appMode === "demo") {
    return new MidnightPrivacyEngine({
      mode: config.mode,
      networkId: 0,
      allowDemoAttestors: true,
      threshold: 2,
      allowFallbackToLocalSim: true,
      preprodConfig,
    });
  }

  const trimmedSeed = config.attestorSeed.trim();
  const attestorKeyPairs =
    trimmedSeed.length > 0 ? deriveDeterministicAttestorKeyPairs(3, trimmedSeed) : undefined;

  return new MidnightPrivacyEngine({
    mode: config.mode,
    networkId: 0,
    ...(attestorKeyPairs ? { attestorKeyPairs } : {}),
    threshold: 2,
    allowFallbackToLocalSim: true,
    preprodConfig,
  });
}

export function resolveEngineAttestorKeyPairs(
  config: MidnightRuntimeConfig,
  appMode: AppMode,
): AttestorKeyPair[] {
  if (appMode === "demo") {
    return deriveDeterministicAttestorKeyPairs(3);
  }
  return deriveDeterministicAttestorKeyPairs(3, config.attestorSeed.trim());
}

/**
 * Verify that the configured Midnight attestor seed derives the exact Ed25519
 * public keys deployed inside the on-chain `midnight_gate` validator.
 */
export function checkAttestorSeedMatch(
  attestorSeed: string,
  expectedAttestorPks: readonly string[],
): boolean {
  const cleanSeed = attestorSeed.trim();
  if (cleanSeed.length === 0 || expectedAttestorPks.length === 0) return false;
  const derived = deriveDeterministicAttestorKeyPairs(
    expectedAttestorPks.length,
    cleanSeed,
  ).map((pair) => pair.publicKeyHex.toLowerCase());
  return expectedAttestorPks.every(
    (pk, idx) => derived[idx] === pk.trim().toLowerCase(),
  );
}

export function deriveDealViewingKeys(
  dealIdHex: string,
  masterSeed = DEFAULT_PARTY_MASTER_SEED,
): {
  readonly record: Readonly<Record<PartyRole, string>>;
  readonly list: readonly PartyViewingKey[];
} {
  const roles: readonly PartyRole[] = ["buyer", "seller", "arbiter", "broker"];
  const buyer = deriveViewingKeyFromSecret(`${masterSeed}:buyer`, "buyer", dealIdHex);
  const seller = deriveViewingKeyFromSecret(`${masterSeed}:seller`, "seller", dealIdHex);
  const arbiter = deriveViewingKeyFromSecret(`${masterSeed}:arbiter`, "arbiter", dealIdHex);
  const broker = deriveViewingKeyFromSecret(`${masterSeed}:broker`, "broker", dealIdHex);

  const record: Record<PartyRole, string> = {
    buyer,
    seller,
    arbiter,
    broker,
  };

  return {
    record,
    list: roles.map((role) => ({ role, viewingKeyHex: record[role] })),
  };
}

export function deriveDealPartySecrets(
  dealIdHex: string,
  masterSeed = DEFAULT_PARTY_MASTER_SEED,
): DealPartySecrets {
  const cleanId = dealIdHex.trim().toLowerCase();
  return {
    buyerSecretHex: blake2b256Hex(utf8ToBytes(`${masterSeed}:party-secret:buyer:${cleanId}`)),
    sellerSecretHex: blake2b256Hex(utf8ToBytes(`${masterSeed}:party-secret:seller:${cleanId}`)),
    arbiterSecretHex: blake2b256Hex(utf8ToBytes(`${masterSeed}:party-secret:arbiter:${cleanId}`)),
  };
}

export function computeDealPartyCommitments(secrets: DealPartySecrets): DealPartyCommitments {
  return {
    buyerCommitHex: computePartyCommitment(secrets.buyerSecretHex),
    sellerCommitHex: computePartyCommitment(secrets.sellerSecretHex),
    arbiterCommitHex: computePartyCommitment(secrets.arbiterSecretHex),
  };
}

export interface PartyAuthenticityCheck {
  readonly buyerValid: boolean;
  readonly sellerValid: boolean;
  readonly arbiterValid: boolean;
  readonly allValid: boolean;
}

export function verifyDealPartyAuthenticity(
  secrets: DealPartySecrets,
  commitments: DealPartyCommitments,
): PartyAuthenticityCheck {
  const buyerValid =
    computePartyCommitment(secrets.buyerSecretHex) === commitments.buyerCommitHex;
  const sellerValid =
    computePartyCommitment(secrets.sellerSecretHex) === commitments.sellerCommitHex;
  const arbiterValid =
    computePartyCommitment(secrets.arbiterSecretHex) === commitments.arbiterCommitHex;
  return {
    buyerValid,
    sellerValid,
    arbiterValid,
    allValid: buyerValid && sellerValid && arbiterValid,
  };
}

export interface DealKycRegistry {
  readonly tree: KycMerkleTree;
  readonly buyerCredential: KycCredential;
  readonly sellerCredential: KycCredential;
  readonly audit: DealKycMerkleAudit;
  readonly buyerProofVerified: boolean;
  readonly sellerProofVerified: boolean;
  getCredential(role: "buyer" | "seller"): KycCredential;
}

/**
 * Builds a Compact-compatible depth-4 KYC Merkle tree whose leaf 0 binds the committed
 * buyer secret and leaf 1 binds the committed seller secret alongside peer registry leaves.
 */
export function buildDealKycRegistry(params: {
  readonly dealIdHex: string;
  readonly partySecrets: DealPartySecrets;
  readonly buyerLabel?: string;
  readonly sellerLabel?: string;
}): DealKycRegistry {
  const cleanId = params.dealIdHex.trim().toLowerCase();

  const buyerLeaf: KycLeafInput = {
    subjectSecretHex: params.partySecrets.buyerSecretHex,
    isActive: true,
    isSanctioned: false,
    jurisdictionCode: 840,
    leafSaltHex: blake2b256Hex(utf8ToBytes(`3scrow:kyc-leaf-salt:buyer:${cleanId}`)),
  };
  const sellerLeaf: KycLeafInput = {
    subjectSecretHex: params.partySecrets.sellerSecretHex,
    isActive: true,
    isSanctioned: false,
    jurisdictionCode: 276,
    leafSaltHex: blake2b256Hex(utf8ToBytes(`3scrow:kyc-leaf-salt:seller:${cleanId}`)),
  };
  const peerLeafA: KycLeafInput = {
    subjectSecretHex: blake2b256Hex(utf8ToBytes(`3scrow:kyc-peer-subject:ch:${cleanId}`)),
    isActive: true,
    isSanctioned: false,
    jurisdictionCode: 756,
    leafSaltHex: blake2b256Hex(utf8ToBytes(`3scrow:kyc-leaf-salt:peer-a:${cleanId}`)),
  };
  const peerLeafB: KycLeafInput = {
    subjectSecretHex: blake2b256Hex(utf8ToBytes(`3scrow:kyc-peer-subject:sg:${cleanId}`)),
    isActive: true,
    isSanctioned: false,
    jurisdictionCode: 702,
    leafSaltHex: blake2b256Hex(utf8ToBytes(`3scrow:kyc-leaf-salt:peer-b:${cleanId}`)),
  };

  const tree = buildKycMerkleTree([buyerLeaf, sellerLeaf, peerLeafA, peerLeafB]);
  const buyerCredential = tree.buildCredential(0, {
    subjectLabel: params.buyerLabel ?? "Accredited Buyer",
    issuedAtIso: "2026-11-01T00:00:00.000Z",
    expiresAtIso: "2027-11-01T00:00:00.000Z",
  });
  const sellerCredential = tree.buildCredential(1, {
    subjectLabel: params.sellerLabel ?? "Accredited Seller",
    issuedAtIso: "2026-11-01T00:00:00.000Z",
    expiresAtIso: "2027-11-01T00:00:00.000Z",
  });

  const buyerProofVerified = verifyKycMerkleProof(
    buyerLeaf,
    tree.getProof(0),
    tree.issuerRootHex,
  );
  const sellerProofVerified = verifyKycMerkleProof(
    sellerLeaf,
    tree.getProof(1),
    tree.issuerRootHex,
  );

  const audit: DealKycMerkleAudit = {
    issuerRootHex: tree.issuerRootHex,
    depth: tree.depth,
    capacity: tree.capacity,
    leafCount: tree.leafCount,
    buyerLeafIndex: 0,
    sellerLeafIndex: 1,
    buyerLeafHashHex: tree.leafHashesHex[0]!,
    sellerLeafHashHex: tree.leafHashesHex[1]!,
  };

  return {
    tree,
    buyerCredential,
    sellerCredential,
    audit,
    buyerProofVerified,
    sellerProofVerified,
    getCredential: (role) => (role === "buyer" ? buyerCredential : sellerCredential),
  };
}

export function hashMilestoneSpec(spec: {
  readonly title: string;
  readonly deliverables: string;
  readonly acceptanceCriteria: string;
}): string {
  return blake2b256Hex(
    utf8ToBytes(
      JSON.stringify({
        title: spec.title.trim(),
        deliverables: spec.deliverables.trim(),
        acceptanceCriteria: spec.acceptanceCriteria.trim(),
      }),
    ),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDealPrivateVault(value: unknown): value is DealPrivateVault {
  if (!isRecord(value)) return false;
  if (typeof value.dealId !== "string" || !isRecord(value.bundle)) return false;
  if (!isRecord(value.viewingKeys)) return false;
  if (!isRecord(value.partySecrets) || !isRecord(value.partyCommitments)) return false;
  if (!isRecord(value.kycMerkle) || !isRecord(value.ledgerSnapshot)) return false;
  if (!Array.isArray(value.evidenceEnvelopes) || !Array.isArray(value.attestations)) {
    return false;
  }
  return (
    typeof value.partySecrets.buyerSecretHex === "string" &&
    typeof value.partySecrets.sellerSecretHex === "string" &&
    typeof value.partySecrets.arbiterSecretHex === "string" &&
    typeof value.partyCommitments.buyerCommitHex === "string" &&
    typeof value.partyCommitments.sellerCommitHex === "string" &&
    typeof value.partyCommitments.arbiterCommitHex === "string" &&
    typeof value.kycMerkle.issuerRootHex === "string" &&
    typeof value.kycMerkle.depth === "number"
  );
}

export function loadStoredPrivateVaults(): Record<string, DealPrivateVault> {
  try {
    const raw = globalThis.localStorage?.getItem(MIDNIGHT_VAULT_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const validated: Record<string, DealPrivateVault> = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (isDealPrivateVault(entry)) {
        validated[key] = entry;
      }
    }
    return validated;
  } catch {
    return {};
  }
}

export function saveStoredPrivateVaults(vaults: Record<string, DealPrivateVault>): void {
  try {
    globalThis.localStorage?.setItem(MIDNIGHT_VAULT_STORAGE_KEY, JSON.stringify(vaults));
  } catch {
    // Storage quota or private browsing mode may reject persistence; memory state remains active.
  }
}
