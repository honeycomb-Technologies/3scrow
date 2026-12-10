import { blake2b } from "@noble/hashes/blake2.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  MIDNIGHT_ACTION_CODES,
  MIDNIGHT_DOMAIN_PREFIX_HEX,
  MidnightPrivacyError,
  type AttestationVerificationResult,
  type AttestorKeyPair,
  type AttestorSig,
  type CardanoNetworkId,
  type MidnightActionCode,
  type MidnightGateMessageParams,
  type MidnightGateRedeemerData,
  type PrivateDealTerms,
} from "./types.js";

const TEXT_ENCODER = new TextEncoder();
const HEX_PATTERN = /^[0-9a-fA-F]*$/;

export function utf8ToBytes(value: string): Uint8Array {
  return TEXT_ENCODER.encode(value);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string, label = "hex"): Uint8Array {
  const normalized = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex;
  if (normalized.length % 2 !== 0 || !HEX_PATTERN.test(normalized)) {
    throw new MidnightPrivacyError("INVALID_HEX", `${label} must be valid even-length hex`);
  }
  const bytes = new Uint8Array(normalized.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(normalized.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function parseFixedHex(hex: string, byteLength: number, label: string): Uint8Array {
  const bytes = hexToBytes(hex, label);
  if (bytes.length !== byteLength) {
    throw new MidnightPrivacyError(
      "INVALID_LENGTH",
      `${label} must be exactly ${byteLength} bytes (${byteLength * 2} hex chars), got ${bytes.length} bytes`,
    );
  }
  return bytes;
}

export function normalizeHex32(hex: string, label: string): string {
  return bytesToHex(parseFixedHex(hex, 32, label));
}

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function randomHex(byteLength: number): string {
  return bytesToHex(randomBytes(byteLength));
}

export function u8BigEndian(value: number, label: string): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    throw new MidnightPrivacyError("INVALID_LENGTH", `${label} must fit in 1 unsigned byte (0..255)`);
  }
  return new Uint8Array([value]);
}

export function u16BigEndian(value: number, label: string): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new MidnightPrivacyError("INVALID_LENGTH", `${label} must fit in 2 unsigned bytes (0..65535)`);
  }
  const buf = new Uint8Array(2);
  new DataView(buf.buffer).setUint16(0, value, false);
  return buf;
}

export function u32BigEndian(value: number, label: string): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new MidnightPrivacyError("INVALID_LENGTH", `${label} must fit in 4 unsigned bytes`);
  }
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, value, false);
  return buf;
}

/** Exact unkeyed Blake2b-256 matching Cardano / Aiken `crypto.blake2b_256`. */
export function blake2b256(data: Uint8Array): Uint8Array {
  return blake2b(data, { dkLen: 32 });
}

export function blake2b256Hex(data: Uint8Array): string {
  return bytesToHex(blake2b256(data));
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry);
    }
  }
  return sorted;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function canonicalJsonBytes(value: unknown): Uint8Array {
  return utf8ToBytes(canonicalJson(value));
}

const TERMS_HASH_DOMAIN = utf8ToBytes("3scrow-terms-v1");

/**
 * Deterministic 32-byte Blake2b-256 commitment to private deal terms + 32-byte salt.
 * Used as the `termsDigest` input to `escrow_privacy.compact::commitDealTerms`.
 */
export function computeDealTermsHash(terms: PrivateDealTerms, saltHex: string): string {
  const saltBytes = parseFixedHex(saltHex, 32, "termsSaltHex");
  const payloadBytes = canonicalJsonBytes(terms);
  return blake2b256Hex(concatBytes(TERMS_HASH_DOMAIN, saltBytes, payloadBytes));
}

export function assertValidBpsSplit(buyerBps: number, sellerBps: number): void {
  if (
    !Number.isInteger(buyerBps) ||
    !Number.isInteger(sellerBps) ||
    buyerBps < 0 ||
    buyerBps > 10_000 ||
    sellerBps < 0 ||
    sellerBps > 10_000 ||
    buyerBps + sellerBps !== 10_000
  ) {
    throw new MidnightPrivacyError(
      "INVALID_BPS",
      `Verdict BPS split must be integers in 0..10000 summing to 10000 (got buyer=${buyerBps}, seller=${sellerBps})`,
    );
  }
}

/**
 * Exact match to spec/3scrow.md §2.4:
 * `verdict_commitment = blake2b_256(deal_id || big_endian_4bytes(buyer_bps) || big_endian_4bytes(seller_bps) || verdict_hash)`
 */
export function computeVerdictCommitment(
  dealIdHex: string,
  buyerBps: number,
  sellerBps: number,
  verdictHashHex: string,
): string {
  assertValidBpsSplit(buyerBps, sellerBps);
  const dealIdBytes = parseFixedHex(dealIdHex, 32, "dealId");
  const verdictHashBytes = parseFixedHex(verdictHashHex, 32, "verdictHash");
  const preimage = concatBytes(
    dealIdBytes,
    u32BigEndian(buyerBps, "buyerBps"),
    u32BigEndian(sellerBps, "sellerBps"),
    verdictHashBytes,
  );
  return blake2b256Hex(preimage);
}

