export const MIDNIGHT_DOMAIN_PREFIX = "3scrow-midnight-v1" as const;
export const MIDNIGHT_DOMAIN_PREFIX_HEX =
  "337363726f772d6d69646e696768742d7631" as const;

export const MIDNIGHT_ACTION_CODES = {
  KYC_COMPLIANCE: 1,
  DELIVERY_PROOF: 2,
  DISPUTE_VERDICT: 3,
} as const;

export type MidnightActionCode =
  (typeof MIDNIGHT_ACTION_CODES)[keyof typeof MIDNIGHT_ACTION_CODES];

/**
 * Matches spec/3scrow.md §2.4:
 * 0 = Cardano testnet / preprod / devnet, 1 = Cardano mainnet.
 */
export type CardanoNetworkId = 0 | 1;

export type ComplianceRole = "buyer" | "seller";

export const COMPLIANCE_ROLE_BITS = {
  buyer: 1,
  seller: 2,
} as const;

export type ComplianceRoleBit =
  (typeof COMPLIANCE_ROLE_BITS)[keyof typeof COMPLIANCE_ROLE_BITS];

/** Bitmask stored in Midnight ledger `dealCompliance`: 0=none, 1=buyer, 2=seller, 3=both. */
export type ComplianceBitmask = 0 | 1 | 2 | 3;

export type PartyRole = "buyer" | "seller" | "arbiter" | "broker";

export const KYC_MERKLE_DEPTH = 4 as const;
export const KYC_MERKLE_CAPACITY = 16 as const;

export const ESCROW_PRIVACY_CIRCUITS = [
  "commitDealTerms",
  "proveCompliance",
  "commitDelivery",
  "submitDisputeEvidence",
  "commitVerdict",
] as const;

export type EscrowPrivacyCircuitName = (typeof ESCROW_PRIVACY_CIRCUITS)[number];

export const ESCROW_PRIVACY_LEDGER_FIELDS = [
  "dealTerms",
  "dealParties",
  "kycNullifiers",
  "dealCompliance",
  "deliveryCommitments",
  "evidenceRoots",
  "disputeVerdicts",
] as const;

export type EscrowPrivacyLedgerField =
  (typeof ESCROW_PRIVACY_LEDGER_FIELDS)[number];

export type MidnightMode = "local-sim" | "live";

/**
 * Truthful proof provenance states:
 * - `local-sim`: pure TypeScript deterministic simulator matching Compact persistentHash.
 * - `compact-runtime-verified`: executed on the compiled Compact contract via compact-runtime.
 * - `live-proof-server`: compiled Compact circuit executed and proof server returned HTTP 200 on `/health` or `/version`.
 */
export type MidnightProofStatus =
  | "local-sim"
  | "compact-runtime-verified"
  | "live-proof-server";

export interface MidnightPreprodConfig {
  readonly network: "preprod";
  readonly blockfrostProjectId?: string;
  readonly indexerHttpUrl: string;
  readonly indexerWsUrl: string;
  readonly nodeRpcUrl: string;
  readonly proofServerUrl: string;
  readonly contractAddress?: string;
}

export interface MidnightPreprodConfigInput {
  readonly blockfrostProjectId?: string;
  readonly indexerHttpUrl?: string;
  readonly indexerWsUrl?: string;
  readonly nodeRpcUrl?: string;
  readonly proofServerUrl?: string;
  readonly contractAddress?: string;
}

export const DEFAULT_MIDNIGHT_PREPROD_ENDPOINTS = {
  indexerHttpBase: "https://midnight-preprod.blockfrost.io/api/v0",
  indexerWsBase: "wss://midnight-preprod.blockfrost.io/api/v0/ws",
  nodeRpcBase: "https://rpc.midnight-preprod.blockfrost.io",
  proofServerUrl: "http://localhost:6300",
} as const;

export function createMidnightPreprodConfig(
  input: MidnightPreprodConfigInput = {},
): MidnightPreprodConfig {
  const projectId = input.blockfrostProjectId?.trim();
  const suffix = projectId ? `?project_id=${encodeURIComponent(projectId)}` : "";

  return {
    network: "preprod",
    ...(projectId ? { blockfrostProjectId: projectId } : {}),
    indexerHttpUrl:
      input.indexerHttpUrl ??
      `${DEFAULT_MIDNIGHT_PREPROD_ENDPOINTS.indexerHttpBase}${suffix}`,
    indexerWsUrl:
      input.indexerWsUrl ??
      `${DEFAULT_MIDNIGHT_PREPROD_ENDPOINTS.indexerWsBase}${suffix}`,
    nodeRpcUrl:
      input.nodeRpcUrl ??
      `${DEFAULT_MIDNIGHT_PREPROD_ENDPOINTS.nodeRpcBase}${suffix}`,
    proofServerUrl:
      input.proofServerUrl ?? DEFAULT_MIDNIGHT_PREPROD_ENDPOINTS.proofServerUrl,
    ...(input.contractAddress ? { contractAddress: input.contractAddress } : {}),
  };
}

