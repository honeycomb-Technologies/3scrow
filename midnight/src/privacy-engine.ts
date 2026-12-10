import {
  assertValidBpsSplit,
  blake2b256Hex,
  buildMidnightGateMessageHex,
  bytesToHex,
  canonicalJsonBytes,
  computeCompactComplianceNullifier,
  computeCompactDealTermsCommitment,
  computeCompactDeliveryCommitment,
  computeCompactEvidenceRoot,
  computeCompactVerdictCommitment,
  computeKycMerkleRootFromProof,
  computePartyCommitment,
  computeVerdictCommitment,
  createThresholdAttestationSignatures,
  deriveDeterministicAttestorKeyPairs,
  normalizeHex32,
  parseFixedHex,
  randomHex,
} from "./crypto.js";
import {
  createDisputeEvidenceEnvelope,
  createPrivateTermsBundle,
  createPublicObserverView,
} from "./selective-disclosure.js";
import {
  COMPLIANCE_ROLE_BITS,
  ESCROW_PRIVACY_CIRCUITS,
  MIDNIGHT_ACTION_CODES,
  MidnightPrivacyError,
  createMidnightPreprodConfig,
  type AttestorKeyPair,
  type CardanoNetworkId,
  type CompiledCompactContractArtifact,
  type ComplianceBitmask,
  type ComplianceRole,
  type DealLedgerSnapshot,
  type DealPartyCommitments,
  type DisputeEvidenceEnvelope,
  type DisputeEvidencePayload,
  type EscrowPrivacyCircuitName,
  type KycCredential,
  type MidnightActionCode,
  type MidnightAttestation,
  type MidnightEngineOptions,
  type MidnightLiveDiagnostics,
  type MidnightMode,
  type MidnightPreprodConfig,
  type MidnightProofStatus,
  type PartyViewingKey,
  type PrivateDealTerms,
  type PublicObserverView,
  type SelectiveDisclosureBundle,
  type VerdictRuling,
} from "./types.js";

const ZERO_HEX_32 = "00".repeat(32);
const DUMMY_CONTRACT_ADDRESS = "0".repeat(64);
const COMPACT_RUNTIME_SPECIFIER = ["@midnight-ntwrk", "compact-runtime"].join("/");

interface CompactKycWitnessValue {
  readonly subjectSecret: Uint8Array;
  readonly isActive: boolean;
  readonly isSanctioned: boolean;
  readonly jurisdictionCode: bigint;
  readonly leafSalt: Uint8Array;
  readonly merkleSiblings: Uint8Array[];
  readonly merklePathBits: boolean[];
}

interface CompactPrivateState {
  readonly termsSecret: Uint8Array;
  readonly evidenceSecret: Uint8Array;
  readonly arbiterSecret: Uint8Array;
  readonly kyc: CompactKycWitnessValue;
}

interface CompactCircuitCallResult {
  readonly result: Uint8Array;
  readonly context: {
    readonly callContext: {
      readonly currentQueryContext: {
        readonly state: unknown;
      };
    };
  };
}

interface CompactImpureCircuits {
  commitDealTerms(
    context: unknown,
    dealId: Uint8Array,
    termsDigest: Uint8Array,
    buyerCommit: Uint8Array,
    sellerCommit: Uint8Array,
    arbiterCommit: Uint8Array,
  ): Promise<CompactCircuitCallResult>;
  proveCompliance(
    context: unknown,
    dealId: Uint8Array,
    roleBit: bigint,
    issuerRoot: Uint8Array,
  ): Promise<CompactCircuitCallResult>;
  commitDelivery(
    context: unknown,
    dealId: Uint8Array,
    milestoneIdx: bigint,
    artifactDigest: Uint8Array,
  ): Promise<CompactCircuitCallResult>;
  submitDisputeEvidence(
    context: unknown,
    dealId: Uint8Array,
    ciphertextHash: Uint8Array,
  ): Promise<CompactCircuitCallResult>;
  commitVerdict(
    context: unknown,
    dealId: Uint8Array,
    buyerBps: bigint,
    sellerBps: bigint,
    rulingDigest: Uint8Array,
  ): Promise<CompactCircuitCallResult>;
}

interface CompactContractInstance {
  readonly impureCircuits: CompactImpureCircuits;
  initialState(context: unknown): Promise<{ readonly currentContractState: unknown }>;
}

interface CompactRuntimeApi {
  createConstructorContext(privateState: CompactPrivateState, address: string): unknown;
  createCircuitContext(params: {
    readonly circuitId: string;
    readonly contractAddress: string;
    readonly coinPublicKeyOrZswapState: string;
    readonly contractState: unknown;
    readonly privateState: CompactPrivateState;
  }): unknown;
}

interface RawCompactContractModule {
  readonly Contract?: new (witnesses: Record<string, unknown>) => CompactContractInstance;
  readonly ledger?: unknown;
  readonly circuitSignatures?: Record<string, unknown>;
}

interface CompactRuntimeSession {
  readonly runtime: CompactRuntimeApi;
  readonly contract: CompactContractInstance;
  contractState: unknown;
}

function defaultCompactPrivateState(): CompactPrivateState {
  const zero = new Uint8Array(32);
  return {
    termsSecret: zero,
    evidenceSecret: zero,
    arbiterSecret: zero,
    kyc: {
      subjectSecret: zero,
      isActive: false,
      isSanctioned: false,
      jurisdictionCode: 0n,
      leafSalt: zero,
      merkleSiblings: [zero, zero, zero, zero],
      merklePathBits: [false, false, false, false],
    },
  };
}

function createCompactWitnesses(): Record<string, unknown> {
  return {
    localTermsSecret: ({ privateState }: { privateState: CompactPrivateState }) => [
      privateState,
      privateState.termsSecret,
    ],
    localKycCredential: ({ privateState }: { privateState: CompactPrivateState }) => [
      privateState,
      privateState.kyc,
    ],
    localEvidenceSecret: ({ privateState }: { privateState: CompactPrivateState }) => [
      privateState,
      privateState.evidenceSecret,
    ],
    localArbiterSecret: ({ privateState }: { privateState: CompactPrivateState }) => [
      privateState,
      privateState.arbiterSecret,
    ],
  };
}

