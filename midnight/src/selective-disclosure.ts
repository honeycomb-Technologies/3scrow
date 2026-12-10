import {
  blake2b256Hex,
  bytesToHex,
  canonicalJsonBytes,
  computeDealTermsHash,
  concatBytes,
  hexToBytes,
  normalizeHex32,
  parseFixedHex,
  randomBytes,
  randomHex,
  utf8ToBytes,
} from "./crypto.js";
import {
  SelectiveDisclosureError,
  type ComplianceBitmask,
  type DealLedgerSnapshot,
  type DisputeEvidenceEnvelope,
  type DisputeEvidencePayload,
  type EncryptedEnvelope,
  type EnvelopeKind,
  type PartyRole,
  type PartyViewingKey,
  type PrivateDealTerms,
  type PublicObserverView,
  type SelectiveDisclosureBundle,
  type WrappedViewingKey,
} from "./types.js";

const TEXT_DECODER = new TextDecoder();
const VIEWING_KEY_DOMAIN = utf8ToBytes("3scrow-viewing-key-v1");
const VIEWING_KEY_ID_DOMAIN = utf8ToBytes("3scrow-vk-id-v1");
const SALT_FINGERPRINT_DOMAIN = utf8ToBytes("3scrow-salt-fp-v1");

const PUBLIC_REDACTED_FIELDS = [
  "title",
  "description",
  "ndaText",
  "governingLaw",
  "buyerLegalName",
  "sellerLegalName",
  "milestones",
  "customClauses",
  "disputeEvidenceNarrative",
  "kycSubjectIdentity",
] as const;

function toArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new SelectiveDisclosureError(
      "INVALID_ENVELOPE",
      "Web Crypto API (globalThis.crypto.subtle) is required for AES-256-GCM selective disclosure",
    );
  }
  return subtle;
}

async function importAesGcmKey(rawKeyBytes: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  return getSubtleCrypto().importKey(
    "raw",
    toArrayBufferBytes(rawKeyBytes),
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

async function aesGcmEncrypt(
  rawKeyBytes: Uint8Array,
  ivBytes: Uint8Array,
  plaintext: Uint8Array,
  additionalData: Uint8Array,
): Promise<Uint8Array> {
  const key = await importAesGcmKey(rawKeyBytes, ["encrypt"]);
  const ciphertext = await getSubtleCrypto().encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBufferBytes(ivBytes),
      additionalData: toArrayBufferBytes(additionalData),
      tagLength: 128,
    },
    key,
    toArrayBufferBytes(plaintext),
  );
  return new Uint8Array(ciphertext);
}

async function aesGcmDecrypt(
  rawKeyBytes: Uint8Array,
  ivBytes: Uint8Array,
  ciphertext: Uint8Array,
  additionalData: Uint8Array,
): Promise<Uint8Array> {
  const key = await importAesGcmKey(rawKeyBytes, ["decrypt"]);
  const plaintext = await getSubtleCrypto().decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBufferBytes(ivBytes),
      additionalData: toArrayBufferBytes(additionalData),
      tagLength: 128,
    },
    key,
    toArrayBufferBytes(ciphertext),
  );
  return new Uint8Array(plaintext);
}

function buildPayloadAad(kind: EnvelopeKind, dealIdHex: string): Uint8Array {
  return utf8ToBytes(`3scrow-envelope-v1:${kind}:${dealIdHex}`);
}

function buildKeyWrapAad(dealIdHex: string, role: PartyRole): Uint8Array {
  return utf8ToBytes(`3scrow-keywrap-v1:${dealIdHex}:${role}`);
}

export function generateViewingKey(): string {
  return randomHex(32);
}

export function deriveViewingKeyFromSecret(
  secret: string,
  role: PartyRole,
  dealIdHex: string,
): string {
  const dealIdBytes = parseFixedHex(dealIdHex, 32, "dealId");
  return blake2b256Hex(
    concatBytes(VIEWING_KEY_DOMAIN, dealIdBytes, utf8ToBytes(role), utf8ToBytes(secret)),
  );
}

export function computeViewingKeyId(viewingKeyHex: string): string {
  const keyBytes = parseFixedHex(viewingKeyHex, 32, "viewingKeyHex");
  return blake2b256Hex(concatBytes(VIEWING_KEY_ID_DOMAIN, keyBytes)).slice(0, 16);
}

