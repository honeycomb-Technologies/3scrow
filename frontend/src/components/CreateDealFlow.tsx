import { useRef, useState } from "react";
import { ArrowRight, FileInput, Loader2, Plus, Trash2 } from "lucide-react";
import {
  credentialFromAddress,
  MAX_BROKER_FEE_BPS,
  MAX_HOLDBACK_BPS,
  MAX_MILESTONES,
  type EscrowConfig,
  type KycCheckout,
} from "3scrow-off-chain";

import type { CreateDealFormInput, MilestoneDraft, UnifiedDeal } from "../lib/domain.js";
import { KycCheckoutReview } from "./KycCheckoutReview.js";
import {
  calcFinalSplit,
  formatBps,
  formatStablecoinUnits,
  parseStablecoinUnits,
} from "../lib/fees.js";

export interface CreateDealFlowProps {
  readonly kycAvailable: boolean;
  readonly activeAddress: string;
  readonly deals: readonly UnifiedDeal[];
  readonly protocolConfig: EscrowConfig;
  readonly busyAction: string | null;
  readonly onSubmitDeal: (form: CreateDealFormInput) => Promise<string>;
  readonly onImportCheckout: (text: string) => KycCheckout;
  readonly onCreateCheckout: (checkout: KycCheckout) => Promise<string>;
  readonly onConnect: () => void;
  readonly onOpenDeals: () => void;
}

