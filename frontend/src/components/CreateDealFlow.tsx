import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  Calendar,
  CheckCircle2,
  EyeOff,
  Handshake,
  Loader2,
  Lock,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { EscrowConfig } from "3scrow-off-chain";

import type {
  AppMode,
  CreateDealFormInput,
  MilestoneDraft,
} from "../lib/domain.js";
import {
  calcFinalSplit,
  compareEscrowComFees,
  formatBps,
  formatDuration,
  formatTokenAmount,
  formatUsd,
  parseStablecoinUnits,
  shortenHex,
} from "../lib/fees.js";
import { hashMilestoneSpec } from "../lib/midnight-store.js";
import { getDemoParties } from "../lib/sandbox.js";

export interface CreateDealFlowProps {
  readonly appMode: AppMode;
  readonly protocolConfig: EscrowConfig;
  readonly busyAction: string | null;
  readonly onSubmitDeal: (form: CreateDealFormInput) => Promise<string>;
}

const DAY_MS = 86_400_000;

const DEFAULT_MILESTONES: readonly MilestoneDraft[] = [
  {
    title: "Escrow Deposit & Asset Audit",
    deliverables:
      "Signed asset purchase schedule, clean title certificate, and repository escrow snapshot.",
    acceptanceCriteria: "Buyer legal counsel confirms clean IP chain-of-title.",
    amountUsd: "15000",
    deadlineDays: 7,
  },
  {
    title: "Registrar Transfer & Production Cutover",
    deliverables:
      "Domain EPP auth transfer confirmation, DNS control, and production credentials.",
    acceptanceCriteria: "Full administrative control verified by Buyer DevOps.",
    amountUsd: "35000",
    deadlineDays: 14,
  },
];

