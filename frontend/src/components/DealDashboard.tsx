import { useEffect, useState } from "react";
import {
  AlertOctagon,
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  FileCheck2,
  Handshake,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Scale,
  Send,
  Shield,
  ShieldAlert,
  Timer,
  Undo2,
  UserCheck,
  Vault,
  XCircle,
} from "lucide-react";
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

function resolveDealStageIndex(deal: UnifiedDeal): number {
  if (deal.settledOutcome) return 3;
  if (deal.datum.status.kind === "AwaitingFunding") return 0;
  if (deal.datum.status.kind === "Disputed") return 3;
  if (deal.datum.status.deliveredAt !== null) return 2;
  return 1;
}

function getStatusBadge(deal: UnifiedDeal): {
  readonly label: string;
  readonly classes: string;
} {
  if (deal.settledOutcome) {
    return {
      label: deal.settledOutcome.kind === "Cancelled" ? "Cancelled" : "Settled",
      classes: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    };
  }
  switch (deal.datum.status.kind) {
    case "AwaitingFunding":
      return {
        label: "Awaiting Funding",
        classes: "border-amber-500/40 bg-amber-500/15 text-amber-300",
      };
    case "Funded":
      return deal.datum.status.deliveredAt !== null
        ? {
            label: "Delivered · Inspecting",
            classes: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
          }
        : {
            label: "Funded · In Progress",
            classes: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
          };
    case "Disputed":
      return {
        label: deal.datum.status.wasDelivered
          ? "Disputed · Post-Delivery"
          : "Disputed · Pre-Delivery",
        classes: "border-red-500/40 bg-red-500/15 text-red-300",
      };
    default: {
      const _exhaustive: never = deal.datum.status;
      throw new Error(`Unhandled status: ${String(_exhaustive)}`);
    }
  }
}