type CheckoutImport =
  | { kind: "reading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; checkout: KycCheckout };

function newMilestone(deadlineDays: number): MilestoneDraft {
  return {
    title: "",
    deliverables: "",
    acceptanceCriteria: "",
    amountUsd: "",
    deadlineDays,
  };
}

function initialDraft(minimumHours: number): CreateDealFormInput {
  return {
    title: "",
    description: "",
    ndaText: "",
    governingLaw: "",
    buyerLegalName: "",
    sellerLegalName: "",
    sellerAddress: "",
    arbiterAddress: "",
    enableBroker: false,
    brokerAddress: "",
    brokerFeeBps: 125,
    stablecoinSymbol: "tUSDCx",
    milestones: [newMilestone(7)],
    inspectionPeriodHours: Math.max(48, minimumHours),
    enableHoldback: false,
    holdbackBps: 1500,
    holdbackDurationDays: 30,
    requireMidnightKyc: false,
  };
}

type PayoutTerms = Pick<
  CreateDealFormInput,
  | "enableBroker"
  | "brokerAddress"
  | "brokerFeeBps"
  | "enableHoldback"
  | "holdbackBps"
  | "milestones"
>;

export function previewDeal(form: PayoutTerms, protocolFeeBps: number) {
  const broker = form.enableBroker
    ? { address: form.brokerAddress, feeBps: form.brokerFeeBps }
    : null;
  const holdback = form.enableHoldback ? form.holdbackBps : 0;
  if (
    broker &&
    (!Number.isInteger(broker.feeBps) || broker.feeBps < 1 || broker.feeBps > MAX_BROKER_FEE_BPS)
  ) {
    return { error: "Enter a broker fee from 0.01% to 20%." } as const;
  }
  if (
    form.enableHoldback &&
    (!Number.isInteger(holdback) || holdback < 1 || holdback > MAX_HOLDBACK_BPS)
  ) {
    return { error: "Enter a holdback from 0.01% to 50%." } as const;
  }

  let total = 0n;
  let protocolFee = 0n;
  let brokerFee = 0n;
  let holdbackAmount = 0n;
  let seller = 0n;
  let previousDeadline = 0;
  for (const [index, milestone] of form.milestones.entries()) {
    if (
      !Number.isInteger(milestone.deadlineDays) ||
      milestone.deadlineDays < 1 ||
      milestone.deadlineDays > 365
    ) {
      return { error: `Milestone ${index + 1} must be due in 1 to 365 whole days.` } as const;
    }
    if (milestone.deadlineDays < previousDeadline) {
      return { error: `Milestone ${index + 1} cannot be due before milestone ${index}.` } as const;
    }
    previousDeadline = milestone.deadlineDays;

    let amount: bigint;
    try {
      amount = parseStablecoinUnits(milestone.amountUsd);
    } catch {
      return {
        error: `Enter an amount with up to 6 decimal places for milestone ${index + 1}.`,
      } as const;
    }
    if (amount <= 0n) {
      return { error: `Enter a positive amount for milestone ${index + 1}.` } as const;
    }

    const final = index === form.milestones.length - 1;
    const split = calcFinalSplit(amount, protocolFeeBps, broker, final ? holdback : 0);
    total += amount;
    protocolFee += split.protocolFee;
    brokerFee += split.brokerFee;
    holdbackAmount += split.holdbackAmount;
    seller += split.immediateSeller;
  }
  return { total, protocolFee, brokerFee, holdbackAmount, seller } as const;
}

export function participantError(buyer: string, seller: string, arbiter: string) {
  const keys = new Set<string>();
  for (const [role, address] of [["buyer", buyer], ["seller", seller], ["arbiter", arbiter]]) {
    if (!isPaymentAddress(address)) return `Enter a valid Preprod payment address for the ${role}.`;
    const credential = credentialFromAddress(address);
    if (credential.kind !== "key") return `Use a wallet address for the ${role} so they can sign in the browser.`;
    if (keys.has(credential.hash)) return "Use different payment keys for the buyer, seller and arbiter.";
    keys.add(credential.hash);
  }
  return null;
}

function isPaymentAddress(address: string) {
  if (!address.startsWith("addr_test1")) return false;
  try {
    credentialFromAddress(address);
    return true;
  } catch {
    return false;
  }
}

function formatAmount(amount: bigint) {
  const [whole, fraction] = formatStablecoinUnits(amount).split(".");
  return `${BigInt(whole).toLocaleString("en-US")}.${fraction.replace(/0+$/, "").padEnd(2, "0")}`;
}

const field = "block min-w-0 space-y-1.5 text-sm text-zinc-700";
const input =
  "block min-h-10 w-full min-w-0 border border-zinc-300 bg-white px-3 py-2 text-base text-zinc-950 placeholder:text-zinc-400 focus:border-zinc-950 focus:outline-none sm:text-sm";
const toggle = "flex cursor-pointer items-center gap-2.5 text-sm text-zinc-800";
const section = "space-y-5 border-t border-zinc-200 py-6";
const heading = "text-lg font-medium tracking-tight";

export function CreateDealFlow({
  kycAvailable,
  activeAddress,
  deals,
  protocolConfig,
  busyAction,
  onSubmitDeal,
  onImportCheckout,
  onCreateCheckout,
  onConnect,
  onOpenDeals,
}: CreateDealFlowProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [imported, setImported] = useState<CheckoutImport | null>(null);
  const minimumHours = Math.max(1, Math.ceil(protocolConfig.minInspectionMs / 3_600_000));
  const [form, setForm] = useState(() => initialDraft(minimumHours));
  const [formError, setFormError] = useState<string | null>(null);
  if (imported?.kind === "ready") {
    return (
      <KycCheckoutReview
        checkout={imported.checkout}
        activeAddress={activeAddress}
        existing={deals.some(d => d.dealId === imported.checkout.plan.dealId)}
        protocolConfig={protocolConfig}
        busyAction={busyAction}
        onCreate={onCreateCheckout}
        onOpenDeals={onOpenDeals}
        onBack={() => setImported(null)}
      />
    );
  }

  async function readCheckout(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".json") || file.size > 16 * 1024) {
      setImported({ kind: "failed", message: "Choose a signed JSON file up to 16 KiB." });
      return;
    }
    setImported({ kind: "reading" });
    try {
      const checkout = onImportCheckout(await file.text());
      setImported({ kind: "ready", checkout });
    } catch {
      setImported({ kind: "failed", message: "Could not verify this checkout. Choose the original signed Preprod JSON file." });
    }
  }

  const walletConnected = Boolean(activeAddress);
  const { milestones, stablecoinSymbol } = form;
  const preview = previewDeal(form, protocolConfig.protocolFeeBps);
  const isBusy = busyAction === "create-deal";
  const canSubmit = walletConnected && !busyAction && imported?.kind !== "reading" && !protocolConfig.paused &&
    !("error" in preview) && (!form.requireMidnightKyc || kycAvailable);

  function update(patch: Partial<CreateDealFormInput>) {
    setFormError(null);
    setForm((current) => ({ ...current, ...patch }));
  }

  function updateMilestone(index: number, patch: Partial<MilestoneDraft>) {
    update({ milestones: milestones.map((m, i) => (i === index ? { ...m, ...patch } : m)) });
  }

  function addMilestone() {
    const days = Math.min(365, milestones[milestones.length - 1].deadlineDays + 7);
    update({ milestones: [...milestones, newMilestone(days)] });
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    if (!form.title.trim() || !form.governingLaw.trim()) {
      setFormError("Enter a deal title and governing law.");
      return;
    }

    if (milestones.some(m => !m.deliverables.trim() || !m.acceptanceCriteria.trim())) {
      setFormError("Describe the deliverables and acceptance criteria for each milestone.");
      return;
    }

    const error = participantError(activeAddress, form.sellerAddress.trim(), form.arbiterAddress.trim());
    if (error) return setFormError(error);
    if (form.enableBroker && !isPaymentAddress(form.brokerAddress.trim())) {
      return setFormError("Enter a valid Preprod payment address for the broker.");
    }

    setFormError(null);
    try {
      await onSubmitDeal({
        ...form,
        sellerAddress: form.sellerAddress.trim(),
        arbiterAddress: form.arbiterAddress.trim(),
        brokerAddress: form.enableBroker ? form.brokerAddress.trim() : "",
      });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-12">
      <div className="min-w-0 lg:col-span-8">
        <div className="pb-7">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h1 className="text-3xl font-medium tracking-tight sm:text-4xl">New deal</h1>
            <input type="file" hidden ref={fileInput} accept=".json,application/json"
              aria-label="Signed KYC checkout file" onChange={readCheckout} />
            <button type="button" onClick={() => fileInput.current?.click()}
              disabled={Boolean(busyAction) || imported?.kind === "reading"} aria-describedby="checkout-help"
              className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-blue-700 hover:underline disabled:opacity-40">
              <FileInput className="size-4" />
              {imported?.kind === "reading" ? "Checking file…" : "Import KYC checkout"}
            </button>
          </div>
          <p className="mt-2 text-sm leading-6 text-zinc-600">
            {walletConnected ? "You are the buyer." : <button type="button" className="text-blue-700 hover:underline" onClick={onConnect}>Connect the buyer’s wallet.</button>}{" "}
            Use separate Preprod wallets for the seller and arbiter. Keep personal information out of the terms.
          </p>
          <p id="checkout-help" className="mt-1 text-xs leading-5 text-zinc-600">
            For Midnight KYC, import the issuer’s signed checkout. It uses sample credentials on Preprod. Your browser checks the JSON locally.
            Never select a private key or recovery file.
          </p>
          {imported?.kind === "failed" && (
            <p role="alert" className="mt-2 text-sm text-red-700">{imported.message}</p>
          )}
        </div>

        <section className={section}>
          <h2 className={heading}>Deal details</h2>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className={`${field} sm:col-span-2`}>
              <span>Deal title</span>
              <input
                required
                value={form.title}
                placeholder="Name this agreement"
                onChange={(e) => update({ title: e.target.value })}
                className={input}
              />
            </label>
            <label className={field}>
              <span>Payment currency</span>
              <select
                value={stablecoinSymbol}
                className={input}
                onChange={(e) =>
                  update({ stablecoinSymbol: e.target.value === "USDCx" ? "USDCx" : "tUSDCx" })
                }
              >
                <option value="tUSDCx">tUSDCx</option>
                <option value="USDCx">USDCx</option>
              </select>
            </label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={field}>
              <span>Seller address</span>
              <input
                required
                spellCheck={false}
                value={form.sellerAddress}
                placeholder="addr_test1..."
                onChange={(e) => update({ sellerAddress: e.target.value })}
                className={`${input} font-mono`}
              />
            </label>
            <label className={field}>
              <span>Arbiter address</span>
              <input
                required
                spellCheck={false}
                value={form.arbiterAddress}
                placeholder="addr_test1..."
                onChange={(e) => update({ arbiterAddress: e.target.value })}
                className={`${input} font-mono`}
              />
            </label>
          </div>
          <p className="text-xs leading-5 text-zinc-600">
            The buyer reviews delivery. The arbiter handles disputes. A broker can receive commission without approving payments.
          </p>
          <label className={toggle}>
            <input
              type="checkbox"
              checked={form.enableBroker}
              className="size-4 accent-zinc-950"
              onChange={(e) => update({ enableBroker: e.target.checked })}
            />
            Include broker commission
          </label>
          {form.enableBroker && (
            <div className="grid gap-4 sm:grid-cols-3">
              <label className={`${field} sm:col-span-2`}>
                <span>Broker address</span>
                <input
                  required
                  spellCheck={false}
                  value={form.brokerAddress}
                  placeholder="addr_test1..."
                  onChange={(e) => update({ brokerAddress: e.target.value })}
                  className={`${input} font-mono`}
                />
              </label>
              <label className={field}>
                <span>Broker fee (%)</span>
                <input
                  required
                  type="number"
                  min="0.01"
                  max={MAX_BROKER_FEE_BPS / 100}
                  step="0.01"
                  defaultValue={form.brokerFeeBps / 100}
                  onChange={(e) =>
                    update({ brokerFeeBps: Math.round(Number(e.target.value) * 100) })
                  }
                  className={input}
                />
              </label>
            </div>
          )}
        </section>

        <section className={section}>
          <div>
            <h2 className={heading}>Milestones</h2>
            <p className="mt-1 text-sm text-zinc-600">
              All milestone fields are required. Count days from deal creation.
            </p>
          </div>
          {milestones.map((m, idx) => (
            <fieldset key={idx} className="min-w-0 space-y-3">
              <legend className="sr-only">Milestone {idx + 1}</legend>
              <div className="grid grid-cols-12 items-end gap-3">
                <label className={`${field} col-span-12 sm:col-span-5`}>
                  <span>Milestone {idx + 1}</span>
                  <input
                    required
                    pattern=".*\S.*"
                    value={m.title}
                    placeholder="What will be delivered?"
                    onChange={(e) => updateMilestone(idx, { title: e.target.value })}
                    className={input}
                  />
                </label>
                <label className={`${field} col-span-6 sm:col-span-3`}>
                  <span>Amount ({stablecoinSymbol})</span>
                  <input
                    required
                    inputMode="decimal"
                    value={m.amountUsd}
                    placeholder="0.00"
                    onChange={(e) => updateMilestone(idx, { amountUsd: e.target.value })}
                    className={`${input} tabular-nums`}
                  />
                </label>
                <label className={`${field} col-span-4 sm:col-span-3`}>
                  <span>Due in days</span>
                  <input
                    required
                    type="number"
                    min={1}
                    max={365}
                    value={m.deadlineDays || ""}
                    onChange={(e) => updateMilestone(idx, { deadlineDays: Number(e.target.value) })}
                    className={input}
                  />
                </label>
                {milestones.length > 1 && (
                  <button
                    type="button"
                    className="col-span-2 flex h-10 items-center justify-center text-zinc-500 hover:text-red-600 sm:col-span-1"
                    aria-label={`Remove milestone ${idx + 1}`}
                    onClick={() => update({ milestones: milestones.filter((_, i) => i !== idx) })}
                  >
                    <Trash2 className="size-4" />
                  </button>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className={field}>
                  <span>Deliverables</span>
                  <textarea
                    required
                    rows={2}
                    value={m.deliverables}
                    className={input}
                    onChange={(e) => updateMilestone(idx, { deliverables: e.target.value })}
                  />
                </label>
                <label className={field}>
                  <span>Acceptance criteria</span>
                  <textarea
                    required
                    rows={2}
                    value={m.acceptanceCriteria}
                    className={input}
                    onChange={(e) => updateMilestone(idx, { acceptanceCriteria: e.target.value })}
                  />
                </label>
              </div>
            </fieldset>
          ))}
          <button
            type="button"
            onClick={addMilestone}
            disabled={milestones.length >= MAX_MILESTONES}
            className="inline-flex items-center gap-1.5 text-sm font-medium hover:underline disabled:opacity-40"
          >
            <Plus className="size-4" /> Add milestone
            <span className="font-normal text-zinc-500">
              ({milestones.length}/{MAX_MILESTONES})
            </span>
          </button>
        </section>

        <section className={section}>
          <h2 className={heading}>Release terms</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={field}>
              <span>Buyer inspection time (hours)</span>
              <input
                required
                type="number"
                min={minimumHours}
                max={Math.max(720, minimumHours)}
                value={form.inspectionPeriodHours || ""}
                className={input}
                onChange={(e) => update({ inspectionPeriodHours: Number(e.target.value) })}
              />
            </label>
            <label className={field}>
              <span>Governing law</span>
              <input
                required
                value={form.governingLaw}
                className={input}
                placeholder="State or country"
                onChange={(e) => update({ governingLaw: e.target.value })}
              />
            </label>
          </div>
          <label className={toggle}>
            <input
              type="checkbox"
              checked={form.enableHoldback}
              className="size-4 accent-zinc-950"
              onChange={(e) => update({ enableHoldback: e.target.checked })}
            />
            Release part of the final payout gradually
          </label>
          {form.enableHoldback && (
            <div className="grid grid-cols-2 gap-4">
              <label className={field}>
                <span>Holdback (%)</span>
                <input
                  required
                  type="number"
                  min="0.01"
                  max={MAX_HOLDBACK_BPS / 100}
                  step="0.01"
                  defaultValue={form.holdbackBps / 100}
                  className={input}
                  onChange={(e) =>
                    update({ holdbackBps: Math.round(Number(e.target.value) * 100) })
                  }
                />
              </label>
              <label className={field}>
                <span>Vesting days</span>
                <input
                  required
                  type="number"
                  min={1}
                  max={365}
                  value={form.holdbackDurationDays || ""}
                  onChange={(e) => update({ holdbackDurationDays: Number(e.target.value) })}
                  className={input}
                />
              </label>
            </div>
          )}
          {kycAvailable && (
            <>
              <label className={toggle}>
                <input type="checkbox" aria-describedby="kyc-help" checked={form.requireMidnightKyc}
                  className="size-4 accent-zinc-950" onChange={e => update({ requireMidnightKyc: e.target.checked })} />
                Require Midnight test identity checks (KYC)
              </label>
              <p id="kyc-help" className="text-xs leading-5 text-zinc-600">
                Test attestors match Preprod. Use this browser for funding and release so the sample credentials stay available.
              </p>
            </>
          )}
        </section>

        <details className={section}>
          <summary className="cursor-pointer text-sm font-medium">Private terms and NDA (optional)</summary>
          <p className="text-xs leading-5 text-zinc-600">
            This browser stores the terms and viewing keys together. Avoid sensitive information.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className={field}>
              <span>Buyer entity</span>
              <input
                value={form.buyerLegalName}
                className={input}
                onChange={(e) => update({ buyerLegalName: e.target.value })}
              />
            </label>
            <label className={field}>
              <span>Seller entity</span>
              <input
                value={form.sellerLegalName}
                className={input}
                onChange={(e) => update({ sellerLegalName: e.target.value })}
              />
            </label>
          </div>
          <label className={field}>
            <span>Description</span>
            <textarea
              rows={2}
              value={form.description}
              className={input}
              onChange={(e) => update({ description: e.target.value })}
            />
          </label>
          <label className={field}>
            <span>NDA text</span>
            <textarea
              rows={3}
              value={form.ndaText}
              className={input}
              onChange={(e) => update({ ndaText: e.target.value })}
            />
          </label>
        </details>
      </div>

      <aside className="min-w-0 border-t border-zinc-200 pt-6 lg:col-span-4 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
        <div className="space-y-5 lg:sticky lg:top-28">
          <div>
            <h2 className="text-sm text-zinc-600">Total to fund</h2>
            <p className="mt-1 break-words text-3xl font-medium tracking-tight tabular-nums">
              {"error" in preview ? "Pending" : formatAmount(preview.total)}{" "}
              <span className="text-base font-normal tracking-normal text-zinc-600">
                {stablecoinSymbol}
              </span>
            </p>
          </div>
          {"error" in preview ? (
            <p className="text-sm text-zinc-600" aria-live="polite">
              {preview.error}
            </p>
          ) : (
            <>
              <dl className="space-y-3 border-y border-zinc-200 py-5 text-sm tabular-nums [&>div]:flex [&>div]:justify-between [&>div]:gap-3 [&_dd]:min-w-0 [&_dd]:break-words [&_dd]:text-right">
                <div>
                  <dt>Protocol ({formatBps(protocolConfig.protocolFeeBps)})</dt>
                  <dd>{formatAmount(preview.protocolFee)}</dd>
                </div>
                {form.enableBroker && (
                  <div>
                    <dt>Broker ({formatBps(form.brokerFeeBps)})</dt>
                    <dd>{formatAmount(preview.brokerFee)}</dd>
                  </div>
                )}
                {form.enableHoldback && (
                  <div>
                    <dt>Held back</dt>
                    <dd>{formatAmount(preview.holdbackAmount)}</dd>
                  </div>
                )}
                <div className="border-t border-zinc-200 pt-3 font-medium">
                  <dt>Seller at release</dt>
                  <dd>{formatAmount(preview.seller)}</dd>
                </div>
              </dl>
              <p className="text-xs leading-5 text-zinc-600">
                Estimated payouts in {stablecoinSymbol}. Network fees are paid separately in tADA.
              </p>
            </>
          )}
          {protocolConfig.paused && (
            <p role="alert" className="text-sm text-red-700">
              New deals are paused.
            </p>
          )}
          {formError && (
            <p role="alert" className="break-words text-sm text-red-700">
              {formError}
            </p>
          )}
          <button
            type={walletConnected ? "submit" : "button"}
            onClick={walletConnected ? undefined : onConnect}
            disabled={walletConnected && !canSubmit}
            className="inline-flex min-h-11 w-full items-center justify-center gap-2 bg-zinc-950 px-4 py-3 text-sm font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isBusy ? (
              <>
                <Loader2 className="size-4 animate-spin" /> Creating deal...
              </>
            ) : (
              <>
                {walletConnected ? "Create deal on Preprod" : "Connect buyer wallet"}{" "}
                <ArrowRight className="size-4" />
              </>
            )}
          </button>
          <p className="text-xs leading-5 text-zinc-600">
            {walletConnected
              ? "Your wallet will request a refundable tADA deposit plus a network fee. Fund the deal after creation confirms."
              : "Connect the buyer’s Preprod wallet to create this deal."}
          </p>
        </div>
      </aside>
    </form>
  );
}