const DOMAIN_PREFIX_BYTES = hexToBytes(MIDNIGHT_DOMAIN_PREFIX_HEX, "domainPrefix");

function assertValidNetworkId(networkId: number): asserts networkId is CardanoNetworkId {
  if (networkId !== 0 && networkId !== 1) {
    throw new MidnightPrivacyError(
      "INVALID_NETWORK_ID",
      `networkId must be 0 (testnet/preprod/devnet) or 1 (mainnet), got ${networkId}`,
    );
  }
}

function assertValidActionCode(actionCode: number): asserts actionCode is MidnightActionCode {
  if (
    actionCode !== MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE &&
    actionCode !== MIDNIGHT_ACTION_CODES.DELIVERY_PROOF &&
    actionCode !== MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT
  ) {
    throw new MidnightPrivacyError(
      "INVALID_ACTION_CODE",
      `actionCode must be 1 (KYC), 2 (Delivery), or 3 (Verdict), got ${actionCode}`,
    );
  }
}

/**
 * Exact 116-byte preimage from spec/3scrow.md §2.4 before `blake2b_256`.
 */
export function buildMidnightGateMessagePreimage(params: MidnightGateMessageParams): Uint8Array {
  assertValidNetworkId(params.networkId);
  assertValidActionCode(params.actionCode);

  const dealIdBytes = parseFixedHex(params.dealId, 32, "dealId");
  const termsHashBytes = parseFixedHex(params.termsHash, 32, "termsHash");
  const payloadHashBytes = parseFixedHex(params.payloadHash, 32, "payloadHash");

  return concatBytes(
    DOMAIN_PREFIX_BYTES,
    u8BigEndian(params.networkId, "networkId"),
    dealIdBytes,
    u8BigEndian(params.actionCode, "actionCode"),
    termsHashBytes,
    payloadHashBytes,
  );
}

/**
 * Exact 32-byte Blake2b-256 message verified by Cardano `validators/midnight_gate.ak`:
 * `blake2b_256("3scrow-midnight-v1" || u8(network_id) || deal_id || u8(action_code) || terms_hash || payload_hash)`
 */
export function buildMidnightGateMessage(params: MidnightGateMessageParams): Uint8Array {
  return blake2b256(buildMidnightGateMessagePreimage(params));
}

export function buildMidnightGateMessageHex(params: MidnightGateMessageParams): string {
  return bytesToHex(buildMidnightGateMessage(params));
}

export function generateAttestorKeyPair(pkIndex = 0, seedHex?: string): AttestorKeyPair {
  if (!Number.isInteger(pkIndex) || pkIndex < 0) {
    throw new MidnightPrivacyError("INVALID_LENGTH", `pkIndex must be a non-negative integer`);
  }
  const secretBytes = seedHex
    ? parseFixedHex(seedHex, 32, "seedHex")
    : ed25519.utils.randomSecretKey();
  const publicBytes = ed25519.getPublicKey(secretBytes);
  return {
    pkIndex,
    publicKeyHex: bytesToHex(publicBytes),
    privateKeyHex: bytesToHex(secretBytes),
  };
}

/**
 * Derives deterministic Ed25519 attestor keypairs for reproducible tests, devnet, and Preprod demos.
 */
export function deriveDeterministicAttestorKeyPairs(
  count = 3,
  masterSeed = "3scrow-midnight-attestor-v1",
): AttestorKeyPair[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new MidnightPrivacyError("INVALID_LENGTH", "count must be >= 1");
  }
  const pairs: AttestorKeyPair[] = [];
  for (let i = 0; i < count; i += 1) {
    const seed = blake2b256(concatBytes(utf8ToBytes(masterSeed), u32BigEndian(i, "index")));
    pairs.push(generateAttestorKeyPair(i, bytesToHex(seed)));
  }
  return pairs;
}

function toMessageBytes(message: Uint8Array | string): Uint8Array {
  return typeof message === "string" ? parseFixedHex(message, 32, "message") : message;
}

/**
 * Produces a 64-byte RFC 8032 Ed25519 signature matching Cardano Plutus V3 `verify_ed25519_signature`.
 */
export function signMidnightGateMessage(
  message: Uint8Array | string,
  privateKeyHex: string,
): string {
  const msgBytes = toMessageBytes(message);
  const secretBytes = parseFixedHex(privateKeyHex, 32, "privateKeyHex");
  const sigBytes = ed25519.sign(msgBytes, secretBytes);
  return bytesToHex(sigBytes);
}

/**
 * Verifies a 64-byte Ed25519 signature matching Cardano Plutus V3 `verify_ed25519_signature`.
 */
export function verifyMidnightGateSignature(
  message: Uint8Array | string,
  signatureHex: string,
  publicKeyHex: string,
): boolean {
  try {
    const msgBytes = toMessageBytes(message);
    const sigBytes = parseFixedHex(signatureHex, 64, "signatureHex");
    const pkBytes = parseFixedHex(publicKeyHex, 32, "publicKeyHex");
    return ed25519.verify(sigBytes, msgBytes, pkBytes);
  } catch {
    return false;
  }
}