export function DealDashboard(props: DealDashboardProps) {
  const [drawer, setDrawer] = useState<InlineDrawer>(null);
  const [deliveryNote, setDeliveryNote] = useState(
    "Verified production artifact bundle + signed handover receipt",
  );
  const [disputeSummary, setDisputeSummary] = useState(
    "Deliverable variance identified during inspection window",
  );
  const [disputeNarrative, setDisputeNarrative] = useState(
    "Attached inspection audit documenting acceptance criteria discrepancy. Requesting proportional adjustment under governing NDA.",
  );
  const [disputeAttachment, setDisputeAttachment] = useState("Inspection-Report-2026.pdf");
  const [mutualBuyerBps, setMutualBuyerBps] = useState(5000);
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
          // Keep public redacted label if key cannot decrypt.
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
    return credentialsEqual(props.walletState.credential, target);
  };

  return (
    <div className="space-y-6">
      {/* Mode Context & KPI Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-50">
            Escrow Settlement Ledger
          </h1>
          <p className="text-xs text-slate-400">
            Non-custodial Cardano Plutus V3 state machine paired with Midnight depth-4 Merkle ZK privacy proofs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {props.appMode === "demo" && (
            <>
              <div className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0f151e] p-1 text-xs">
                <span className="px-2 text-[11px] font-medium text-slate-500">
                  Acting Role:
                </span>
                {(["buyer", "seller", "arbiter"] as const).map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => props.onChangeDemoRole(role)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition ${
                      props.demoRole === role
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {role}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void props.onResetDemoSandbox()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0f151e] px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:text-slate-100"
                title="Reset interactive sandbox deals"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Demo
              </button>
            </>
          )}

          <button
            type="button"
            onClick={props.onOpenCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
          >
            <Plus className="h-3.5 w-3.5" />
            New Escrow Deal
          </button>
        </div>
      </div>

      {props.chainError && props.appMode === "live" && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <div className="font-semibold text-amber-100">Preprod Query Notice</div>
            <p className="mt-0.5 text-amber-200/90">{props.chainError}</p>
          </div>
        </div>
      )}

      {props.appMode === "live" && props.deploymentState.status === "pre-deploy" && (
        <div className="rounded-xl border border-slate-800 bg-[#0f151e] p-5 text-xs text-slate-300">
          <div className="font-semibold text-slate-100">
            Live Preprod Manifest Pending Sync
          </div>
          <p className="mt-1 leading-relaxed text-slate-400">
            {props.deploymentState.reason}. You can already mint live Preprod{" "}
            <code className="text-emerald-300">tUSDCx</code> in the Faucet bar above, or switch to{" "}
            <strong className="text-slate-200">Sandbox Demo</strong> in the top bar to walk through the complete Cardano + Midnight lifecycle immediately.
          </p>
        </div>
      )}

      {/* Institutional KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          {
            label: "Escrow Vault TVL",
            value: formatUsd(totalTvl),
            sub: `${activeDeals.length} active vault UTxO${activeDeals.length === 1 ? "" : "s"}`,
            accent: "text-emerald-300",
          },
          {
            label: "Protocol Fee Rate",
            value: formatBps(props.protocolConfig.protocolFeeBps),
            sub: "vs. 2.40%–2.60% on Escrow.com",
            accent: "text-slate-100",
          },
          {
            label: "Active Disputes",
            value: String(disputedDeals.length),
            sub: "Midnight selective-disclosure arbitration",
            accent: disputedDeals.length > 0 ? "text-red-300" : "text-slate-100",
          },
          {
            label: "Vesting Holdbacks",
            value: formatUsd(totalVestingLocked),
            sub: `${props.holdbacks.length} ContractsLibrary Linear Vesting lock${props.holdbacks.length === 1 ? "" : "s"}`,
            accent: "text-indigo-300",
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-xl border border-slate-800/90 bg-[#0f151e] p-4"
          >
            <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              {kpi.label}
            </div>
            <div className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${kpi.accent}`}>
              {kpi.value}
            </div>
            <div className="mt-1 text-[11px] text-slate-500">{kpi.sub}</div>
          </div>
        ))}
      </div>

      {/* Active & Recent Deals List */}
      <div className="space-y-4">
        {props.deals.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-[#0f151e]/60 p-10 text-center">
            <Vault className="mx-auto h-8 w-8 text-slate-600" />
            <h3 className="mt-3 text-sm font-semibold text-slate-200">
              No active escrow deals on this view
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              Launch a new milestone escrow deal with Midnight encrypted NDA terms and optional Linear Vesting holdbacks.
            </p>
            <button
              type="button"
              onClick={props.onOpenCreate}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Create First Deal
            </button>
          </div>
        ) : (
          props.deals.map((deal) => {
            const badge = getStatusBadge(deal);
            const stageIdx = resolveDealStageIndex(deal);
            const coin = describeStablecoin(
              deal.datum.stablecoin,
              props.deploymentState.defaults,
            );
            const activeMilestone = deal.datum.milestones[deal.datum.currentMilestone];
            const isFinalMilestone =
              deal.datum.currentMilestone === deal.datum.milestones.length - 1;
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

            const isBuyer = canActAs(deal, "buyer");
            const isSeller = canActAs(deal, "seller");
            const isArbiter = canActAs(deal, "arbiter");
            const isDisputed = deal.datum.status.kind === "Disputed";
            const isFunded = deal.datum.status.kind === "Funded";
            const isDelivered =
              deal.datum.status.kind === "Funded" && deal.datum.status.deliveredAt !== null;
            const title =
              decryptedTitles[deal.dealId] ??
              `Confidential Escrow Deal #${deal.dealId.slice(0, 8)}`;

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

            const busyThis =
              props.busyAction !== null && props.busyAction.endsWith(`:${deal.dealId}`);

            return (
              <article
                key={deal.dealId}
                className="overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0f151e] transition hover:border-slate-700/90"
              >
                {/* Deal Header */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800/80 px-5 py-4">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badge.classes}`}
                      >
                        {badge.label}
                      </span>
                      {deal.datum.requireMidnightKyc && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-300">
                          <UserCheck className="h-3 w-3" />
                          Midnight ZK-KYC
                        </span>
                      )}
                      {deal.datum.holdbackBps > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800/70 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                          <Timer className="h-3 w-3 text-emerald-400" />
                          {formatBps(deal.datum.holdbackBps)} Vesting Holdback
                        </span>
                      )}
                      {deal.datum.broker && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800/70 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                          <Handshake className="h-3 w-3 text-slate-400" />
                          Broker {formatBps(deal.datum.broker.feeBps)}
                        </span>
                      )}
                    </div>

                    <h2 className="truncate text-base font-semibold text-slate-50">
                      {title}
                    </h2>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-400">
                      <span>
                        Deal ID:{" "}
                        <span className="text-slate-200">{shortenHex(deal.dealId, 10, 6)}</span>
                      </span>
                      <span className="text-slate-700">·</span>
                      <span>
                        terms_hash:{" "}
                        <span className="text-indigo-300">
                          {shortenHex(deal.datum.termsHash, 10, 6)}
                        </span>
                      </span>
                      {deal.source === "live" && (
                        <>
                          <span className="text-slate-700">·</span>
                          <a
                            href={cardanoscanTxUrl(deal.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-300 hover:underline"
                          >
                            UTxO on Cardanoscan
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Deal Valuation & Quick Inspector Links */}
                  <div className="flex flex-col items-end gap-2">
                    <div className="text-right">
                      <div className="font-mono text-xl font-semibold tabular-nums text-slate-50">
                        {formatTokenAmount(deal.datum.totalAmount, coin.symbol)}
                      </div>
                      <div className="font-mono text-[11px] tabular-nums text-slate-400">
                        Locked in Vault:{" "}
                        <span className="text-emerald-300">
                          {formatTokenAmount(deal.remainingStablecoin, coin.symbol)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => props.onInspectPrivacy(deal.dealId)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-200 transition hover:bg-indigo-500/20"
                      >
                        <Eye className="h-3 w-3" />
                        Cardano vs. Midnight
                      </button>
                      {(isDisputed || isFunded) && (
                        <button
                          type="button"
                          onClick={() => props.onOpenDisputeRoom(deal.dealId)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800"
                        >
                          <Scale className="h-3 w-3" />
                          Dispute Room
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* State-Machine Stepper */}
                <div className="border-b border-slate-800/60 bg-[#0b1017] px-5 py-3">
                  <div className="grid grid-cols-4 gap-2">
                    {[
                      "1. Awaiting Funding",
                      "2. Funded Vault",
                      "3. Delivered / Inspecting",
                      isDisputed && !deal.settledOutcome ? "4. Disputed" : "4. Settled",
                    ].map((stepLabel, idx) => {
                      const done = idx < stageIdx || Boolean(deal.settledOutcome);
                      const current = idx === stageIdx && !deal.settledOutcome;
                      const isDisputeStep = idx === 3 && isDisputed && !deal.settledOutcome;
                      return (
                        <div key={stepLabel} className="space-y-1.5">
                          <div
                            className={`h-1.5 rounded-full transition ${
                              isDisputeStep
                                ? "bg-red-500"
                                : done
                                  ? "bg-emerald-500"
                                  : current
                                    ? "bg-cyan-400"
                                    : "bg-slate-800"
                            }`}
                          />
                          <div
                            className={`text-[11px] font-medium ${
                              isDisputeStep
                                ? "text-red-300"
                                : done || current
                                  ? "text-slate-200"
                                  : "text-slate-500"
                            }`}
                          >
                            {stepLabel}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Body: Milestones + Settlement Split Preview */}
                <div className="grid grid-cols-1 gap-5 p-5 lg:grid-cols-12">
                  {/* Milestones Breakdown */}
                  <div className="space-y-2.5 lg:col-span-7">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      <span>
                        Milestones ({deal.datum.milestones.filter((m) => m.released).length}/
                        {deal.datum.milestones.length} released)
                      </span>
                      <span className="font-mono font-normal normal-case text-slate-400">
                        Active M{deal.datum.currentMilestone + 1} Deadline:{" "}
                        <span className="text-slate-200">
                          {activeMilestone
                            ? new Date(activeMilestone.deadline).toLocaleDateString()
                            : "N/A"}
                        </span>{" "}
                        · Inspect: {formatDuration(deal.datum.inspectionPeriodMs)}
                      </span>
                    </div>

                    <div className="space-y-2">
                      {deal.datum.milestones.map((milestone, idx) => {
                        const isActive =
                          !deal.settledOutcome &&
                          idx === deal.datum.currentMilestone &&
                          !milestone.released;
                        return (
                          <div
                            key={`${deal.dealId}-m-${idx}`}
                            className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 ${
                              milestone.released
                                ? "border-emerald-500/20 bg-emerald-500/5"
                                : isActive
                                  ? "border-slate-700 bg-[#131b26]"
                                  : "border-slate-800/70 bg-[#0b1017]"
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              {milestone.released ? (
                                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                              ) : isActive ? (
                                <ArrowRight className="h-4 w-4 shrink-0 text-cyan-400" />
                              ) : (
                                <Clock className="h-4 w-4 shrink-0 text-slate-600" />
                              )}
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-100">
                                  <span>Milestone {idx + 1}</span>
                                  {idx === deal.datum.milestones.length - 1 && (
                                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                      Final
                                    </span>
                                  )}
                                  {isActive && isDelivered && (
                                    <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] text-cyan-300">
                                      Inspection active
                                    </span>
                                  )}
                                  <span className="font-mono text-[10px] font-normal text-slate-400">
                                    Due {new Date(milestone.deadline).toLocaleDateString()}
                                  </span>
                                </div>
                                <div className="truncate font-mono text-[10px] text-slate-500">
                                  spec_hash: {shortenHex(milestone.specHash, 12, 8)}
                                </div>
                              </div>
                            </div>
                            <div className="shrink-0 font-mono text-xs font-semibold tabular-nums text-slate-200">
                              {formatTokenAmount(milestone.amount, coin.symbol)}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {inspectionEndsAt && !deal.settledOutcome && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/25 bg-cyan-500/10 px-3 py-2 text-[11px] text-cyan-200">
                        <span className="flex items-center gap-1.5">
                          <Clock className="h-3.5 w-3.5 text-cyan-400" />
                          Delivery Hash anchored:{" "}
                          <code className="font-mono">
                            {shortenHex(
                              deal.datum.status.kind === "Funded" && deal.datum.status.deliveryHash
                                ? deal.datum.status.deliveryHash
                                : "",
                              10,
                              6,
                            )}
                          </code>
                        </span>
                        <span className="font-mono">
                          Auto-release: {formatRelativeCountdown(inspectionEndsAt)}
                        </span>
                      </div>
                    )}

                    {/* Fair Arbiter-Timeout Fallback Rule (wasDelivered-aware) */}
                    {disputeFallback && !deal.settledOutcome && (
                      <div className="space-y-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-[11px] text-red-100">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                          <span className="flex items-center gap-1.5">
                            <Shield className="h-3.5 w-3.5 text-red-300" />
                            Arbiter Timeout Fallback (
                            {disputeFallback.wasDelivered
                              ? "wasDelivered = true -> 50/50 Split"
                              : "wasDelivered = false -> 100% Buyer Refund"}
                            )
                          </span>
                          <span className="font-mono text-[10px] font-normal text-red-200/90">
                            {formatRelativeCountdown(disputeFallback.timeoutAt)}
                          </span>
                        </div>
                        <p className="text-red-200/85">
                          {disputeFallback.wasDelivered
                            ? `Post-delivery dispute: if Arbiter does not rule within ${formatDuration(deal.datum.disputeTimeoutMs)}, either party can trigger a fair 50/50 fallback (Buyer ${formatTokenAmount(disputeFallback.split.buyerShare, coin.symbol)}, Seller net ${formatTokenAmount(disputeFallback.split.sellerNet, coin.symbol)}).`
                            : `Pre-delivery dispute: if Arbiter does not rule within ${formatDuration(deal.datum.disputeTimeoutMs)}, either party can trigger a 100% Buyer refund (${formatTokenAmount(disputeFallback.split.buyerShare, coin.symbol)}, 0% fees).`}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Exact Split / Payout Preview + Snapshotted Deal Terms */}
                  <div className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800/80 bg-[#0b1017] p-4 lg:col-span-5">
                    {deal.settledOutcome ? (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                          <CheckCircle2 className="h-4 w-4" />
                          Deal Terminal Settlement ({deal.settledOutcome.kind})
                        </div>
                        <p className="text-xs leading-relaxed text-slate-300">
                          {deal.settledOutcome.summary}
                        </p>
                        <div className="font-mono text-[11px] text-slate-500">
                          Tx: {shortenHex(deal.settledOutcome.txHash, 14, 10)}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          {isFinalMilestone
                            ? "Final Release Atomic Split Preview"
                            : `Milestone ${deal.datum.currentMilestone + 1} Atomic Split Preview`}
                        </div>

                        {milestonePreview && (
                          <div className="space-y-1.5 font-mono text-xs tabular-nums">
                            <div className="flex justify-between text-slate-300">
                              <span>Protocol Fee ({formatBps(deal.datum.protocolFeeBps)})</span>
                              <span>
                                {formatTokenAmount(milestonePreview.protocolFee, coin.symbol)}
                              </span>
                            </div>
                            {deal.datum.broker && (
                              <div className="flex justify-between text-slate-300">
                                <span>Broker Split ({formatBps(deal.datum.broker.feeBps)})</span>
                                <span>
                                  {formatTokenAmount(milestonePreview.brokerFee, coin.symbol)}
                                </span>
                              </div>
                            )}
                            {"holdbackAmount" in milestonePreview ? (
                              <>
                                {milestonePreview.holdbackAmount > 0n && (
                                  <div className="flex justify-between text-indigo-300">
                                    <span>
                                      Linear Vesting Holdback ({formatBps(deal.datum.holdbackBps)})
                                    </span>
                                    <span>
                                      {formatTokenAmount(
                                        milestonePreview.holdbackAmount,
                                        coin.symbol,
                                      )}
                                    </span>
                                  </div>
                                )}
                                <div className="flex justify-between border-t border-slate-800 pt-1.5 font-semibold text-emerald-300">
                                  <span>Seller Immediate Net</span>
                                  <span>
                                    {formatTokenAmount(
                                      milestonePreview.immediateSeller,
                                      coin.symbol,
                                    )}
                                  </span>
                                </div>
                              </>
                            ) : (
                              <div className="flex justify-between border-t border-slate-800 pt-1.5 font-semibold text-emerald-300">
                                <span>Seller Net Payout</span>
                                <span>
                                  {formatTokenAmount(milestonePreview.sellerNet, coin.symbol)}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Immutable Snapshotted Deal Terms */}
                    <div className="space-y-1.5 border-t border-slate-800/80 pt-2.5 text-[11px]">
                      <div className="font-semibold uppercase tracking-wider text-slate-400">
                        Snapshotted Datum Terms
                      </div>
                      <div className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[10px] text-slate-400">
                        <span>
                          Fee:{" "}
                          <strong className="text-slate-200">
                            {formatBps(deal.datum.protocolFeeBps)}
                          </strong>
                        </span>
                        <span>
                          Dispute Timeout:{" "}
                          <strong className="text-slate-200">
                            {formatDuration(deal.datum.disputeTimeoutMs)}
                          </strong>
                        </span>
                        <span className="col-span-2 truncate">
                          Fee Treasury:{" "}
                          <strong className="text-slate-300">
                            {shortenHex(deal.datum.feeTreasury, 14, 8)}
                          </strong>
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Every payout carries a Plutus V3 <code className="text-slate-300">PayoutTag</code> inline datum defeating double-satisfaction.
                      </div>
                    </div>
                  </div>
                </div>

                {/* Role-Aware Lifecycle Actions Bar */}
                {!deal.settledOutcome && (
                  <div className="border-t border-slate-800/80 bg-[#0b1017] px-5 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {deal.datum.status.kind === "AwaitingFunding" && (
                          <>
                            <button
                              type="button"
                              onClick={() => void props.onFundDeal(deal.dealId)}
                              disabled={busyThis || !isBuyer}
                              title={
                                !isBuyer
                                  ? "Switch acting role to Buyer (or connect Buyer wallet)"
                                  : undefined
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {busyThis ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Lock className="h-3.5 w-3.5" />
                              )}
                              {deal.datum.requireMidnightKyc
                                ? "Fund with Midnight ZK-KYC"
                                : "Fund Escrow Vault"}
                            </button>

                            <button
                              type="button"
                              onClick={() => void props.onCancelUnfunded(deal.dealId)}
                              disabled={busyThis || (!isBuyer && !isSeller)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <XCircle className="h-3.5 w-3.5 text-slate-400" />
                              Cancel Unfunded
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
                                    cur?.kind === "deliver" && cur.dealId === deal.dealId
                                      ? null
                                      : { kind: "deliver", dealId: deal.dealId },
                                  )
                                }
                                disabled={busyThis || !isSeller}
                                title={
                                  !isSeller
                                    ? "Switch acting role to Seller (or connect Seller wallet)"
                                    : undefined
                                }
                                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <Send className="h-3.5 w-3.5" />
                                Mark Delivered
                              </button>
                            )}

                            {!isFinalMilestone ? (
                              <button
                                type="button"
                                onClick={() => void props.onApproveMilestone(deal.dealId)}
                                disabled={busyThis || !isBuyer}
                                title={!isBuyer ? "Switch acting role to Buyer" : undefined}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {busyThis ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <FileCheck2 className="h-3.5 w-3.5" />
                                )}
                                Approve Milestone {deal.datum.currentMilestone + 1}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void props.onApproveFinal(deal.dealId)}
                                disabled={busyThis || !isBuyer}
                                title={!isBuyer ? "Switch acting role to Buyer" : undefined}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {busyThis ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <FileCheck2 className="h-3.5 w-3.5" />
                                )}
                                {deal.datum.holdbackBps > 0
                                  ? "Approve Final + Lock Vesting"
                                  : "Approve Final Release"}
                              </button>
                            )}

                            {isDelivered && (
                              <button
                                type="button"
                                onClick={() => void props.onAutoRelease(deal.dealId)}
                                disabled={busyThis || !isSeller}
                                title={!isSeller ? "Switch acting role to Seller" : undefined}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <Timer className="h-3.5 w-3.5" />
                                Auto-Release
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                setDrawer((cur) =>
                                  cur?.kind === "dispute" && cur.dealId === deal.dealId
                                    ? null
                                    : { kind: "dispute", dealId: deal.dealId },
                                )
                              }
                              disabled={busyThis || (!isBuyer && !isSeller)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-200 transition hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <AlertOctagon className="h-3.5 w-3.5" />
                              Raise Dispute
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                setDrawer((cur) =>
                                  cur?.kind === "mutual" && cur.dealId === deal.dealId
                                    ? null
                                    : { kind: "mutual", dealId: deal.dealId },
                                )
                              }
                              disabled={busyThis || (!isBuyer && !isSeller)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Handshake className="h-3.5 w-3.5" />
                              Mutual Override
                            </button>

                            {!isDelivered && (
                              <button
                                type="button"
                                onClick={() => void props.onTimeoutRefund(deal.dealId)}
                                disabled={busyThis || !isBuyer}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/40 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <Undo2 className="h-3.5 w-3.5" />
                                Timeout Refund
                              </button>
                            )}
                          </>
                        )}

                        {deal.datum.status.kind === "Disputed" && (
                          <>
                            <button
                              type="button"
                              onClick={() => props.onOpenDisputeRoom(deal.dealId)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
                            >
                              <Scale className="h-3.5 w-3.5" />
                              {isArbiter
                                ? "Open Arbiter Dispute Room"
                                : "Inspect Evidence & Dispute Room"}
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                setDrawer((cur) =>
                                  cur?.kind === "mutual" && cur.dealId === deal.dealId
                                    ? null
                                    : { kind: "mutual", dealId: deal.dealId },
                                )
                              }
                              disabled={busyThis || (!isBuyer && !isSeller)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Handshake className="h-3.5 w-3.5" />
                              Mutual Override
                            </button>

                            <button
                              type="button"
                              onClick={() => void props.onArbiterTimeoutFallback(deal.dealId)}
                              disabled={busyThis || (!isBuyer && !isSeller)}
                              title={
                                !isBuyer && !isSeller
                                  ? "Switch acting role to Buyer or Seller"
                                  : undefined
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/40 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Shield className="h-3.5 w-3.5" />
                              {deal.datum.status.wasDelivered
                                ? "Arbiter Timeout 50/50 Split"
                                : "Arbiter Timeout Refund (100%)"}
                            </button>
                          </>
                        )}
                      </div>

                      <div className="text-[11px] text-slate-500">
                        {props.appMode === "demo"
                          ? `Role: ${props.demoRole.toUpperCase()} (switch above to test other parties)`
                          : isBuyer
                            ? "Connected as Buyer"
                            : isSeller
                              ? "Connected as Seller"
                              : isArbiter
                                ? "Connected as Arbiter"
                                : "Observer View"}
                      </div>
                    </div>

                    {/* Inline Action Drawers */}
                    {drawer?.kind === "deliver" && drawer.dealId === deal.dealId && (
                      <div className="mt-3 flex flex-col gap-2.5 rounded-xl border border-cyan-500/30 bg-[#090d12] p-3.5 sm:flex-row sm:items-end">
                        <div className="flex-1 space-y-1">
                          <label className="text-[11px] font-medium text-cyan-200">
                            Private Delivery Artifact / Receipt Note (authenticated with Seller secret)
                          </label>
                          <input
                            type="text"
                            value={deliveryNote}
                            onChange={(e) => setDeliveryNote(e.target.value)}
                            className="w-full rounded-lg border border-slate-700 bg-[#0f151e] px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await props.onMarkDelivered(deal.dealId, deliveryNote);
                            setDrawer(null);
                          }}
                          className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500"
                        >
                          Commit Delivery Hash
                        </button>
                      </div>
                    )}

                    {drawer?.kind === "dispute" && drawer.dealId === deal.dealId && (
                      <div className="mt-3 space-y-2.5 rounded-xl border border-red-500/30 bg-[#090d12] p-4">
                        <div className="text-xs font-semibold text-red-200">
                          Raise Dispute &amp; Seal Private Evidence (AES-256-GCM strictly for Arbiter)
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <input
                            type="text"
                            value={disputeSummary}
                            onChange={(e) => setDisputeSummary(e.target.value)}
                            placeholder="Dispute headline"
                            className="rounded-lg border border-slate-700 bg-[#0f151e] px-3 py-2 text-xs text-slate-100 focus:border-red-500 focus:outline-none"
                          />
                          <input
                            type="text"
                            value={disputeAttachment}
                            onChange={(e) => setDisputeAttachment(e.target.value)}
                            placeholder="Attachment filename (SHA-256 hashed)"
                            className="rounded-lg border border-slate-700 bg-[#0f151e] px-3 py-2 text-xs text-slate-100 focus:border-red-500 focus:outline-none"
                          />
                        </div>
                        <textarea
                          rows={2}
                          value={disputeNarrative}
                          onChange={(e) => setDisputeNarrative(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#0f151e] px-3 py-2 text-xs text-slate-100 focus:border-red-500 focus:outline-none"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setDrawer(null)}
                            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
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
                            className="rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-red-500"
                          >
                            Encrypt Evidence &amp; Open Dispute
                          </button>
                        </div>
                      </div>
                    )}

                    {drawer?.kind === "mutual" && drawer.dealId === deal.dealId && (
                      <div className="mt-3 space-y-3 rounded-xl border border-slate-700 bg-[#090d12] p-4">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-100">
                            Mutual Override Split (Buyer + Seller Co-Signed Settlement)
                          </span>
                          <span className="font-mono text-emerald-300">
                            Buyer {(mutualBuyerBps / 100).toFixed(0)}% / Seller{" "}
                            {((10_000 - mutualBuyerBps) / 100).toFixed(0)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={10000}
                          step={500}
                          value={mutualBuyerBps}
                          onChange={(e) => setMutualBuyerBps(Number(e.target.value))}
                          className="w-full accent-emerald-500"
                        />
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setDrawer(null)}
                            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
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
                              setDrawer(null);
                            }}
                            className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500"
                          >
                            Execute Mutual Override
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      {/* ContractsLibrary Linear Vesting Indemnity Holdbacks Panel */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3.5">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              ContractsLibrary Linear Vesting Indemnity Holdbacks
            </h2>
            <p className="text-xs text-slate-400">
              Post-closing warranty reserves locked atomically on final escrow release. Seller claims continuously as time elapses; Buyer retains post-expiry recovery safety.
            </p>
          </div>
          <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 font-mono text-[11px] text-indigo-300">
            @contracts-library/meshjs · linear_vesting
          </span>
        </div>

        {props.holdbacks.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            No active Linear Vesting holdbacks found. Approve a final milestone with holdback % &gt; 0 to mint a live holdback UTxO.
          </p>
        ) : (
          <div className="mt-4 space-y-3">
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
                <div
                  key={holdback.id}
                  className="rounded-xl border border-slate-800 bg-[#0b1017] p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-semibold text-slate-100">
                        {holdback.dealTitle ??
                          `Linear Vesting Lock ${shortenHex(holdback.txHash, 10, 6)}`}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-400">
                        <span>Total: {formatTokenAmount(asset.total, coin.symbol)}</span>
                        <span>·</span>
                        <span>
                          Locked:{" "}
                          <span className="text-slate-200">
                            {formatTokenAmount(holdback.currentLockedAmount, coin.symbol)}
                          </span>
                        </span>
                        <span>·</span>
                        <span>
                          Claimable Now:{" "}
                          <span className="text-emerald-300">
                            {formatTokenAmount(claimableNow, coin.symbol)}
                          </span>
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void props.onClaimHoldback(holdback.id)}
                        disabled={busyHoldback || claimableNow <= 0n}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {busyHoldback ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        Claim Vested
                      </button>
                      <button
                        type="button"
                        onClick={() => void props.onCancelHoldback(holdback.id)}
                        disabled={busyHoldback}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 disabled:opacity-40"
                      >
                        Recovery Cancel
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 space-y-1.5">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all"
                        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap justify-between font-mono text-[10px] text-slate-500">
                      <span>Start: {new Date(holdback.datum.startTime).toLocaleDateString()}</span>
                      <span className="text-slate-300">{pct}% linearly vested</span>
                      <span>
                        Fully Vested: {new Date(holdback.datum.endTime).toLocaleDateString()} (
                        {formatRelativeCountdown(holdback.datum.endTime)})
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