/**
 * Browser-safe dynamic loader for the compiled `contracts/escrow_privacy.compact` output.
 * Degrades cleanly (returns `{ loaded: false }`) in browser bundles without compact-runtime WASM.
 */
export async function loadCompiledCompactArtifact(
  moduleUrl?: string,
): Promise<CompiledCompactContractArtifact> {
  const targetUrl =
    moduleUrl ?? new URL("../build/escrow_privacy/contract/index.js", import.meta.url).href;

  try {
    const mod = (await import(/* @vite-ignore */ targetUrl)) as RawCompactContractModule;
    const exportedCircuits =
      mod.circuitSignatures && typeof mod.circuitSignatures === "object"
        ? Object.keys(mod.circuitSignatures)
        : [];
    const hasContractClass = typeof mod.Contract === "function";
    const hasLedgerAccessor = typeof mod.ledger === "function";

    return {
      loaded: hasContractClass && hasLedgerAccessor && exportedCircuits.length > 0,
      moduleUrl: targetUrl,
      exportedCircuits,
      hasContractClass,
      hasLedgerAccessor,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      loaded: false,
      moduleUrl: targetUrl,
      exportedCircuits: [],
      hasContractClass: false,
      hasLedgerAccessor: false,
      error: reason,
    };
  }
}

function validateAttestorKeyPairs(attestors: readonly AttestorKeyPair[]): AttestorKeyPair[] {
  const seenIndices = new Set<number>();
  const seenPublicKeys = new Set<string>();
  const normalized: AttestorKeyPair[] = [];

  for (const entry of attestors) {
    if (!Number.isInteger(entry.pkIndex) || entry.pkIndex < 0) {
      throw new MidnightPrivacyError(
        "INVALID_LENGTH",
        `Attestor pkIndex must be a non-negative integer, got ${entry.pkIndex}`,
      );
    }
    const publicKeyHex = normalizeHex32(entry.publicKeyHex, `attestor[${entry.pkIndex}].publicKeyHex`);
    const privateKeyHex = normalizeHex32(
      entry.privateKeyHex,
      `attestor[${entry.pkIndex}].privateKeyHex`,
    );
    if (seenIndices.has(entry.pkIndex)) {
      throw new MidnightPrivacyError(
        "DUPLICATE_ATTESTOR",
        `Duplicate attestor pkIndex ${entry.pkIndex}`,
      );
    }
    if (seenPublicKeys.has(publicKeyHex)) {
      throw new MidnightPrivacyError(
        "DUPLICATE_ATTESTOR",
        `Duplicate attestor publicKeyHex at pkIndex ${entry.pkIndex}`,
      );
    }
    seenIndices.add(entry.pkIndex);
    seenPublicKeys.add(publicKeyHex);
    normalized.push({ pkIndex: entry.pkIndex, publicKeyHex, privateKeyHex });
  }

  return normalized;
}

function parseNonZeroCommitmentHex(hex: string, label: string): string {
  const normalized = normalizeHex32(hex, label);
  if (normalized === ZERO_HEX_32) {
    throw new MidnightPrivacyError(
      "INVALID_PARTY_COMMITMENT",
      `${label} must be a non-zero 32-byte party commitment`,
    );
  }
  return normalized;
}

export interface CommitDealTermsParams {
  readonly dealId: string;
  readonly terms: PrivateDealTerms;
  readonly viewingKeys: readonly PartyViewingKey[];
  readonly buyerCommitHex: string;
  readonly sellerCommitHex: string;
  readonly arbiterCommitHex: string;
  readonly termsSaltHex?: string;
  readonly termsSecretHex?: string;
  readonly createdAtIso?: string;
}

export interface CommitDealTermsResult {
  readonly dealId: string;
  readonly termsDigestHex: string;
  readonly termsCommitmentHex: string;
  readonly partyCommitments: DealPartyCommitments;
  readonly bundle: SelectiveDisclosureBundle;
  readonly publicObserverView: PublicObserverView;
  readonly mode: MidnightMode;
  readonly proofStatus: MidnightProofStatus;
  readonly diagnostic?: string;
}

export interface ProveComplianceParams {
  readonly dealId: string;
  readonly role: ComplianceRole;
  readonly issuerRootHex: string;
  readonly credential: KycCredential;
  /** Optional explicit 32-byte terms hash; defaults to ledger `dealTerms[dealId]`. */
  readonly termsHashHex?: string;
}

export interface ProveComplianceResult {
  readonly dealId: string;
  readonly role: ComplianceRole;
  readonly complianceNullifierHex: string;
  readonly complianceMask: ComplianceBitmask;
  readonly attestation: MidnightAttestation;
}

export interface CommitDeliveryParams {
  readonly dealId: string;
  readonly milestoneIdx: number;
  readonly artifactDigestHex: string;
  /** Seller 32-byte secret whose `computePartyCommitment` matches committed `sellerCommitHex`. */
  readonly sellerSecretHex?: string;
  /** Alias for `sellerSecretHex` matching the Compact witness name `localEvidenceSecret`. */
  readonly evidenceSecretHex?: string;
  /** Optional explicit 32-byte terms hash; defaults to ledger `dealTerms[dealId]`. */
  readonly termsHashHex?: string;
}

export interface CommitDeliveryResult {
  readonly dealId: string;
  readonly milestoneIdx: number;
  readonly deliveryCommitmentHex: string;
  readonly attestation: MidnightAttestation;
}

