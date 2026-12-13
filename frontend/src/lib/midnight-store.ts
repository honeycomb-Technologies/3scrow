import {
  blake2b256Hex,
  buildKycMerkleTree,
  bytesToHex,
  computeCompactComplianceNullifier,
  computeCompactDealTermsCommitment,
  computeDealTermsHash,
  computePartyCommitment,
  decryptBundleWithViewingKey,
  type DealPartyCommitments,
  deriveDeterministicAttestorKeyPairs,
  deriveViewingKeyFromSecret,
  type KycCredential,
  type KycLeafInput,
  type KycMerkleTree,
  MIDNIGHT_ACTION_CODES,
  MidnightPrivacyEngine,
  type MidnightProofStatus,
  type PartyRole,
  type PartyViewingKey,
  type PrivateDealTerms,
  randomHex,
  utf8ToBytes,
  verifyKycMerkleProof,
  verifyMidnightAttestation,
} from "3scrow-midnight";
import { sealArbitrationRecord, type Credential, type EscrowDeployment, type ParsedEscrowUtxo } from "3scrow-off-chain";

import type {
  AppMode,
  DealKycMerkleAudit,
  DealPartySecrets,
  DealPrivateVault,
  UnifiedDeal,
} from "./domain.js";
import type { MidnightRuntimeConfig } from "./provider.js";

export const MIDNIGHT_VAULT_STORAGE_KEY = "3scrow:midnight-vault:v2";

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
    description: "Legacy result. The server responded to a health check. Proof generation was not confirmed.",
    badgeClasses: "border-emerald-500/40 bg-emerald-500/15 text-emerald-200",
  },
};

