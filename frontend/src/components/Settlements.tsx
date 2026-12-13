import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import type { EscrowDeployment } from "3scrow-off-chain";
import { walletRole } from "../lib/deal-actions.js";
import type { WalletConnectionState } from "../lib/domain.js";
import type { DeploymentLoadState, PreDeployDefaults } from "../lib/deployment.js";
import { cardanoscanTxUrl, formatDuration, formatTokenAmount, shortenHex } from "../lib/fees.js";
import { createCardanoProvider, type CardanoProviderConfig } from "../lib/provider.js";
import { createSettlementReader, type Receipt } from "../lib/settlements.js";

export function Settlements({ config, defaults, vault, refreshKey, wallet, deployment }: {
  config: CardanoProviderConfig;
  defaults: PreDeployDefaults;
  vault: EscrowDeployment["escrowVault"];
  refreshKey: number;
  wallet: WalletConnectionState | null;
  deployment: DeploymentLoadState;
}) {
  const read = useMemo(() => createSettlementReader(createCardanoProvider(config), vault, defaults),
    [config, vault, defaults]);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<Awaited<ReturnType<typeof read>>>();
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void read(controller.signal, pages).then(next => {
      if (!controller.signal.aborted) setResult(next);
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ receipts: [], incomplete: true, hasMore: false, scanned: 0 });
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [read, refreshKey, pages]);

  const rows = result?.receipts.flatMap(receipt => {
    const role = wallet && walletRole(receipt.parties, wallet, deployment);
    if (wallet && !role) return [];
    return [<SettlementRow key={receipt.hash} receipt={receipt} role={role} />];
  });
  return (
    <section className="mt-10">
      <h2 id="settlements" tabIndex={-1} className="text-xl font-medium tracking-tight">
        {wallet ? "My settlements" : "Public settlements"}
      </h2>
      <p className="mt-1 mb-4 text-sm leading-6 text-zinc-600">
        Confirmed payouts{wallet && " for deals linked to this wallet"}. Vesting shows the original holdback.
        {result && !result.incomplete && ` Checked ${result.scanned} vault transactions.`}
      </p>
      {result?.incomplete && <p role="status" className="mb-3 text-sm text-zinc-600">Some settlement data is unavailable. Select Sync to retry.</p>}
      {rows}
      {loading && <p role="status" className="py-3 text-sm text-zinc-600">Checking Preprod payments…</p>}
      {!loading && !result?.incomplete && !rows?.length &&
        <p className="border-t border-zinc-200 py-4 text-sm text-zinc-600">No matching settlements in these transactions.</p>}
      {result?.hasMore && <button type="button" disabled={loading} onClick={() => setPages(n => n + 1)}
        className="mt-3 py-2 text-sm font-medium text-blue-700 hover:underline disabled:opacity-50">
        Load older transactions
      </button>}
    </section>
  );
}

function SettlementRow({ receipt, role }: { receipt: Receipt; role: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const { hash, dealId, symbol, total, payments, deposit } = receipt;
  const name = "Deal #" + dealId.slice(0, 8);
  return (
    <article aria-label={name} className="border-t border-zinc-200 py-4 text-[13px] last:border-b">
      <div className="flex flex-wrap justify-between gap-2 font-medium">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-sm">{name}</h3>
          {role && <span className="font-normal capitalize text-zinc-600">{role}</span>}
          {receipt.disputed && <span className="font-normal text-zinc-600">Dispute settlement</span>}
          {receipt.requireMidnightKyc && <span className="font-normal text-zinc-600">Midnight KYC</span>}
        </div>
        <a href={cardanoscanTxUrl(hash)} target="_blank" rel="noreferrer"
          className="inline-flex items-center gap-1 font-mono text-xs text-blue-700 hover:underline">
          {shortenHex(hash, 8, 6)} <ArrowUpRight size={14} />
        </a>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 tabular-nums text-zinc-600">
        <span className="font-medium text-zinc-950">{formatTokenAmount(total, symbol)}</span>
        {payments.map(p => <span key={p.role}>{p.role} {formatTokenAmount(p.amount, "").trim()}</span>)}
        <span>Deposit returned {formatTokenAmount(deposit, "tADA")}</span>
      </div>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        className="mt-2 inline-flex items-center gap-1 py-1 text-blue-700 hover:underline">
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
