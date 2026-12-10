import { blake2b } from "@noble/hashes/blake2.js";
import { sha256 as nobleSha256 } from "@noble/hashes/sha2.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  KYC_MERKLE_CAPACITY,
  KYC_MERKLE_DEPTH,
  MIDNIGHT_ACTION_CODES,
  MIDNIGHT_DOMAIN_PREFIX_HEX,
  MidnightPrivacyError,
  type AttestationVerificationResult,
  type AttestorKeyPair,
  type AttestorSig,
  type CardanoNetworkId,
  type ComplianceRole,
  type KycCredential,
  type KycCredentialMetadata,
  type KycLeafInput,
  type KycMerklePathBits,
  type KycMerkleProof,
  type KycMerkleSiblingsHex,
  type KycMerkleTree,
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

/** Little-endian 2-byte integer matching Compact `Uint<16>` alignment inside `persistentHash`. */
export function u16LittleEndian(value: number, label: string): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new MidnightPrivacyError("INVALID_LENGTH", `${label} must fit in 2 unsigned bytes (0..65535)`);
  }
  const buf = new Uint8Array(2);
  new DataView(buf.buffer).setUint16(0, value, true);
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

/** Unkeyed SHA-256 matching Midnight Compact `persistentHash` over aligned field bytes. */
export function sha256(data: Uint8Array): Uint8Array {
  return nobleSha256(data);
}

export function sha256Hex(data: Uint8Array): string {
  return bytesToHex(sha256(data));
}

/** Right-pads a UTF-8 tag with zero bytes to 32 bytes, matching Compact `pad(32, label)`. */
export function padDomain32(label: string): Uint8Array {
  const raw = utf8ToBytes(label);
  if (raw.length > 32) {
    throw new MidnightPrivacyError("INVALID_LENGTH", `Domain tag exceeds 32 bytes: ${label}`);
  }
  const padded = new Uint8Array(32);
  padded.set(raw, 0);
  return padded;
}

const COMPACT_DOMAIN_PARTY = padDomain32("3scrow:party:v1");
const COMPACT_DOMAIN_TERMS = padDomain32("3scrow:terms:v1");
const COMPACT_DOMAIN_KYC = padDomain32("3scrow:kyc:v1");
const COMPACT_DOMAIN_KYC_LEAF = padDomain32("3scrow:kyc-leaf:v1");
const COMPACT_DOMAIN_KYC_NODE = padDomain32("3scrow:kyc-node:v1");
const COMPACT_DOMAIN_KYC_EMPTY = padDomain32("3scrow:kyc-empty:v1");
const COMPACT_DOMAIN_DELIVERY = padDomain32("3scrow:delivery:v1");
const COMPACT_DOMAIN_EVIDENCE = padDomain32("3scrow:evidence:v1");
const COMPACT_DOMAIN_VERDICT = padDomain32("3scrow:verdict:v1");
const COMPACT_ROLE_BUYER = padDomain32("role:buyer");
const COMPACT_ROLE_SELLER = padDomain32("role:seller");

export const EMPTY_KYC_LEAF_HASH_HEX = sha256Hex(COMPACT_DOMAIN_KYC_EMPTY);

/**
 * Matches Compact `escrow_privacy.compact::partyCommitment`:
 * `persistentHash<Vector<2, Bytes<32>>>([pad(32, "3scrow:party:v1"), secret])`.
 */
export function computePartyCommitment(partySecretHex: string): string {
  const secretBytes = parseFixedHex(partySecretHex, 32, "partySecretHex");
  return sha256Hex(concatBytes(COMPACT_DOMAIN_PARTY, secretBytes));
}

/**
 * Matches Compact `escrow_privacy.compact::proveCompliance` leaf hash:
 * `persistentHash<KycLeaf>({ domain, subjectSecret, isActive, isSanctioned, jurisdictionCode, leafSalt })`.
 */
