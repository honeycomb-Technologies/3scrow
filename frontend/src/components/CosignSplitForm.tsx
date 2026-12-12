import { useState } from "react";
import type { CosignSplit, SplitReview } from "../lib/cosign.js";
import { formatTokenAmount } from "../lib/fees.js";

export function CosignSplitForm({ dealId, buyerBps, symbol, busy, onCosign }: {
  dealId: string;
  buyerBps: number;
  symbol: string;
  busy: boolean;
  onCosign: CosignSplit;
}) {
  const [partialTxHex, setHex] = useState("");
  const [review, setReview] = useState<SplitReview>();
  return (
    <div className="space-y-3 border-t border-zinc-200 pt-3 text-xs text-zinc-700">
      <label className="block">
        Already signed by the other party? Match the split above and paste their CBOR.
        <input
          type="text"
          aria-label="Partial transaction CBOR"
          value={partialTxHex}
          maxLength={32768}
          disabled={busy}
          onChange={event => {
            setHex(event.target.value);
            setReview(undefined);
          }}
          placeholder="84a400..."
          className="mt-2 w-full border border-zinc-200 px-2.5 py-2 font-mono"
        />
      </label>
      {review && (
        <section className="space-y-3" aria-label="Preprod settlement">
          <p className="font-medium text-zinc-950">Final payouts on Preprod</p>
          {review.payouts.map(payout => (
            <div key={payout.role}>
              <p>{payout.role} · {formatTokenAmount(payout.amount, symbol)} + {formatTokenAmount(payout.lovelace, "tADA")}</p>
              <p className="break-all font-mono text-[11px] text-zinc-500">{payout.address}</p>
            </div>
          ))}
          <p>The first signer provides collateral and pays the {formatTokenAmount(review.fee, "tADA")} network fee.</p>
          <p>Co-signing closes this deal. Verify the transaction ID in your wallet.</p>
          <p className="break-all font-mono text-[11px]">{review.txHash}</p>
        </section>
      )}
      <button
        type="button"
        disabled={busy || !partialTxHex.trim()}
        onClick={async () => {
          setReview(await onCosign({ dealId, buyerBps, partialTxHex, reviewedHash: review?.txHash }));
        }}
        className="border border-zinc-950 px-3 py-2 font-medium text-zinc-950 hover:bg-zinc-50 disabled:opacity-35"
      >
        {review ? "Co-sign & submit" : "Review split"}
      </button>
    </div>
  );
}
