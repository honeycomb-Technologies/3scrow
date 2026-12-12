import { CosignSplitForm } from "./CosignSplitForm.js";
import type { CosignSplit, PendingPartial } from "../lib/cosign.js";
import { canActAs, dealTiming, nextDealStep } from "../lib/deal-actions.js";
import { Fragment, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Loader2, Plus, ArrowUpRight } from "lucide-react";
import {
  assetClassUnit,
  type AssetClass,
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
  cardanoscanAddressUrl,
  shortenHex,
} from "../lib/fees.js";

export interface DealDashboardProps {
  readonly walletState: WalletConnectionState;
  readonly attestorGate: string | null;
  readonly deploymentState: DeploymentLoadState;
  readonly protocolConfig: EscrowConfig;
  readonly deals: readonly UnifiedDeal[];
  readonly holdbacks: readonly UnifiedVestingHoldback[];
  readonly busyAction: string | null;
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
      readonly attachment?: File;
    },
  ) => Promise<void>;
  readonly onMutualOverride: (
    dealId: string,
    params: { readonly buyerBps: number; readonly sellerBps: number },
  ) => Promise<void>;
  readonly pendingPartialTx: PendingPartial | null;
  readonly onCosignPartialTx: CosignSplit;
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
  const [deliveryNote, setDeliveryNote] = useState("");
  const [disputeSummary, setDisputeSummary] = useState("");
  const [disputeNarrative, setDisputeNarrative] = useState("");
  const [disputeAttachment, setDisputeAttachment] = useState<File>();
  const [mutualBuyerBps, setMutualBuyerBps] = useState(5000);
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

  useEffect(() => {
    if (drawer?.kind !== "dispute") setDisputeAttachment(undefined);
  }, [drawer]);

  const busy = props.busyAction !== null;
  const activeDeals = props.deals.filter((d) => !d.settledOutcome);
  const disputedDeals = activeDeals.filter((d) => d.datum.status.kind === "Disputed");
  function balances(entries: readonly (readonly [AssetClass, bigint])[]) {
    const totals = new Map<string, { amount: bigint; symbol: string }>();
    for (const [asset, amount] of entries) {
      const key = assetClassUnit(asset).toLowerCase();
      const coin = describeStablecoin(asset, props.deploymentState.defaults);
      totals.set(key, { amount: (totals.get(key)?.amount ?? 0n) + amount, symbol: coin.symbol });
    }
    if (!totals.size) return "0";
    return Array.from(totals, ([key, { amount, symbol }]) => (
      <span key={key} className="block">
        {formatTokenAmount(amount, "").trim()}{" "}
        <span className="block text-xs font-normal tracking-normal text-zinc-600 lg:inline lg:text-sm">{symbol}</span>
      </span>
    ));
  }

  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const stats = [
    ["In escrow", balances(activeDeals.map(d => [d.datum.stablecoin, d.remainingStablecoin]))],
    ["Active deals", activeDeals.length],
    ["In dispute", disputedDeals.length],
    ["Held in vesting", balances(props.holdbacks.flatMap(h =>
      h.datum.vesting.length === 1 ? [[h.datum.vesting[0], h.currentLockedAmount] as const] : []
    ))],
  ] as const;

  return (
    <div className="space-y-9 sm:space-y-11">
      <section>
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div>
            <h1 className="text-3xl font-medium tracking-[-0.045em] sm:text-[40px] sm:leading-tight">
              Escrow overview
            </h1>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-zinc-600">
              Cardano Preprod contract balances. All amounts are test tokens.
            </p>
          </div>
          <div className="flex items-center gap-5 text-[13px] font-medium">
            {props.deploymentState.status === "loaded" && (
              <a href={cardanoscanAddressUrl(props.deploymentState.deployment.escrowVault.address)}
                target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 py-2 text-blue-700 hover:underline">
                View vault <ArrowUpRight size={15}/>
              </a>
            )}
            <button type="button" onClick={props.onOpenCreate}
              className="inline-flex h-11 items-center gap-2 bg-zinc-950 px-5 text-white hover:bg-zinc-800">
              <Plus size={16}/> New deal
            </button>
          </div>
        </div>
        <dl className="mt-7 grid grid-cols-2 gap-y-5 border-y border-zinc-200 py-5 sm:grid-cols-4 sm:divide-x sm:divide-zinc-200 sm:py-6">
          {stats.map(([label, value]) => (
            <div key={label} className="min-w-0 sm:pl-6 sm:first:pl-0">
              <dt className="text-[13px] text-zinc-600">{label}</dt>
              <dd className="mt-1 break-words text-2xl font-medium tabular-nums tracking-[-0.04em] lg:text-[28px]">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section>
        <div className="mb-4 flex items-baseline justify-between">
          <h2 className="text-xl font-medium tracking-tight">Deals</h2>
          <span className="text-xs text-zinc-500">
            New deals · {formatBps(props.protocolConfig.protocolFeeBps)} protocol fee
          </span>
        </div>

        {props.deals.length === 0 ? (
          <div className="border-y border-zinc-200 py-12 text-center text-sm text-zinc-600">
            No open deals in the Preprod vault.{" "}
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
                <tr className="border-b border-zinc-200 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                  <th className="py-2.5 pr-4 font-medium">Deal</th>
                  <th className="hidden py-2.5 pr-4 font-medium sm:table-cell">Status</th>
                  <th className="hidden py-2.5 pr-4 font-medium sm:table-cell">Milestones</th>
                  <th className="hidden py-2.5 pr-4 font-medium lg:table-cell">Terms</th>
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
                  const title = deal.kycCheckout?.plan.title ??
                    decryptedTitles[deal.dealId] ?? `Deal #${deal.dealId.slice(0, 8)}`;

                  const canAct = (role: DemoRole) => canActAs(deal, role, props.walletState, props.deploymentState);
                  const isBuyer = canAct("buyer");
                  const isSeller = canAct("seller");
                  const isArbiter = canAct("arbiter");
                  const isDelivered =
                    deal.datum.status.kind === "Funded" &&
                    deal.datum.status.deliveredAt !== null;
                  const isFinalMilestone =
                    deal.datum.currentMilestone >= deal.datum.milestones.length - 1;
                  const activeMilestone = deal.datum.milestones[deal.datum.currentMilestone];
                  const gate = deal.datum.midnightGate;
                  const kycBlocked = deal.datum.requireMidnightKyc && !deal.kycCheckout &&
                    (!deal.privateVault || gate.kind !== "script" || gate.hash !== props.attestorGate);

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

                  const timing = dealTiming(deal, now);
                  const { inspectionEndsAt } = timing;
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

                  const mutualPreview = drawer?.kind === "mutual" && drawer.dealId === deal.dealId
                    ? calcMutualSplit(deal.remainingStablecoin, deal.datum.protocolFeeBps, deal.datum.broker, mutualBuyerBps)
                    : null;
                  const lockedAmount = deal.settledOutcome ? 0n : deal.remainingStablecoin;
                  const { label: nextStep, party } = nextDealStep(deal, timing);
                  const nextWallet = party && !canAct(party) && deal.source === "live"
                    ? `the ${party} wallet ending ${deal.datum[`${party}Address`].slice(-4)}` : null;
                  const toggle = () => {
                    setExpandedDealId(isExpanded ? null : deal.dealId);
                    setDrawer(null);
                    setDisputeAttachment(undefined);
                    setMutualBuyerBps(5000);
                    setDeliveryNote("");
                    setDisputeSummary("");
                    setDisputeNarrative("");
                  };
                  return (
                    <Fragment key={deal.dealId}>
                      <tr onClick={toggle} className="cursor-pointer hover:bg-zinc-50">
                        <td className="py-4 pr-3 sm:w-[34%] sm:pr-6">
                          <button type="button" aria-expanded={isExpanded}
                            className="block break-words text-left text-[14px] font-medium leading-snug tracking-[-0.015em] text-zinc-950 hover:text-blue-700">
                            {title}
                          </button>
                          <div className="mt-1 text-xs text-zinc-500 sm:hidden">
                            {status.label} · {nextStep}
                          </div>
                          <a href={cardanoscanTxUrl(deal.txHash)}
                            target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()}
                            aria-label={`View transaction ${deal.txHash} output ${deal.outputIndex} on Cardanoscan`}
                            className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] text-blue-700 hover:underline">
                            {shortenHex(deal.txHash, 8, 6)}#{deal.outputIndex}
                            <ExternalLink className="size-3" />
                          </a>
                        </td>
                        <td className="hidden py-4 pr-4 sm:table-cell">
                          <div className="flex items-center gap-2 font-medium">
                            <span className={`size-1.5 rounded-full ${status.dotClass}`} />
                            {status.label}
                          </div>
                          <div className="mt-1 text-xs text-zinc-500">{nextStep}</div>
                        </td>
                        <td className="hidden py-4 pr-4 text-xs tabular-nums text-zinc-600 sm:table-cell">
                          {releasedCount} of {deal.datum.milestones.length} released
                          <div className="mt-2 flex w-20 gap-0.5" aria-hidden="true">
                            {deal.datum.milestones.map((m, idx) => (
                              <span key={idx} className={`h-1 flex-1 ${m.released ? "bg-blue-700" : "bg-zinc-200"}`}/>
                            ))}
                          </div>
                        </td>
                        <td className="hidden py-4 pr-4 text-xs leading-relaxed text-zinc-600 lg:table-cell">
                          {summarizeTerms(deal)}
                        </td>
                        <td className="py-4 pr-2 text-right text-[13px] font-medium tabular-nums sm:pr-4">
                          {formatTokenAmount(lockedAmount, coin.symbol)}
                          {deal.datum.status.kind === "AwaitingFunding" && !deal.settledOutcome &&
                            <div className="text-xs font-normal text-zinc-500">{formatTokenAmount(deal.datum.totalAmount, coin.symbol)} due</div>}
                        </td>
                        <td className="w-5 py-4 text-right text-zinc-500">
                          {isExpanded ? <ChevronDown size={16}/> : <ChevronRight size={16}/>}
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-zinc-50/50">
                          <td colSpan={6} className="px-0 py-6">
                            <div className="grid grid-cols-1 gap-8 px-4 lg:grid-cols-12">
                              {/* Left: Milestones + Actions */}
                              <div className="space-y-5 lg:col-span-7">
                                <div>
                                  <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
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
                                            <span className="font-mono text-[11px] text-zinc-500">
                                              {idx + 1}
                                            </span>
                                            <div>
                                              <span
                                                className={
                                                  m.released
                                                    ? "text-zinc-500 line-through"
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
                                              <span className="ml-2 font-mono text-[11px] text-zinc-500">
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
                                            disabled={busy || kycBlocked || !isBuyer || timing.deadlinePassed}
                                            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            {props.busyAction === `fund:${deal.dealId}` && (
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
                                            disabled={busy || (!isBuyer && !isSeller)}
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
                                              disabled={busy || !isSeller || timing.deadlinePassed}
                                              className="rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
                                            >
                                              Mark delivered
                                            </button>
                                          )}

                                          {isDelivered && (!isFinalMilestone ? (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void props.onApproveMilestone(deal.dealId)
                                              }
                                              disabled={busy || kycBlocked || !isBuyer}
                                              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
                                            >
                                              {props.busyAction === `approve-m:${deal.dealId}` && (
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
                                              disabled={busy || kycBlocked || !isBuyer}
                                              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
                                            >
                                              {props.busyAction === `approve-final:${deal.dealId}` && (
                                                <Loader2 className="h-3 w-3 animate-spin" />
                                              )}
                                              Approve final release
                                            </button>
                                          ))}

                                          {timing.canAutoRelease && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void props.onAutoRelease(deal.dealId)
                                              }
                                              disabled={busy || kycBlocked || !isSeller}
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
                                            disabled={busy || (!isBuyer && !isSeller)}
                                            className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            Mutual split
                                          </button>

                                          {timing.canRefund && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void props.onTimeoutRefund(deal.dealId)
                                              }
                                              disabled={busy || !isBuyer}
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
                                            disabled={busy || !deal.privateVault || (!isBuyer && !isSeller)}
                                            title={deal.privateVault ? "Raise dispute" : "Requires private dispute evidence"}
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
                                            disabled={busy || (!isBuyer && !isSeller)}
                                            className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-35"
                                          >
                                            Mutual split
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              void props.onArbiterTimeoutFallback(deal.dealId)
                                            }
                                            disabled={busy || (!isBuyer && !isSeller) || !timing.canFallback}
                                            className="border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-700 disabled:opacity-35"
                                          >
                                            Timeout fallback
                                          </button>
                                        </>
                                      )}
                                    </div>

                                    <p className="text-xs leading-5 text-zinc-600">
                                      {props.walletState.status !== "connected" ? (
                                        nextWallet ? `Connect ${nextWallet}.` : "Connect the buyer, seller or arbiter wallet to sign."
                                      ) : (
                                        <>
                                          {isBuyer ? "Connected as buyer."
                                            : isSeller ? "Connected as seller."
                                            : isArbiter ? "Connected as arbiter."
                                            : "This wallet cannot sign for this deal."}{" "}
                                          {nextWallet && `For this step, disconnect and reconnect with ${nextWallet}.`}
                                        </>
                                      )}
                                    </p>
                                    {kycBlocked && deal.datum.status.kind !== "Disputed" && (
                                      <p className="text-xs leading-5 text-zinc-600">
                                        Funding and release require test KYC.{" "}
                                        <button type="button" onClick={props.onOpenCreate} className="text-blue-700 hover:underline">
                                          Import the signed checkout under New deal
                                        </button>{" "}
                                        or use the original browser with matching local attestors.
                                      </p>
                                    )}
                                    {deal.kycCheckout && (
                                      <p className="text-xs leading-5 text-zinc-600">
                                        Test KYC signatures verified for this deal.{" "}
                                        <button type="button" onClick={() => props.onInspectPrivacy(deal.dealId)}
                                          className="text-blue-700 hover:underline">View Midnight proof records</button>
                                        {!deal.privateVault && " · Private dispute evidence unavailable"}
                                      </p>
                                    )}

                                    {/* Inline Drawers */}
                                    {isSeller && drawer?.kind === "deliver" &&
                                      drawer.dealId === deal.dealId && (
                                        <div className="flex flex-col gap-2 border-t border-zinc-200 pt-3 sm:flex-row">
                                          <input
                                            type="text"
                                            value={deliveryNote}
                                            onChange={(e) => setDeliveryNote(e.target.value)}
                                            aria-label="Delivery note"
                                            placeholder="Delivery artifact note"
                                            className="flex-1 rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                                          />
                                          <button
                                            type="button"
                                            disabled={busy || timing.deadlinePassed || !deliveryNote.trim()}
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

                                    {(isBuyer || isSeller) && drawer?.kind === "dispute" &&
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
                                              type="file"
                                              aria-label="Include file digest only"
                                              onChange={(e) =>
                                                setDisputeAttachment(e.target.files?.[0])
                                              }
                                              title="Only the file name and SHA-256 digest are recorded"
                                              className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                                            />
                                          </div>
                                          <p className="text-xs text-zinc-600">Only the file name and digest are recorded. Keys stay in this browser.</p>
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
                                              disabled={busy || !disputeNarrative.trim() || !disputeSummary.trim()}
                                              onClick={async () => {
                                                await props.onRaiseDispute(deal.dealId, {
                                                  summary: disputeSummary,
                                                  narrative: disputeNarrative,
                                                  attachment: disputeAttachment,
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

                                    {(isBuyer || isSeller) && mutualPreview && (
                                        <div className="space-y-3 border-t border-zinc-200 pt-3">
                                          <div className="flex items-center justify-between font-mono text-xs text-zinc-700">
                                            <span>Buyer {mutualBuyerBps / 100}%</span>
                                            <span>
                                              Seller {(10_000 - mutualBuyerBps) / 100}%
                                            </span>
                                          </div>
                                          <input
                                            type="range"
                                            min={0}
                                            max={10000}
                                            step={500}
                                            aria-label="Buyer share in basis points"
                                            disabled={props.busyAction !== null}
                                            value={mutualBuyerBps}
                                            onChange={(e) =>
                                              setMutualBuyerBps(Number(e.target.value))
                                            }
                                            className="w-full accent-zinc-950"
                                          />
                                          <p className="text-xs text-zinc-700">
                                            Buyer receives {formatTokenAmount(mutualPreview.buyerShare, coin.symbol)}.
                                            {" "}Seller receives {formatTokenAmount(mutualPreview.sellerNet, coin.symbol)} after fees.
                                          </p>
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
                                              disabled={props.busyAction !== null}
                                              onClick={async () => {
                                                await props.onMutualOverride(deal.dealId, {
                                                  buyerBps: mutualBuyerBps,
                                                  sellerBps: 10_000 - mutualBuyerBps,
                                                });
                                              }}
                                              className="rounded-md bg-zinc-950 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800"
                                            >
                                              Sign split
                                            </button>
                                          </div>

                                          {props.pendingPartialTx?.action === "Mutual split" &&
                                            props.pendingPartialTx.dealId === deal.dealId &&
                                            props.pendingPartialTx.buyerBps === mutualBuyerBps &&
                                            props.pendingPartialTx.input.txHash === deal.txHash &&
                                            props.pendingPartialTx.input.outputIndex === deal.outputIndex && (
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
                                                      className="text-zinc-500 hover:text-zinc-800"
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

                                          <CosignSplitForm
                                            key={`${deal.txHash}:${deal.outputIndex}:${mutualBuyerBps}:${isBuyer}`}
                                            dealId={deal.dealId}
                                            buyerBps={mutualBuyerBps}
                                            symbol={coin.symbol}
                                            busy={props.busyAction !== null}
                                            onCosign={props.onCosignPartialTx}
                                          />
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
                                {!deal.settledOutcome && !disputeFallback && milestonePreview && (
                                  <div>
                                    <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
                                      {isFinalMilestone
                                        ? "Estimated final payout"
                                        : `Estimated milestone ${deal.datum.currentMilestone + 1} payout`}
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
                                    <dt className="text-zinc-500">Terms hash</dt>
                                    <dd className="font-mono text-[11px] text-zinc-700">
                                      {shortenHex(deal.datum.termsHash, 10, 8)}
                                    </dd>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <dt className="text-zinc-500">Inspection</dt>
                                    <dd className="font-mono text-[11px] text-zinc-700">
                                      {formatDuration(deal.datum.inspectionPeriodMs)}
                                    </dd>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <dt className="text-zinc-500">Dispute timeout</dt>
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
          <h2 className="mb-4 text-xl font-medium tracking-tight">Vesting holdbacks</h2>
          <div className="overflow-x-auto border-t border-zinc-200">
            <table className="w-full border-collapse text-left text-[13px]">
              <thead>
                <tr className="border-b border-zinc-200 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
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
                  const wallet = props.walletState;
                  const beneficiary = wallet.status === "connected" && credentialsEqual(wallet.credential, holdback.datum.beneficiary);
                  const locker = wallet.status === "connected" && credentialsEqual(wallet.credential, holdback.datum.locker);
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

                  return (
                    <tr key={holdback.id} className="hover:bg-zinc-50/70">
                      <td className="py-3.5 pr-4">
                        <div className="font-medium text-zinc-950">
                          {holdback.dealTitle ?? "Linear vesting"}
                        </div>
                        {holdback.source === "live" && (
                          <a
                            href={cardanoscanTxUrl(holdback.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-blue-700 hover:underline"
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
                          {formatTokenAmount(claimableNow, coin.symbol)} claimable
                        </div>
                      </td>
                      <td className="hidden py-3.5 pr-4 text-right font-mono text-xs tabular-nums text-emerald-700 sm:table-cell">
                        {formatTokenAmount(claimableNow, coin.symbol)}
                      </td>
                      <td className="py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex flex-col items-end gap-2 text-xs sm:flex-row sm:items-center sm:gap-3">
                          <button
                            type="button"
                            onClick={() => void props.onClaimHoldback(holdback.id)}
                            disabled={busy || !beneficiary || claimableNow <= 0n}
                            title="Only the seller can claim vested funds"
                            className="font-medium text-zinc-950 transition hover:underline disabled:cursor-not-allowed disabled:text-zinc-300"
                          >
                            Claim
                          </button>
                          <button
                            type="button"
                            onClick={() => void props.onCancelHoldback(holdback.id)}
                            disabled={busy || !locker || now < holdback.datum.recoveryTime}
                            title={`Buyer recovery after ${new Date(holdback.datum.recoveryTime).toLocaleString()}`}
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