export function computeKycLeafHash(leaf: KycLeafInput): string {
  const subjectSecretBytes = parseFixedHex(leaf.subjectSecretHex, 32, "leaf.subjectSecretHex");
  const leafSaltBytes = parseFixedHex(leaf.leafSaltHex, 32, "leaf.leafSaltHex");
  const flags = new Uint8Array([leaf.isActive ? 1 : 0, leaf.isSanctioned ? 1 : 0]);
  const jurisdictionLe = u16LittleEndian(leaf.jurisdictionCode, "leaf.jurisdictionCode");
  return sha256Hex(
    concatBytes(COMPACT_DOMAIN_KYC_LEAF, subjectSecretBytes, flags, jurisdictionLe, leafSaltBytes),
  );
}

/**
 * Matches Compact `escrow_privacy.compact::hashMerkleStep`:
 * `persistentHash<Vector<3, Bytes<32>>>([pad(32, "3scrow:kyc-node:v1"), left, right])`.
 */
export function computeKycMerkleNodeHash(leftHex: string, rightHex: string): string {
  const leftBytes = parseFixedHex(leftHex, 32, "leftHex");
  const rightBytes = parseFixedHex(rightHex, 32, "rightHex");
  return sha256Hex(concatBytes(COMPACT_DOMAIN_KYC_NODE, leftBytes, rightBytes));
}

export function computeKycMerkleRootFromProof(
  leaf: KycLeafInput,
  merkleSiblingsHex: KycMerkleSiblingsHex,
  merklePathBits: KycMerklePathBits,
): string {
  if (
    merkleSiblingsHex.length !== KYC_MERKLE_DEPTH ||
    merklePathBits.length !== KYC_MERKLE_DEPTH
  ) {
    throw new MidnightPrivacyError(
      "KYC_MERKLE_PROOF_INVALID",
      `KYC Merkle proof requires exactly ${KYC_MERKLE_DEPTH} siblings and ${KYC_MERKLE_DEPTH} path bits`,
    );
  }
  let current = computeKycLeafHash(leaf);
  for (let level = 0; level < KYC_MERKLE_DEPTH; level += 1) {
    const sibling = normalizeHex32(merkleSiblingsHex[level]!, `merkleSiblingsHex[${level}]`);
    const isRight = merklePathBits[level]!;
    current = isRight
      ? computeKycMerkleNodeHash(sibling, current)
      : computeKycMerkleNodeHash(current, sibling);
  }
  return current;
}

export function verifyKycMerkleProof(
  leaf: KycLeafInput,
  proof: Pick<KycMerkleProof, "merkleSiblingsHex" | "merklePathBits">,
  expectedIssuerRootHex: string,
): boolean {
  try {
    const expectedRoot = normalizeHex32(expectedIssuerRootHex, "expectedIssuerRootHex");
    const computedRoot = computeKycMerkleRootFromProof(
      leaf,
      proof.merkleSiblingsHex,
      proof.merklePathBits,
    );
    return computedRoot === expectedRoot;
  } catch {
    return false;
  }
}

/**
 * Builds a Compact-compatible depth-4 binary Merkle tree over up to 16 KYC leaves.
 * Unused slots are padded with `EMPTY_KYC_LEAF_HASH_HEX`.
 */