export interface SubmitDisputeEvidenceParams {
  readonly dealId: string;
  readonly evidence: DisputeEvidencePayload;
  readonly viewingKeys: readonly PartyViewingKey[];
  /** Buyer or seller 32-byte secret authenticated against committed `dealParties`. */
  readonly partySecretHex?: string;
  /** Alias for `partySecretHex` matching the Compact witness name `localEvidenceSecret`. */
  readonly evidenceSecretHex?: string;
  readonly createdAtIso?: string;
}

export interface SubmitDisputeEvidenceResult {
  readonly dealId: string;
  readonly evidenceRootHex: string;
  readonly ciphertextHashHex: string;
  readonly envelope: DisputeEvidenceEnvelope;
  readonly mode: MidnightMode;
  readonly proofStatus: MidnightProofStatus;
  readonly diagnostic?: string;
}

export interface CommitVerdictParams {
  readonly dealId: string;
  readonly buyerBps: number;
  readonly sellerBps: number;
  readonly ruling: VerdictRuling;
  /** Arbiter 32-byte secret whose `computePartyCommitment` matches committed `arbiterCommitHex`. */
  readonly arbiterSecretHex: string;
  readonly verdictHashHex?: string;
  /** Optional explicit 32-byte terms hash; defaults to ledger `dealTerms[dealId]`. */
  readonly termsHashHex?: string;
}

export interface CommitVerdictResult {
  readonly dealId: string;
  readonly buyerBps: number;
  readonly sellerBps: number;
  readonly verdictHashHex: string;
  /** Canonical Cardano `midnight_gate.ak` verdict commitment (`payload_hash` for action 3). */
  readonly verdictCommitmentHex: string;
  /** Midnight ledger commitment stored in `disputeVerdicts[dealId]`. */
  readonly midnightVerdictCommitmentHex: string;
  readonly attestation: MidnightAttestation;
}

interface ProofServerHealthProbe {
  readonly healthy: boolean;
  readonly endpoint?: "/health" | "/version";
  readonly statusText: string;
}

interface ExecutionProofResolution {
  readonly proofStatus: MidnightProofStatus;
  readonly diagnostic?: string;
}

export class MidnightPrivacyEngine {
  readonly mode: MidnightMode;
  readonly networkId: CardanoNetworkId;
  readonly threshold: number;
  readonly preprodConfig: MidnightPreprodConfig;

  private readonly attestors: readonly AttestorKeyPair[];
  private readonly allowFallbackToLocalSim: boolean;
  private readonly executeCompiledContract: boolean;
  private readonly compiledContractUrl?: string;
  private readonly probeTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private cachedCompactArtifact?: CompiledCompactContractArtifact;
  private compactSessionPromise?: Promise<CompactRuntimeSession | null>;
  private compactLoadError?: string;

  // Public Midnight ledger maps mirroring `contracts/escrow_privacy.compact`.
  private readonly dealTerms = new Map<string, string>();
  private readonly dealParties = new Map<string, DealPartyCommitments>();
  private readonly kycNullifiers = new Map<string, boolean>();
  private readonly dealCompliance = new Map<string, ComplianceBitmask>();
  private readonly deliveryCommitments = new Map<string, string>();
  private readonly evidenceRoots = new Map<string, string>();
  private readonly disputeVerdicts = new Map<string, string>();

  // Client-side encrypted selective disclosure bundles indexed by dealId.
  private readonly bundles = new Map<string, SelectiveDisclosureBundle>();

