import { Fragment, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Loader2 } from "lucide-react";
import {
  BPS_DENOMINATOR,
  calcFinalSplit,
  calcMilestoneSplit,
  calcMutualSplit,
  credentialsEqual,
  type EscrowConfig,
  requiredRemainder,
  vestedQuantity,
} from "3scrow-off-chain";
import { decryptBundleWithViewingKey } from "3scrow-midnight";

import { describeStablecoin, type DeploymentLoadState } from "../lib/deployment.js";
import type {
  AppMode,
  DemoRole,
  UnifiedDeal,
  UnifiedVestingHoldback,
  WalletConnectionState,
} from "../lib/domain.js";
import {
  cardanoscanTxUrl,
  formatBps,
  formatDuration,
  formatRelativeCountdown,
  formatTokenAmount,
  formatUsd,
  shortenHex,
} from "../lib/fees.js";

export interface DealDashboardProps {
  readonly appMode: AppMode;
  readonly demoRole: DemoRole;
  readonly onChangeDemoRole: (role: DemoRole) => void;
  readonly onResetDemoSandbox: () => Promise<void>;
  readonly walletState: WalletConnectionState;
  readonly deploymentState: DeploymentLoadState;
  readonly protocolConfig: EscrowConfig;
  readonly deals: readonly UnifiedDeal[];
  readonly holdbacks: readonly UnifiedVestingHoldback[];
  readonly busyAction: string | null;
  readonly chainError: string | null;
  readonly onOpenCreate: () => void;
  readonly onInspectPrivacy: (dealId: string) => void;
  readonly onOpenDisputeRoom: (dealId: string) => void;
  readonly onFundDeal: (dealId: string) => Promise<void>;
  readonly onCancelUnfunded: (dealId: string) => Promise<void>;
  readonly onMarkDelivered: (dealId: string, artifactNote: string) => Promise<void>;
  readonly onApproveMilestone: (dealId: string) => Promise<void>;
  readonly onApproveFinal: (dealId: string) => Promise<void>;
  readonly onAutoRelease: (dealId: string) => Promise<void>;
  readonly onRaiseDispute: (
    dealId: string,
    payload: {
      readonly summary: string;
      readonly narrative: string;
      readonly attachmentName?: string;
    },
  ) => Promise<void>;
  readonly onMutualOverride: (
    dealId: string,
    params: { readonly buyerBps: number; readonly sellerBps: number },
  ) => Promise<void>;
  readonly pendingPartialTx: {
    readonly dealId: string;
    readonly action: string;
    readonly partialTxHex: string;
    readonly missingCount: number;
  } | null;
  readonly onCosignPartialTx: (partialTxHex: string) => Promise<void>;
  readonly onClearPendingPartialTx: () => void;
  readonly onTimeoutRefund: (dealId: string) => Promise<void>;
  readonly onArbiterTimeoutFallback: (dealId: string) => Promise<void>;
  readonly onClaimHoldback: (holdbackId: string) => Promise<void>;
  readonly onCancelHoldback: (holdbackId: string) => Promise<void>;
}

type InlineDrawer =
  | { readonly kind: "deliver"; readonly dealId: string }
  | { readonly kind: "dispute"; readonly dealId: string }
  | { readonly kind: "mutual"; readonly dealId: string }
  | null;

function resolveDealStatus(deal: UnifiedDeal): {
  readonly label: string;
  readonly dotClass: string;
} {
  if (deal.settledOutcome) {
    return {
      label: deal.settledOutcome.kind === "Cancelled" ? "Cancelled" : "Settled",
      dotClass: "bg-zinc-400",
    };
  }
  switch (deal.datum.status.kind) {
    case "AwaitingFunding":
      return { label: "Awaiting funding", dotClass: "bg-amber-500" };
    case "Funded":
      return deal.datum.status.deliveredAt !== null
        ? { label: "Delivered", dotClass: "bg-zinc-950" }
        : { label: "Funded", dotClass: "bg-emerald-600" };
    case "Disputed":
      return { label: "Disputed", dotClass: "bg-red-600" };
    default: {
      const _exhaustive: never = deal.datum.status;
      throw new Error(`Unhandled status: ${String(_exhaustive)}`);
    }
  }
}

function summarizeTerms(deal: UnifiedDeal): string {
  const items: string[] = [];
  if (deal.datum.requireMidnightKyc) items.push("KYC");
  if (deal.datum.holdbackBps > 0) items.push(`${formatBps(deal.datum.holdbackBps)} holdback`);
  if (deal.datum.broker) items.push(`${formatBps(deal.datum.broker.feeBps)} broker`);
  return items.length > 0 ? items.join(" · ") : "Standard";
}

