import { useEffect, useState } from "react";
import {
  computeDealTermsHash,
  decryptBundleWithViewingKey,
  type DecryptedTermsBundle,
  generateViewingKey,
  type PartyRole,
} from "3scrow-midnight";

import { describeStablecoin, type DeploymentLoadState } from "../lib/deployment.js";
import type { UnifiedDeal } from "../lib/domain.js";
import { formatBps, formatDuration, formatTokenAmount, shortenHex } from "../lib/fees.js";
import { KycProofDetails } from "./KycCheckoutReview.js";

export interface ObserverCompareProps {
  readonly deals: readonly UnifiedDeal[];
  readonly selectedDealId: string | null;
  readonly onSelectDeal: (dealId: string) => void;
  readonly onViewSettlements: () => void;
  readonly deploymentState: DeploymentLoadState;
}

type ViewerPerspective = PartyRole | "unauthorized";

export function ObserverCompare(props: ObserverCompareProps) {
  const activeDeal =
    props.deals.find((d) => d.dealId === props.selectedDealId) ?? props.deals[0] ?? null;

  const [perspective, setPerspective] = useState<ViewerPerspective>("unauthorized");
  const [unauthorizedKey] = useState<string>(() => generateViewingKey());
  const [decrypted, setDecrypted] = useState<DecryptedTermsBundle | null>(null);
  const [decryptError, setDecryptError] = useState<string | null>(null);
  const [hashVerified, setHashVerified] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!activeDeal?.privateVault) {
        setDecrypted(null);
        setDecryptError(
          "No local viewing key stored for this Preprod deal. The public fields are shown here.",
        );
        setHashVerified(false);
        return;
      }

      setDecrypted(null);
      setHashVerified(false);
      setDecryptError(null);
      const keyHex =
        perspective === "unauthorized"
          ? unauthorizedKey
          : activeDeal.privateVault.viewingKeys[perspective];

      try {
        const opened = await decryptBundleWithViewingKey(
          activeDeal.privateVault.bundle,
          keyHex,
        );
        const recomputedDigest = computeDealTermsHash(opened.terms, opened.termsSaltHex);
        const verified =
          recomputedDigest.toLowerCase() ===
          activeDeal.privateVault.bundle.termsHashHex.toLowerCase();
        if (active) {
          setDecrypted(opened);
          setDecryptError(null);
          setHashVerified(verified);
        }
      } catch {
        if (active) {
          setDecrypted(null);
          setDecryptError("This viewing key cannot unlock the private terms.");
          setHashVerified(false);
        }
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [activeDeal, perspective, unauthorizedKey]);

  const settlements = (
    <button type="button" onClick={props.onViewSettlements} className="text-blue-700 hover:underline">
      View completed deals
    </button>
  );
  if (!activeDeal) {
    return (
      <div className="border-y border-zinc-200 py-12 text-center text-xs text-zinc-500">
        No open deals. {settlements}
      </div>
    );
  }

  const coin = describeStablecoin(
    activeDeal.datum.stablecoin,
    props.deploymentState.defaults,
  );

  const publicRows: Array<{ readonly label: string; readonly value: string; readonly mono?: boolean }> = [
    { label: "Deal ID", value: shortenHex(activeDeal.dealId, 12, 8), mono: true },
    { label: "Status", value: activeDeal.settledOutcome ? "Settled" : activeDeal.datum.status.kind },
    {
      label: "Deal amount",
      value: formatTokenAmount(activeDeal.datum.totalAmount, coin.symbol),
      mono: true,
    },
    { label: "Protocol fee", value: formatBps(activeDeal.datum.protocolFeeBps), mono: true },
    {
      label: "Inspection",
      value: formatDuration(activeDeal.datum.inspectionPeriodMs),
      mono: true,
    },
    { label: "Terms commitment", value: shortenHex(activeDeal.datum.termsHash, 12, 8), mono: true },
    {
      label: "KYC gate",
      value: activeDeal.datum.requireMidnightKyc ? "Midnight withdraw-0" : "Disabled",
    },
    { label: "Party names / NDA", value: "Not on-chain" },
  ];

  return (
    <div className="space-y-8">
      {/* Header + Deal Selector + Perspective */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 pb-5">
        <div className="flex flex-wrap items-center gap-6">
          <h1 className="text-3xl font-medium tracking-tight sm:text-4xl">Privacy</h1>
          {activeDeal.privateVault && <div className="flex flex-wrap items-center gap-3 text-[13px]">
            {(["buyer", "seller", "arbiter", "broker", "unauthorized"] as const).map((role) => (
              <button
                key={role}
                type="button"
                aria-pressed={perspective === role}
                onClick={() => setPerspective(role)}
                className={`capitalize transition ${
                  perspective === role
                    ? "font-medium text-zinc-950 underline underline-offset-4"
                    : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                {role}
              </button>
            ))}
          </div>}
        </div>

        <select
          value={activeDeal.dealId}
          onChange={(e) => props.onSelectDeal(e.target.value)}
          className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 font-mono text-xs text-zinc-900 focus:border-zinc-950 focus:outline-none"
          aria-label="Select deal"
        >
          {props.deals.map((deal) => (
            <option key={deal.dealId} value={deal.dealId}>
              {shortenHex(deal.dealId, 5, 3)} ·{" "}
              {formatTokenAmount(
                deal.datum.totalAmount,
                describeStablecoin(deal.datum.stablecoin, props.deploymentState.defaults).symbol,
              )}
            </option>
          ))}
        </select>
      </div>

      <p className="max-w-2xl text-sm leading-relaxed text-zinc-600">
        This view shows open deals. Cardano records the amount and a hash of the terms.{" "}
        {activeDeal.kycCheckout
          ? "This browser has the signed checkout. The attestor keys stay with the issuer."
          : "Private terms require the original viewing keys."}{" "}
        {settlements}
      </p>
      <div className="grid grid-cols-1 gap-10 lg:grid-cols-2 lg:gap-0 lg:divide-x lg:divide-zinc-200">
        {/* Cardano Public State */}
        <section className="lg:pr-10">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
              Cardano public ledger
            </h2>
            <span className="text-xs text-zinc-500">Visible to everyone</span>
          </div>

          <dl className="divide-y divide-zinc-200 border-y border-zinc-200 text-xs">
            {publicRows.map((row) => (
              <div key={row.label} className="flex items-center justify-between gap-4 py-3">
                <dt className="text-zinc-500">{row.label}</dt>
                <dd
                  className={
                    row.mono
                      ? "font-mono tabular-nums text-zinc-900"
                      : "text-zinc-900"
                  }
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        </section>

        {/* Midnight Private Selective Disclosure */}
        <section className="lg:pl-10">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
              {activeDeal.kycCheckout ? "Signed test checkout"
                : activeDeal.privateVault ? `Midnight viewing key (${perspective})` : "Private terms"}
            </h2>
            <span
              className={`text-xs font-medium ${
                hashVerified || activeDeal.kycCheckout ? "text-emerald-700" : "text-zinc-500"
              }`}
            >
              {activeDeal.kycCheckout ? "Signatures verified" : decrypted
                ? hashVerified
                  ? "Local digest verified"
                  : "Digest mismatch"
                : "Redacted"}
            </span>
          </div>

          {activeDeal.kycCheckout ? (
            <div className="space-y-3 border-t border-zinc-200 py-3 text-sm">
              <h3 className="font-medium">{activeDeal.kycCheckout.plan.title}</h3>
              <p className="text-xs leading-5 text-zinc-600">
                The local Midnight Ledger 9 devnet checked sample buyer and seller credentials with Halo2.
                Cardano checks the attestor signatures.
              </p>
              <KycProofDetails checkout={activeDeal.kycCheckout} />
            </div>
          ) : decrypted ? (
            <dl className="divide-y divide-zinc-200 border-y border-zinc-200 text-xs">
              <div className="flex justify-between gap-4 py-3">
                <dt className="text-zinc-500">Title</dt>
                <dd className="text-right font-medium text-zinc-950">{decrypted.terms.title}</dd>
              </div>
              {decrypted.terms.buyerLegalName && (
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-zinc-500">Buyer</dt>
                  <dd className="text-right text-zinc-900">{decrypted.terms.buyerLegalName}</dd>
                </div>
              )}
              {decrypted.terms.sellerLegalName && (
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-zinc-500">Seller</dt>
                  <dd className="text-right text-zinc-900">{decrypted.terms.sellerLegalName}</dd>
                </div>
              )}
              <div className="flex justify-between gap-4 py-3">
                <dt className="text-zinc-500">Governing law</dt>
                <dd className="text-right text-zinc-900">{decrypted.terms.governingLaw}</dd>
              </div>
              <div className="space-y-1 py-3">
                <dt className="text-zinc-500">NDA</dt>
                <dd className="leading-relaxed text-zinc-700">{decrypted.terms.ndaText}</dd>
              </div>
              <div className="space-y-2 py-3">
                <dt className="text-zinc-500">Milestone deliverables</dt>
                <dd className="space-y-1.5">
                  {decrypted.terms.milestones.map((m) => (
                    <div key={m.index} className="text-zinc-700">
                      <span className="font-medium text-zinc-950">
                        {m.index + 1}. {m.title}
                      </span>{" "}
                      <span className="text-zinc-500">{m.deliverables}</span>
                    </div>
                  ))}
                </dd>
              </div>
            </dl>
          ) : (
            <div className="border-y border-zinc-200 py-8 text-xs text-zinc-500">
              {decryptError ?? "Encrypted ciphertext. Valid viewing key required."}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