  constructor(options: MidnightEngineOptions = {}) {
    this.mode = options.mode ?? "local-sim";
    this.networkId = options.networkId ?? 0;

    const providedAttestors = options.attestorKeyPairs ?? options.attestors;
    if (providedAttestors !== undefined) {
      if (providedAttestors.length === 0) {
        throw new MidnightPrivacyError(
          "MISSING_ATTESTORS",
          "MidnightPrivacyEngine received an empty attestorKeyPairs list; provide at least one attestor keypair",
        );
      }
      this.attestors = validateAttestorKeyPairs(providedAttestors);
    } else if (options.allowDemoAttestors === true) {
      this.attestors = validateAttestorKeyPairs(deriveDeterministicAttestorKeyPairs(3));
    } else {
      throw new MidnightPrivacyError(
        "MISSING_ATTESTORS",
        "MidnightPrivacyEngine requires explicit `attestorKeyPairs` (or `allowDemoAttestors: true` for local devnet/demo only)",
      );
    }

    this.threshold = options.threshold ?? Math.min(2, this.attestors.length);
    if (!Number.isInteger(this.threshold) || this.threshold < 1 || this.threshold > this.attestors.length) {
      throw new MidnightPrivacyError(
        "INSUFFICIENT_ATTESTORS",
        `Threshold ${this.threshold} requires at least ${this.threshold} attestors, received ${this.attestors.length}`,
      );
    }

    this.preprodConfig = createMidnightPreprodConfig(options.preprodConfig);
    this.allowFallbackToLocalSim = options.allowFallbackToLocalSim ?? true;
    this.executeCompiledContract = options.executeCompiledContract ?? this.mode === "live";
    this.compiledContractUrl = options.compiledContractUrl;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 2_500;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  async loadCompactArtifact(forceReload = false): Promise<CompiledCompactContractArtifact> {
    if (!forceReload && this.cachedCompactArtifact) {
      return this.cachedCompactArtifact;
    }
    const artifact = await loadCompiledCompactArtifact(this.compiledContractUrl);
    this.cachedCompactArtifact = artifact;
    return artifact;
  }

  getAttestorPublicKeys(): string[] {
    return this.attestors.map((a) => a.publicKeyHex);
  }

  getPreprodConfig(): MidnightPreprodConfig {
    return this.preprodConfig;
  }

  getDealLedgerSnapshot(dealIdHex: string): DealLedgerSnapshot {
    const dealId = normalizeHex32(dealIdHex, "dealId");
    const complianceMask: ComplianceBitmask = this.dealCompliance.get(dealId) ?? 0;
    const parties = this.dealParties.get(dealId) ?? null;
    return {
      dealId,
      termsCommitmentHex: this.dealTerms.get(dealId) ?? null,
      partyCommitments: parties ? { ...parties } : null,
      complianceMask,
      buyerCompliant: (complianceMask & COMPLIANCE_ROLE_BITS.buyer) !== 0,
      sellerCompliant: (complianceMask & COMPLIANCE_ROLE_BITS.seller) !== 0,
      deliveryCommitmentHex: this.deliveryCommitments.get(dealId) ?? null,
      evidenceRootHex: this.evidenceRoots.get(dealId) ?? null,
      verdictCommitmentHex: this.disputeVerdicts.get(dealId) ?? null,
      recordedNullifierCount: this.kycNullifiers.size,
    };
  }

  hasNullifier(nullifierHex: string): boolean {
    const normalized = normalizeHex32(nullifierHex, "nullifierHex");
    return this.kycNullifiers.get(normalized) === true;
  }

  getPublicObserverView(bundleOrDealId: SelectiveDisclosureBundle | string): PublicObserverView {
    if (typeof bundleOrDealId === "string") {
      const dealId = normalizeHex32(bundleOrDealId, "dealId");
      const bundle = this.bundles.get(dealId);
      if (!bundle) {
        throw new MidnightPrivacyError(
          "DEAL_NOT_COMMITTED",
          `No selective disclosure bundle recorded locally for deal ${dealId}`,
        );
      }
      return createPublicObserverView(bundle, this.getDealLedgerSnapshot(dealId));
    }
    return createPublicObserverView(
      bundleOrDealId,
      this.getDealLedgerSnapshot(bundleOrDealId.dealId),
    );
  }

  async checkLiveConnectivity(): Promise<MidnightLiveDiagnostics> {
    const proofProbe = await this.probeProofServer();
    const blockfrostConfigured = Boolean(this.preprodConfig.blockfrostProjectId);

    const [indexerProbe, artifact] = await Promise.all([
      blockfrostConfigured
        ? this.probeUrlStrict200(this.preprodConfig.indexerHttpUrl)
        : Promise.resolve({
            ok: false,
            statusText: "No Blockfrost Midnight project_id configured",
          }),
      this.loadCompactArtifact(),
    ]);

    return {
      mode: this.mode,
      proofServerUrl: this.preprodConfig.proofServerUrl,
      proofServerReachable: proofProbe.healthy,
      proofServerStatusText: proofProbe.healthy
        ? `Healthy (${proofProbe.statusText})`
        : `Unavailable (${proofProbe.statusText}). Start with 'just -f midnight/Justfile proof-server'`,
      indexerHttpUrl: this.preprodConfig.indexerHttpUrl,
      blockfrostConfigured,
      indexerReachable: indexerProbe.ok,
      compactArtifactLoaded: artifact.loaded,
      compactArtifactCircuits: artifact.exportedCircuits,
      contractCircuits: [...ESCROW_PRIVACY_CIRCUITS],
      checkedAtIso: new Date().toISOString(),
    };
  }

  async commitDealTerms(params: CommitDealTermsParams): Promise<CommitDealTermsResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    if (this.dealTerms.has(dealId) || this.dealParties.has(dealId)) {
      throw new MidnightPrivacyError(
        "DEAL_ALREADY_COMMITTED",
        `Deal terms already committed on Midnight ledger for deal ${dealId}`,
      );
    }

    const buyerCommitHex = parseNonZeroCommitmentHex(params.buyerCommitHex, "buyerCommitHex");
    const sellerCommitHex = parseNonZeroCommitmentHex(params.sellerCommitHex, "sellerCommitHex");
    const arbiterCommitHex = parseNonZeroCommitmentHex(params.arbiterCommitHex, "arbiterCommitHex");
    const termsSecretHex = normalizeHex32(
      params.termsSecretHex ?? randomHex(32),
      "termsSecretHex",
    );

    const bundle = await createPrivateTermsBundle({
      terms: { ...params.terms, dealId },
      termsSaltHex: params.termsSaltHex,
      viewingKeys: params.viewingKeys,
      createdAtIso: params.createdAtIso,
    });

    const expectedCommitmentHex = computeCompactDealTermsCommitment(
      dealId,
      bundle.termsHashHex,
      termsSecretHex,
    );

    const privateState: CompactPrivateState = {
      ...defaultCompactPrivateState(),
      termsSecret: parseFixedHex(termsSecretHex, 32, "termsSecretHex"),
    };

    const execution = await this.executeCircuit("commitDealTerms", expectedCommitmentHex, async (session) => {
      const ctx = session.runtime.createCircuitContext({
        circuitId: "commitDealTerms",
        contractAddress: DUMMY_CONTRACT_ADDRESS,
        coinPublicKeyOrZswapState: DUMMY_CONTRACT_ADDRESS,
        contractState: session.contractState,
        privateState,
      });
      return session.contract.impureCircuits.commitDealTerms(
        ctx,
        parseFixedHex(dealId, 32, "dealId"),
        parseFixedHex(bundle.termsHashHex, 32, "termsDigest"),
        parseFixedHex(buyerCommitHex, 32, "buyerCommitHex"),
        parseFixedHex(sellerCommitHex, 32, "sellerCommitHex"),
        parseFixedHex(arbiterCommitHex, 32, "arbiterCommitHex"),
      );
    });

    const partyCommitments: DealPartyCommitments = {
      buyerCommitHex,
      sellerCommitHex,
      arbiterCommitHex,
    };

    this.dealTerms.set(dealId, execution.resultHex);
    this.dealParties.set(dealId, partyCommitments);
    this.bundles.set(dealId, bundle);

    const publicObserverView = createPublicObserverView(
      bundle,
      this.getDealLedgerSnapshot(dealId),
    );

    return {
      dealId,
      termsDigestHex: bundle.termsHashHex,
      termsCommitmentHex: execution.resultHex,
      partyCommitments,
      bundle,
      publicObserverView,
      mode: this.mode,
      proofStatus: execution.proof.proofStatus,
      ...(execution.proof.diagnostic ? { diagnostic: execution.proof.diagnostic } : {}),
    };
  }