async function sealEnvelope(params: {
  kind: EnvelopeKind;
  dealIdHex: string;
  payloadBytes: Uint8Array;
  viewingKeys: readonly PartyViewingKey[];
  createdAtIso: string;
}): Promise<EncryptedEnvelope> {
  const normalizedDealId = normalizeHex32(params.dealIdHex, "dealId");
  if (params.viewingKeys.length === 0) {
    throw new SelectiveDisclosureError(
      "INVALID_ENVELOPE",
      "At least one authorized PartyViewingKey is required",
    );
  }

  const seenRoles = new Set<PartyRole>();
  const cekBytes = randomBytes(32);
  const payloadIvBytes = randomBytes(12);
  const ciphertextBytes = await aesGcmEncrypt(
    cekBytes,
    payloadIvBytes,
    params.payloadBytes,
    buildPayloadAad(params.kind, normalizedDealId),
  );

  const wrappedKeys: WrappedViewingKey[] = [];
  for (const entry of params.viewingKeys) {
    if (seenRoles.has(entry.role)) {
      throw new SelectiveDisclosureError(
        "INVALID_ENVELOPE",
        `Duplicate viewing key role '${entry.role}' in selective disclosure envelope`,
      );
    }
    seenRoles.add(entry.role);

    const partyKekBytes = parseFixedHex(
      entry.viewingKeyHex,
      32,
      `viewingKeyHex(${entry.role})`,
    );
    const wrapIvBytes = randomBytes(12);
    const wrappedCekBytes = await aesGcmEncrypt(
      partyKekBytes,
      wrapIvBytes,
      cekBytes,
      buildKeyWrapAad(normalizedDealId, entry.role),
    );

    wrappedKeys.push({
      role: entry.role,
      keyIdHex: computeViewingKeyId(entry.viewingKeyHex),
      wrapIvHex: bytesToHex(wrapIvBytes),
      wrappedCekHex: bytesToHex(wrappedCekBytes),
    });
  }

  return {
    version: "3scrow-aes256gcm-v1",
    kind: params.kind,
    algorithm: "AES-256-GCM",
    dealId: normalizedDealId,
    ivHex: bytesToHex(payloadIvBytes),
    ciphertextHex: bytesToHex(ciphertextBytes),
    ciphertextHashHex: blake2b256Hex(ciphertextBytes),
    wrappedKeys,
    createdAtIso: params.createdAtIso,
  };
}

async function openEnvelope(
  envelope: EncryptedEnvelope,
  expectedKind: EnvelopeKind,
  viewingKeyHex: string,
  requiredRole?: PartyRole,
): Promise<{ plaintext: Uint8Array; role: PartyRole }> {
  if (envelope.version !== "3scrow-aes256gcm-v1" || envelope.algorithm !== "AES-256-GCM") {
    throw new SelectiveDisclosureError("INVALID_ENVELOPE", "Unsupported selective disclosure envelope version");
  }
  if (envelope.kind !== expectedKind) {
    throw new SelectiveDisclosureError(
      "INVALID_ENVELOPE",
      `Expected '${expectedKind}' envelope, received '${envelope.kind}'`,
    );
  }

  const normalizedDealId = normalizeHex32(envelope.dealId, "envelope.dealId");
  const ciphertextBytes = hexToBytes(envelope.ciphertextHex, "envelope.ciphertextHex");
  const actualCiphertextHash = blake2b256Hex(ciphertextBytes);
  if (actualCiphertextHash !== envelope.ciphertextHashHex.toLowerCase()) {
    throw new SelectiveDisclosureError(
      "ENVELOPE_TAMPERED",
      "Encrypted envelope ciphertext hash mismatch",
    );
  }

  const partyKekBytes = parseFixedHex(viewingKeyHex, 32, "viewingKeyHex");
  const callerKeyId = computeViewingKeyId(viewingKeyHex);

  const candidates = envelope.wrappedKeys.filter((entry) => {
    if (requiredRole !== undefined && entry.role !== requiredRole) {
      return false;
    }
    return entry.keyIdHex.toLowerCase() === callerKeyId;
  });

  if (candidates.length === 0) {
    throw new SelectiveDisclosureError(
      "UNAUTHORIZED_VIEWING_KEY",
      requiredRole
        ? `Viewing key is not authorized for role '${requiredRole}' on deal ${normalizedDealId}`
        : `Viewing key is not authorized to decrypt deal ${normalizedDealId}`,
    );
  }

  let cekBytes: Uint8Array | null = null;
  let matchedRole: PartyRole | null = null;

  for (const wrapped of candidates) {
    try {
      const wrapIvBytes = parseFixedHex(wrapped.wrapIvHex, 12, "wrappedKey.wrapIvHex");
      const wrappedCekBytes = hexToBytes(wrapped.wrappedCekHex, "wrappedKey.wrappedCekHex");
      cekBytes = await aesGcmDecrypt(
        partyKekBytes,
        wrapIvBytes,
        wrappedCekBytes,
        buildKeyWrapAad(normalizedDealId, wrapped.role),
      );
      matchedRole = wrapped.role;
      break;
    } catch {
      // Try remaining candidates if any; fall through to unauthorized/tampered error below.
    }
  }

  if (!cekBytes || !matchedRole || cekBytes.length !== 32) {
    throw new SelectiveDisclosureError(
      "UNAUTHORIZED_VIEWING_KEY",
      "Failed to unwrap content encryption key with provided viewing key",
    );
  }

  try {
    const payloadIvBytes = parseFixedHex(envelope.ivHex, 12, "envelope.ivHex");
    const plaintext = await aesGcmDecrypt(
      cekBytes,
      payloadIvBytes,
      ciphertextBytes,
      buildPayloadAad(expectedKind, normalizedDealId),
    );
    return { plaintext, role: matchedRole };
  } catch {
    throw new SelectiveDisclosureError(
      "ENVELOPE_TAMPERED",
      "AES-256-GCM authentication tag verification failed while decrypting envelope",
    );
  }
}

