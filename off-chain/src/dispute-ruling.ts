import {
  assertValidBpsSplit, blake2b256Hex, buildMidnightGateMessageHex, canonicalJson, canonicalJsonBytes,
  utf8ToBytes, verifyVerdictAttestation, type MidnightAttestation, type MidnightGateRedeemerData,
} from "3scrow-midnight";
import { deriveMidnightGate } from "./midnight-gate.js";
import {
  ACTION_DISPUTE_VERDICT, hasBundledBlueprint, type EscrowDeployment, type ParsedEscrowUtxo,
} from "./types.js";

export const MAX_RULING_FILE_BYTES = 16 * 1024;
const DOMAIN = "3scrow-dispute-ruling-v1";

export type VerifiedDisputeRuling = {
  readonly buyerBps: number;
  readonly sellerBps: number;
  readonly verdictHash: string;
  readonly midnightAttestation: MidnightGateRedeemerData;
};

type RulingFile = Omit<VerifiedDisputeRuling, "verdictHash"> & { rationaleDigest: string };

function digest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function disputeVerdictHash(
  input: ParsedEscrowUtxo, deployment: EscrowDeployment, buyerBps: number, sellerBps: number,
  rationaleDigest: string,
): string {
  assertValidBpsSplit(buyerBps, sellerBps);
  const { datum, txHash, outputIndex, utxo } = input;
  const { status, dealId, termsHash, midnightGate } = datum;
  const { network, networkId, escrowVault: vault, midnightGate: gate } = deployment;
  if (status.kind !== "Disputed" || ![dealId, termsHash, status.evidenceRoot, txHash, rationaleDigest].every(digest) ||
      !Number.isInteger(outputIndex) || outputIndex < 0 || outputIndex > 0xffff_ffff ||
      utxo.input.txHash !== txHash || utxo.input.outputIndex !== outputIndex ||
      utxo.output.address !== vault.address ||
      !utxo.output.amount.some(a => a.unit === vault.policyId + dealId && a.quantity === "1")) {
    throw new Error("Choose a current disputed escrow output with its deal beacon.");
  }
  if ((network !== "preprod" && network !== "devnet") || networkId !== 0 ||
      gate.networkId !== networkId || !gate.registered || gate.escrowScriptHash !== vault.scriptHash ||
      vault.policyId !== vault.scriptHash || midnightGate.kind !== "script" || midnightGate.hash !== gate.scriptHash ||
      !hasBundledBlueprint() || deriveMidnightGate(gate).scriptHash !== gate.scriptHash) {
    throw new Error("The dispute does not match this deployment and its Midnight gate.");
  }
  return blake2b256Hex(canonicalJsonBytes({
    domain: DOMAIN, network, networkId, vaultPolicyId: vault.policyId, gateHash: gate.scriptHash,
    dealId, termsHash, txHash, outputIndex, evidenceRoot: status.evidenceRoot,
    buyerBps, sellerBps, rationaleDigest,
  }));
}

function publicFile({ buyerBps, sellerBps, rationaleDigest, midnightAttestation }: RulingFile): string {
  const { dealId, termsHash, actionCode, payloadHash, signatures } = midnightAttestation;
  return canonicalJson({
    domain: DOMAIN, buyerBps, sellerBps, rationaleDigest,
    midnightAttestation: {
      dealId, termsHash, actionCode, payloadHash,
      signatures: signatures.map(({ pkIndex, signatureHex }) => ({ pkIndex, signatureHex })),
    },
  });
}

export function verifyDisputeRuling(
  input: ParsedEscrowUtxo, deployment: EscrowDeployment, text: string,
): VerifiedDisputeRuling {
  const { threshold, attestorPks } = deployment.midnightGate;
  let file: RulingFile;
  try {
    if (text.length > MAX_RULING_FILE_BYTES || utf8ToBytes(text).length > MAX_RULING_FILE_BYTES) throw new Error();
    file = JSON.parse(text);
    const a = file.midnightAttestation;
    if (!Number.isInteger(file.buyerBps) || !Number.isInteger(file.sellerBps) || !digest(file.rationaleDigest) ||
        !digest(a.dealId) || !digest(a.termsHash) || !digest(a.payloadHash) || a.actionCode !== ACTION_DISPUTE_VERDICT ||
        !Array.isArray(a.signatures) || a.signatures.length < threshold || a.signatures.length > attestorPks.length ||
        !a.signatures.every(s => Number.isInteger(s.pkIndex) && typeof s.signatureHex === "string" &&
          /^[a-f0-9]{128}$/.test(s.signatureHex)) || publicFile(file) !== text.trim()) {
      throw new Error();
    }
  } catch {
    throw new Error("Choose a signed dispute ruling JSON file up to 16 KiB.");
  }
  const { buyerBps, sellerBps, rationaleDigest, midnightAttestation } = file;
  const verdictHash = disputeVerdictHash(input, deployment, buyerBps, sellerBps, rationaleDigest);
  if (midnightAttestation.dealId !== input.datum.dealId || midnightAttestation.termsHash !== input.datum.termsHash ||
      !verifyVerdictAttestation(
        { ...midnightAttestation, networkId: deployment.networkId },
        { buyerBps, sellerBps, verdictHashHex: verdictHash }, attestorPks, threshold,
      ).valid) {
    throw new Error("The ruling signatures do not authorize this dispute and split.");
  }
  return { buyerBps, sellerBps, verdictHash, midnightAttestation };
}

export function encodeDisputeRuling(
  input: ParsedEscrowUtxo, deployment: EscrowDeployment, buyerBps: number, sellerBps: number,
  rationaleDigest: string, midnightAttestation: MidnightAttestation & { readonly verdictTxId?: string },
): string {
  const { proofStatus, mode, verdictTxId } = midnightAttestation;
  const hasLedgerReceipt = proofStatus === "live-proof-server" && mode === "live" &&
    typeof verdictTxId === "string" && /^00[a-f0-9]{64}$/.test(verdictTxId);
  if ((!hasLedgerReceipt && proofStatus !== "compact-runtime-verified") ||
      midnightAttestation.circuitName !== "commitVerdict" || !digest(midnightAttestation.midnightCommitmentHex) ||
      midnightAttestation.networkId !== deployment.networkId ||
      midnightAttestation.messageHashHex !== buildMidnightGateMessageHex(midnightAttestation)) {
    throw new Error("A verified Compact verdict for this network is required.");
  }
  const text = publicFile({ buyerBps, sellerBps, rationaleDigest, midnightAttestation });
  verifyDisputeRuling(input, deployment, text);
  return text;
}
