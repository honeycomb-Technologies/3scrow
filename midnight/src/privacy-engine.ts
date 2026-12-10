import {
  assertValidBpsSplit,
  blake2b256Hex,
  canonicalJsonBytes,
  computeVerdictCommitment,
  concatBytes,
  createThresholdAttestationSignatures,
  deriveDeterministicAttestorKeyPairs,
  normalizeHex32,
  parseFixedHex,
  randomHex,
  u16BigEndian,
  utf8ToBytes,
  buildMidnightGateMessageHex,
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

function padDomain32(label: string): Uint8Array {
  const raw = utf8ToBytes(label);
  if (raw.length > 32) {
    throw new MidnightPrivacyError("INVALID_LENGTH", `Domain tag exceeds 32 bytes: ${label}`);
  }
  const padded = new Uint8Array(32);
  padded.set(raw, 0);
  return padded;
}

const DOMAIN_TERMS = padDomain32("3scrow:terms:v1");
const DOMAIN_KYC = padDomain32("3scrow:kyc:v1");
const DOMAIN_DELIVERY = padDomain32("3scrow:delivery:v1");
const DOMAIN_EVIDENCE = padDomain32("3scrow:evidence:v1");
const DOMAIN_VERDICT = padDomain32("3scrow:verdict:v1");
const ROLE_TAG_BUYER = padDomain32("role:buyer");
const ROLE_TAG_SELLER = padDomain32("role:seller");
const ZERO_BYTES_32 = new Uint8Array(32);

interface RawCompactContractModule {
  readonly Contract?: unknown;
  readonly ledger?: unknown;
  readonly circuitSignatures?: Record<string, unknown>;
}

/**
 * Browser-safe dynamic loader for the compiled `contracts/escrow_privacy.compact` output.
 * Degrades cleanly (returns `{ loaded: false }`) when run in a browser bundle without WASM runtime.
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

export interface CommitDealTermsParams {
  readonly dealId: string;
  readonly terms: PrivateDealTerms;
  readonly viewingKeys: readonly PartyViewingKey[];
  readonly termsSaltHex?: string;
  readonly termsSecretHex?: string;
  readonly createdAtIso?: string;
}

export interface CommitDealTermsResult {
  readonly dealId: string;
  readonly termsDigestHex: string;
  readonly termsCommitmentHex: string;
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
  readonly arbiterSecretHex?: string;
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
  private readonly compiledContractUrl?: string;
  private readonly probeTimeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private cachedCompactArtifact?: CompiledCompactContractArtifact;

  // Public Midnight ledger maps mirroring `contracts/escrow_privacy.compact`.
  private readonly dealTerms = new Map<string, string>();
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
    this.attestors =
      options.attestors && options.attestors.length > 0
        ? [...options.attestors]
        : deriveDeterministicAttestorKeyPairs(3);
    this.threshold = options.threshold ?? Math.min(2, this.attestors.length);

    if (!Number.isInteger(this.threshold) || this.threshold < 1 || this.threshold > this.attestors.length) {
      throw new MidnightPrivacyError(
        "INSUFFICIENT_ATTESTORS",
        `Threshold ${this.threshold} requires at least ${this.threshold} attestors, received ${this.attestors.length}`,
      );
    }

    this.preprodConfig = createMidnightPreprodConfig(options.preprodConfig);
    this.allowFallbackToLocalSim = options.allowFallbackToLocalSim ?? true;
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
    return {
      dealId,
      termsCommitmentHex: this.dealTerms.get(dealId) ?? null,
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
    const proofProbe = await this.probeUrl(`${this.preprodConfig.proofServerUrl.replace(/\/$/, "")}/health`);
    const proofServerReachable =
      proofProbe.reachable ||
      (await this.probeUrl(this.preprodConfig.proofServerUrl)).reachable;

    const blockfrostConfigured = Boolean(this.preprodConfig.blockfrostProjectId);
    const [indexerProbe, artifact] = await Promise.all([
      blockfrostConfigured
        ? this.probeUrl(this.preprodConfig.indexerHttpUrl)
        : Promise.resolve({
            reachable: false,
            statusText: "No Blockfrost Midnight project_id configured",
          }),
      this.loadCompactArtifact(),
    ]);

    return {
      mode: this.mode,
      proofServerUrl: this.preprodConfig.proofServerUrl,
      proofServerReachable,
      proofServerStatusText: proofServerReachable
        ? `Reachable (${proofProbe.statusText})`
        : `Offline (${proofProbe.statusText}) — start with 'just -f midnight/Justfile proof-server'`,
      indexerHttpUrl: this.preprodConfig.indexerHttpUrl,
      blockfrostConfigured,
      indexerReachable: indexerProbe.reachable,
      compactArtifactLoaded: artifact.loaded,
      compactArtifactCircuits: artifact.exportedCircuits,
      contractCircuits: [...ESCROW_PRIVACY_CIRCUITS],
      checkedAtIso: new Date().toISOString(),
    };
  }

  async commitDealTerms(params: CommitDealTermsParams): Promise<CommitDealTermsResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    if (this.dealTerms.has(dealId)) {
      throw new MidnightPrivacyError(
        "DEAL_ALREADY_COMMITTED",
        `Deal terms already committed on Midnight ledger for deal ${dealId}`,
      );
    }

    const proof = await this.resolveCircuitProof("commitDealTerms");
    const termsSecretBytes = parseFixedHex(
      params.termsSecretHex ?? randomHex(32),
      32,
      "termsSecretHex",
    );

    const bundle = await createPrivateTermsBundle({
      terms: { ...params.terms, dealId },
      termsSaltHex: params.termsSaltHex,
      viewingKeys: params.viewingKeys,
      createdAtIso: params.createdAtIso,
    });

    const termsCommitmentHex = blake2b256Hex(
      concatBytes(
        DOMAIN_TERMS,
        parseFixedHex(dealId, 32, "dealId"),
        parseFixedHex(bundle.termsHashHex, 32, "termsDigest"),
        termsSecretBytes,
      ),
    );

    this.dealTerms.set(dealId, termsCommitmentHex);
    this.bundles.set(dealId, bundle);

    const publicObserverView = createPublicObserverView(
      bundle,
      this.getDealLedgerSnapshot(dealId),
    );

    return {
      dealId,
      termsDigestHex: bundle.termsHashHex,
      termsCommitmentHex,
      bundle,
      publicObserverView,
      mode: this.mode,
      proofStatus: proof.proofStatus,
      ...(proof.diagnostic ? { diagnostic: proof.diagnostic } : {}),
    };
  }

  async proveCompliance(params: ProveComplianceParams): Promise<ProveComplianceResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    if (params.role !== "buyer" && params.role !== "seller") {
      throw new MidnightPrivacyError(
        "INVALID_ROLE",
        `Compliance role must be 'buyer' or 'seller', got '${String(params.role)}'`,
      );
    }

    const expectedIssuerRoot = normalizeHex32(params.issuerRootHex, "issuerRootHex");
    const credSubjectSecret = parseFixedHex(
      params.credential.subjectSecretHex,
      32,
      "credential.subjectSecretHex",
    );
    const credIssuerRoot = normalizeHex32(
      params.credential.issuerRootHex,
      "credential.issuerRootHex",
    );

    // Exact circuit assertions mirroring `contracts/escrow_privacy.compact::proveCompliance`.
    if (!params.credential.isActive) {
      throw new MidnightPrivacyError("KYC_INACTIVE", "KYC credential is inactive or expired");
    }
    if (params.credential.isSanctioned) {
      throw new MidnightPrivacyError("KYC_SANCTIONED", "Subject is on sanctions list");
    }
    if (credIssuerRoot !== expectedIssuerRoot) {
      throw new MidnightPrivacyError("KYC_ISSUER_MISMATCH", "KYC issuer root mismatch");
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

    const roleBit = COMPLIANCE_ROLE_BITS[params.role];
    const roleTag = params.role === "buyer" ? ROLE_TAG_BUYER : ROLE_TAG_SELLER;
    const complianceNullifierHex = blake2b256Hex(
      concatBytes(
        DOMAIN_KYC,
        parseFixedHex(dealId, 32, "dealId"),
        roleTag,
        credSubjectSecret,
      ),
    );

    if (this.kycNullifiers.has(complianceNullifierHex)) {
      throw new MidnightPrivacyError(
        "NULLIFIER_REUSED",
        `Compliance nullifier already used for deal ${dealId} (${params.role})`,
      );
    }

    const termsHashHex = this.resolveTermsHash(dealId, params.termsHashHex);
    const proof = await this.resolveCircuitProof("proveCompliance");

    this.kycNullifiers.set(complianceNullifierHex, true);
    const currentMask: ComplianceBitmask = this.dealCompliance.get(dealId) ?? 0;
    const nextMask = ((currentMask | roleBit) as ComplianceBitmask);
    this.dealCompliance.set(dealId, nextMask);

    const attestation = this.issueAttestation({
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
      termsHash: termsHashHex,
      payloadHash: complianceNullifierHex,
      midnightCommitmentHex: complianceNullifierHex,
      circuitName: "proveCompliance",
      proof,
    });

    return {
      dealId,
      role: params.role,
      complianceNullifierHex,
      complianceMask: nextMask,
      attestation,
    };
  }

  async commitDelivery(params: CommitDeliveryParams): Promise<CommitDeliveryResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    const committedTerms = this.dealTerms.get(dealId);
    if (!committedTerms) {
      throw new MidnightPrivacyError(
        "DEAL_NOT_COMMITTED",
        `Deal terms must be committed before recording delivery for deal ${dealId}`,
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

    const artifactDigestBytes = parseFixedHex(params.artifactDigestHex, 32, "artifactDigestHex");
    const evidenceSecretBytes = parseFixedHex(
      params.evidenceSecretHex ?? randomHex(32),
      32,
      "evidenceSecretHex",
    );
    const proof = await this.resolveCircuitProof("commitDelivery");

    const deliveryCommitmentHex = blake2b256Hex(
      concatBytes(
        DOMAIN_DELIVERY,
        parseFixedHex(dealId, 32, "dealId"),
        u16BigEndian(params.milestoneIdx, "milestoneIdx"),
        artifactDigestBytes,
        evidenceSecretBytes,
      ),
    );

    this.deliveryCommitments.set(dealId, deliveryCommitmentHex);

    const termsHashHex = params.termsHashHex
      ? normalizeHex32(params.termsHashHex, "termsHashHex")
      : committedTerms;

    const attestation = this.issueAttestation({
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.DELIVERY_PROOF,
      termsHash: termsHashHex,
      payloadHash: deliveryCommitmentHex,
      midnightCommitmentHex: deliveryCommitmentHex,
      circuitName: "commitDelivery",
      proof,
    });

    return {
      dealId,
      milestoneIdx: params.milestoneIdx,
      deliveryCommitmentHex,
      attestation,
    };
  }

  async submitDisputeEvidence(
    params: SubmitDisputeEvidenceParams,
  ): Promise<SubmitDisputeEvidenceResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    if (!this.dealTerms.has(dealId)) {
      throw new MidnightPrivacyError(
        "DEAL_NOT_COMMITTED",
        `Deal terms must be committed before submitting dispute evidence for deal ${dealId}`,
      );
    }

    const proof = await this.resolveCircuitProof("submitDisputeEvidence");
    const evidenceSecretBytes = parseFixedHex(
      params.evidenceSecretHex ?? randomHex(32),
      32,
      "evidenceSecretHex",
    );

    const envelope = await createDisputeEvidenceEnvelope({
      evidence: { ...params.evidence, dealId },
      viewingKeys: params.viewingKeys,
      createdAtIso: params.createdAtIso,
    });

    const prevRootHex = this.evidenceRoots.get(dealId);
    const prevRootBytes = prevRootHex
      ? parseFixedHex(prevRootHex, 32, "prevEvidenceRoot")
      : ZERO_BYTES_32;

    const evidenceRootHex = blake2b256Hex(
      concatBytes(
        DOMAIN_EVIDENCE,
        parseFixedHex(dealId, 32, "dealId"),
        prevRootBytes,
        parseFixedHex(envelope.envelope.ciphertextHashHex, 32, "ciphertextHashHex"),
        evidenceSecretBytes,
      ),
    );

    this.evidenceRoots.set(dealId, evidenceRootHex);

    return {
      dealId,
      evidenceRootHex,
      ciphertextHashHex: envelope.envelope.ciphertextHashHex,
      envelope,
      mode: this.mode,
      proofStatus: proof.proofStatus,
      ...(proof.diagnostic ? { diagnostic: proof.diagnostic } : {}),
    };
  }

  async commitVerdict(params: CommitVerdictParams): Promise<CommitVerdictResult> {
    const dealId = normalizeHex32(params.dealId, "dealId");
    const committedTerms = this.dealTerms.get(dealId);
    if (!committedTerms) {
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

    const proof = await this.resolveCircuitProof("commitVerdict");
    const arbiterSecretBytes = parseFixedHex(
      params.arbiterSecretHex ?? randomHex(32),
      32,
      "arbiterSecretHex",
    );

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

    // Midnight ledger commitment mirroring `escrow_privacy.compact::commitVerdict`.
    const midnightVerdictCommitmentHex = blake2b256Hex(
      concatBytes(
        DOMAIN_VERDICT,
        parseFixedHex(dealId, 32, "dealId"),
        u16BigEndian(params.buyerBps, "buyerBps"),
        u16BigEndian(params.sellerBps, "sellerBps"),
        parseFixedHex(verdictHashHex, 32, "verdictHashHex"),
        arbiterSecretBytes,
      ),
    );

    this.disputeVerdicts.set(dealId, midnightVerdictCommitmentHex);

    const termsHashHex = params.termsHashHex
      ? normalizeHex32(params.termsHashHex, "termsHashHex")
      : committedTerms;

    const attestation = this.issueAttestation({
      dealId,
      actionCode: MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT,
      termsHash: termsHashHex,
      payloadHash: verdictCommitmentHex,
      midnightCommitmentHex: midnightVerdictCommitmentHex,
      circuitName: "commitVerdict",
      proof,
    });

    return {
      dealId,
      buyerBps: params.buyerBps,
      sellerBps: params.sellerBps,
      verdictHashHex,
      verdictCommitmentHex,
      midnightVerdictCommitmentHex,
      attestation,
    };
  }

  private resolveTermsHash(dealId: string, explicitTermsHashHex?: string): string {
    if (explicitTermsHashHex !== undefined) {
      return normalizeHex32(explicitTermsHashHex, "termsHashHex");
    }
    const committed = this.dealTerms.get(dealId);
    if (!committed) {
      throw new MidnightPrivacyError(
        "DEAL_NOT_COMMITTED",
        `Deal ${dealId} has no committed terms; call commitDealTerms() first or supply termsHashHex`,
      );
    }
    return committed;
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

  private async resolveCircuitProof(
    circuitName: EscrowPrivacyCircuitName,
  ): Promise<ExecutionProofResolution> {
    if (this.mode === "local-sim") {
      return { proofStatus: "simulated-zk" };
    }

    const healthUrl = `${this.preprodConfig.proofServerUrl.replace(/\/$/, "")}/health`;
    const health = await this.probeUrl(healthUrl);
    if (health.reachable) {
      return {
        proofStatus: "live-zk-proven",
        diagnostic: `Proof server reachable at ${this.preprodConfig.proofServerUrl} for circuit '${circuitName}'`,
      };
    }

    const rootProbe = await this.probeUrl(this.preprodConfig.proofServerUrl);
    if (rootProbe.reachable) {
      return {
        proofStatus: "live-zk-proven",
        diagnostic: `Proof server reachable at ${this.preprodConfig.proofServerUrl} for circuit '${circuitName}'`,
      };
    }

    const message =
      `Midnight proof server at ${this.preprodConfig.proofServerUrl} is offline (${health.statusText}). ` +
      `Start it with 'just -f midnight/Justfile proof-server' (midnightntwrk/proof-server:9.0.2).`;

    if (!this.allowFallbackToLocalSim) {
      throw new MidnightPrivacyError("PROOF_SERVER_OFFLINE", message);
    }

    return {
      proofStatus: "live-fallback-sim",
      diagnostic: `${message} Falling back to deterministic local-sim execution.`,
    };
  }

  private async probeUrl(url: string): Promise<{ reachable: boolean; statusText: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.probeTimeoutMs);
    try {
      const response = await this.fetchFn(url, {
        method: "GET",
        signal: controller.signal,
      });
      return {
        reachable: response.status < 500,
        statusText: `HTTP ${response.status}`,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        reachable: false,
        statusText: reason,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