interface SealedTermsPayload {
  readonly terms: PrivateDealTerms;
  readonly termsSaltHex: string;
}

export async function createPrivateTermsBundle(params: {
  readonly terms: PrivateDealTerms;
  readonly termsSaltHex?: string;
  readonly viewingKeys: readonly PartyViewingKey[];
  readonly createdAtIso?: string;
}): Promise<SelectiveDisclosureBundle> {
  const normalizedDealId = normalizeHex32(params.terms.dealId, "terms.dealId");
  const termsSaltHex = params.termsSaltHex
    ? normalizeHex32(params.termsSaltHex, "termsSaltHex")
    : randomHex(32);

  const normalizedTerms: PrivateDealTerms = {
    ...params.terms,
    dealId: normalizedDealId,
  };
  const termsHashHex = computeDealTermsHash(normalizedTerms, termsSaltHex);
  const sealedPayload: SealedTermsPayload = {
    terms: normalizedTerms,
    termsSaltHex,
  };

  const envelope = await sealEnvelope({
    kind: "deal-terms",
    dealIdHex: normalizedDealId,
    payloadBytes: canonicalJsonBytes(sealedPayload),
    viewingKeys: params.viewingKeys,
    createdAtIso: params.createdAtIso ?? new Date().toISOString(),
  });

  const termsSaltFingerprintHex = blake2b256Hex(
    concatBytes(SALT_FINGERPRINT_DOMAIN, parseFixedHex(termsSaltHex, 32, "termsSaltHex")),
  ).slice(0, 16);

  return {
    dealId: normalizedDealId,
    termsHashHex,
    termsSaltFingerprintHex,
    envelope,
  };
}

export interface DecryptedTermsBundle {
  readonly terms: PrivateDealTerms;
  readonly termsSaltHex: string;
  readonly decryptedAsRole: PartyRole;
}

export async function decryptBundleWithViewingKey(
  bundle: SelectiveDisclosureBundle,
  viewingKeyHex: string,
  requiredRole?: PartyRole,
): Promise<DecryptedTermsBundle> {
  const { plaintext, role } = await openEnvelope(
    bundle.envelope,
    "deal-terms",
    viewingKeyHex,
    requiredRole,
  );

  let parsed: unknown;
  try {
    parsed = JSON.parse(TEXT_DECODER.decode(plaintext));
  } catch {
    throw new SelectiveDisclosureError("INVALID_ENVELOPE", "Decrypted deal terms payload is not valid JSON");
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("terms" in parsed) ||
    !("termsSaltHex" in parsed)
  ) {
    throw new SelectiveDisclosureError("INVALID_ENVELOPE", "Decrypted deal terms payload missing required fields");
  }

  const payload = parsed as SealedTermsPayload;
  const recomputedHash = computeDealTermsHash(payload.terms, payload.termsSaltHex);
  if (recomputedHash !== bundle.termsHashHex.toLowerCase()) {
    throw new SelectiveDisclosureError(
      "ENVELOPE_TAMPERED",
      "Decrypted deal terms do not match committed termsHashHex",
    );
  }

  return {
    terms: payload.terms,
    termsSaltHex: payload.termsSaltHex,
    decryptedAsRole: role,
  };
}

