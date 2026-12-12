import {
  blake2b256Hex, canonicalJson, createDisputeEvidenceEnvelope, decryptEvidenceForArbiter,
  deriveViewingKeyFromSecret, generateViewingKey, utf8ToBytes,
  type ComplianceRole, type DisputeEvidencePayload, type EncryptedEnvelope,
} from "3scrow-midnight";
import type { ParsedEscrowUtxo } from "./types.js";

export const MAX_DISPUTE_FILE_BYTES = 64 * 1024;
const DOMAIN = "3scrow-preprod-dispute-evidence-v1";

export type SealedDisputeEvidence = {
  readonly fileText: string;
  readonly code: string;
  readonly evidenceRoot: string;
};

type Draft = Pick<DisputeEvidencePayload, "summary" | "narrative" | "attachmentDigests">;
type Header = {
  domain: typeof DOMAIN;
  network: "preprod";
  dealId: string;
  termsHash: string;
  txHash: string;
  outputIndex: number;
  submittedBy: ComplianceRole;
};

function fields(value: unknown, names: string): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = names.split(" ");
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function hex(value: unknown, bytes: number): boolean {
  return typeof value === "string" && value.length === bytes * 2 && /^[a-f0-9]+$/.test(value);
}

function validDraft({ summary, narrative, attachmentDigests }: Draft): boolean {
  if (typeof summary !== "string" || !summary || summary.length > 256 || summary.trim() !== summary ||
      typeof narrative !== "string" || !narrative || narrative.length > 8192 || narrative.trim() !== narrative) return false;
  if (attachmentDigests === undefined) return true;
  if (!Array.isArray(attachmentDigests) || attachmentDigests.length > 8) return false;
  for (const item of attachmentDigests) {
    if (!fields(item, "filename mimeType sha256Hex") || !hex(item.sha256Hex, 32) ||
        typeof item.filename !== "string" || item.filename.length > 255 || !item.filename.trim() ||
        /[/\\\u0000-\u001f]/.test(item.filename) ||
        typeof item.mimeType !== "string" || item.mimeType.length > 128 ||
        !/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(item.mimeType)) return false;
  }
  return true;
}

function validEnvelope(e: EncryptedEnvelope, dealId: string): boolean {
  if (!fields(e, "version kind algorithm dealId ivHex ciphertextHex ciphertextHashHex wrappedKeys createdAtIso") ||
      e.version !== "3scrow-aes256gcm-v1" || e.algorithm !== "AES-256-GCM" ||
      e.kind !== "dispute-evidence" || e.dealId !== dealId || !hex(e.ivHex, 12) ||
      !hex(e.ciphertextHashHex, 32) || typeof e.ciphertextHex !== "string" ||
      e.ciphertextHex.length <= 32 || !/^(?:[a-f0-9]{2})+$/.test(e.ciphertextHex) ||
      typeof e.createdAtIso !== "string" || e.createdAtIso.length !== 24 ||
      !Number.isFinite(Date.parse(e.createdAtIso)) || new Date(e.createdAtIso).toISOString() !== e.createdAtIso ||
      !Array.isArray(e.wrappedKeys) || e.wrappedKeys.length !== 1) return false;
  const key = e.wrappedKeys[0];
  return fields(key, "role keyIdHex wrapIvHex wrappedCekHex") && key.role === "arbiter" &&
    hex(key.keyIdHex, 8) && hex(key.wrapIvHex, 12) && hex(key.wrappedCekHex, 48);
}

function assertContext(input: ParsedEscrowUtxo, header: Header): void {
  const { datum, utxo, txHash, outputIndex } = input;
  const { status } = datum;
  if (header.domain !== DOMAIN || header.network !== "preprod" ||
      !utxo.output.address.startsWith("addr_test1") ||
      !hex(header.dealId, 32) || header.dealId !== datum.dealId ||
      !hex(header.termsHash, 32) || header.termsHash !== datum.termsHash ||
      !hex(header.txHash, 32) || !Number.isInteger(header.outputIndex) ||
      header.outputIndex < 0 || header.outputIndex > 0xffff_ffff ||
      (header.submittedBy !== "buyer" && header.submittedBy !== "seller")) {
    throw new Error("The evidence does not match this Preprod deal and its terms.");
  }
  if (status.kind === "Funded") {
    if (header.txHash !== txHash || header.outputIndex !== outputIndex ||
        txHash !== utxo.input.txHash || outputIndex !== utxo.input.outputIndex) {
      throw new Error("The deal has changed. Refresh it and prepare a new evidence file.");
    }
  } else if (status.kind !== "Disputed" || status.raisedByBuyer !== (header.submittedBy === "buyer")) {
    throw new Error("The file must match the participant who opened this dispute.");
  }
}