export function DealDashboard(props: DealDashboardProps) {
  const [expandedDealId, setExpandedDealId] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<InlineDrawer>(null);
  const [deliveryNote, setDeliveryNote] = useState("Signed handover receipt");
  const [disputeSummary, setDisputeSummary] = useState("Deliverable variance");
  const [disputeNarrative, setDisputeNarrative] = useState(
    "Attached inspection record documenting acceptance discrepancy.",
  );
  const [disputeAttachment, setDisputeAttachment] = useState("Inspection-Report.pdf");
  const [mutualBuyerBps, setMutualBuyerBps] = useState(5000);
  const [cosignInput, setCosignInput] = useState("");
  const [copiedPartial, setCopiedPartial] = useState(false);
  const [decryptedTitles, setDecryptedTitles] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    const run = async () => {
      const next: Record<string, string> = {};
      for (const deal of props.deals) {
        if (!deal.privateVault) continue;
        try {
          const opened = await decryptBundleWithViewingKey(
            deal.privateVault.bundle,
            deal.privateVault.viewingKeys.buyer,
          );
          next[deal.dealId] = opened.terms.title;
        } catch {
          // Keep public redacted identifier if viewing key cannot decrypt.
        }
      }
      if (active) setDecryptedTitles(next);
    };
    void run();
    return () => {
      active = false;
    };
  }, [props.deals]);

  const activeDeals = props.deals.filter((d) => !d.settledOutcome);
  const disputedDeals = activeDeals.filter((d) => d.datum.status.kind === "Disputed");
  const totalTvl = activeDeals.reduce((sum, d) => sum + d.remainingStablecoin, 0n);
  const totalVestingLocked = props.holdbacks.reduce(
    (sum, h) => sum + h.currentLockedAmount,
    0n,
  );

  const canActAs = (
    deal: UnifiedDeal,
    role: "buyer" | "seller" | "arbiter",
  ): boolean => {
    if (props.appMode === "demo") {
      return props.demoRole === role;
    }
    if (props.walletState.status !== "connected") return false;
    const target =
      role === "buyer"
        ? deal.datum.buyer
        : role === "seller"
          ? deal.datum.seller
          : deal.datum.arbiter;
    if (credentialsEqual(props.walletState.credential, target)) return true;
    if (
      role === "arbiter" &&
      deal.datum.arbiter.kind === "script" &&
      props.walletState.credential.kind === "key" &&
      props.deploymentState.status === "loaded" &&
      props.deploymentState.deployment.multisigArbiter &&
      props.deploymentState.deployment.multisigArbiter.scriptHash.toLowerCase() ===
        deal.datum.arbiter.hash.toLowerCase()
    ) {
      const connectedHash = props.walletState.credential.hash.toLowerCase();
      return props.deploymentState.deployment.multisigArbiter.members.some(
        (m) => m.toLowerCase() === connectedHash,
      );
    }
    return false;
  };

  return (
    <div className="space-y-10">
      {/* Flat Hairline KPI Strip */}
      <section className="grid grid-cols-2 border-b border-zinc-200 pb-7 lg:grid-cols-4 lg:divide-x lg:divide-zinc-200">
        <div className="pr-6">
          <div className="text-xs text-zinc-500">Vault TVL</div>
          <div className="mt-1.5 font-mono text-2xl font-medium tracking-tight tabular-nums text-zinc-950">
            {formatUsd(totalTvl)}
          </div>
          <div className="mt-1 text-xs text-zinc-400">
            {activeDeals.length} active {activeDeals.length === 1 ? "deal" : "deals"}
          </div>
        </div>

        <div className="pl-0 pr-6 lg:pl-6">
          <div className="text-xs text-zinc-500">Protocol fee</div>
          <div className="mt-1.5 font-mono text-2xl font-medium tracking-tight tabular-nums text-zinc-950">
            {formatBps(props.protocolConfig.protocolFeeBps)}
          </div>
          <div className="mt-1 text-xs text-zinc-400">vs. 2.40% wire escrow</div>
        </div>

        <div className="mt-6 pr-6 lg:mt-0 lg:pl-6">
          <div className="text-xs text-zinc-500">Disputes</div>
          <div
            className={`mt-1.5 font-mono text-2xl font-medium tracking-tight tabular-nums ${
              disputedDeals.length > 0 ? "text-red-600" : "text-zinc-950"
            }`}
          >
            {disputedDeals.length}
          </div>
          <div className="mt-1 text-xs text-zinc-400">
            {disputedDeals.length > 0 ? "Requires ruling" : "None active"}
          </div>
        </div>

        <div className="mt-6 lg:mt-0 lg:pl-6">
          <div className="text-xs text-zinc-500">Vesting holdbacks</div>
          <div className="mt-1.5 font-mono text-2xl font-medium tracking-tight tabular-nums text-zinc-950">
            {formatUsd(totalVestingLocked)}
          </div>
          <div className="mt-1 text-xs text-zinc-400">
            {props.holdbacks.length} {props.holdbacks.length === 1 ? "lock" : "locks"}
          </div>
        </div>
      </section>

      {props.chainError && props.appMode === "live" && (
        <div className="border-l-2 border-red-600 pl-3 text-xs text-red-700">
          {props.chainError}
        </div>
      )}

      {props.appMode === "live" && props.deploymentState.status === "pre-deploy" && (
        <div className="border-l-2 border-amber-500 pl-3 text-xs text-zinc-600">
          {props.deploymentState.reason}. Switch to Sandbox in the header to test without a manifest.
        </div>
      )}

      {/* Deals Hairline Table */}
      <section>
        <div className="mb-4 flex items-center justify-between">
          <h1 className="text-sm font-semibold text-zinc-950">Deals</h1>
          <button
            type="button"
            onClick={props.onOpenCreate}
            className="rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800"
          >
            New deal
          </button>
        </div>

        {props.deals.length === 0 ? (
          <div className="border-y border-zinc-200 py-12 text-center text-xs text-zinc-500">
            No escrow deals found.{" "}
            <button
              type="button"
              onClick={props.onOpenCreate}
              className="font-medium text-zinc-950 underline underline-offset-4"
            >
              Create one
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto border-t border-zinc-200">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-zinc-200 text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                  <th className="py-2.5 pr-4 font-medium">Deal</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="hidden py-2.5 pr-4 font-medium sm:table-cell">Milestones</th>
                  <th className="hidden py-2.5 pr-4 font-medium md:table-cell">Terms</th>
                  <th className="py-2.5 pr-4 text-right font-medium">Locked</th>
                  <th className="w-6 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {props.deals.map((deal) => {
                  const status = resolveDealStatus(deal);
                  const coin = describeStablecoin(
                    deal.datum.stablecoin,
                    props.deploymentState.defaults,
                  );
                  const isExpanded = expandedDealId === deal.dealId;
                  const releasedCount = deal.datum.milestones.filter((m) => m.released).length;
                  const title =
                    decryptedTitles[deal.dealId] ?? `Deal #${deal.dealId.slice(0, 8)}`;

                  const isBuyer = canActAs(deal, "buyer");
                  const isSeller = canActAs(deal, "seller");
                  const isArbiter = canActAs(deal, "arbiter");
                  const isDelivered =
                    deal.datum.status.kind === "Funded" &&
                    deal.datum.status.deliveredAt !== null;
                  const isFinalMilestone =
                    deal.datum.currentMilestone >= deal.datum.milestones.length - 1;
                  const activeMilestone = deal.datum.milestones[deal.datum.currentMilestone];
                  const busyThis =
                    props.busyAction !== null && props.busyAction.endsWith(`:${deal.dealId}`);

                  const milestonePreview = activeMilestone
                    ? isFinalMilestone
                      ? calcFinalSplit(
                          deal.remainingStablecoin > 0n
                            ? deal.remainingStablecoin
                            : activeMilestone.amount,
                          deal.datum.protocolFeeBps,
                          deal.datum.broker,
                          deal.datum.holdbackBps,
                        )
                      : calcMilestoneSplit(
                          activeMilestone.amount,
                          deal.datum.protocolFeeBps,
                          deal.datum.broker,
                        )
                    : null;

                  const inspectionEndsAt =
                    deal.datum.status.kind === "Funded" && deal.datum.status.deliveredAt !== null
                      ? deal.datum.status.deliveredAt + deal.datum.inspectionPeriodMs
                      : null;

                  const disputeFallback =
                    deal.datum.status.kind === "Disputed"
                      ? {
                          wasDelivered: deal.datum.status.wasDelivered,
                          timeoutAt: deal.datum.status.disputedAt + deal.datum.disputeTimeoutMs,
                          split: calcMutualSplit(
                            deal.remainingStablecoin,
                            deal.datum.protocolFeeBps,
                            deal.datum.broker,
                            deal.datum.status.wasDelivered ? 5_000 : BPS_DENOMINATOR,
                          ),
                        }
                      : null;

                  const lockedAmount = deal.settledOutcome
                    ? deal.datum.totalAmount
                    : deal.remainingStablecoin > 0n
                      ? deal.remainingStablecoin
                      : deal.datum.totalAmount;

                  return (
                    <Fragment key={deal.dealId}>
                      <tr
                        onClick={() =>
                          setExpandedDealId((cur) =>
                            cur === deal.dealId ? null : deal.dealId,
                          )
                        }
                        className={`cursor-pointer transition-colors ${
                          isExpanded ? "bg-zinc-50/80" : "hover:bg-zinc-50/70"
                        }`}
                      >
                        <td className="py-3.5 pr-4">
                          <div className="font-medium text-zinc-950">{title}</div>
                          <div className="mt-0.5 font-mono text-[11px] text-zinc-400">
                            {shortenHex(deal.dealId, 8, 6)}
                          </div>
                        </td>
                        <td className="py-3.5 pr-4">
                          <span className="inline-flex items-center gap-2 text-xs text-zinc-700">
                            <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} />
                            {status.label}
                          </span>
                        </td>
                        <td className="hidden py-3.5 pr-4 font-mono text-xs tabular-nums text-zinc-600 sm:table-cell">
                          {releasedCount} / {deal.datum.milestones.length}
                        </td>
                        <td className="hidden py-3.5 pr-4 text-xs text-zinc-500 md:table-cell">
                          {summarizeTerms(deal)}
                        </td>
                        <td className="py-3.5 pr-4 text-right font-mono text-xs font-medium tabular-nums text-zinc-950">
                          {formatTokenAmount(lockedAmount, coin.symbol)}
                        </td>
                        <td className="py-3.5 text-right text-zinc-400">
                          {isExpanded ? (
                            <ChevronDown className="ml-auto h-4 w-4 text-zinc-700" />
                          ) : (
                            <ChevronRight className="ml-auto h-4 w-4" />
                          )}
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-zinc-50/50">
                          <td colSpan={6} className="px-0 py-6">
                            <div className="grid grid-cols-1 gap-8 px-4 lg:grid-cols-12">
                              {/* Left: Milestones + Actions */}
                              <div className="space-y-5 lg:col-span-7">
                                <div>
                                  <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                                    Milestones
                                  </div>
                                  <div className="divide-y divide-zinc-200 border-y border-zinc-200 bg-white">
                                    {deal.datum.milestones.map((m, idx) => {
                                      const isCurrent =
                                        !deal.settledOutcome &&
                                        !m.released &&
                                        idx === deal.datum.currentMilestone;
                                      return (
                                        <div
                                          key={`${deal.dealId}-m-${idx}`}
                                          className="flex items-center justify-between gap-4 px-3.5 py-2.5 text-xs"
                                        >
                                          <div className="flex items-center gap-3">
                                            <span className="font-mono text-[11px] text-zinc-400">
                                              {idx + 1}
                                            </span>
                                            <div>
                                              <span
                                                className={
                                                  m.released
                                                    ? "text-zinc-400 line-through"
                                                    : isCurrent
                                                      ? "font-medium text-zinc-950"
                                                      : "text-zinc-700"
                                                }
                                              >
                                                Milestone {idx + 1}
                                                {idx === deal.datum.milestones.length - 1
                                                  ? " (final)"
                                                  : ""}
                                              </span>
                                              <span className="ml-2 font-mono text-[11px] text-zinc-400">
                                                Due {new Date(m.deadline).toLocaleDateString()}
                                              </span>
                                            </div>
                                          </div>
                                          <div className="font-mono tabular-nums text-zinc-900">
                                            {formatTokenAmount(m.amount, coin.symbol)}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>

                                {inspectionEndsAt && !deal.settledOutcome && (
                                  <div className="flex items-center justify-between border-l-2 border-zinc-950 pl-3 text-xs text-zinc-600">
                                    <span>
                                      Delivery hash{" "}
                                      <code className="font-mono text-zinc-900">
                                        {shortenHex(
                                          deal.datum.status.kind === "Funded" &&
                                            deal.datum.status.deliveryHash
                                            ? deal.datum.status.deliveryHash
                                            : "",
                                          8,
                                          6,
                                        )}
                                      </code>
                                    </span>
                                    <span className="font-mono tabular-nums text-zinc-500">
                                      Auto-release {formatRelativeCountdown(inspectionEndsAt)}
                                    </span>
                                  </div>
                                )}

                                {disputeFallback && !deal.settledOutcome && (
                                  <div className="flex items-center justify-between border-l-2 border-red-600 pl-3 text-xs text-zinc-700">
                                    <span>
                                      Arbiter timeout fallback:{" "}
                                      {disputeFallback.wasDelivered
                                        ? "50/50 split"
                                        : "100% buyer refund"}
                                    </span>
                                    <span className="font-mono tabular-nums text-zinc-500">
                                      {formatRelativeCountdown(disputeFallback.timeoutAt)}
                                    </span>
                                  </div>
                                )}

                                {/* Actions */}
                                {!deal.settledOutcome ? (
                                  <div className="space-y-3 pt-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      {deal.datum.status.kind === "AwaitingFunding" && (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => void props.onFundDeal(deal.dealId)}
                                            disabled={busyThis || !isBuyer}
                                            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            {busyThis && (
                                              <Loader2 className="h-3 w-3 animate-spin" />
                                            )}
                                            {deal.datum.requireMidnightKyc
                                              ? "Fund with KYC"
                                              : "Fund deal"}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              void props.onCancelUnfunded(deal.dealId)
                                            }
                                            disabled={busyThis || (!isBuyer && !isSeller)}
                                            className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            Cancel
                                          </button>
                                        </>
                                      )}

                                      {deal.datum.status.kind === "Funded" && (
                                        <>
                                          {!isDelivered && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setDrawer((cur) =>
                                                  cur?.kind === "deliver" &&
                                                  cur.dealId === deal.dealId
                                                    ? null
                                                    : { kind: "deliver", dealId: deal.dealId },
                                                )
                                              }
                                              disabled={busyThis || !isSeller}
                                              className="rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
                                            >
                                              Mark delivered
                                            </button>
                                          )}

                                          {!isFinalMilestone ? (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void props.onApproveMilestone(deal.dealId)
                                              }
                                              disabled={busyThis || !isBuyer}
                                              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
                                            >
                                              {busyThis && (
                                                <Loader2 className="h-3 w-3 animate-spin" />
                                              )}
                                              Approve milestone {deal.datum.currentMilestone + 1}
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void props.onApproveFinal(deal.dealId)
                                              }
                                              disabled={busyThis || !isBuyer}
                                              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
                                            >
                                              {busyThis && (
                                                <Loader2 className="h-3 w-3 animate-spin" />
                                              )}
                                              Approve final release
                                            </button>
                                          )}

                                          {isDelivered && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void props.onAutoRelease(deal.dealId)
                                              }
                                              disabled={busyThis || !isSeller}
                                              className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-35"
                                            >
                                              Auto-release
                                            </button>
                                          )}

                                          <button
                                            type="button"
                                            onClick={() =>
                                              setDrawer((cur) =>
                                                cur?.kind === "mutual" &&
                                                cur.dealId === deal.dealId
                                                  ? null
                                                  : { kind: "mutual", dealId: deal.dealId },
                                              )
                                            }
                                            disabled={busyThis || (!isBuyer && !isSeller)}
                                            className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            Mutual split
                                          </button>

                                          {!isDelivered && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void props.onTimeoutRefund(deal.dealId)
                                              }
                                              disabled={busyThis || !isBuyer}
                                              className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-35"
                                            >
                                              Timeout refund
                                            </button>
                                          )}

                                          <button
                                            type="button"
                                            onClick={() =>
                                              setDrawer((cur) =>
                                                cur?.kind === "dispute" &&
                                                cur.dealId === deal.dealId
                                                  ? null
                                                  : { kind: "dispute", dealId: deal.dealId },
                                              )
                                            }
                                            disabled={busyThis || (!isBuyer && !isSeller)}
                                            className="px-2 py-1.5 text-xs text-red-600 transition hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            Dispute
                                          </button>
                                        </>
                                      )}

                                      {deal.datum.status.kind === "Disputed" && (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              props.onOpenDisputeRoom(deal.dealId)
                                            }
                                            className="rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800"
                                          >
                                            {isArbiter ? "Rule in dispute room" : "Open dispute"}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setDrawer((cur) =>
                                                cur?.kind === "mutual" &&
                                                cur.dealId === deal.dealId
                                                  ? null
                                                  : { kind: "mutual", dealId: deal.dealId },
                                              )
                                            }
                                            disabled={busyThis || (!isBuyer && !isSeller)}
                                            className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            Mutual split
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              void props.onArbiterTimeoutFallback(deal.dealId)
                                            }
                                            disabled={busyThis || (!isBuyer && !isSeller)}
                                            className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            Timeout fallback
                                          </button>
                                        </>
                                      )}
                                    </div>

                                    {props.appMode === "live" &&
                                      props.walletState.status !== "connected" && (
                                        <p className="text-[11px] text-zinc-400">
                                          Connect the party wallet to sign transactions on Preprod.
                                        </p>
                                      )}

                                    {/* Inline Drawers */}
                                    {drawer?.kind === "deliver" &&
                                      drawer.dealId === deal.dealId && (
                                        <div className="flex flex-col gap-2 border-t border-zinc-200 pt-3 sm:flex-row">
                                          <input
                                            type="text"
                                            value={deliveryNote}
                                            onChange={(e) => setDeliveryNote(e.target.value)}
                                            placeholder="Delivery artifact note"
                                            className="flex-1 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                                          />
                                          <button
                                            type="button"
                                            onClick={async () => {
                                              await props.onMarkDelivered(
                                                deal.dealId,
                                                deliveryNote,
                                              );
                                              setDrawer(null);
                                            }}
                                            className="rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
                                          >
                                            Commit delivery
                                          </button>
                                        </div>
                                      )}

                                    {drawer?.kind === "dispute" &&
                                      drawer.dealId === deal.dealId && (
                                        <div className="space-y-2 border-t border-zinc-200 pt-3">
                                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                            <input
                                              type="text"
                                              value={disputeSummary}
                                              onChange={(e) => setDisputeSummary(e.target.value)}
                                              placeholder="Dispute summary"
                                              className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                                            />
                                            <input
                                              type="text"
                                              value={disputeAttachment}
                                              onChange={(e) =>
                                                setDisputeAttachment(e.target.value)
                                              }
                                              placeholder="Attachment filename"
                                              className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                                            />
                                          </div>
                                          <textarea
                                            rows={2}
                                            value={disputeNarrative}
                                            onChange={(e) => setDisputeNarrative(e.target.value)}
                                            placeholder="Private evidence for arbiter"
                                            className="w-full rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                                          />
                                          <div className="flex justify-end gap-2">
                                            <button
                                              type="button"
                                              onClick={() => setDrawer(null)}
                                              className="px-2.5 py-1 text-xs text-zinc-500 hover:text-zinc-900"
                                            >
                                              Cancel
                                            </button>
                                            <button
                                              type="button"
                                              onClick={async () => {
                                                await props.onRaiseDispute(deal.dealId, {
                                                  summary: disputeSummary,
                                                  narrative: disputeNarrative,
                                                  attachmentName: disputeAttachment,
                                                });
                                                setDrawer(null);
                                              }}
                                              className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                                            >
                                              Submit dispute
                                            </button>
                                          </div>
                                        </div>
                                      )}

                                    {drawer?.kind === "mutual" &&
                                      drawer.dealId === deal.dealId && (
                                        <div className="space-y-3 border-t border-zinc-200 pt-3">
                                          <div className="flex items-center justify-between font-mono text-xs text-zinc-700">
                                            <span>Buyer {(mutualBuyerBps / 100).toFixed(0)}%</span>
                                            <span>
                                              Seller {((10_000 - mutualBuyerBps) / 100).toFixed(0)}%
                                            </span>
                                          </div>
                                          <input
                                            type="range"
                                            min={0}
                                            max={10000}
                                            step={500}
                                            value={mutualBuyerBps}
                                            onChange={(e) =>
                                              setMutualBuyerBps(Number(e.target.value))
                                            }
                                            className="w-full accent-zinc-950"
                                          />
                                          <div className="flex justify-end gap-2">
                                            <button
                                              type="button"
                                              onClick={() => setDrawer(null)}
                                              className="px-2.5 py-1 text-xs text-zinc-500 hover:text-zinc-900"
                                            >
                                              Cancel
                                            </button>
                                            <button
                                              type="button"
                                              onClick={async () => {
                                                await props.onMutualOverride(deal.dealId, {
                                                  buyerBps: mutualBuyerBps,
                                                  sellerBps: 10_000 - mutualBuyerBps,
                                                });
                                                if (props.appMode === "demo") setDrawer(null);
                                              }}
                                              className="rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
                                            >
                                              {props.appMode === "live"
                                                ? "Sign split"
                                                : "Confirm split"}
                                            </button>
                                          </div>

                                          {props.appMode === "live" &&
                                            props.pendingPartialTx &&
                                            props.pendingPartialTx.dealId === deal.dealId && (
                                              <div className="space-y-2 border-t border-zinc-200 pt-3">
                                                <div className="flex items-center justify-between text-xs">
                                                  <span className="font-medium text-zinc-900">
                                                    Partial CBOR ({props.pendingPartialTx.missingCount}{" "}
                                                    signature needed)
                                                  </span>
                                                  <div className="flex items-center gap-3">
                                                    <button
                                                      type="button"
                                                      onClick={async () => {
                                                        try {
                                                          await navigator.clipboard.writeText(
                                                            props.pendingPartialTx!.partialTxHex,
                                                          );
                                                          setCopiedPartial(true);
                                                          setTimeout(
                                                            () => setCopiedPartial(false),
                                                            1500,
                                                          );
                                                        } catch {}
                                                      }}
                                                      className="font-medium text-zinc-950 hover:underline"
                                                    >
                                                      {copiedPartial ? "Copied" : "Copy CBOR"}
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={props.onClearPendingPartialTx}
                                                      className="text-zinc-400 hover:text-zinc-800"
                                                    >
                                                      Dismiss
                                                    </button>
                                                  </div>
                                                </div>
                                                <textarea
                                                  readOnly
                                                  rows={2}
                                                  value={props.pendingPartialTx.partialTxHex}
                                                  className="w-full rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 font-mono text-[11px] text-zinc-600"
                                                />
                                              </div>
                                            )}

                                          {props.appMode === "live" && (
                                            <div className="space-y-2 border-t border-zinc-200 pt-3">
                                              <label className="block text-xs text-zinc-500">
                                                Counterparty co-sign (paste partial tx CBOR)
                                              </label>
                                              <div className="flex gap-2">
                                                <input
                                                  type="text"
                                                  value={cosignInput}
                                                  onChange={(e) => setCosignInput(e.target.value)}
                                                  placeholder="84a400..."
                                                  className="flex-1 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                                                />
                                                <button
                                                  type="button"
                                                  disabled={
                                                    props.busyAction === "cosign" ||
                                                    cosignInput.trim().length < 40
                                                  }
                                                  onClick={async () => {
                                                    await props.onCosignPartialTx(cosignInput);
                                                    setCosignInput("");
                                                    setDrawer(null);
                                                  }}
                                                  className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-950 hover:bg-zinc-50 disabled:opacity-35"
                                                >
                                                  Co-sign &amp; submit
                                                </button>
                                              </div>
                                            </div>
                                          )}
                                        </div>
                                      )}
                                  </div>
                                ) : (
                                  <div className="text-xs text-zinc-600">
                                    {deal.settledOutcome.summary}
                                  </div>
                                )}
                              </div>

                              {/* Right: Atomic Payout Ledger + On-Chain Metadata */}
                              <div className="space-y-5 lg:col-span-5 lg:border-l lg:border-zinc-200 lg:pl-7">
                                {!deal.settledOutcome && milestonePreview && (
                                  <div>
                                    <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                                      {isFinalMilestone
                                        ? "Final payout split"
                                        : `Milestone ${deal.datum.currentMilestone + 1} split`}
                                    </div>
                                    <dl className="space-y-1.5 font-mono text-xs tabular-nums">
                                      <div className="flex justify-between text-zinc-600">
                                        <dt>Protocol ({formatBps(deal.datum.protocolFeeBps)})</dt>
                                        <dd>
                                          {formatTokenAmount(
                                            milestonePreview.protocolFee,
                                            coin.symbol,
                                          )}
                                        </dd>
                                      </div>
                                      {deal.datum.broker && (
                                        <div className="flex justify-between text-zinc-600">
                                          <dt>
                                            Broker ({formatBps(deal.datum.broker.feeBps)})
                                          </dt>
                                          <dd>
                                            {formatTokenAmount(
                                              milestonePreview.brokerFee,
                                              coin.symbol,
                                            )}
                                          </dd>
                                        </div>
                                      )}
                                      {"holdbackAmount" in milestonePreview ? (
                                        <>
                                          {milestonePreview.holdbackAmount > 0n && (
                                            <div className="flex justify-between text-zinc-600">
                                              <dt>
                                                Vesting ({formatBps(deal.datum.holdbackBps)})
                                              </dt>
                                              <dd>
                                                {formatTokenAmount(
                                                  milestonePreview.holdbackAmount,
                                                  coin.symbol,
                                                )}
                                              </dd>
                                            </div>
                                          )}
                                          <div className="flex justify-between border-t border-zinc-200 pt-2 font-medium text-zinc-950">
                                            <dt>Seller net</dt>
                                            <dd>
                                              {formatTokenAmount(
                                                milestonePreview.immediateSeller,
                                                coin.symbol,
                                              )}
                                            </dd>
                                          </div>
                                        </>
                                      ) : (
                                        <div className="flex justify-between border-t border-zinc-200 pt-2 font-medium text-zinc-950">
                                          <dt>Seller net</dt>
                                          <dd>
                                            {formatTokenAmount(
                                              milestonePreview.sellerNet,
                                              coin.symbol,
                                            )}
                                          </dd>
                                        </div>
                                      )}
                                    </dl>
                                  </div>
                                )}

                                <dl className="space-y-1.5 border-t border-zinc-200 pt-4 text-xs">
                                  <div className="flex justify-between gap-4">
                                    <dt className="text-zinc-400">Terms hash</dt>
                                    <dd className="font-mono text-[11px] text-zinc-700">
                                      {shortenHex(deal.datum.termsHash, 10, 8)}
                                    </dd>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <dt className="text-zinc-400">Inspection</dt>
                                    <dd className="font-mono text-[11px] text-zinc-700">
                                      {formatDuration(deal.datum.inspectionPeriodMs)}
                                    </dd>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <dt className="text-zinc-400">Dispute timeout</dt>
                                    <dd className="font-mono text-[11px] text-zinc-700">
                                      {formatDuration(deal.datum.disputeTimeoutMs)}
                                    </dd>
                                  </div>
                                </dl>

                                <div className="flex flex-wrap items-center gap-4 border-t border-zinc-200 pt-3 text-xs">
                                  {deal.source === "live" && (
                                    <a
                                      href={cardanoscanTxUrl(deal.txHash)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex items-center gap-1 text-zinc-600 transition hover:text-zinc-950"
                                    >
                                      <span>Cardanoscan</span>
                                      <ExternalLink className="h-3 w-3" />
                                    </a>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => props.onInspectPrivacy(deal.dealId)}
                                    className="text-zinc-600 transition hover:text-zinc-950"
                                  >
                                    Privacy view
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => props.onOpenDisputeRoom(deal.dealId)}
                                    className="text-zinc-600 transition hover:text-zinc-950"
                                  >
                                    Dispute room
                                  </button>
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Vesting Holdbacks Hairline Table */}
      {props.holdbacks.length > 0 && (
        <section>
          <h2 className="mb-4 text-sm font-semibold text-zinc-950">Vesting holdbacks</h2>
          <div className="overflow-x-auto border-t border-zinc-200">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-zinc-200 text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                  <th className="py-2.5 pr-4 font-medium">Lock</th>
                  <th className="hidden py-2.5 pr-4 font-medium md:table-cell">Vested</th>
                  <th className="hidden py-2.5 pr-4 font-medium sm:table-cell">End date</th>
                  <th className="py-2.5 pr-4 text-right font-medium">Locked</th>
                  <th className="hidden py-2.5 pr-4 text-right font-medium sm:table-cell">
                    Claimable
                  </th>
                  <th className="py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {props.holdbacks.map((holdback) => {
                  const asset = holdback.datum.vesting[0];
                  if (!asset) return null;
                  const coin = describeStablecoin(
                    { policyId: asset.policyId, assetName: asset.assetName },
                    props.deploymentState.defaults,
                  );
                  const now = Date.now();
                  const vested = vestedQuantity(
                    asset.total,
                    holdback.datum.startTime,
                    holdback.datum.endTime,
                    now,
                  );
                  const remainder = requiredRemainder(holdback.datum, now)[0]?.total ?? 0n;
                  const claimableNow =
                    holdback.currentLockedAmount > remainder
                      ? holdback.currentLockedAmount - remainder
                      : 0n;
                  const pct = asset.total > 0n ? Number((vested * 100n) / asset.total) : 0;
                  const busyHoldback =
                    props.busyAction === `vesting-claim:${holdback.id}` ||
                    props.busyAction === `vesting-cancel:${holdback.id}`;

                  return (
                    <tr key={holdback.id} className="hover:bg-zinc-50/70">
                      <td className="py-3.5 pr-4">
                        <div className="font-medium text-zinc-950">
                          {holdback.dealTitle ?? `Holdback ${shortenHex(holdback.txHash, 6, 4)}`}
                        </div>
                        {holdback.source === "live" && (
                          <a
                            href={cardanoscanTxUrl(holdback.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-zinc-900"
                          >
                            {shortenHex(holdback.txHash, 6, 4)}#{holdback.outputIndex}
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </td>
                      <td className="hidden py-3.5 pr-4 md:table-cell">
                        <div className="flex items-center gap-2.5">
                          <div className="h-1 w-16 overflow-hidden bg-zinc-200">
                            <div
                              className="h-full bg-zinc-950"
                              style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                            />
                          </div>
                          <span className="font-mono text-xs tabular-nums text-zinc-600">
                            {pct}%
                          </span>
                        </div>
                      </td>
                      <td className="hidden py-3.5 pr-4 font-mono text-xs tabular-nums text-zinc-500 sm:table-cell">
                        {new Date(holdback.datum.endTime).toLocaleDateString()}
                      </td>
                      <td className="py-3.5 pr-4 text-right font-mono text-xs tabular-nums text-zinc-900">
                        <div>{formatTokenAmount(holdback.currentLockedAmount, coin.symbol)}</div>
                        <div className="mt-0.5 text-[11px] text-emerald-700 sm:hidden">
                          {formatTokenAmount(claimableNow, coin.symbol)} vested
                        </div>
                      </td>
                      <td className="hidden py-3.5 pr-4 text-right font-mono text-xs tabular-nums text-emerald-700 sm:table-cell">
                        {formatTokenAmount(claimableNow, coin.symbol)}
                      </td>
                      <td className="py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-3 text-xs">
                          <button
                            type="button"
                            onClick={() => void props.onClaimHoldback(holdback.id)}
                            disabled={busyHoldback || claimableNow <= 0n}
                            className="font-medium text-zinc-950 transition hover:underline disabled:cursor-not-allowed disabled:text-zinc-300"
                          >
                            Claim
                          </button>
                          <button
                            type="button"
                            onClick={() => void props.onCancelHoldback(holdback.id)}
                            disabled={busyHoldback}
                            className="text-zinc-500 transition hover:text-zinc-950 disabled:opacity-35"
                          >
                            Cancel
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