export function buildKycMerkleTree(leaves: readonly KycLeafInput[]): KycMerkleTree {
  if (leaves.length < 1 || leaves.length > KYC_MERKLE_CAPACITY) {
    throw new MidnightPrivacyError(
      "INVALID_MERKLE_TREE",
      `Depth-${KYC_MERKLE_DEPTH} KYC Merkle tree requires 1..${KYC_MERKLE_CAPACITY} leaves, got ${leaves.length}`,
    );
  }

  const normalizedLeaves: KycLeafInput[] = leaves.map((leaf, idx) => ({
    subjectSecretHex: normalizeHex32(leaf.subjectSecretHex, `leaves[${idx}].subjectSecretHex`),
    isActive: leaf.isActive,
    isSanctioned: leaf.isSanctioned,
    jurisdictionCode: leaf.jurisdictionCode,
    leafSaltHex: normalizeHex32(leaf.leafSaltHex, `leaves[${idx}].leafSaltHex`),
  }));

  const leafHashes = normalizedLeaves.map((leaf) => computeKycLeafHash(leaf));
  const paddedLevel0: string[] = [];
  for (let i = 0; i < KYC_MERKLE_CAPACITY; i += 1) {
    paddedLevel0.push(leafHashes[i] ?? EMPTY_KYC_LEAF_HASH_HEX);
  }

  const levels: string[][] = [paddedLevel0];
  let currentLevel = paddedLevel0;
  for (let depth = 0; depth < KYC_MERKLE_DEPTH; depth += 1) {
    const nextLevel: string[] = [];
    for (let i = 0; i < currentLevel.length; i += 2) {
      nextLevel.push(computeKycMerkleNodeHash(currentLevel[i]!, currentLevel[i + 1]!));
    }
    levels.push(nextLevel);
    currentLevel = nextLevel;
  }

  const issuerRoot = levels[KYC_MERKLE_DEPTH]![0]!;

  const getProof = (index: number): KycMerkleProof => {
    if (!Number.isInteger(index) || index < 0 || index >= normalizedLeaves.length) {
      throw new MidnightPrivacyError(
        "INVALID_MERKLE_TREE",
        `Leaf index ${index} out of bounds for tree with ${normalizedLeaves.length} leaves`,
      );
    }
    const siblings: string[] = [];
    const pathBits: boolean[] = [];
    let cursor = index;
    for (let level = 0; level < KYC_MERKLE_DEPTH; level += 1) {
      const isRight = (cursor & 1) === 1;
      const siblingIndex = isRight ? cursor - 1 : cursor + 1;
      siblings.push(levels[level]![siblingIndex]!);
      pathBits.push(isRight);
      cursor >>= 1;
    }
    const merkleSiblingsHex: KycMerkleSiblingsHex = [
      siblings[0]!,
      siblings[1]!,
      siblings[2]!,
      siblings[3]!,
    ];
    const merklePathBits: KycMerklePathBits = [
      pathBits[0]!,
      pathBits[1]!,
      pathBits[2]!,
      pathBits[3]!,
    ];
    return {
      leafIndex: index,
      leafHashHex: leafHashes[index]!,
      issuerRootHex: issuerRoot,
      merkleSiblingsHex,
      merklePathBits,
    };
  };

  const buildCredential = (
    index: number,
    metadata: KycCredentialMetadata = {},
  ): KycCredential => {
    const proof = getProof(index);
    const leaf = normalizedLeaves[index]!;
    return {
      ...leaf,
      merkleSiblingsHex: proof.merkleSiblingsHex,
      merklePathBits: proof.merklePathBits,
      issuerRootHex: issuerRoot,
      ...metadata,
    };
  };

  return {
    depth: KYC_MERKLE_DEPTH,
    capacity: KYC_MERKLE_CAPACITY,
    leafCount: normalizedLeaves.length,
    issuerRoot,
    issuerRootHex: issuerRoot,
    leafHashesHex: leafHashes,
    getProof,
    buildCredential,
  };
}

/** Matches Compact `escrow_privacy.compact::commitDealTerms` persistentHash output. */
export function computeCompactDealTermsCommitment(
  dealIdHex: string,
  termsDigestHex: string,
  termsSecretHex: string,
): string {
  return sha256Hex(
    concatBytes(
      COMPACT_DOMAIN_TERMS,
      parseFixedHex(dealIdHex, 32, "dealId"),
      parseFixedHex(termsDigestHex, 32, "termsDigest"),
      parseFixedHex(termsSecretHex, 32, "termsSecret"),
    ),
  );
}

/** Matches Compact `escrow_privacy.compact::proveCompliance` persistentHash nullifier output. */
export function computeCompactComplianceNullifier(
  dealIdHex: string,
  role: ComplianceRole,
  subjectSecretHex: string,
): string {
  const roleTag = role === "buyer" ? COMPACT_ROLE_BUYER : COMPACT_ROLE_SELLER;
  return sha256Hex(
    concatBytes(
      COMPACT_DOMAIN_KYC,
      parseFixedHex(dealIdHex, 32, "dealId"),
      roleTag,
      parseFixedHex(subjectSecretHex, 32, "subjectSecret"),
    ),
  );
}

