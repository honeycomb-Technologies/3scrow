import { credentialFromAddress, credentialsEqual, type EscrowDatum } from "3scrow-off-chain";
import type { DeploymentLoadState } from "./deployment.js";
import type { DemoRole, UnifiedDeal, WalletConnectionState } from "./domain.js";

export type DealParties = Pick<EscrowDatum, "buyer" | "seller" | "arbiter" | "broker">;

export function walletRole(datum: DealParties, wallet: WalletConnectionState, deployment: DeploymentLoadState) {
  if (wallet.status !== "connected" || wallet.networkId !== 0) return null;
  for (const role of ["buyer", "seller", "arbiter"] as const) {
    if (canActAs({ datum }, role, wallet, deployment)) return role;
  }
  return datum.broker && credentialsEqual(credentialFromAddress(datum.broker.address), wallet.credential)
    ? "broker" : null;
}

export function canActAs(
  deal: { datum: DealParties },
  role: DemoRole,
  wallet: WalletConnectionState,
  deployment: DeploymentLoadState,
): boolean {
  if (wallet.status !== "connected" || wallet.networkId !== 0) return false;
  const target = deal.datum[role];
  if (credentialsEqual(wallet.credential, target)) return true;
  if (role !== "arbiter" || target.kind !== "script" || wallet.credential.kind !== "key") return false;
  const panel = deployment.status === "loaded" && deployment.deployment.multisigArbiter;
  const hash = wallet.credential.hash.toLowerCase();
  return !!panel && panel.scriptHash.toLowerCase() === target.hash.toLowerCase()
    && panel.members.some(member => member.toLowerCase() === hash);
}

export function dealTiming(deal: UnifiedDeal, now: number) {
  const { status, milestones, currentMilestone, inspectionPeriodMs, disputeTimeoutMs } = deal.datum;
  const deadline = milestones[currentMilestone]?.deadline;
  const deadlinePassed = deadline !== undefined && now >= deadline;
  const inspectionEndsAt = status.kind === "Funded" && status.deliveredAt !== null
    ? status.deliveredAt + inspectionPeriodMs : null;
  const fallbackAt = status.kind === "Disputed" ? status.disputedAt + disputeTimeoutMs : null;
  return {
    inspectionEndsAt,
    deadlinePassed,
    canRefund: status.kind === "Funded" && status.deliveredAt === null && deadlinePassed,
    canAutoRelease: inspectionEndsAt !== null && now >= inspectionEndsAt,
    canFallback: fallbackAt !== null && now >= fallbackAt,
  };
}

type Step = { label: string; party?: "buyer" | "seller" };

export function nextDealStep(deal: UnifiedDeal, timing: ReturnType<typeof dealTiming>): Step {
  if (deal.settledOutcome) return { label: "Closed" };
  const { status } = deal.datum;
  if (status.kind === "AwaitingFunding") {
    return timing.deadlinePassed ? { label: "Cancel expired deal" } : { label: "Buyer to fund", party: "buyer" };
  }
  if (status.kind === "Disputed") {
    return { label: timing.canFallback ? "Fallback available" : "Arbiter to review" };
  }
  if (timing.canRefund) return { label: "Refund available", party: "buyer" };
  if (timing.canAutoRelease) return { label: "Seller can release", party: "seller" };
  return status.deliveredAt === null
    ? { label: "Seller to deliver", party: "seller" }
    : { label: "Buyer to review", party: "buyer" };
}
