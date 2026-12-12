import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Loader2 } from "lucide-react";
import { assertCheckoutSettings, type EscrowConfig, type KycCheckout } from "3scrow-off-chain";
import { calcFinalSplit, formatAda, formatBps, formatTokenAmount } from "../lib/fees.js";

interface CheckoutProps {
  readonly checkout: KycCheckout;
  readonly activeAddress: string;
  readonly existing: boolean;
  readonly protocolConfig: EscrowConfig;
  readonly busyAction: string | null;
  readonly onCreate: (checkout: KycCheckout) => Promise<string>;
  readonly onOpenDeals: () => void;
  readonly onBack: () => void;
}

function creationIssue({ checkout, protocolConfig, activeAddress }: CheckoutProps, now: number) {
  if (protocolConfig.paused) return "New deals are paused.";
  if (checkout.plan.deadline <= now) return "The delivery deadline has passed. Request a new checkout.";
  try {
    assertCheckoutSettings(checkout, protocolConfig);
  } catch {
    return "Preprod settings have changed. Request a new checkout.";
  }
  if (!activeAddress) return "Connect the buyer’s Preprod wallet to create this deal.";
  if (activeAddress !== checkout.plan.buyerAddress) {
    return "Disconnect this wallet and reconnect with the buyer address shown here.";
  }
  return null;
}

export function KycProofDetails({ checkout }: { checkout: KycCheckout }) {
  const { proof } = checkout;
  return (
    <details className="text-xs leading-5">
      <summary className="cursor-pointer font-medium text-blue-700 hover:underline">
        Midnight devnet proof records
      </summary>
      <dl className="mt-2 divide-y divide-zinc-200 border-y border-zinc-200">
        {[
          ["Deal ID", proof.dealId],
          ["Terms commitment", proof.termsHash],
          ["Contract", proof.contractAddress],
          ["Deployment transaction", proof.deployTxId],
          ["Terms transaction", proof.termsTxId],
          ["Buyer proof transaction", proof.buyerTxId],
          ["Seller proof transaction", proof.sellerTxId],
        ].map(([label, value]) => (
          <div key={label} className="py-2">
            <dt className="text-zinc-600">{label}</dt>
            <dd className="break-all font-mono">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function KycCheckoutReview(props: CheckoutProps) {
  const { checkout, existing, busyAction, onCreate, onOpenDeals, onBack } = props;
  const { plan } = checkout;
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (existing || now >= plan.deadline) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(plan.deadline - now, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [existing, now, plan.deadline]);

  const blocked = existing ? null : creationIssue(props, now);
  const amount = BigInt(plan.amount);
  const split = calcFinalSplit(amount, plan.protocolFeeBps, null, 0);
  const deadline = new Date(plan.deadline);

  async function create() {
    if (existing || busyAction || creationIssue(props, Date.now())) return;
    setError(null);
    try {
      await onCreate(checkout);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create this deal.");
    }
  }

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-12">
      <section className="space-y-5 lg:col-span-8">
        <button type="button" onClick={onBack} disabled={Boolean(busyAction)}
          className="inline-flex items-center gap-1 text-sm text-blue-700 hover:underline disabled:opacity-40">
          <ArrowLeft size={15} /> Back to new deal
        </button>
        <div>
          <h1 className="text-3xl font-medium tracking-tight sm:text-4xl">{plan.title}</h1>
          <p role="status" className="mt-2 text-sm text-zinc-600">
            {existing ? "Signed checkout restored for this Preprod deal." : "Checkout signatures verified. Review the fixed terms before signing."}
          </p>
        </div>
        <dl className="divide-y divide-zinc-200 border-y border-zinc-200 text-sm">
          {[
            ["Buyer", plan.buyerAddress],
            ["Seller", plan.sellerAddress],
            ["Arbiter script", plan.arbiterHash],
            ["Fee collector", plan.feeTreasury],
          ].map(([label, value]) => (
            <div key={label} className="grid gap-1 py-3 sm:grid-cols-[9rem_1fr]">
              <dt className="text-zinc-600">{label}</dt>
              <dd className="break-all font-mono text-xs leading-5">{value}</dd>
            </div>
          ))}
          {[
            ["Deliverables", plan.deliverables],
            ["Acceptance criteria", plan.acceptanceCriteria],
            ["Delivery deadline", deadline.toLocaleString(undefined, { timeZoneName: "short" })],
            ["Buyer inspection", `${plan.inspectionPeriodMs / 3_600_000} hours after delivery`],
          ].map(([label, value]) => (
            <div key={label} className="grid gap-1 py-3 sm:grid-cols-[9rem_1fr]">
              <dt className="text-zinc-600">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked disabled className="size-4 accent-zinc-950" />
            Require Midnight test identity checks (KYC)
          </label>
          <p className="text-xs leading-5 text-zinc-600">
            The local Midnight Ledger 9 devnet checked sample buyer and seller credentials with Halo2.
            Cardano verifies the attestor signatures at funding and release. If a problem comes up, either party can open a dispute with an encrypted statement.
          </p>
          <KycProofDetails checkout={checkout} />
        </div>
      </section>
      <aside className="min-w-0 space-y-5 border-t border-zinc-200 pt-6 lg:col-span-4 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
        <div>
          <h2 className="text-sm text-zinc-600">{existing ? "Deal total" : "Total to fund"}</h2>
          <p className="mt-1 text-3xl font-medium tracking-tight tabular-nums">{formatTokenAmount(amount, "tUSDCx")}</p>
        </div>
        <dl className="space-y-3 border-y border-zinc-200 py-5 text-sm tabular-nums [&>div]:flex [&>div]:justify-between [&>div]:gap-3 [&_dd]:text-right">
          <div>
            <dt>Protocol ({formatBps(plan.protocolFeeBps)})</dt>
            <dd>{formatTokenAmount(split.protocolFee, "tUSDCx")}</dd>
          </div>
          <div className="font-medium">
            <dt>Seller at release</dt>
            <dd>{formatTokenAmount(split.immediateSeller, "tUSDCx")}</dd>
          </div>
          <div className="border-t border-zinc-200 pt-3">
            <dt>Refundable deposit</dt>
            <dd>{formatAda(BigInt(plan.minAda))}</dd>
          </div>
        </dl>
        {!existing && (
          <p className="text-xs leading-5 text-zinc-600">
            Create the deal with the deposit first. Fund it after confirmation. Your wallet shows network fees separately in tADA.
          </p>
        )}
        {(blocked || error) && !existing && (
          <p role="alert" className="text-sm text-red-700">{blocked ?? error}</p>
        )}
        <button type="button" onClick={existing ? onOpenDeals : create}
          disabled={!existing && Boolean(busyAction || blocked)}
          className="inline-flex min-h-11 w-full items-center justify-center gap-2 bg-zinc-950 px-4 py-3 text-sm font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40">
          {existing ? "Open deals" : busyAction === "create-deal" ? (
            <><Loader2 className="size-4 animate-spin" /> Creating deal…</>
          ) : "Create deal on Preprod"}
          <ArrowRight className="size-4" />
        </button>
        <p className="text-xs leading-5 text-zinc-600">
          Keep the signed JSON. Import it again under New deal if you switch browsers or clear local data.
        </p>
      </aside>
    </div>
  );
}
