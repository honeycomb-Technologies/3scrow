import { canonicalJson } from "3scrow-midnight";
import {
  credentialsEqual, openDisputeEvidence,
  type Credential, type ParsedEscrowUtxo, type SealedDisputeEvidence,
} from "3scrow-off-chain";
import type { UnifiedDeal } from "./domain.js";

export type RulingInput =
  | { readonly buyerBps: number; readonly sellerBps: number; readonly rationale: string }
  | { readonly signedFile: string };

export function currentDisputeInput(
  deal: UnifiedDeal, current: ParsedEscrowUtxo | undefined, status: "AwaitingFunding" | "Funded" | "Disputed",
) {
  if (!current || deal.source !== "live" || !deal.parsedUtxo || deal.settledOutcome ||
    current.txHash !== deal.txHash || current.outputIndex !== deal.outputIndex ||
    current.datum.dealId !== deal.dealId || current.datum.termsHash !== deal.datum.termsHash ||
    current.datum.status.kind !== status || canonicalJson(current.datum.status) !== canonicalJson(deal.datum.status) ||
    current.remainingStablecoin !== deal.remainingStablecoin || current.lovelace !== deal.lovelace ||
    current.utxo.output.plutusData !== deal.parsedUtxo.utxo.output.plutusData) {
    throw new Error("This deal changed. Sync and review the latest terms before signing.");
  }
  return current;
}

export async function reviewOpening(
  input: ParsedEscrowUtxo, file: SealedDisputeEvidence, credential: Credential,
) {
  const { evidence, evidenceRoot } = await openDisputeEvidence(input, file.fileText, file.code);
  if (input.datum.status.kind !== "Funded" || file.evidenceRoot !== evidenceRoot) {
    throw new Error("The opening evidence changed. Verify the saved file again.");
  }
  const raisedBy = evidence.submittedBy;
  if (!credentialsEqual(credential, input.datum[raisedBy])) {
    throw new Error("Connect the wallet that prepared this statement.");
  }
  return { raisedBy, evidenceRoot };
}

export type ArbitrationBackup = { readonly fileText: string; readonly code: string };

export function downloadCaseFile(fileText: string, dealId: string, type: "evidence" | "arbitration") {
  const url = URL.createObjectURL(new Blob([fileText], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "3scrow-" + type + "-" + dealId.slice(0, 12) + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