export function createPrivacyEngine(
  config: MidnightRuntimeConfig,
  appMode: AppMode,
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

export function canAttest(seed: string, deployment: EscrowDeployment, credential: Credential): boolean {
  const gate = deployment.midnightGate;
  return gate.registered && gate.networkId === 0 &&
    credential.kind === "script" && credential.hash === gate.scriptHash &&
    gate.escrowScriptHash === deployment.escrowVault.scriptHash &&
    gate.threshold === 2 && gate.attestorPks.length === 3 &&
    checkAttestorSeedMatch(seed, gate.attestorPks);
}

export function deriveDealViewingKeys(
  dealIdHex: string,
  masterSeed: string,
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
  masterSeed: string,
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
    subjectLabel: params.buyerLabel ?? "Sample buyer",
    issuedAtIso: "2026-11-01T00:00:00.000Z",
    expiresAtIso: "2027-11-01T00:00:00.000Z",
  });
  const sellerCredential = tree.buildCredential(1, {
    subjectLabel: params.sellerLabel ?? "Sample seller",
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

export async function digestAttachment(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return {
    filename: file.name,
    mimeType: file.type || "application/octet-stream",
    sha256Hex: bytesToHex(new Uint8Array(digest)),
  };
}

function termsSecret(secrets: DealPartySecrets): string {
  return blake2b256Hex(utf8ToBytes(
    `3scrow:terms-secret:v1:${secrets.buyerSecretHex}:${secrets.sellerSecretHex}:${secrets.arbiterSecretHex}`,
  ));
}

export async function readPrivateTerms(deal: PrivacyDeal, role: PartyRole) {
  const vault = requireVault(deal);
  const opened = await decryptBundleWithViewingKey(vault.bundle, vault.viewingKeys[role], role);
  const digest = computeDealTermsHash(opened.terms, opened.termsSaltHex);
  if (opened.terms.dealId !== deal.dealId ||
      computeCompactDealTermsCommitment(deal.dealId, digest, termsSecret(vault.partySecrets)) !== deal.datum.termsHash) {
    throw new Error("Saved terms do not match this deal.");
  }
  return opened;
}

export async function prepareLiveDeal(
  config: MidnightRuntimeConfig,
  terms: PrivateDealTerms,
  includeBroker: boolean,
) {
  const engine = createPrivacyEngine(config, "live");
  const { dealId } = terms;
  const seed = randomHex(32);
  const keys = deriveDealViewingKeys(dealId, seed);
  const partySecrets = deriveDealPartySecrets(dealId, seed);
  const partyCommitments = computeDealPartyCommitments(partySecrets);
  const committed = await engine.commitDealTerms({
    dealId,
    terms,
    viewingKeys: keys.list.filter(({ role }) => includeBroker || role !== "broker"),
    termsSecretHex: termsSecret(partySecrets),
    ...partyCommitments,
    createdAtIso: terms.createdAtIso,
  });
  const vault: DealPrivateVault = {
    dealId,
    bundle: committed.bundle,
    viewingKeys: keys.record,
    partySecrets,
    partyCommitments,
    kycMerkle: buildDealKycRegistry({ dealIdHex: dealId, partySecrets }).audit,
    evidenceEnvelopes: [],
    verdictRuling: null,
    attestations: [],
    ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
  };
  return { vault, committed };
}

type PrivacyDeal = Pick<UnifiedDeal, "dealId" | "privateVault" | "source"> & {
  readonly datum: Pick<UnifiedDeal["datum"], "termsHash">;
};

function requireVault(deal: PrivacyDeal) {
  const { dealId, privateVault: vault } = deal;
  if (!vault || vault.dealId !== dealId) {
    throw new Error("This action needs the private keys stored in the browser that created this deal.");
  }
  return vault;
}

export async function openDealVault(engine: MidnightPrivacyEngine, deal: PrivacyDeal) {
  const { dealId } = deal;
  const vault = requireVault(deal);
  if (deal.source === "live") {
    const { terms, termsSaltHex } = await decryptBundleWithViewingKey(
      vault.bundle, vault.viewingKeys.buyer, "buyer",
    );
    if (
      terms.dealId !== dealId ||
      !verifyDealPartyAuthenticity(vault.partySecrets, vault.partyCommitments).allValid
    ) {
      throw new Error("The saved keys or terms do not match this deal.");
    }
    await engine.commitDealTerms({
      ...computeDealPartyCommitments(vault.partySecrets),
      dealId,
      terms,
      termsSaltHex,
      termsSecretHex: termsSecret(vault.partySecrets),
      viewingKeys: [{ role: "buyer", viewingKeyHex: vault.viewingKeys.buyer }],
    });
  }
  if (engine.getDealLedgerSnapshot(dealId).termsCommitmentHex !== deal.datum.termsHash) {
    throw new Error("Cannot verify this deal's terms. Older browser records may lack the original secret.");
  }
  return vault;
}

export async function prepareArbitrationRecord(
  engine: MidnightPrivacyEngine, deal: PrivacyDeal, input: ParsedEscrowUtxo,
) {
  const vault = await openDealVault(engine, deal);
  return sealArbitrationRecord(input, {
    arbiterSecretHex: vault.partySecrets.arbiterSecretHex,
    termsWitness: {
      ...vault.partyCommitments,
      termsDigestHex: vault.bundle.termsHashHex,
      termsSecretHex: termsSecret(vault.partySecrets),
    },
  });
}

export async function getKycAttestation(
  engine: MidnightPrivacyEngine,
  deal: PrivacyDeal,
  role: "buyer" | "seller",
) {
  const vault = requireVault(deal);
  const { dealId, datum } = deal;
  const { partySecrets } = vault;
  const subject = role === "buyer" ? partySecrets.buyerSecretHex : partySecrets.sellerSecretHex;
  const nullifier = computeCompactComplianceNullifier(dealId, role, subject);
  const existing = vault.attestations.find(
    (att) => att.networkId === 0 && att.dealId === dealId &&
      att.actionCode === MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE &&
      att.termsHash === datum.termsHash && att.payloadHash === nullifier,
  );
  if (existing) {
    if (!verifyMidnightAttestation(existing, engine.getAttestorPublicKeys(), engine.threshold).valid) {
      throw new Error("The stored sample KYC attestation is invalid.");
    }
    return { attestation: existing, newlyProved: false, vault };
  }
  await openDealVault(engine, deal);
  const registry = buildDealKycRegistry({ dealIdHex: dealId, partySecrets });
  const { attestation } = await engine.proveCompliance({
    dealId,
    role,
    issuerRootHex: vault.kycMerkle.issuerRootHex,
    credential: registry.getCredential(role),
    termsHashHex: datum.termsHash,
  });
  const previous = vault.ledgerSnapshot;
  const buyerCompliant = previous.buyerCompliant || role === "buyer";
  const sellerCompliant = previous.sellerCompliant || role === "seller";
  const updated: DealPrivateVault = {
    ...vault,
    attestations: [...vault.attestations, attestation],
    ledgerSnapshot: {
      ...previous,
      buyerCompliant,
      sellerCompliant,
      complianceMask: buyerCompliant && sellerCompliant ? 3 : buyerCompliant ? 1 : 2,
      recordedNullifierCount: Number(buyerCompliant) + Number(sellerCompliant),
    },
  };
  return { attestation, newlyProved: true, vault: updated };
}

export { hashMilestoneSpec } from "3scrow-off-chain";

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

export function saveStoredPrivateVaults(vaults: Record<string, DealPrivateVault>): boolean {
  try {
    globalThis.localStorage.setItem(MIDNIGHT_VAULT_STORAGE_KEY, JSON.stringify(vaults));
    return true;
  } catch {
    return false;
  }
}
