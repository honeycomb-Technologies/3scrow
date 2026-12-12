import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import type { EscrowDeployment } from "3scrow-off-chain";
import type { PreDeployDefaults } from "../lib/deployment.js";
import { cardanoscanTxUrl, formatDuration, formatTokenAmount, shortenHex } from "../lib/fees.js";
import { createCardanoProvider, type CardanoProviderConfig } from "../lib/provider.js";
import { createSettlementReader, featured, historyLimit, type Receipt } from "../lib/settlements.js";

export function Settlements({ config, defaults, vault, refreshKey }: {
  config: CardanoProviderConfig;
  defaults: PreDeployDefaults;
  vault: EscrowDeployment["escrowVault"];
  refreshKey: number;
}) {
  const read = useMemo(() => createSettlementReader(createCardanoProvider(config), vault, defaults),
    [config, vault, defaults]);
  const [result, setResult] = useState<{ receipts: Receipt[]; incomplete: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal).then(next => {
      if (!controller.signal.aborted) setResult(next);
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ receipts: [], incomplete: true });
    });
    return () => controller.abort();
  }, [read, refreshKey]);

  return (
    <section className="mt-10">
      <h2 id="settlements" tabIndex={-1} className="text-xl font-medium tracking-tight">Preprod settlements</h2>
      <p className="mt-1 mb-4 text-sm text-zinc-600">
        Payouts from the last {historyLimit} vault transactions and {featured.size} featured deals. Vesting shows the original holdback.
      </p>
      {!result && <p role="status" className="text-sm text-zinc-600">Reading Preprod payouts…</p>}
      {result?.incomplete && <p role="status" className="mb-3 text-sm text-zinc-600">Some settlement data is unavailable. Select Sync to retry.</p>}
      {result?.receipts.map(receipt => <SettlementRow key={receipt.hash} {...receipt} />)}
    </section>
  );
}

function SettlementRow(receipt: Receipt) {
  const [expanded, setExpanded] = useState(false);
  const { hash, dealId, symbol, total, payments, deposit } = receipt;
  const { name, checkout, dispute } = featured.get(hash) ?? { name: "Deal #" + dealId.slice(0, 8) };
  return (
    <article aria-label={name} className="border-t border-zinc-200 py-4 text-[13px] last:border-b">
      <div className="flex flex-wrap justify-between gap-2 font-medium">
        <h3>{name}</h3>
        <a href={cardanoscanTxUrl(hash)} target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 font-mono text-xs text-blue-700 hover:underline">
          {shortenHex(hash, 8, 6)} <ArrowUpRight size={14} />
        </a>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 tabular-nums text-zinc-600">
        <span className="font-medium text-zinc-950">{formatTokenAmount(total, symbol)}</span>
        {payments.map(p => <span key={p.role}>{p.role} {formatTokenAmount(p.amount, "").trim()}</span>)}
        {checkout && <span>Deposit returned {formatTokenAmount(deposit, "tADA")}</span>}
      </div>
      {checkout?.signedRecord && (
        <p className="mt-2 text-zinc-600">
          A local Midnight devnet verified both sample credentials. Cardano checked the signatures at funding and release.
        </p>
      )}
      {(checkout || dispute) && (
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
          {Object.entries(dispute ? { "Dispute opened": dispute.opened, Settlement: hash } : { ...checkout?.steps, Release: hash }).map(([step, tx]) => (
            <a key={tx} href={cardanoscanTxUrl(tx)} target="_blank" rel="noreferrer"
              className="inline-flex items-center gap-1 text-blue-700 hover:underline">
              {step} <ArrowUpRight size={14} />
            </a>
          ))}
          {checkout?.signedRecord && (
            <a href="https://github.com/honeycomb-Technologies/3scrow/blob/main/off-chain/deployments/vespr-kyc.json"
              target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">
              Signed KYC record <ArrowUpRight size={14} />
            </a>
          )}
        </div>
      )}
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        className="mt-2 inline-flex items-center gap-1 text-blue-700 hover:underline">
        Payment breakdown <ChevronDown size={14} className={expanded ? "rotate-180" : ""} />
      </button>
      {expanded && <ReceiptDetails {...receipt} />}
    </article>
  );
}

function ReceiptDetails({ total, payments, symbol, holdbackDurationMs, inspectionPeriodMs, requireMidnightKyc }: Receipt) {
  const amount = (role: string) => payments.find(p => p.role === role)?.amount ?? 0n;
  const seller = amount("Seller");
  const vesting = amount("Vesting");
  const rows: [string, bigint][] = [
    ["Buyer refund", amount("Buyer")],
    ["Broker commission", amount("Broker")],
    ["Protocol fee", amount("Protocol")],
    ["Seller at release", seller],
    ["Seller vesting over " + formatDuration(holdbackDurationMs), vesting],
  ];

  return (
    <div className="mt-4 grid gap-4 border-t border-zinc-200 pt-5 sm:grid-cols-2 sm:gap-10">
      <div>
        <h4 className="text-sm text-zinc-600">Amount settled</h4>
        <p className="mt-1 text-3xl font-medium tracking-tight">{formatTokenAmount(total, symbol)}</p>
        <p className="mt-2 text-zinc-600">
          {formatDuration(inspectionPeriodMs)} inspection window
          {requireMidnightKyc && " · Midnight KYC"}
        </p>
      </div>
      <dl className="divide-y divide-zinc-200 text-sm tabular-nums">
        {rows.filter(([, value]) => value > 0n).map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2 py-2 first:pt-0">
            <dt className="text-zinc-600">{label}</dt>
            <dd>{formatTokenAmount(value, "").trim()}</dd>
          </div>
        ))}
        {vesting > 0n && (
          <div className="flex justify-between gap-2 pt-3 font-medium text-blue-700">
            <dt>Seller total</dt>
            <dd>{formatTokenAmount(seller + vesting, symbol)}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