export interface PrivateMilestoneSpec {
  readonly index: number;
  readonly title: string;
  readonly deliverables: string;
  readonly acceptanceCriteria: string;
  /** Stablecoin base units (6 decimals) serialized as string for JSON and browser safety. */
  readonly amountBaseUnits: string;
}

export interface PrivateDealTerms {
  readonly dealId: string;
  readonly title: string;
  readonly description: string;
  readonly ndaText: string;
  readonly governingLaw: string;
  readonly buyerLegalName?: string;
  readonly sellerLegalName?: string;
  readonly milestones: readonly PrivateMilestoneSpec[];
  readonly customClauses?: Readonly<Record<string, string>>;
  readonly createdAtIso: string;
}

export interface DealPartyCommitments {
  readonly buyerCommitHex: string;
  readonly sellerCommitHex: string;
  readonly arbiterCommitHex: string;
}

export type KycMerkleSiblingsHex = readonly [string, string, string, string];
export type KycMerklePathBits = readonly [boolean, boolean, boolean, boolean];

export interface KycLeafInput {
  /** 32-byte hex secret held strictly on the prover device. */
  readonly subjectSecretHex: string;
  readonly isActive: boolean;
  readonly isSanctioned: boolean;
  /** ISO-3166 numeric jurisdiction code (0..65535; circuit requires != 0). */
  readonly jurisdictionCode: number;
  /** 32-byte hex salt bound into the Merkle leaf hash. */
  readonly leafSaltHex: string;
}

export interface KycMerkleProof {
  readonly leafIndex: number;
  readonly leafHashHex: string;
  readonly issuerRootHex: string;
  readonly merkleSiblingsHex: KycMerkleSiblingsHex;
  readonly merklePathBits: KycMerklePathBits;
}

export interface KycCredentialMetadata {
  /** Optional local label for UI rendering; never committed or disclosed. */
  readonly subjectLabel?: string;
  readonly issuedAtIso?: string;
  readonly expiresAtIso?: string;
}

export interface KycCredential extends KycLeafInput, KycCredentialMetadata {
  /** Depth-4 Merkle sibling hashes from leaf level (0) to root level (3). */
  readonly merkleSiblingsHex: KycMerkleSiblingsHex;
  /** Path direction bits (`false` = left child, `true` = right child) from level 0 to 3. */
  readonly merklePathBits: KycMerklePathBits;
  /** Optional informational issuer root; verification always recomputes the root from the Merkle path. */
  readonly issuerRootHex?: string;
}

export interface KycMerkleTree {
  readonly depth: typeof KYC_MERKLE_DEPTH;
  readonly capacity: typeof KYC_MERKLE_CAPACITY;
  readonly leafCount: number;
  /** 32-byte hex Merkle root of the KYC issuer tree. */
  readonly issuerRoot: string;
  /** Alias for `issuerRoot` matching `*Hex` naming conventions. */
  readonly issuerRootHex: string;
  readonly leafHashesHex: readonly string[];
  getProof(index: number): KycMerkleProof;
  buildCredential(index: number, metadata?: KycCredentialMetadata): KycCredential;
}

export interface DisputeEvidenceAttachmentDigest {
  readonly filename: string;
  readonly sha256Hex: string;
  readonly mimeType: string;
}

export interface DisputeEvidencePayload {
  readonly dealId: string;
  readonly submittedBy: ComplianceRole;
  readonly summary: string;
  readonly narrative: string;
  readonly attachmentDigests?: readonly DisputeEvidenceAttachmentDigest[];
  readonly submittedAtIso: string;
}

export interface VerdictRuling {
  readonly dealId: string;
  readonly buyerBps: number;
  readonly sellerBps: number;
  readonly rationale: string;
  readonly evidenceRootHex: string;
  readonly ruledAtIso: string;
}

export interface PartyViewingKey {
  readonly role: PartyRole;
  /** 32-byte hex AES-256 key encryption key held by this authorized party. */
  readonly viewingKeyHex: string;
}