function viewingKey(input: ParsedEscrowUtxo, header: Header, code: string): string {
  const party = input.datum[header.submittedBy];
  return deriveViewingKeyFromSecret(canonicalJson({ header, party, code }), "arbiter", header.dealId);
}

function fileRoot(fileText: string): string {
  const bytes = typeof fileText === "string" && fileText.length <= MAX_DISPUTE_FILE_BYTES
    ? utf8ToBytes(fileText) : null;
  if (!bytes || bytes.length > MAX_DISPUTE_FILE_BYTES) {
    throw new Error("The encrypted evidence file must fit within 64 KiB.");
  }
  return blake2b256Hex(bytes);
}

/** Give the recovery code to the arbiter separately. Only the root belongs on Cardano. */
export async function sealDisputeEvidence(
  input: ParsedEscrowUtxo, submittedBy: ComplianceRole, draft: Draft,
): Promise<SealedDisputeEvidence> {
  if (input.datum.status.kind !== "Funded") throw new Error("Only a funded deal can be disputed.");
  const { dealId, termsHash } = input.datum;
  const header: Header = {
    domain: DOMAIN, network: "preprod", dealId, termsHash, submittedBy,
    txHash: input.txHash, outputIndex: input.outputIndex,
  };
  assertContext(input, header);
  const submittedAtIso = new Date().toISOString();
  const evidence: DisputeEvidencePayload = {
    dealId, submittedBy, submittedAtIso, summary: draft.summary.trim(), narrative: draft.narrative.trim(),
    attachmentDigests: draft.attachmentDigests,
  };
  if (!validDraft(evidence)) {
    throw new Error("Enter a summary of up to 256 characters and details of up to 8192 characters. Include up to 8 valid file digests.");
  }
  const code = generateViewingKey();
  const { envelope } = await createDisputeEvidenceEnvelope({
    evidence, createdAtIso: submittedAtIso,
    viewingKeys: [{ role: "arbiter", viewingKeyHex: viewingKey(input, header, code) }],
  });
  const fileText = canonicalJson({ ...header, envelope });
  return { fileText, code, evidenceRoot: fileRoot(fileText) };
}

/** Read against the current funded output before signing, or the committed root after confirmation. */
export async function openDisputeEvidence(
  input: ParsedEscrowUtxo, fileText: string, code: string,
): Promise<{ evidence: DisputeEvidencePayload; evidenceRoot: string }> {
  const evidenceRoot = fileRoot(fileText);
  const { status } = input.datum;
  if (status.kind === "Disputed" && status.evidenceRoot !== evidenceRoot) {
    throw new Error("This file does not match the evidence recorded on Cardano.");
  }
  let file: Header & { envelope: EncryptedEnvelope };
  try {
    file = JSON.parse(fileText);
    if (!fields(file, "domain network dealId termsHash txHash outputIndex submittedBy envelope")) throw new Error();
  } catch {
    throw new Error("Choose the original encrypted 3scrow evidence file.");
  }
  const { envelope, ...header } = file;
  assertContext(input, header);
  if (!validEnvelope(envelope, header.dealId) || canonicalJson(file) !== fileText) {
    throw new Error("The encrypted evidence file has been changed or is invalid.");
  }
  const { dealId, submittedBy } = header;
  let evidence: DisputeEvidencePayload;
  try {
    const normalized = code.trim().toLowerCase();
    if (!hex(normalized, 32)) throw new Error();
    evidence = await decryptEvidenceForArbiter(
      { dealId, submittedBy, envelope }, viewingKey(input, header, normalized),
    );
  } catch {
    throw new Error("Check the recovery code and use the original evidence file.");
  }
  const names = "dealId submittedBy submittedAtIso summary narrative";
  if (!fields(evidence, evidence.attachmentDigests === undefined ? names : names + " attachmentDigests") ||
      evidence.dealId !== dealId || evidence.submittedBy !== submittedBy ||
      evidence.submittedAtIso !== envelope.createdAtIso || !validDraft(evidence)) {
    throw new Error("The decrypted evidence does not match this case.");
  }
  return { evidence, evidenceRoot };
}