/** Matches Compact `escrow_privacy.compact::commitDelivery` persistentHash output. */
export function computeCompactDeliveryCommitment(
  dealIdHex: string,
  milestoneIdx: number,
  artifactDigestHex: string,
  sellerSecretHex: string,
): string {
  return sha256Hex(
    concatBytes(
      COMPACT_DOMAIN_DELIVERY,
      parseFixedHex(dealIdHex, 32, "dealId"),
      u16LittleEndian(milestoneIdx, "milestoneIdx"),
      parseFixedHex(artifactDigestHex, 32, "artifactDigest"),
      parseFixedHex(sellerSecretHex, 32, "sellerSecret"),
    ),
  );
}

/** Matches Compact `escrow_privacy.compact::submitDisputeEvidence` persistentHash output. */
export function computeCompactEvidenceRoot(
  dealIdHex: string,
  prevRootHex: string,
  ciphertextHashHex: string,
  partySecretHex: string,
): string {
  return sha256Hex(
    concatBytes(
      COMPACT_DOMAIN_EVIDENCE,
      parseFixedHex(dealIdHex, 32, "dealId"),
      parseFixedHex(prevRootHex, 32, "prevRoot"),
      parseFixedHex(ciphertextHashHex, 32, "ciphertextHash"),
      parseFixedHex(partySecretHex, 32, "partySecret"),
    ),
  );
}

/** Matches Compact `escrow_privacy.compact::commitVerdict` persistentHash output. */
export function computeCompactVerdictCommitment(
  dealIdHex: string,
  buyerBps: number,
  sellerBps: number,
  rulingDigestHex: string,
  arbiterSecretHex: string,
): string {
  assertValidBpsSplit(buyerBps, sellerBps);
  return sha256Hex(
    concatBytes(
      COMPACT_DOMAIN_VERDICT,
      parseFixedHex(dealIdHex, 32, "dealId"),
      u16LittleEndian(buyerBps, "buyerBps"),
      u16LittleEndian(sellerBps, "sellerBps"),
      parseFixedHex(rulingDigestHex, 32, "rulingDigest"),
      parseFixedHex(arbiterSecretHex, 32, "arbiterSecret"),
    ),
  );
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

/** Exact 116-byte preimage from spec/3scrow.md §2.4 before `blake2b_256`. */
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
 * Dev/test helper that derives deterministic Ed25519 attestor keypairs from a seed string.
 * Do not use default or public seeds in production deployments.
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

/** Produces a 64-byte RFC 8032 Ed25519 signature matching Cardano Plutus V3 `verify_ed25519_signature`. */
export function signMidnightGateMessage(
  message: Uint8Array | string,
  privateKeyHex: string,
): string {
  const msgBytes = toMessageBytes(message);
  const secretBytes = parseFixedHex(privateKeyHex, 32, "privateKeyHex");
  const sigBytes = ed25519.sign(msgBytes, secretBytes);
  return bytesToHex(sigBytes);
}

/** Verifies a 64-byte Ed25519 signature matching Cardano Plutus V3 `verify_ed25519_signature`. */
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
 * checks canonical Blake2b-256 message construction and at least `threshold` distinct Ed25519
 * public keys (deduplicated by both index and public key bytes).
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
  const seenPublicKeys = new Set<string>();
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
    let normalizedPk: string;
    try {
      normalizedPk = normalizeHex32(attestorPublicKeysHex[sig.pkIndex]!, `attestorPublicKeysHex[${sig.pkIndex}]`);
    } catch {
      return {
        valid: false,
        expectedMessageHashHex,
        validSignerIndices,
        threshold,
        reason: `Invalid 32-byte Ed25519 public key at attestor pkIndex ${sig.pkIndex}`,
      };
    }
    if (seenPublicKeys.has(normalizedPk)) {
      return {
        valid: false,
        expectedMessageHashHex,
        validSignerIndices,
        threshold,
        reason: `Duplicate attestor public key at pkIndex ${sig.pkIndex} in attestation signatures`,
      };
    }
    if (!verifyMidnightGateSignature(expectedMessage, sig.signatureHex, normalizedPk)) {
      return {
        valid: false,
        expectedMessageHashHex,
        validSignerIndices,
        threshold,
        reason: `Invalid Ed25519 signature for attestor pkIndex ${sig.pkIndex}`,
      };
    }
    seenIndices.add(sig.pkIndex);
    seenPublicKeys.add(normalizedPk);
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