export interface WrappedViewingKey {
  readonly role: PartyRole;
  /** 8-byte hex fingerprint of the viewing key (non-sensitive lookup handle). */
  readonly keyIdHex: string;
  /** 12-byte hex AES-GCM IV used to wrap the content encryption key. */
  readonly wrapIvHex: string;
  /** AES-256-GCM wrapped 32-byte content encryption key + 16-byte auth tag (48 bytes hex). */
  readonly wrappedCekHex: string;
}

export type EnvelopeKind = "deal-terms" | "dispute-evidence";

export interface EncryptedEnvelope {
  readonly version: "3scrow-aes256gcm-v1";
  readonly kind: EnvelopeKind;
  readonly algorithm: "AES-256-GCM";
  readonly dealId: string;
  /** 12-byte hex AES-GCM IV for payload encryption. */
  readonly ivHex: string;
  /** AES-256-GCM ciphertext + 16-byte authentication tag (hex). */
  readonly ciphertextHex: string;
  /** 32-byte Blake2b-256 digest of `ciphertextHex` bytes. */
  readonly ciphertextHashHex: string;
  readonly wrappedKeys: readonly WrappedViewingKey[];
  readonly createdAtIso: string;
}

export interface SelectiveDisclosureBundle {
  readonly dealId: string;
  /** 32-byte Blake2b-256 digest of canonical PrivateDealTerms + salt. */
  readonly termsHashHex: string;
  /** 8-byte hex fingerprint of terms salt; raw salt stays inside the encrypted payload. */
  readonly termsSaltFingerprintHex: string;
  readonly envelope: EncryptedEnvelope;
}

export interface DisputeEvidenceEnvelope {
  readonly dealId: string;
  readonly submittedBy: ComplianceRole;
  readonly envelope: EncryptedEnvelope;
}

export interface PublicObserverView {
  readonly visibility: "public-cardano-observer";
  readonly dealId: string;
  readonly termsHashHex: string;
  readonly ciphertextHashHex: string;
  readonly complianceMask: ComplianceBitmask;
  readonly buyerKycVerified: boolean;
  readonly sellerKycVerified: boolean;
  readonly deliveryCommitmentHex: string | null;
  readonly evidenceRootHex: string | null;
  readonly verdictCommitmentHex: string | null;
  readonly authorizedPartyRoles: readonly PartyRole[];
  readonly redactedFields: readonly string[];
}

export interface AttestorKeyPair {
  readonly pkIndex: number;
  /** 32-byte Ed25519 verification key (hex). */
  readonly publicKeyHex: string;
  /** 32-byte Ed25519 seed / secret key (hex). */
  readonly privateKeyHex: string;
}

/** Matches Aiken `AttestorSig` (`Constr 0 [Int, ByteArray]`) in spec/3scrow.md §2.4. */
export interface AttestorSig {
  readonly pkIndex: number;
  /** 64-byte Ed25519 signature (hex). */
  readonly signatureHex: string;
}

export interface MidnightGateMessageParams {
  readonly networkId: CardanoNetworkId;
  readonly dealId: string;
  readonly actionCode: MidnightActionCode;
  readonly termsHash: string;
  readonly payloadHash: string;
}

/** Matches Aiken `MidnightGateRedeemer` (`Constr 0 [ByteArray, Int, ByteArray, ByteArray, List<AttestorSig>]`). */
export interface MidnightGateRedeemerData {
  readonly dealId: string;
  readonly actionCode: MidnightActionCode;
  readonly termsHash: string;
  readonly payloadHash: string;
  readonly signatures: readonly AttestorSig[];
}

export interface MidnightAttestation extends MidnightGateRedeemerData {
  readonly networkId: CardanoNetworkId;
  /** 32-byte canonical Blake2b-256 message signed by attestors. */
  readonly messageHashHex: string;
  /** 32-byte commitment recorded on the Midnight privacy ledger. */
  readonly midnightCommitmentHex: string;
  readonly mode: MidnightMode;
  readonly circuitName: EscrowPrivacyCircuitName;
  readonly proofStatus: MidnightProofStatus;
  readonly issuedAtIso: string;
  readonly diagnostic?: string;
}

export interface AttestationVerificationResult {
  readonly valid: boolean;
  readonly expectedMessageHashHex: string;
  readonly validSignerIndices: readonly number[];
  readonly threshold: number;
  readonly reason?: string;
}