  async proveCompliance(params: ProveComplianceParams): Promise<ProveComplianceResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    const committedTerms = this.dealTerms.get(dealId);
    const parties = this.dealParties.get(dealId);
    if (!committedTerms || !parties) {
      throw new MidnightPrivacyError(
        "DEAL_NOT_COMMITTED",
        `Deal terms and party commitments must be committed before proving compliance for deal ${dealId}`,
      );
    }

    if (params.role !== "buyer" && params.role !== "seller") {
      throw new MidnightPrivacyError(
        "INVALID_ROLE",
        `Compliance role must be 'buyer' or 'seller', got '${String(params.role)}'`,
      );
    }

    const roleBit = COMPLIANCE_ROLE_BITS[params.role];
    const currentMask: ComplianceBitmask = this.dealCompliance.get(dealId) ?? 0;
    if ((currentMask & roleBit) !== 0) {
      throw new MidnightPrivacyError(
        "ROLE_ALREADY_COMPLIANT",
        `Compliance already proved for role '${params.role}' on deal ${dealId}`,
      );
    }

    const expectedIssuerRoot = normalizeHex32(params.issuerRootHex, "issuerRootHex");
    const subjectSecretHex = normalizeHex32(
      params.credential.subjectSecretHex,
      "credential.subjectSecretHex",
    );
    const leafSaltHex = normalizeHex32(params.credential.leafSaltHex, "credential.leafSaltHex");

    const expectedPartyCommit =
      params.role === "buyer" ? parties.buyerCommitHex : parties.sellerCommitHex;
    if (computePartyCommitment(subjectSecretHex) !== expectedPartyCommit) {
      throw new MidnightPrivacyError(
        "UNAUTHORIZED_PARTY",
        `KYC credential subject does not match committed ${params.role} party for deal ${dealId}`,
      );
    }

    if (!params.credential.isActive) {
      throw new MidnightPrivacyError("KYC_INACTIVE", "KYC credential is inactive or expired");
    }
    if (params.credential.isSanctioned) {
      throw new MidnightPrivacyError("KYC_SANCTIONED", "Subject is on sanctions list");
    }
    if (
      !Number.isInteger(params.credential.jurisdictionCode) ||
      params.credential.jurisdictionCode < 1 ||
      params.credential.jurisdictionCode > 0xffff
    ) {
      throw new MidnightPrivacyError(
        "KYC_INVALID_JURISDICTION",
        `Invalid ISO-3166 numeric jurisdiction code: ${params.credential.jurisdictionCode}`,
      );
    }

    const computedRoot = computeKycMerkleRootFromProof(
      {
        subjectSecretHex,
        isActive: params.credential.isActive,
        isSanctioned: params.credential.isSanctioned,
        jurisdictionCode: params.credential.jurisdictionCode,
        leafSaltHex,
      },
      params.credential.merkleSiblingsHex,
      params.credential.merklePathBits,
    );
    if (computedRoot !== expectedIssuerRoot) {
      throw new MidnightPrivacyError(
        "KYC_MERKLE_PROOF_INVALID",
        "KYC credential Merkle inclusion proof does not match issuerRoot",
      );
    }

    const expectedNullifierHex = computeCompactComplianceNullifier(
      dealId,
      params.role,
      subjectSecretHex,
    );
    if (this.kycNullifiers.has(expectedNullifierHex)) {
      throw new MidnightPrivacyError(
        "NULLIFIER_REUSED",
        `Compliance nullifier already used for deal ${dealId} (${params.role})`,
      );
    }

    const termsHashHex = params.termsHashHex
      ? normalizeHex32(params.termsHashHex, "termsHashHex")
      : committedTerms;

    const privateState: CompactPrivateState = {
      ...defaultCompactPrivateState(),
      kyc: {
        subjectSecret: parseFixedHex(subjectSecretHex, 32, "credential.subjectSecretHex"),
        isActive: params.credential.isActive,
        isSanctioned: params.credential.isSanctioned,
        jurisdictionCode: BigInt(params.credential.jurisdictionCode),
        leafSalt: parseFixedHex(leafSaltHex, 32, "credential.leafSaltHex"),
        merkleSiblings: params.credential.merkleSiblingsHex.map((s, idx) =>
          parseFixedHex(s, 32, `credential.merkleSiblingsHex[${idx}]`),
        ),
        merklePathBits: [...params.credential.merklePathBits],
      },
    };

    const execution = await this.executeCircuit("proveCompliance", expectedNullifierHex, async (session) => {
      const ctx = session.runtime.createCircuitContext({
        circuitId: "proveCompliance",
        contractAddress: DUMMY_CONTRACT_ADDRESS,
        coinPublicKeyOrZswapState: DUMMY_CONTRACT_ADDRESS,
        contractState: session.contractState,
        privateState,
      });
      return session.contract.impureCircuits.proveCompliance(
        ctx,
        parseFixedHex(dealId, 32, "dealId"),
        BigInt(roleBit),
        parseFixedHex(expectedIssuerRoot, 32, "issuerRootHex"),
      );
    });

    this.kycNullifiers.set(execution.resultHex, true);
    const nextMask = (currentMask | roleBit) as ComplianceBitmask;
    this.dealCompliance.set(dealId, nextMask);

    const attestation = this.issueAttestation({
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
      termsHash: termsHashHex,
      payloadHash: execution.resultHex,
      midnightCommitmentHex: execution.resultHex,
      circuitName: "proveCompliance",
      proof: execution.proof,
    });