export function createThresholdAttestationSignatures(
  message: Uint8Array | string,
  attestors: readonly AttestorKeyPair[],
  threshold: number,
): AttestorSig[] {
  if (!Number.isInteger(threshold) || threshold < 1 || attestors.length < threshold) {
    throw new MidnightPrivacyError(
      "INSUFFICIENT_ATTESTORS",
      `Need at least ${threshold} attestor keypairs, got ${attestors.length}`,
    );
  }
  const selected = attestors.slice(0, threshold);
  return selected.map((attestor) => ({
    pkIndex: attestor.pkIndex,
    signatureHex: signMidnightGateMessage(message, attestor.privateKeyHex),
  }));
}

export interface VerifiableAttestationInput extends MidnightGateRedeemerData {
  readonly networkId: CardanoNetworkId;
  readonly messageHashHex?: string;
}

/**
 * Mirrors Cardano `validators/midnight_gate.ak`:
 * checks canonical Blake2b-256 message construction and at least `threshold` distinct valid Ed25519 signatures.
 */
export function verifyMidnightAttestation(
  attestation: VerifiableAttestationInput,
  attestorPublicKeysHex: readonly string[],
  threshold: number,
): AttestationVerificationResult {
  const expectedMessage = buildMidnightGateMessage({
    networkId: attestation.networkId,
    dealId: attestation.dealId,
    actionCode: attestation.actionCode,
    termsHash: attestation.termsHash,
    payloadHash: attestation.payloadHash,
  });
  const expectedMessageHashHex = bytesToHex(expectedMessage);

  if (
    attestation.messageHashHex !== undefined &&
    attestation.messageHashHex.toLowerCase() !== expectedMessageHashHex
  ) {
    return {
      valid: false,
      expectedMessageHashHex,
      validSignerIndices: [],
      threshold,
      reason: "messageHashHex does not match canonical Blake2b-256 Midnight gate message",
    };
  }

  if (!Number.isInteger(threshold) || threshold < 1) {
    return {
      valid: false,
      expectedMessageHashHex,
      validSignerIndices: [],
      threshold,
      reason: "threshold must be >= 1",
    };
  }

  const seenIndices = new Set<number>();
  const validSignerIndices: number[] = [];

  for (const sig of attestation.signatures) {
    if (!Number.isInteger(sig.pkIndex) || sig.pkIndex < 0 || sig.pkIndex >= attestorPublicKeysHex.length) {
      return {
        valid: false,
        expectedMessageHashHex,
        validSignerIndices,
        threshold,
        reason: `Attestor pkIndex ${sig.pkIndex} is out of bounds for ${attestorPublicKeysHex.length} attestors`,
      };
    }
    if (seenIndices.has(sig.pkIndex)) {
      return {
        valid: false,
        expectedMessageHashHex,
        validSignerIndices,
        threshold,
        reason: `Duplicate attestor pkIndex ${sig.pkIndex} in attestation signatures`,
      };
    }
    const pkHex = attestorPublicKeysHex[sig.pkIndex]!;
    if (!verifyMidnightGateSignature(expectedMessage, sig.signatureHex, pkHex)) {
      return {
        valid: false,
        expectedMessageHashHex,
        validSignerIndices,
        threshold,
        reason: `Invalid Ed25519 signature for attestor pkIndex ${sig.pkIndex}`,
      };
    }
    seenIndices.add(sig.pkIndex);
    validSignerIndices.push(sig.pkIndex);
  }

  if (validSignerIndices.length < threshold) {
    return {
      valid: false,
      expectedMessageHashHex,
      validSignerIndices,
      threshold,
      reason: `Expected at least ${threshold} distinct valid attestor signatures, verified ${validSignerIndices.length}`,
    };
  }

  return {
    valid: true,
    expectedMessageHashHex,
    validSignerIndices,
    threshold,
  };
}

export function verifyVerdictAttestation(
  attestation: VerifiableAttestationInput,
  verdict: {
    readonly buyerBps: number;
    readonly sellerBps: number;
    readonly verdictHashHex: string;
  },
  attestorPublicKeysHex: readonly string[],
  threshold: number,
): AttestationVerificationResult {
  const base = verifyMidnightAttestation(attestation, attestorPublicKeysHex, threshold);
  if (!base.valid) {
    return base;
  }
  if (attestation.actionCode !== MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT) {
    return {
      ...base,
      valid: false,
      reason: `Expected actionCode ${MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT} (DISPUTE_VERDICT), got ${attestation.actionCode}`,
    };
  }
  const expectedVerdictCommitment = computeVerdictCommitment(
    attestation.dealId,
    verdict.buyerBps,
    verdict.sellerBps,
    verdict.verdictHashHex,
  );
  if (attestation.payloadHash.toLowerCase() !== expectedVerdictCommitment) {
    return {
      ...base,
      valid: false,
      reason: "payloadHash does not match canonical verdict_commitment",
    };
  }
  return base;
}