function formatFutureDate(daysFromNow: number): string {
  const safeDays = Math.max(1, Math.round(daysFromNow));
  return new Date(Date.now() + safeDays * DAY_MS).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function CreateDealFlow(props: CreateDealFlowProps) {
  const demoParties = useMemo(() => getDemoParties(), []);

  const [title, setTitle] = useState("CloudCore.io Enterprise Asset & Domain Acquisition");
  const [description, setDescription] = useState(
    "Milestone-gated acquisition of domain portfolio, production source repositories, and commercial SLA handover.",
  );
  const [ndaText, setNdaText] = useState(
    "CONFIDENTIALITY & NON-DISCLOSURE COVENANT: Valuation, counterparty identities, source code schedules, and commercial terms are restricted strictly to Buyer, Seller, and designated Arbitrator via Midnight selective disclosure viewing keys.",
  );
  const [governingLaw, setGoverningLaw] = useState("State of Delaware, United States");
  const [buyerLegalName, setBuyerLegalName] = useState("Meridian Acquisitions LLC");
  const [sellerLegalName, setSellerLegalName] = useState("CloudCore Engineering Ltd.");

  const [sellerAddress, setSellerAddress] = useState(
    props.appMode === "demo" ? demoParties.seller.address : "",
  );
  const [arbiterAddress, setArbiterAddress] = useState(
    props.appMode === "demo" ? demoParties.arbiter.address : "",
  );
  const [enableBroker, setEnableBroker] = useState(true);
  const [brokerAddress, setBrokerAddress] = useState(
    props.appMode === "demo" ? demoParties.broker.address : "",
  );
  const [brokerFeeBps, setBrokerFeeBps] = useState(125);

  const [stablecoinSymbol, setStablecoinSymbol] = useState<"tUSDCx" | "USDCx">("tUSDCx");
  const [milestones, setMilestones] = useState<MilestoneDraft[]>([...DEFAULT_MILESTONES]);

  const [inspectionPeriodHours, setInspectionPeriodHours] = useState(48);
  const [enableHoldback, setEnableHoldback] = useState(true);
  const [holdbackBps, setHoldbackBps] = useState(1500);
  const [holdbackDurationDays, setHoldbackDurationDays] = useState(30);
  const [requireMidnightKyc, setRequireMidnightKyc] = useState(true);
  const [formError, setFormError] = useState<string | null>(null);

  const parsedAmounts = useMemo(() => {
    return milestones.map((m) => {
      try {
        return parseStablecoinUnits(m.amountUsd || "0", 6);
      } catch {
        return 0n;
      }
    });
  }, [milestones]);

  const totalUnits = useMemo(
    () => parsedAmounts.reduce((sum, amt) => sum + amt, 0n),
    [parsedAmounts],
  );

  const finalMilestoneUnits = parsedAmounts[parsedAmounts.length - 1] ?? 0n;

  const deadlineViolation = useMemo((): string | null => {
    for (let i = 0; i < milestones.length; i += 1) {
      const current = milestones[i]!;
      if (!Number.isFinite(current.deadlineDays) || current.deadlineDays < 1) {
        return `Milestone ${i + 1} deadline must be at least +1 day from now.`;
      }
      if (i > 0) {
        const previous = milestones[i - 1]!;
        if (current.deadlineDays < previous.deadlineDays) {
          return `Milestone ${i + 1} deadline (+${current.deadlineDays}d) must be >= Milestone ${i} deadline (+${previous.deadlineDays}d).`;
        }
      }
    }
    return null;
  }, [milestones]);

  const feeComparison = useMemo(
    () => compareEscrowComFees(totalUnits, props.protocolConfig.protocolFeeBps),
    [props.protocolConfig.protocolFeeBps, totalUnits],
  );

  const totalSplitPreview = useMemo(() => {
    const brokerConfig = enableBroker
      ? { address: brokerAddress || demoParties.broker.address, feeBps: brokerFeeBps }
      : null;
    const totalSplit = calcFinalSplit(
      totalUnits,
      props.protocolConfig.protocolFeeBps,
      brokerConfig,
      0,
    );
    const finalSplit = calcFinalSplit(
      finalMilestoneUnits,
      props.protocolConfig.protocolFeeBps,
      brokerConfig,
      enableHoldback ? holdbackBps : 0,
    );
    return {
      protocolFee: totalSplit.protocolFee,
      brokerFee: totalSplit.brokerFee,
      holdbackAmount: finalSplit.holdbackAmount,
      sellerTotalImmediate: totalSplit.immediateSeller - finalSplit.holdbackAmount,
    };
  }, [
    brokerAddress,
    brokerFeeBps,
    demoParties.broker.address,
    enableBroker,
    enableHoldback,
    finalMilestoneUnits,
    holdbackBps,
    props.protocolConfig.protocolFeeBps,
    totalUnits,
  ]);

  const updateMilestone = (index: number, patch: Partial<MilestoneDraft>) => {
    setMilestones((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    );
  };

  const addMilestone = () => {
    if (milestones.length >= 10) return;
    setMilestones((prev) => {
      const lastDays = prev[prev.length - 1]?.deadlineDays ?? 0;
      return [
        ...prev,
        {
          title: `Milestone ${prev.length + 1}`,
          deliverables: "Post-delivery verification & production sign-off.",
          acceptanceCriteria: "Buyer acceptance within inspection window.",
          amountUsd: "10000",
          deadlineDays: lastDays + 7,
        },
      ];
    });
  };

  const removeMilestone = (index: number) => {
    if (milestones.length <= 1) return;
    setMilestones((prev) => prev.filter((_, idx) => idx !== index));
  };

  const fillDemoAddresses = () => {
    setSellerAddress(demoParties.seller.address);
    setArbiterAddress(demoParties.arbiter.address);
    setBrokerAddress(demoParties.broker.address);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);

    if (!title.trim()) {
      setFormError("Deal title is required.");
      return;
    }
    if (totalUnits <= 0n) {
      setFormError("Enter a positive stablecoin amount for each milestone.");
      return;
    }
    if (deadlineViolation) {
      setFormError(deadlineViolation);
      return;
    }
    if (props.appMode === "live" && (!sellerAddress.trim() || !arbiterAddress.trim())) {
      setFormError("Seller and Arbiter Cardano Preprod addresses are required in Live mode.");
      return;
    }
    if (enableBroker && props.appMode === "live" && !brokerAddress.trim()) {
      setFormError("Broker Cardano Preprod address is required when broker split is enabled.");
      return;
    }

    try {
      await props.onSubmitDeal({
        title,
        description,
        ndaText,
        governingLaw,
        buyerLegalName,
        sellerLegalName,
        sellerAddress: sellerAddress.trim() || demoParties.seller.address,
        arbiterAddress: arbiterAddress.trim() || demoParties.arbiter.address,
        enableBroker,
        brokerAddress: brokerAddress.trim() || demoParties.broker.address,
        brokerFeeBps,
        stablecoinSymbol,
        milestones,
        inspectionPeriodHours,
        enableHoldback,
        holdbackBps,
        holdbackDurationDays,
        requireMidnightKyc,
      });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    }
  };

  const isSubmitting = props.busyAction === "create-deal";

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <div className="space-y-5 lg:col-span-7">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-50">
            Create Non-Custodial Escrow Deal
          </h1>
          <p className="text-xs text-slate-400">
            Confidential NDA &amp; terms encrypt client-side via Midnight AES-256-GCM; Cardano receives only 32-byte commitments and per-milestone deadlines.
          </p>
        </div>

        {/* Section 1: Private Deal Terms & NDA (Midnight) */}
        <section className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-indigo-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                1. Confidential Terms &amp; NDA (Midnight Encrypted)
              </h2>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
              <EyeOff className="h-3 w-3" />
              Off Public Cardano
            </span>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Deal Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Deal Scope &amp; Summary
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Buyer Legal Entity
                </label>
                <input
                  type="text"
                  value={buyerLegalName}
                  onChange={(e) => setBuyerLegalName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Seller Legal Entity
                </label>
                <input
                  type="text"
                  value={sellerLegalName}
                  onChange={(e) => setSellerLegalName(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Governing Law
                </label>
                <input
                  type="text"
                  value={governingLaw}
                  onChange={(e) => setGoverningLaw(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Confidential NDA Clauses
              </label>
              <textarea
                rows={3}
                value={ndaText}
                onChange={(e) => setNdaText(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-[11px] leading-relaxed text-slate-200 focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>
        </section>

        {/* Section 2: Counterparties & Atomic 3-Way Broker Split */}
        <section className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <Handshake className="h-4 w-4 text-emerald-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                2. Counterparties &amp; Optional 3-Way Broker
              </h2>
            </div>
            <button
              type="button"
              onClick={fillDemoAddresses}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800/60 px-2 py-1 text-[11px] text-slate-300 transition hover:bg-slate-800"
            >
              <Sparkles className="h-3 w-3 text-emerald-400" />
              Fill Preprod Demo Addresses
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Seller Cardano Preprod Address
              </label>
              <input
                type="text"
                value={sellerAddress}
                onChange={(e) => setSellerAddress(e.target.value)}
                placeholder="addr_test1..."
                className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Arbiter / Multisig Panel Address
              </label>
              <input
                type="text"
                value={arbiterAddress}
                onChange={(e) => setArbiterAddress(e.target.value)}
                placeholder="addr_test1..."
                className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="rounded-xl border border-slate-800 bg-[#0b1017] p-3.5">
              <label className="flex cursor-pointer items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-slate-200">
                    Atomic 3-Way Broker Split
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Automatically route M&amp;A / domain broker commission on every milestone payout.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={enableBroker}
                  onChange={(e) => setEnableBroker(e.target.checked)}
                  className="h-4 w-4 accent-emerald-500"
                />
              </label>

              {enableBroker && (
                <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-800 pt-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] font-medium text-slate-400">
                      Broker Payout Address
                    </label>
                    <input
                      type="text"
                      value={brokerAddress}
                      onChange={(e) => setBrokerAddress(e.target.value)}
                      placeholder="addr_test1..."
                      className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-1.5 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-400">
                      Commission ({formatBps(brokerFeeBps)})
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={2000}
                      value={brokerFeeBps}
                      onChange={(e) =>
                        setBrokerFeeBps(Math.min(2000, Math.max(1, Number(e.target.value) || 1)))
                      }
                      className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-1.5 font-mono text-xs tabular-nums text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Section 3: Stablecoin & Per-Milestone Deadlines */}
        <section className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                3. Stablecoin &amp; Milestone Schedule (Per-Milestone Deadlines)
              </h2>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Each milestone carries its own monotonic delivery deadline on-chain (m[i] &gt;= m[i-1]).
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-slate-800 bg-[#090d12] p-0.5 text-xs">
              {(["tUSDCx", "USDCx"] as const).map((symbol) => (
                <button
                  key={symbol}
                  type="button"
                  onClick={() => setStablecoinSymbol(symbol)}
                  className={`rounded-md px-3 py-1 font-mono text-xs font-medium transition ${
                    stablecoinSymbol === symbol
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {symbol}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            {milestones.map((m, idx) => {
              const specHash = hashMilestoneSpec(m);
              const prevDays = idx > 0 ? milestones[idx - 1]!.deadlineDays : 1;
              const isNonMonotonic = idx > 0 && m.deadlineDays < prevDays;
              return (
                <div
                  key={`draft-m-${idx}`}
                  className={`space-y-2.5 rounded-xl border bg-[#0b1017] p-3.5 ${
                    isNonMonotonic ? "border-amber-500/50" : "border-slate-800"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-200">
                      Milestone {idx + 1}
                      {idx === milestones.length - 1 && (
                        <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                          Final Release
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[10px] text-indigo-300/80">
                        spec_hash: {shortenHex(specHash, 8, 4)}
                      </span>
                      {milestones.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeMilestone(idx)}
                          className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-red-300"
                          aria-label={`Remove milestone ${idx + 1}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                    <input
                      type="text"
                      value={m.title}
                      onChange={(e) => updateMilestone(idx, { title: e.target.value })}
                      placeholder="Milestone title"
                      className="rounded-lg border border-slate-700 bg-[#090d12] px-3 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none sm:col-span-6"
                    />
                    <div className="relative sm:col-span-3">
                      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-xs text-slate-500">
                        $
                      </span>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={m.amountUsd}
                        onChange={(e) => updateMilestone(idx, { amountUsd: e.target.value })}
                        placeholder="10000"
                        aria-label={`Milestone ${idx + 1} amount USD`}
                        className="w-full rounded-lg border border-slate-700 bg-[#090d12] py-1.5 pl-6 pr-3 font-mono text-xs tabular-nums text-emerald-200 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>
                    <div className="relative sm:col-span-3">
                      <Calendar className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                      <input
                        type="number"
                        min={idx > 0 ? prevDays : 1}
                        max={365}
                        value={m.deadlineDays}
                        onChange={(e) =>
                          updateMilestone(idx, {
                            deadlineDays: Math.max(1, Number(e.target.value) || 1),
                          })
                        }
                        aria-label={`Milestone ${idx + 1} deadline in days`}
                        className="w-full rounded-lg border border-slate-700 bg-[#090d12] py-1.5 pl-8 pr-8 font-mono text-xs tabular-nums text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />
                      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-[10px] text-slate-500">
                        days
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500">
                      Delivery due{" "}
                      <span className="font-mono text-slate-300">
                        +{m.deadlineDays}d ({formatFutureDate(m.deadlineDays)})
                      </span>
                    </span>
                    {isNonMonotonic && (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <AlertTriangle className="h-3 w-3" />
                        Must be &gt;= +{prevDays}d
                      </span>
                    )}
                  </div>

                  <input
                    type="text"
                    value={m.deliverables}
                    onChange={(e) => updateMilestone(idx, { deliverables: e.target.value })}
                    placeholder="Private deliverables spec (encrypted in Midnight)"
                    className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-1.5 text-xs text-slate-300 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              );
            })}

            {milestones.length < 10 && (
              <button
                type="button"
                onClick={addMilestone}
                className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-300"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Milestone ({milestones.length}/10)
              </button>
            )}
          </div>
        </section>

        {/* Section 4: Timing, Linear Vesting Holdback & Midnight ZK-KYC */}
        <section className="space-y-4 rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
          <h2 className="border-b border-slate-800 pb-3 text-xs font-semibold uppercase tracking-wider text-slate-200">
            4. Inspection Window, Holdback &amp; Compliance Gate
          </h2>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                Buyer Inspection Window (hours)
              </label>
              <input
                type="number"
                min={1}
                max={720}
                value={inspectionPeriodHours}
                onChange={(e) =>
                  setInspectionPeriodHours(Math.max(1, Number(e.target.value) || 1))
                }
                className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs tabular-nums text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#090d12] px-3 py-2 text-[11px]">
              <div className="font-semibold text-slate-300">
                Snapshotted On-Chain Deal Terms
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-slate-400">
                <span>Fee: {formatBps(props.protocolConfig.protocolFeeBps)}</span>
                <span>
                  Dispute Timeout: {formatDuration(props.protocolConfig.disputeTimeoutMs)}
                </span>
                <span>Treasury: {shortenHex(props.protocolConfig.feeTreasury, 10, 6)}</span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#0b1017] p-3.5">
            <label className="flex cursor-pointer items-center justify-between">
              <div>
                <div className="text-xs font-semibold text-slate-200">
                  ContractsLibrary Linear Vesting Indemnity Holdback
                </div>
                <div className="text-[11px] text-slate-400">
                  Atomically lock a % of final release in linear vesting for post-close warranty protection.
                </div>
              </div>
              <input
                type="checkbox"
                checked={enableHoldback}
                onChange={(e) => setEnableHoldback(e.target.checked)}
                className="h-4 w-4 accent-indigo-500"
              />
            </label>

            {enableHoldback && (
              <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-800 pt-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Holdback Reserve ({formatBps(holdbackBps)} of final payout)
                  </label>
                  <input
                    type="range"
                    min={100}
                    max={5000}
                    step={100}
                    value={holdbackBps}
                    onChange={(e) => setHoldbackBps(Number(e.target.value))}
                    className="w-full accent-indigo-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-400">
                    Vesting Duration (days)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={holdbackDurationDays}
                    onChange={(e) =>
                      setHoldbackDurationDays(Math.max(1, Number(e.target.value) || 1))
                    }
                    className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-1.5 font-mono text-xs tabular-nums text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3.5">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-100">
                <ShieldCheck className="h-4 w-4 text-indigo-400" />
                Enforce Midnight Depth-4 Merkle ZK-KYC / OFAC Gate
              </div>
              <div className="mt-0.5 text-[11px] text-indigo-200/80">
                Requires 2-of-3 Midnight withdraw-0 attestations on Fund, Approve, and Auto-Release without exposing counterparty PII on Cardano.
              </div>
            </div>
            <input
              type="checkbox"
              checked={requireMidnightKyc}
              onChange={(e) => setRequireMidnightKyc(e.target.checked)}
              className="h-4 w-4 accent-indigo-500"
            />
          </label>
        </section>
      </div>

      {/* Right 5 Columns: Sticky Receipt & Escrow.com Fee Savings Calculator */}
      <div className="space-y-4 lg:col-span-5">
        <div className="sticky top-32 space-y-4">
          <section className="rounded-2xl border border-emerald-500/30 bg-[#0f151e] p-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Calculator className="h-4 w-4 text-emerald-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                  Escrow.com vs. 3scrow Fee Savings
                </h2>
              </div>
              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                Save {feeComparison.savingsPercentLabel}
              </span>
            </div>

            <div className="mt-4 space-y-3 font-mono text-xs tabular-nums">
              <div className="space-y-1">
                <div className="flex justify-between text-slate-400">
                  <span>Escrow.com ({formatBps(feeComparison.escrowComFeeBps)})</span>
                  <span className="line-through decoration-red-400/70">
                    {formatUsd(feeComparison.escrowComFeeUnits)}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-800">
                  <div className="h-full w-full rounded-full bg-slate-600" />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-emerald-300">
                  <span>3scrow On-Chain ({formatBps(feeComparison.threescrowFeeBps)})</span>
                  <span className="font-semibold">
                    {formatUsd(feeComparison.threescrowFeeUnits)}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-emerald-500"
                    style={{
                      width: `${Math.max(
                        6,
                        Math.round(
                          (feeComparison.threescrowFeeBps /
                            Math.max(1, feeComparison.escrowComFeeBps)) *
                            100,
                        ),
                      )}%`,
                    }}
                  />
                </div>
              </div>

              <div className="flex items-baseline justify-between rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5">
                <span className="font-sans text-xs font-medium text-emerald-100">
                  Direct Settlement Savings
                </span>
                <span className="text-base font-bold text-emerald-300">
                  {formatUsd(feeComparison.savingsUnits)}
                </span>
              </div>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Atomic Settlement Summary
            </h2>

            <div className="mt-3.5 space-y-2 font-mono text-xs tabular-nums">
              <div className="flex justify-between text-slate-300">
                <span>Deal Principal ({milestones.length} milestones)</span>
                <span className="font-semibold text-slate-50">
                  {formatTokenAmount(totalUnits, stablecoinSymbol)}
                </span>
              </div>
              <div className="flex justify-between text-slate-400">
                <span>Protocol Treasury ({formatBps(props.protocolConfig.protocolFeeBps)})</span>
                <span>-{formatTokenAmount(totalSplitPreview.protocolFee, stablecoinSymbol)}</span>
              </div>
              {enableBroker && (
                <div className="flex justify-between text-slate-400">
                  <span>Broker Commission ({formatBps(brokerFeeBps)})</span>
                  <span>-{formatTokenAmount(totalSplitPreview.brokerFee, stablecoinSymbol)}</span>
                </div>
              )}
              {enableHoldback && (
                <div className="flex justify-between text-indigo-300">
                  <span>Linear Vesting Holdback ({holdbackDurationDays}d)</span>
                  <span>
                    {formatTokenAmount(totalSplitPreview.holdbackAmount, stablecoinSymbol)}
                  </span>
                </div>
              )}
              <div className="flex justify-between border-t border-slate-800 pt-2.5 text-sm font-semibold text-emerald-300">
                <span>Seller Immediate Total</span>
                <span>
                  {formatTokenAmount(totalSplitPreview.sellerTotalImmediate, stablecoinSymbol)}
                </span>
              </div>
            </div>

            <div className="mt-4 space-y-1.5 rounded-xl border border-slate-800 bg-[#090d12] p-3 text-[11px] text-slate-400">
              <div className="flex items-center gap-1.5 font-medium text-slate-200">
                <CheckCircle2 className="h-3.5 w-3.5 text-indigo-400" />
                Midnight Selective Disclosure Boundary
              </div>
              <p className="leading-relaxed">
                Cardano stores only <code className="text-slate-200">deal_id</code>,{" "}
                <code className="text-slate-200">terms_hash</code>, per-milestone{" "}
                <code className="text-slate-200">spec_hash</code>, and{" "}
                <code className="text-slate-200">deadline</code>. NDA prose, legal names, and deliverables remain encrypted under per-party AES-256-GCM viewing keys alongside committed party hashes.
              </p>
            </div>

            {(formError || deadlineViolation) && (
              <div className="mt-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                {formError ?? deadlineViolation}
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || deadlineViolation !== null}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-60"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Encrypting Terms &amp; Building Escrow Deal…
                </>
              ) : (
                <>
                  <Lock className="h-4 w-4" />
                  {props.appMode === "live"
                    ? "Encrypt NDA & Mint Deal on Preprod"
                    : "Encrypt NDA & Create Sandbox Deal"}
                </>
              )}
            </button>
          </section>
        </div>
      </div>
    </form>
  );
}
