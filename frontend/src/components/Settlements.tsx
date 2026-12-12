import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import type { EscrowDeployment } from "3scrow-off-chain";
import type { PreDeployDefaults } from "../lib/deployment.js";
import { cardanoscanTxUrl, formatTokenAmount, shortenHex } from "../lib/fees.js";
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

function SettlementRow({ hash, dealId, symbol, total, payments, deposit }: Receipt) {
  const { name, checkout } = featured.get(hash) ?? { name: "Deal #" + dealId.slice(0, 8) };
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
      {checkout?.midnightTermsHash && (
        <p className="mt-2 text-zinc-600">
          A local Midnight devnet verified both sample credentials. Cardano checked the signatures at funding and release.
        </p>
      )}
      {checkout && (
        <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1">
          {Object.entries({ ...checkout.steps, Release: hash }).map(([step, tx]) => (
            <a key={tx} href={cardanoscanTxUrl(tx)} target="_blank" rel="noreferrer"
              className="inline-flex items-center gap-1 text-blue-700 hover:underline">
              {step} <ArrowUpRight size={14} />
            </a>
          ))}
          {checkout.midnightTermsHash && (
            <a href="https://github.com/honeycomb-Technologies/3scrow/blob/main/off-chain/deployments/vespr-kyc.json"
              target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-blue-700 hover:underline">
              Signed KYC record <ArrowUpRight size={14} />
            </a>
          )}
        </div>
      )}
    </article>
  );
}
