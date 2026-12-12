import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { decodePayoutTag, ROLE_BROKER, ROLE_BUYER, ROLE_SELLER, ROLE_TREASURY } from "3scrow-off-chain";
import type { PreDeployDefaults } from "../lib/deployment.js";
import { cardanoscanTxUrl, formatTokenAmount, shortenHex } from "../lib/fees.js";
import { createCardanoProvider, type CardanoProviderConfig } from "../lib/provider.js";

const settlements = [
  ["Mutual split", "ee8862a79a3a6a0618916650f0beaba3701e3c1a698d75b889754112c1b8c10a"],
  ["Final release with vesting", "f1c3bc8d20d5fe125494277a513f17583bc11812d3ec2a0966203e91290aacfa"],
] as const;

const labels = {
  [ROLE_BUYER]: "Buyer",
  [ROLE_SELLER]: "Seller",
  [ROLE_BROKER]: "Broker",
  [ROLE_TREASURY]: "Protocol",
};

type Payment = { role: string; amount: bigint };

export function Settlements({ config, defaults }: {
  config: CardanoProviderConfig;
  defaults: PreDeployDefaults;
}) {
  const [payments, setPayments] = useState<Record<string, Payment[] | null>>({});
  useEffect(() => {
    let active = true;
    setPayments({});
    const provider = createCardanoProvider(config);
    for (const [, hash] of settlements) {
      void provider.fetchUTxOs(hash).then(outputs => {
        const paid: Payment[] = [];
        for (const { input, output } of outputs) {
          if (input.txHash !== hash || !output.plutusData) continue;
          const token = output.amount.find(a => a.unit === defaults.testUsdcx.unit);
          if (!token) continue;
          const role = output.address === defaults.vesting.address
            ? "Vesting"
            : labels[decodePayoutTag(output.plutusData).roleTag];
          paid.push({ role, amount: BigInt(token.quantity) });
        }
        if (active) setPayments(prev => ({ ...prev, [hash]: paid.length ? paid : null }));
      }).catch(() => {
        if (active) setPayments(prev => ({ ...prev, [hash]: null }));
      });
    }
    return () => { active = false; };
  }, [config, defaults]);

  return (
    <section className="mt-10">
      <h2 className="text-xl font-medium tracking-tight">Selected settlements</h2>
      <p className="mt-1 mb-4 text-sm text-zinc-600">Original payouts on Preprod. Vesting balances above reflect subsequent claims.</p>
      {settlements.map(([title, hash]) => {
        const paid = payments[hash];
        return (
          <div key={hash} className="border-t border-zinc-200 py-4 text-[13px] last:border-b">
            <div className="flex flex-wrap justify-between gap-2 font-medium">
              <span>{title}</span>
              <a href={cardanoscanTxUrl(hash)} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-xs text-blue-700 hover:underline">
                {shortenHex(hash, 8, 6)} <ArrowUpRight size={14} />
              </a>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 tabular-nums text-zinc-600">
              {paid ? <>
                <span className="font-medium text-zinc-950">{formatTokenAmount(paid.reduce((sum, p) => sum + p.amount, 0n), "tUSDCx")}</span>
                {paid.map(p => <span key={p.role}>{p.role} {formatTokenAmount(p.amount, "").trim()}</span>)}
              </> : paid === null ? "Payouts unavailable. View the transaction for details." : "Reading outputs…"}
            </div>
          </div>
        );
      })}
    </section>
  );
}
