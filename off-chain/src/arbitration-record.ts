import { checkSignature, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import {
  blake2b256Hex, bytesToHex, canonicalJson, computeCompactDealTermsCommitment,
  computePartyCommitment, hexToBytes, utf8ToBytes, type DealPartyCommitments,
} from "3scrow-midnight";
import { credentialFromAddress, credentialsEqual, type Credential, type ParsedEscrowUtxo } from "./types.js";

export const MAX_ARBITRATION_RECORD_BYTES = 4096;
const encoder = new TextEncoder();

export interface ArbitrationWitness {
  readonly arbiterSecretHex: string;
  readonly termsWitness: DealPartyCommitments & {
    readonly termsDigestHex: string;
    readonly termsSecretHex: string;
  };
}

function hex(value: unknown, bytes: number): value is string {
  return typeof value === "string" && value.length === bytes * 2 && /^[a-f0-9]+$/.test(value);
}

function fields(value: unknown, keys: string[]): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function party({ kind, hash }: Credential) {
  if ((kind !== "key" && kind !== "script") || !hex(hash, 28)) {
    throw new Error("Invalid escrow credential.");
  }
  return { kind, hash };
}

function recordHeader({ datum, txHash, outputIndex, utxo }: ParsedEscrowUtxo) {
  const { dealId, termsHash, buyer, seller, arbiter, midnightGate, buyerAddress, sellerAddress } = datum;
  if (datum.requireMidnightKyc !== false) {
    throw new Error("KYC deals use the original Midnight contract for arbitration.");
  }
  const vault = credentialFromAddress(utxo.output.address);
  if (!["AwaitingFunding", "Funded", "Disputed"].includes(datum.status.kind) ||
      !hex(txHash, 32) || txHash !== utxo.input.txHash || outputIndex !== utxo.input.outputIndex ||
      !Number.isInteger(outputIndex) || outputIndex < 0 || outputIndex > 0xffff_ffff ||
      !hex(dealId, 32) || !hex(termsHash, 32) || vault.kind !== "script" ||
      ![utxo.output.address, buyerAddress, sellerAddress].every(a => a.startsWith("addr_test1")) ||
      !utxo.output.amount.some(a => a.unit === vault.hash + dealId && a.quantity === "1")) {
    throw new Error("Choose an active Preprod deal with its original beacon.");
  }
  if (buyer.kind !== "key" || !credentialsEqual(buyer, credentialFromAddress(buyerAddress)) ||
      (seller.kind === "key" && !credentialsEqual(seller, credentialFromAddress(sellerAddress))) ||
      credentialsEqual(buyer, seller) || credentialsEqual(buyer, arbiter) || credentialsEqual(seller, arbiter)) {
    throw new Error("Arbitration needs the buyer payment key and three distinct parties.");
  }
  return {
    domain: "3scrow-preprod-arbitration-record-v1", network: "preprod", vaultHash: vault.hash,
    dealId, termsHash, buyerHash: party(buyer).hash, seller: party(seller),
    arbiter: party(arbiter), gate: party(midnightGate),
  };
}

type Header = ReturnType<typeof recordHeader>;

function checkedWitness(header: Header, witness: ArbitrationWitness): ArbitrationWitness {
  const commitments = ["buyerCommitHex", "sellerCommitHex", "arbiterCommitHex"];
  if (!fields(witness, ["arbiterSecretHex", "termsWitness"]) ||
      !fields(witness.termsWitness, ["termsDigestHex", "termsSecretHex", ...commitments])) {
    throw new Error("Unexpected fields in the arbitration record.");
  }
  const { arbiterSecretHex, termsWitness: t } = witness;
  const { termsDigestHex, termsSecretHex, buyerCommitHex, sellerCommitHex, arbiterCommitHex } = t;
  const parties = new Set([buyerCommitHex, sellerCommitHex, arbiterCommitHex]);
  if (parties.size !== 3 || ![...parties, arbiterSecretHex, termsDigestHex, termsSecretHex]
    .every(value => hex(value, 32) && value !== "00".repeat(32)) ||
      parties.has(computePartyCommitment(termsSecretHex)) ||
      computePartyCommitment(arbiterSecretHex) !== arbiterCommitHex ||
      computeCompactDealTermsCommitment(header.dealId, termsDigestHex, termsSecretHex) !== header.termsHash) {
    throw new Error("The arbitration record does not match the private terms or party commitments.");
  }
  return { arbiterSecretHex, termsWitness: { termsDigestHex, termsSecretHex, buyerCommitHex, sellerCommitHex, arbiterCommitHex } };
}

export async function sealArbitrationRecord(input: ParsedEscrowUtxo, witness: ArbitrationWitness) {
  const header = recordHeader(input);
  const data = encoder.encode(canonicalJson(checkedWitness(header, witness)));
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const encrypted = await crypto.subtle.encrypt({
    name: "AES-GCM", iv, additionalData: encoder.encode(canonicalJson(header)),
  }, key, data);
  const fileText = canonicalJson({ header, ivHex: bytesToHex(iv), ciphertextHex: bytesToHex(new Uint8Array(encrypted)) });
  return { fileText, code: bytesToHex(raw) };
}

function readRecord(input: ParsedEscrowUtxo, fileText: string) {
  const header = recordHeader(input);
  try {
    if (typeof fileText !== "string" || fileText.length > MAX_ARBITRATION_RECORD_BYTES ||
        utf8ToBytes(fileText).length > MAX_ARBITRATION_RECORD_BYTES) throw new Error();
    const { ivHex, ciphertextHex } = JSON.parse(fileText);
    if (!hex(ivHex, 12) || typeof ciphertextHex !== "string" || ciphertextHex.length <= 32 ||
        !/^(?:[0-9a-f]{2})+$/.test(ciphertextHex) || canonicalJson({ header, ivHex, ciphertextHex }) !== fileText) {
      throw new Error();
    }
    return { header, ivHex, ciphertextHex };
  } catch {
    throw new Error("Choose the original encrypted arbitration record for this deal.");
  }
}

export function arbitrationRecordMessage(input: ParsedEscrowUtxo, fileText: string): string {
  const { header } = readRecord(input, fileText);
  return [
    "3scrow arbitration record on Cardano Preprod",
    "I confirm this encrypted record as the buyer. No transfer or payout is authorized.",
    "Deal " + header.dealId,
    "Record hash (BLAKE2b-256) " + blake2b256Hex(utf8ToBytes(fileText)),
  ].join("\n");
}

export async function verifyArbitrationSignature(
  input: ParsedEscrowUtxo, fileText: string, signature: { key: string; signature: string },
): Promise<void> {
  const message = arbitrationRecordMessage(input, fileText);
  // Mesh accepts a stake key for a base address. Only the payment key controls this buyer role.
  const paymentAddress = serializeAddressObj(pubKeyAddress(input.datum.buyer.hash), 0);
  if (fields(signature, ["key", "signature"]) &&
      [signature.key, signature.signature].every(s => typeof s === "string" && s.length <= 4096 &&
        /^(?:[0-9a-fA-F]{2})+$/.test(s)) &&
      await checkSignature(message, signature, paymentAddress).catch(() => false)) return;
  throw new Error("The buyer payment signature does not match this arbitration record.");
}

export async function openArbitrationRecord(
  input: ParsedEscrowUtxo, fileText: string, code: string,
): Promise<ArbitrationWitness> {
  if (input.datum.status.kind !== "Disputed") throw new Error("A disputed deal is required.");
  const { header, ivHex, ciphertextHex } = readRecord(input, fileText);
  try {
    const normalized = code.trim().toLowerCase();
    if (!hex(normalized, 32)) throw new Error();
    const key = await crypto.subtle.importKey("raw", new Uint8Array(hexToBytes(normalized)), "AES-GCM", false, ["decrypt"]);
    const bytes = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: new Uint8Array(hexToBytes(ivHex)), additionalData: encoder.encode(canonicalJson(header)),
    }, key, new Uint8Array(hexToBytes(ciphertextHex)));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const witness = checkedWitness(header, JSON.parse(text));
    if (canonicalJson(witness) !== text) throw new Error();
    return witness;
  } catch {
    throw new Error("Check the arbitration recovery code and original record.");
  }
}
