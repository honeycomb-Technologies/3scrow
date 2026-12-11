import { useMemo, useState } from "react";
import { ChevronDown, Loader2, Plus, Trash2 } from "lucide-react";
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
  formatTokenAmount,
  formatUsd,
  parseStablecoinUnits,
} from "../lib/fees.js";
import { getDemoParties } from "../lib/sandbox.js";

export interface CreateDealFlowProps {
  readonly appMode: AppMode;
  readonly protocolConfig: EscrowConfig;
  readonly busyAction: string | null;
  readonly onSubmitDeal: (form: CreateDealFormInput) => Promise<string>;
}

const DEFAULT_MILESTONES: readonly MilestoneDraft[] = [
  {
    title: "Escrow Deposit & Asset Audit",
    deliverables: "Signed asset purchase schedule and repository snapshot.",
    acceptanceCriteria: "Buyer confirms clean IP chain of title.",
    amountUsd: "15000",
    deadlineDays: 7,
  },
  {
    title: "Registrar Transfer & Cutover",
    deliverables: "Domain transfer confirmation and production credentials.",
    acceptanceCriteria: "Buyer confirms full administrative control.",
    amountUsd: "35000",
    deadlineDays: 14,
  },
];

export function CreateDealFlow(props: CreateDealFlowProps) {
  const demoParties = useMemo(() => getDemoParties(), []);

  const [title, setTitle] = useState("CloudCore.io Asset Acquisition");
  const [description, setDescription] = useState(
    "Milestone-gated transfer of domain portfolio and source repositories.",
  );
  const [ndaText, setNdaText] = useState(
    "Commercial terms, counterparty identities, and deliverables are restricted to Buyer, Seller, and Arbitrator via Midnight viewing keys.",
  );
  const [governingLaw, setGoverningLaw] = useState("Delaware, United States");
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
  const [showNdaFields, setShowNdaFields] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const parsedAmounts = useMemo(
    () =>
      milestones.map((m) => {
        try {
          return parseStablecoinUnits(m.amountUsd || "0", 6);
        } catch {
          return 0n;
        }
      }),
    [milestones],
  );

  const totalUnits = useMemo(
    () => parsedAmounts.reduce((sum, amt) => sum + amt, 0n),
    [parsedAmounts],
  );

  const finalMilestoneUnits = parsedAmounts[parsedAmounts.length - 1] ?? 0n;

  const deadlineViolation = useMemo((): string | null => {
    for (let i = 0; i < milestones.length; i += 1) {
      const current = milestones[i]!;
      if (!Number.isFinite(current.deadlineDays) || current.deadlineDays < 1) {
        return `Milestone ${i + 1} deadline must be at least 1 day.`;
      }
      if (i > 0 && current.deadlineDays < milestones[i - 1]!.deadlineDays) {
        return `Milestone ${i + 1} deadline must be on or after Milestone ${i}.`;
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
          deliverables: "Verification and sign-off.",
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
      setFormError("Enter a positive amount for each milestone.");
      return;
    }
    if (deadlineViolation) {
      setFormError(deadlineViolation);
      return;
    }
    if (props.appMode === "live" && (!sellerAddress.trim() || !arbiterAddress.trim())) {
      setFormError("Seller and arbiter Preprod addresses are required in Live mode.");
      return;
    }
    if (enableBroker && props.appMode === "live" && !brokerAddress.trim()) {
      setFormError("Broker Preprod address is required when broker commission is enabled.");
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

  const isBusy = props.busyAction === "create";

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-10 lg:grid-cols-12">
      {/* Left: Flat Hairline Form Sections */}
      <div className="divide-y divide-zinc-200 lg:col-span-8">
        <div className="pb-6">
          <h1 className="text-base font-semibold tracking-tight text-zinc-950">New escrow deal</h1>
        </div>

        {formError && (
          <div className="border-l-2 border-red-600 py-3 pl-3 text-xs text-red-700">
            {formError}
          </div>
        )}

        {/* Counterparties */}
        <section className="space-y-4 py-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Deal &amp; counterparties
            </h2>
            <button
              type="button"
              onClick={fillDemoAddresses}
              className="text-xs text-zinc-500 transition hover:text-zinc-950"
            >
              Fill sample addresses
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs text-zinc-600">Title (private)</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-600">Settlement asset</label>
              <select
                value={stablecoinSymbol}
                onChange={(e) => setStablecoinSymbol(e.target.value as "tUSDCx" | "USDCx")}
                className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
              >
                <option value="tUSDCx">tUSDCx (Preprod)</option>
                <option value="USDCx">USDCx (Preprod)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-zinc-600">Seller address</label>
              <input
                type="text"
                value={sellerAddress}
                onChange={(e) => setSellerAddress(e.target.value)}
                placeholder="addr_test1..."
                className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-600">Arbiter address</label>
              <input
                type="text"
                value={arbiterAddress}
                onChange={(e) => setArbiterAddress(e.target.value)}
                placeholder="addr_test1..."
                className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-3 pt-1">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-700">
              <input
                type="checkbox"
                checked={enableBroker}
                onChange={(e) => setEnableBroker(e.target.checked)}
                className="accent-zinc-950"
              />
              <span>Include broker commission</span>
            </label>

            {enableBroker && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs text-zinc-600">Broker address</label>
                  <input
                    type="text"
                    value={brokerAddress}
                    onChange={(e) => setBrokerAddress(e.target.value)}
                    placeholder="addr_test1..."
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-zinc-600">
                    Fee ({formatBps(brokerFeeBps)})
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    step={25}
                    value={brokerFeeBps}
                    onChange={(e) => setBrokerFeeBps(Number(e.target.value))}
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Milestones */}
        <section className="space-y-4 py-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-400">
              Milestones ({milestones.length}/10)
            </h2>
            <button
              type="button"
              onClick={addMilestone}
              disabled={milestones.length >= 10}
              className="inline-flex items-center gap-1 text-xs font-medium text-zinc-950 transition hover:underline disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              Add milestone
            </button>
          </div>

          <div className="divide-y divide-zinc-200 border-y border-zinc-200">
            {milestones.map((m, idx) => (
              <div key={`ms-${idx}`} className="grid grid-cols-12 items-center gap-3 py-3">
                <div className="col-span-12 sm:col-span-5">
                  <input
                    type="text"
                    value={m.title}
                    onChange={(e) => updateMilestone(idx, { title: e.target.value })}
                    placeholder={`Milestone ${idx + 1}`}
                    className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
                <div className="col-span-6 sm:col-span-3">
                  <input
                    type="text"
                    value={m.amountUsd}
                    onChange={(e) => updateMilestone(idx, { amountUsd: e.target.value })}
                    placeholder="Amount"
                    className="w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-right font-mono text-xs tabular-nums text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
                <div className="col-span-4 sm:col-span-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-zinc-400">+</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={m.deadlineDays}
                      onChange={(e) =>
                        updateMilestone(idx, { deadlineDays: Number(e.target.value) })
                      }
                      className="w-full rounded-md border border-zinc-200 bg-white px-2 py-1.5 font-mono text-xs tabular-nums text-zinc-950 focus:border-zinc-950 focus:outline-none"
                    />
                    <span className="text-xs text-zinc-400">d</span>
                  </div>
                </div>
                <div className="col-span-2 text-right sm:col-span-1">
                  {milestones.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeMilestone(idx)}
                      className="p-1 text-zinc-400 hover:text-red-600"
                      aria-label={`Remove milestone ${idx + 1}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {deadlineViolation && <p className="text-xs text-red-600">{deadlineViolation}</p>}
        </section>

        {/* Settlement Rules */}
        <section className="space-y-4 py-6">
          <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-400">
            Settlement rules
          </h2>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-600">Inspection window (hrs)</label>
              <input
                type="number"
                min={1}
                max={720}
                value={inspectionPeriodHours}
                onChange={(e) => setInspectionPeriodHours(Number(e.target.value))}
                className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs tabular-nums text-zinc-950 focus:border-zinc-950 focus:outline-none"
              />
            </div>

            {enableHoldback && (
              <>
                <div>
                  <label className="mb-1 block text-xs text-zinc-600">
                    Vesting holdback ({formatBps(holdbackBps)})
                  </label>
                  <input
                    type="number"
                    min={100}
                    max={5000}
                    step={100}
                    value={holdbackBps}
                    onChange={(e) => setHoldbackBps(Number(e.target.value))}
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs tabular-nums text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-zinc-600">Vesting duration (days)</label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={holdbackDurationDays}
                    onChange={(e) => setHoldbackDurationDays(Number(e.target.value))}
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs tabular-nums text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap gap-6 pt-1 text-xs text-zinc-700">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={enableHoldback}
                onChange={(e) => setEnableHoldback(e.target.checked)}
                className="accent-zinc-950"
              />
              <span>Linear vesting holdback</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={requireMidnightKyc}
                onChange={(e) => setRequireMidnightKyc(e.target.checked)}
                className="accent-zinc-950"
              />
              <span>Require Midnight ZK-KYC</span>
            </label>
          </div>
        </section>

        {/* Progressive Disclosure: Private NDA & Entity Details */}
        <section className="py-6">
          <button
            type="button"
            onClick={() => setShowNdaFields((v) => !v)}
            className="flex w-full items-center justify-between text-xs font-medium text-zinc-700 hover:text-zinc-950"
          >
            <span>Confidential NDA &amp; entity details (encrypted off-chain)</span>
            <ChevronDown
              className={`h-4 w-4 text-zinc-400 transition-transform ${showNdaFields ? "rotate-180" : ""}`}
            />
          </button>

          {showNdaFields && (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs text-zinc-600">Buyer entity</label>
                  <input
                    type="text"
                    value={buyerLegalName}
                    onChange={(e) => setBuyerLegalName(e.target.value)}
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-zinc-600">Seller entity</label>
                  <input
                    type="text"
                    value={sellerLegalName}
                    onChange={(e) => setSellerLegalName(e.target.value)}
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-zinc-600">Governing law</label>
                  <input
                    type="text"
                    value={governingLaw}
                    onChange={(e) => setGoverningLaw(e.target.value)}
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-600">Description</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-zinc-600">NDA text</label>
                <textarea
                  rows={3}
                  value={ndaText}
                  onChange={(e) => setNdaText(e.target.value)}
                  className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                />
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Right: Sticky Flat Payout Ledger */}
      <aside className="lg:col-span-4 lg:border-l lg:border-zinc-200 lg:pl-8">
        <div className="sticky top-24 space-y-6">
          <div>
            <div className="text-xs text-zinc-500">Total contract value</div>
            <div className="mt-1 font-mono text-2xl font-medium tracking-tight tabular-nums text-zinc-950">
              {formatTokenAmount(totalUnits, stablecoinSymbol)}
            </div>
          </div>

          <dl className="space-y-2 border-y border-zinc-200 py-4 font-mono text-xs tabular-nums">
            <div className="flex justify-between text-zinc-600">
              <dt>Protocol ({formatBps(props.protocolConfig.protocolFeeBps)})</dt>
              <dd>{formatTokenAmount(totalSplitPreview.protocolFee, stablecoinSymbol)}</dd>
            </div>
            {enableBroker && (
              <div className="flex justify-between text-zinc-600">
                <dt>Broker ({formatBps(brokerFeeBps)})</dt>
                <dd>{formatTokenAmount(totalSplitPreview.brokerFee, stablecoinSymbol)}</dd>
              </div>
            )}
            {enableHoldback && totalSplitPreview.holdbackAmount > 0n && (
              <div className="flex justify-between text-zinc-600">
                <dt>Vesting ({formatBps(holdbackBps)})</dt>
                <dd>{formatTokenAmount(totalSplitPreview.holdbackAmount, stablecoinSymbol)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t border-zinc-100 pt-2 font-medium text-zinc-950">
              <dt>Seller immediate</dt>
              <dd>{formatTokenAmount(totalSplitPreview.sellerTotalImmediate, stablecoinSymbol)}</dd>
            </div>
          </dl>

          <div className="flex justify-between text-xs text-zinc-500">
            <span>Savings vs. Escrow.com</span>
            <span className="font-mono font-medium tabular-nums text-emerald-700">
              {formatUsd(feeComparison.savingsUnits)}
            </span>
          </div>

          <button
            type="submit"
            disabled={isBusy || totalUnits <= 0n || deadlineViolation !== null}
            className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{props.appMode === "live" ? "Create deal on Preprod" : "Create sandbox deal"}</span>
          </button>
        </div>
      </aside>
    </form>
  );
}