export async function createDisputeEvidenceEnvelope(params: {
  readonly evidence: DisputeEvidencePayload;
  readonly viewingKeys: readonly PartyViewingKey[];
  readonly createdAtIso?: string;
}): Promise<DisputeEvidenceEnvelope> {
  const normalizedDealId = normalizeHex32(params.evidence.dealId, "evidence.dealId");
  const normalizedEvidence: DisputeEvidencePayload = {
    ...params.evidence,
    dealId: normalizedDealId,
  };

  const envelope = await sealEnvelope({
    kind: "dispute-evidence",
    dealIdHex: normalizedDealId,
    payloadBytes: canonicalJsonBytes(normalizedEvidence),
    viewingKeys: params.viewingKeys,
    createdAtIso: params.createdAtIso ?? new Date().toISOString(),
  });

  return {
    dealId: normalizedDealId,
    submittedBy: normalizedEvidence.submittedBy,
    envelope,
  };
}

export async function decryptEvidenceWithViewingKey(
  evidenceEnvelope: DisputeEvidenceEnvelope,
  viewingKeyHex: string,
  requiredRole?: PartyRole,
): Promise<{ evidence: DisputeEvidencePayload; decryptedAsRole: PartyRole }> {
  const { plaintext, role } = await openEnvelope(
    evidenceEnvelope.envelope,
    "dispute-evidence",
    viewingKeyHex,
    requiredRole,
  );

  let parsed: unknown;
  try {
    parsed = JSON.parse(TEXT_DECODER.decode(plaintext));
  } catch {
    throw new SelectiveDisclosureError("INVALID_ENVELOPE", "Decrypted dispute evidence is not valid JSON");
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("dealId" in parsed) ||
    !("narrative" in parsed)
  ) {
    throw new SelectiveDisclosureError("INVALID_ENVELOPE", "Decrypted dispute evidence missing required fields");
  }

  return {
    evidence: parsed as DisputeEvidencePayload,
    decryptedAsRole: role,
  };
}

/**
 * Convenience helper strictly requiring the `"arbiter"` viewing key to open dispute evidence.
 */
export async function decryptEvidenceForArbiter(
  evidenceEnvelope: DisputeEvidenceEnvelope,
  arbiterViewingKeyHex: string,
): Promise<DisputeEvidencePayload> {
  const { evidence } = await decryptEvidenceWithViewingKey(
    evidenceEnvelope,
    arbiterViewingKeyHex,
    "arbiter",
  );
  return evidence;
}

/**
 * Produces the explicitly redacted public Cardano observer representation of a private deal.
 * Guarantees zero PII, zero NDA text, and zero viewing keys leak into public UI/explorer views.
 */
export function createPublicObserverView(
  bundle: SelectiveDisclosureBundle,
  ledgerSnapshot?: Partial<DealLedgerSnapshot>,
): PublicObserverView {
  const complianceMask: ComplianceBitmask = ledgerSnapshot?.complianceMask ?? 0;

  return {
    visibility: "public-cardano-observer",
    dealId: bundle.dealId,
    termsHashHex: ledgerSnapshot?.termsCommitmentHex ?? bundle.termsHashHex,
    ciphertextHashHex: bundle.envelope.ciphertextHashHex,
    complianceMask,
    buyerKycVerified: (complianceMask & 1) === 1,
    sellerKycVerified: (complianceMask & 2) === 2,
    deliveryCommitmentHex: ledgerSnapshot?.deliveryCommitmentHex ?? null,
    evidenceRootHex: ledgerSnapshot?.evidenceRootHex ?? null,
    verdictCommitmentHex: ledgerSnapshot?.verdictCommitmentHex ?? null,
    authorizedPartyRoles: bundle.envelope.wrappedKeys.map((entry) => entry.role),
    redactedFields: [...PUBLIC_REDACTED_FIELDS],
  };
}