    return {
      dealId,
      role: params.role,
      complianceNullifierHex: execution.resultHex,
      complianceMask: nextMask,
      attestation,
    };
  }

  async commitDelivery(params: CommitDeliveryParams): Promise<CommitDeliveryResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    const committedTerms = this.dealTerms.get(dealId);
    const parties = this.dealParties.get(dealId);
    if (!committedTerms || !parties) {
      throw new MidnightPrivacyError(
        "DEAL_NOT_COMMITTED",
        `Deal terms must be committed before recording delivery for deal ${dealId}`,
      );
    }
    if (this.disputeVerdicts.has(dealId)) {
      throw new MidnightPrivacyError(
        "VERDICT_ALREADY_COMMITTED",
        `Cannot record delivery after dispute verdict is committed for deal ${dealId}`,
      );
    }
    if (
      !Number.isInteger(params.milestoneIdx) ||
      params.milestoneIdx < 0 ||
      params.milestoneIdx > 0xffff
    ) {
      throw new MidnightPrivacyError(
        "INVALID_LENGTH",
        `milestoneIdx must be an integer in 0..65535, got ${params.milestoneIdx}`,
      );
    }

    const rawSecret = params.sellerSecretHex ?? params.evidenceSecretHex;
    if (!rawSecret) {
      throw new MidnightPrivacyError(
        "UNAUTHORIZED_PARTY",
        "sellerSecretHex is required to authenticate delivery commitment",
      );
    }
    const sellerSecretHex = normalizeHex32(rawSecret, "sellerSecretHex");
    if (computePartyCommitment(sellerSecretHex) !== parties.sellerCommitHex) {
      throw new MidnightPrivacyError(
        "UNAUTHORIZED_PARTY",
        `Caller secret does not match committed seller for deal ${dealId}`,
      );
    }

    const artifactDigestHex = normalizeHex32(params.artifactDigestHex, "artifactDigestHex");
    const expectedCommitmentHex = computeCompactDeliveryCommitment(
      dealId,
      params.milestoneIdx,
      artifactDigestHex,
      sellerSecretHex,
    );

    const privateState: CompactPrivateState = {
      ...defaultCompactPrivateState(),
      evidenceSecret: parseFixedHex(sellerSecretHex, 32, "sellerSecretHex"),
    };

    const execution = await this.executeCircuit("commitDelivery", expectedCommitmentHex, async (session) => {
      const ctx = session.runtime.createCircuitContext({
        circuitId: "commitDelivery",
        contractAddress: DUMMY_CONTRACT_ADDRESS,
        coinPublicKeyOrZswapState: DUMMY_CONTRACT_ADDRESS,
        contractState: session.contractState,
        privateState,
      });
      return session.contract.impureCircuits.commitDelivery(
        ctx,
        parseFixedHex(dealId, 32, "dealId"),
        BigInt(params.milestoneIdx),
        parseFixedHex(artifactDigestHex, 32, "artifactDigestHex"),
      );
    });

    this.deliveryCommitments.set(dealId, execution.resultHex);

    const termsHashHex = params.termsHashHex
      ? normalizeHex32(params.termsHashHex, "termsHashHex")
      : committedTerms;

    const attestation = this.issueAttestation({
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.DELIVERY_PROOF,
      termsHash: termsHashHex,
      payloadHash: execution.resultHex,
      midnightCommitmentHex: execution.resultHex,
      circuitName: "commitDelivery",
      proof: execution.proof,
    });

    return {
      dealId,
      milestoneIdx: params.milestoneIdx,
      deliveryCommitmentHex: execution.resultHex,
      attestation,
    };
  }

  async submitDisputeEvidence(
    params: SubmitDisputeEvidenceParams,
  ): Promise<SubmitDisputeEvidenceResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    const parties = this.dealParties.get(dealId);
    if (!this.dealTerms.has(dealId) || !parties) {
      throw new MidnightPrivacyError(
        "DEAL_NOT_COMMITTED",
        `Deal terms must be committed before submitting dispute evidence for deal ${dealId}`,
      );
    }
    if (this.disputeVerdicts.has(dealId)) {
      throw new MidnightPrivacyError(
        "VERDICT_ALREADY_COMMITTED",
        `Dispute evidence is locked after verdict commitment for deal ${dealId}`,
      );
    }

    const rawSecret = params.partySecretHex ?? params.evidenceSecretHex;
    if (!rawSecret) {
      throw new MidnightPrivacyError(
        "UNAUTHORIZED_PARTY",
        "partySecretHex is required to authenticate dispute evidence submission",
      );
    }
    const partySecretHex = normalizeHex32(rawSecret, "partySecretHex");
    const callerCommit = computePartyCommitment(partySecretHex);
    if (callerCommit !== parties.buyerCommitHex && callerCommit !== parties.sellerCommitHex) {
      throw new MidnightPrivacyError(
        "UNAUTHORIZED_PARTY",
        `Caller secret does not match committed buyer or seller for deal ${dealId}`,
      );
    }

    const envelope = await createDisputeEvidenceEnvelope({
      evidence: { ...params.evidence, dealId },
      viewingKeys: params.viewingKeys,
      createdAtIso: params.createdAtIso,
    });

    const prevRootHex = this.evidenceRoots.get(dealId) ?? ZERO_HEX_32;
    const expectedRootHex = computeCompactEvidenceRoot(
      dealId,
      prevRootHex,
      envelope.envelope.ciphertextHashHex,
      partySecretHex,
    );

    const privateState: CompactPrivateState = {
      ...defaultCompactPrivateState(),
      evidenceSecret: parseFixedHex(partySecretHex, 32, "partySecretHex"),
    };

    const execution = await this.executeCircuit("submitDisputeEvidence", expectedRootHex, async (session) => {
      const ctx = session.runtime.createCircuitContext({
        circuitId: "submitDisputeEvidence",
        contractAddress: DUMMY_CONTRACT_ADDRESS,
        coinPublicKeyOrZswapState: DUMMY_CONTRACT_ADDRESS,
        contractState: session.contractState,
        privateState,
      });
      return session.contract.impureCircuits.submitDisputeEvidence(
        ctx,
        parseFixedHex(dealId, 32, "dealId"),
        parseFixedHex(envelope.envelope.ciphertextHashHex, 32, "ciphertextHashHex"),
      );
    });

    this.evidenceRoots.set(dealId, execution.resultHex);

    return {
      dealId,
      evidenceRootHex: execution.resultHex,
      ciphertextHashHex: envelope.envelope.ciphertextHashHex,
      envelope,
      mode: this.mode,
      proofStatus: execution.proof.proofStatus,
      ...(execution.proof.diagnostic ? { diagnostic: execution.proof.diagnostic } : {}),
    };
  }

  async commitVerdict(params: CommitVerdictParams): Promise<CommitVerdictResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    const committedTerms = this.dealTerms.get(dealId);
    const parties = this.dealParties.get(dealId);
    if (!committedTerms || !parties) {
      throw new MidnightPrivacyError(
        "DEAL_NOT_COMMITTED",
        `Deal terms must be committed before committing a verdict for deal ${dealId}`,
      );
    }
    if (this.disputeVerdicts.has(dealId)) {
      throw new MidnightPrivacyError(
        "VERDICT_ALREADY_COMMITTED",
        `Dispute verdict already committed for deal ${dealId}`,
      );
    }

    assertValidBpsSplit(params.buyerBps, params.sellerBps);
    if (params.ruling.buyerBps !== params.buyerBps || params.ruling.sellerBps !== params.sellerBps) {
      throw new MidnightPrivacyError(
        "INVALID_BPS",
        "Verdict ruling BPS split does not match buyerBps/sellerBps arguments",
      );
    }

    const arbiterSecretHex = normalizeHex32(params.arbiterSecretHex, "arbiterSecretHex");
    if (computePartyCommitment(arbiterSecretHex) !== parties.arbiterCommitHex) {
      throw new MidnightPrivacyError(
        "UNAUTHORIZED_PARTY",
        `Caller secret does not match committed arbiter for deal ${dealId}`,
      );
    }

    const normalizedRuling: VerdictRuling = {
      ...params.ruling,
      dealId,
    };
    const verdictHashHex = params.verdictHashHex
      ? normalizeHex32(params.verdictHashHex, "verdictHashHex")
      : blake2b256Hex(canonicalJsonBytes(normalizedRuling));

    // Canonical Cardano `midnight_gate.ak` verdict commitment (`payload_hash` for action_code == 3).
    const verdictCommitmentHex = computeVerdictCommitment(
      dealId,
      params.buyerBps,
      params.sellerBps,
      verdictHashHex,
    );

    const expectedMidnightVerdictHex = computeCompactVerdictCommitment(
      dealId,
      params.buyerBps,
      params.sellerBps,
      verdictHashHex,
      arbiterSecretHex,
    );

    const privateState: CompactPrivateState = {
      ...defaultCompactPrivateState(),
      arbiterSecret: parseFixedHex(arbiterSecretHex, 32, "arbiterSecretHex"),
    };

    const execution = await this.executeCircuit("commitVerdict", expectedMidnightVerdictHex, async (session) => {
      const ctx = session.runtime.createCircuitContext({
        circuitId: "commitVerdict",
        contractAddress: DUMMY_CONTRACT_ADDRESS,
        coinPublicKeyOrZswapState: DUMMY_CONTRACT_ADDRESS,
        contractState: session.contractState,
        privateState,
      });
      return session.contract.impureCircuits.commitVerdict(
        ctx,
        parseFixedHex(dealId, 32, "dealId"),
        BigInt(params.buyerBps),
        BigInt(params.sellerBps),
        parseFixedHex(verdictHashHex, 32, "verdictHashHex"),
      );
    });

    this.disputeVerdicts.set(dealId, execution.resultHex);

    const termsHashHex = params.termsHashHex
      ? normalizeHex32(params.termsHashHex, "termsHashHex")
      : committedTerms;

    const attestation = this.issueAttestation({
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT,
      termsHash: termsHashHex,
      payloadHash: verdictCommitmentHex,
      midnightCommitmentHex: execution.resultHex,
      circuitName: "commitVerdict",
      proof: execution.proof,
    });

    return {
      dealId,
      buyerBps: params.buyerBps,
      sellerBps: params.sellerBps,
      verdictHashHex,
      verdictCommitmentHex,
      midnightVerdictCommitmentHex: execution.resultHex,
      attestation,
    };
  }

  private async getCompactSession(): Promise<CompactRuntimeSession | null> {
    if (!this.compactSessionPromise) {
      this.compactSessionPromise = this.initCompactSession();
    }
    return this.compactSessionPromise;
  }

  private async initCompactSession(): Promise<CompactRuntimeSession | null> {
    const targetUrl =
      this.compiledContractUrl ??
      new URL("../build/escrow_privacy/contract/index.js", import.meta.url).href;
    try {
      const [runtimeMod, contractMod] = await Promise.all([
        import(/* @vite-ignore */ COMPACT_RUNTIME_SPECIFIER) as Promise<Partial<CompactRuntimeApi>>,
        import(/* @vite-ignore */ targetUrl) as Promise<RawCompactContractModule>,
      ]);
      if (
        typeof runtimeMod.createConstructorContext !== "function" ||
        typeof runtimeMod.createCircuitContext !== "function" ||
        typeof contractMod.Contract !== "function"
      ) {
        this.compactLoadError = "Compiled Compact contract or runtime exports are incomplete";
        return null;
      }
      const runtime: CompactRuntimeApi = {
        createConstructorContext: runtimeMod.createConstructorContext,
        createCircuitContext: runtimeMod.createCircuitContext,
      };
      const contract = new contractMod.Contract(createCompactWitnesses());
      const init = await contract.initialState(
        runtime.createConstructorContext(defaultCompactPrivateState(), DUMMY_CONTRACT_ADDRESS),
      );
      return {
        runtime,
        contract,
        contractState: init.currentContractState,
      };
    } catch (error) {
      this.compactLoadError = error instanceof Error ? error.message : String(error);
      return null;
    }
  }

  private async executeCircuit(
    circuitName: EscrowPrivacyCircuitName,
    expectedResultHex: string,
    invokeCompact: (session: CompactRuntimeSession) => Promise<CompactCircuitCallResult>,
  ): Promise<{ readonly resultHex: string; readonly proof: ExecutionProofResolution }> {
    const shouldRunCompact = this.mode === "live" || this.executeCompiledContract;

    if (this.mode === "local-sim" && !shouldRunCompact) {
      return {
        resultHex: expectedResultHex,
        proof: { proofStatus: "local-sim" },
      };
    }

    let proofServerProbe: ProofServerHealthProbe | null = null;
    if (this.mode === "live") {
      proofServerProbe = await this.probeProofServer();
      if (!proofServerProbe.healthy && !this.allowFallbackToLocalSim) {
        throw new MidnightPrivacyError(
          "PROOF_SERVER_OFFLINE",
          `Midnight proof server at ${this.preprodConfig.proofServerUrl} did not return HTTP 200 on /health or /version (${proofServerProbe.statusText}). ` +
            `Start it with 'just -f midnight/Justfile proof-server' (midnightntwrk/proof-server:9.0.2).`,
        );
      }
    }

    const session = await this.getCompactSession();
    if (!session) {
      const reason = this.compactLoadError ?? "Compiled Compact contract runtime unavailable";
      if (!this.allowFallbackToLocalSim) {
        throw new MidnightPrivacyError(
          "COMPACT_RUNTIME_UNAVAILABLE",
          `Cannot execute compiled Compact circuit '${circuitName}': ${reason}`,
        );
      }
      const diagnostic =
        proofServerProbe && proofServerProbe.healthy
          ? `Proof server returned ${proofServerProbe.statusText}, but compiled Compact runtime was unavailable (${reason}). Executed in local-sim.`
          : `Compiled Compact runtime unavailable (${reason}). Executed in local-sim.`;
      return {
        resultHex: expectedResultHex,
        proof: { proofStatus: "local-sim", diagnostic },
      };
    }

    const callResult = await invokeCompact(session);
    const compactResultHex = bytesToHex(callResult.result);
    if (compactResultHex !== expectedResultHex) {
      throw new MidnightPrivacyError(
        "COMPACT_RUNTIME_UNAVAILABLE",
        `Compact circuit '${circuitName}' output mismatch against deterministic commitment model`,
      );
    }
    session.contractState = callResult.context.callContext.currentQueryContext.state;

    if (this.mode === "live" && proofServerProbe?.healthy) {
      return {
        resultHex: compactResultHex,
        proof: {
          proofStatus: "live-proof-server",
          diagnostic: `Compiled circuit '${circuitName}' verified and proof server returned ${proofServerProbe.statusText}`,
        },
      };
    }

    if (this.mode === "live") {
      return {
        resultHex: compactResultHex,
        proof: {
          proofStatus: "compact-runtime-verified",
          diagnostic:
            `Proof server at ${this.preprodConfig.proofServerUrl} unavailable (${proofServerProbe?.statusText ?? "unknown"}). ` +
            `Start with 'just -f midnight/Justfile proof-server' (midnightntwrk/proof-server:9.0.2). Verified locally via compact-runtime.`,
        },
      };
    }

    return {
      resultHex: compactResultHex,
      proof: {
        proofStatus: "compact-runtime-verified",
        diagnostic: `Compiled circuit '${circuitName}' verified locally via compact-runtime`,
      },
    };
  }

  private issueAttestation(params: {
    readonly dealId: string;
    readonly actionCode: MidnightActionCode;
    readonly termsHash: string;
    readonly payloadHash: string;
    readonly midnightCommitmentHex: string;
    readonly circuitName: EscrowPrivacyCircuitName;
    readonly proof: ExecutionProofResolution;
  }): MidnightAttestation {
    const messageHashHex = buildMidnightGateMessageHex({
      networkId: this.networkId,
      dealId: params.dealId,
      actionCode: params.actionCode,
      termsHash: params.termsHash,
      payloadHash: params.payloadHash,
    });

    const signatures = createThresholdAttestationSignatures(
      messageHashHex,
      this.attestors,
      this.threshold,
    );

    return {
      networkId: this.networkId,
      dealId: params.dealId,
      actionCode: params.actionCode,
      termsHash: params.termsHash,
      payloadHash: params.payloadHash,
      signatures,
      messageHashHex,
      midnightCommitmentHex: params.midnightCommitmentHex,
      mode: this.mode,
      circuitName: params.circuitName,
      proofStatus: params.proof.proofStatus,
      issuedAtIso: new Date().toISOString(),
      ...(params.proof.diagnostic ? { diagnostic: params.proof.diagnostic } : {}),
    };
  }

  private async probeProofServer(): Promise<ProofServerHealthProbe> {
    const base = this.preprodConfig.proofServerUrl.replace(/\/$/, "");
    const health = await this.probeUrlStrict200(`${base}/health`);
    if (health.ok) {
      return {
        healthy: true,
        endpoint: "/health",
        statusText: `${health.statusText} (/health)`,
      };
    }
    const version = await this.probeUrlStrict200(`${base}/version`);
    if (version.ok) {
      return {
        healthy: true,
        endpoint: "/version",
        statusText: `${version.statusText} (/version)`,
      };
    }
    return {
      healthy: false,
      statusText: `/health: ${health.statusText}, /version: ${version.statusText}`,
    };
  }

  private async probeUrlStrict200(url: string): Promise<{ readonly ok: boolean; readonly statusText: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.probeTimeoutMs);
    try {
      const response = await this.fetchFn(url, {
        method: "GET",
        signal: controller.signal,
      });
      return {
        ok: response.status === 200,
        statusText: `HTTP ${response.status}`,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        statusText: reason,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