export interface DealLedgerSnapshot {
  readonly dealId: string;
  readonly termsCommitmentHex: string | null;
  readonly partyCommitments: DealPartyCommitments | null;
  readonly complianceMask: ComplianceBitmask;
  readonly buyerCompliant: boolean;
  readonly sellerCompliant: boolean;
  readonly deliveryCommitmentHex: string | null;
  readonly evidenceRootHex: string | null;
  readonly verdictCommitmentHex: string | null;
  readonly recordedNullifierCount: number;
}

export interface CompiledCompactContractArtifact {
  readonly loaded: boolean;
  readonly moduleUrl: string;
  readonly exportedCircuits: readonly string[];
  readonly hasContractClass: boolean;
  readonly hasLedgerAccessor: boolean;
  readonly error?: string;
}

export interface MidnightLiveDiagnostics {
  readonly mode: MidnightMode;
  readonly proofServerUrl: string;
  readonly proofServerReachable: boolean;
  readonly proofServerStatusText: string;
  readonly indexerHttpUrl: string;
  readonly blockfrostConfigured: boolean;
  readonly indexerReachable: boolean;
  readonly compactArtifactLoaded: boolean;
  readonly compactArtifactCircuits: readonly string[];
  readonly contractCircuits: readonly EscrowPrivacyCircuitName[];
  readonly checkedAtIso: string;
}

export interface MidnightEngineOptions {
  readonly mode?: MidnightMode;
  readonly networkId?: CardanoNetworkId;
  /** Explicit Ed25519 attestor keypairs used to sign Cardano midnight_gate attestations. */
  readonly attestorKeyPairs?: readonly AttestorKeyPair[];
  /** Deprecated alias for `attestorKeyPairs`. */
  readonly attestors?: readonly AttestorKeyPair[];
  /**
   * Explicitly opts into deterministic demo attestor keypairs for local devnet or demo use only.
   * Omitting both `attestorKeyPairs` and `allowDemoAttestors: true` throws `MISSING_ATTESTORS`.
   */
  readonly allowDemoAttestors?: boolean;
  readonly threshold?: number;
  readonly preprodConfig?: MidnightPreprodConfigInput;
  /** When true (default), live mode degrades when the proof server or Compact runtime is unavailable. */
  readonly allowFallbackToLocalSim?: boolean;
  /** When true in `local-sim` mode, executes the compiled Compact contract on compact-runtime. */
  readonly executeCompiledContract?: boolean;
  /** Optional explicit URL/path to compiled `build/escrow_privacy/contract/index.js`. */
  readonly compiledContractUrl?: string;
  readonly probeTimeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

export type MidnightErrorCode =
  | "INVALID_HEX"
  | "INVALID_LENGTH"
  | "INVALID_BPS"
  | "INVALID_ACTION_CODE"
  | "INVALID_NETWORK_ID"
  | "INVALID_ROLE"
  | "INVALID_PARTY_COMMITMENT"
  | "INVALID_MERKLE_TREE"
  | "DEAL_ALREADY_COMMITTED"
  | "DEAL_NOT_COMMITTED"
  | "VERDICT_ALREADY_COMMITTED"
  | "UNAUTHORIZED_PARTY"
  | "ROLE_ALREADY_COMPLIANT"
  | "KYC_INACTIVE"
  | "KYC_SANCTIONED"
  | "KYC_ISSUER_MISMATCH"
  | "KYC_MERKLE_PROOF_INVALID"
  | "KYC_INVALID_JURISDICTION"
  | "NULLIFIER_REUSED"
  | "MISSING_ATTESTORS"
  | "DUPLICATE_ATTESTOR"
  | "INSUFFICIENT_ATTESTORS"
  | "PROOF_SERVER_OFFLINE"
  | "COMPACT_RUNTIME_UNAVAILABLE"
  | "UNAUTHORIZED_VIEWING_KEY"
  | "ENVELOPE_TAMPERED"
  | "INVALID_ENVELOPE";

export class MidnightPrivacyError extends Error {
  readonly code: MidnightErrorCode;

  constructor(code: MidnightErrorCode, message: string) {
    super(message);
    this.name = "MidnightPrivacyError";
    this.code = code;
  }
}

export class SelectiveDisclosureError extends MidnightPrivacyError {
  constructor(
    code: "UNAUTHORIZED_VIEWING_KEY" | "ENVELOPE_TAMPERED" | "INVALID_ENVELOPE",
    message: string,
  ) {
    super(code, message);
    this.name = "SelectiveDisclosureError";
  }
}
