import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import type { EscrowConfig } from "3scrow-off-chain";
import {
  decryptEvidenceWithViewingKey,
  type DisputeEvidencePayload,
  generateViewingKey,
} from "3scrow-midnight";

import { describeStablecoin, type DeploymentLoadState } from "../lib/deployment.js";
import { canActAs } from "../lib/deal-actions.js";
import type { DemoRole, WalletConnectionState, UnifiedDeal } from "../lib/domain.js";
import {
  BPS_DENOMINATOR,
  calcDisputeSplit,
  formatBps,
  formatRelativeCountdown,
  formatTokenAmount,
  shortenHex,
} from "../lib/fees.js";

export interface DisputeRoomProps {
  readonly walletState: WalletConnectionState;
  readonly attestorGate: string | null;
  readonly deals: readonly UnifiedDeal[];
  readonly selectedDealId: string | null;
  readonly onSelectDeal: (dealId: string) => void;
  readonly deploymentState: DeploymentLoadState;
  readonly protocolConfig: EscrowConfig;
  readonly busyAction: string | null;
  readonly onRaiseDispute: (
    dealId: string,
    payload: {
      readonly summary: string;
      readonly narrative: string;
      readonly attachment?: File;
    },
  ) => Promise<void>;
  readonly onSubmitEvidence: (
    dealId: string,
    payload: {
      readonly summary: string;
      readonly narrative: string;
      readonly attachment?: File;
    },
  ) => Promise<void>;
  readonly onResolveDispute: (
    dealId: string,
    params: { readonly buyerBps: number; readonly sellerBps: number; readonly rationale: string },
  ) => Promise<void>;
}

type InspectorKeyRole = "arbiter" | "buyer" | "seller" | "public";

interface DecryptedEvidenceResult {
  readonly status: "decrypted" | "denied";
  readonly payload?: DisputeEvidencePayload;
  readonly errorReason?: string;
}

export function DisputeRoom(props: DisputeRoomProps) {
  const disputeFirstDeals = useMemo(() => {
    return [...props.deals].sort((a, b) => {
      const aDisputed = a.datum.status.kind === "Disputed" && !a.settledOutcome ? 0 : 1;
      const bDisputed = b.datum.status.kind === "Disputed" && !b.settledOutcome ? 0 : 1;
      return aDisputed - bDisputed;
    });
  }, [props.deals]);

  const activeDeal =
    disputeFirstDeals.find((d) => d.dealId === props.selectedDealId) ??
    disputeFirstDeals[0] ??
    null;

  const [inspectorRole, setInspectorRole] = useState<InspectorKeyRole>("public");
  const [publicDummyKey] = useState<string>(() => generateViewingKey());
  const [decryptionResults, setDecryptionResults] = useState<
    Record<number, DecryptedEvidenceResult>
  >({});

  const [evidenceSummary, setEvidenceSummary] = useState("");
  const [evidenceNarrative, setEvidenceNarrative] = useState("");
  const [attachment, setAttachment] = useState<File>();

  const [buyerBps, setBuyerBps] = useState(2500);
  const [verdictRationale, setVerdictRationale] = useState("");

  const sellerBps = BPS_DENOMINATOR - buyerBps;

  useEffect(() => {
    let active = true;
    const run = async () => {
      setDecryptionResults({});
      if (!activeDeal || !activeDeal.privateVault) {
        return;
      }

      const envelopes = activeDeal.privateVault.evidenceEnvelopes;
      const keyHex =
        inspectorRole === "public"
          ? publicDummyKey
          : activeDeal.privateVault.viewingKeys[inspectorRole];

      const results: Record<number, DecryptedEvidenceResult> = {};
      for (let i = 0; i < envelopes.length; i += 1) {
        const envelope = envelopes[i]!;
        try {
          const opened = await decryptEvidenceWithViewingKey(envelope, keyHex);
          results[i] = { status: "decrypted", payload: opened.evidence };
        } catch (error) {
          results[i] = {
            status: "denied",
            errorReason: error instanceof Error ? error.message : String(error),
          };
        }
      }
      if (active) setDecryptionResults(results);
    };
    void run();
    return () => {
      active = false;
    };
  }, [activeDeal, inspectorRole, publicDummyKey]);

  if (!activeDeal) {
    return (
      <div className="border-y border-zinc-200 py-12 text-center text-xs text-zinc-500">
        No deals available.
      </div>
    );
  }

  const coin = describeStablecoin(
    activeDeal.datum.stablecoin,
    props.deploymentState.defaults,
  );
  const isDisputed = activeDeal.datum.status.kind === "Disputed" && !activeDeal.settledOutcome;
  const canAct = (role: DemoRole) => canActAs(activeDeal, role, props.walletState, props.deploymentState);
  const canSubmit = canAct("buyer") || canAct("seller");
  const canRule = canAct("arbiter");
  const gate = activeDeal.datum.midnightGate;
  const canAttest = gate.kind === "script" && gate.hash === props.attestorGate;
  const split = calcDisputeSplit(
    activeDeal.remainingStablecoin,
    activeDeal.datum.protocolFeeBps,
    activeDeal.datum.broker,
    buyerBps,
  );

  const envelopes = activeDeal.privateVault?.evidenceEnvelopes ?? [];
  const busyEvidence =
    props.busyAction === `evidence:${activeDeal.dealId}` ||
    props.busyAction === `dispute:${activeDeal.dealId}`;
  const busyResolve = props.busyAction === `resolve:${activeDeal.dealId}`;

  return (
    <div className="space-y-8">
      {/* Top Deal Selector Row */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 pb-5">
        <div>
          <h1 className="text-3xl font-medium tracking-tight sm:text-4xl text-zinc-950">Dispute room</h1>
          <p className="mt-2 text-sm text-zinc-600">The opening evidence hash is public. Evidence files and viewing keys stay in this browser.</p>
          {isDisputed && activeDeal.datum.status.kind === "Disputed" && (
            <p className="mt-0.5 font-mono text-xs text-zinc-500">
              Fallback{" "}
              {activeDeal.datum.status.wasDelivered ? "50/50 split" : "100% buyer refund"}{" "}
              {formatRelativeCountdown(
                activeDeal.datum.status.disputedAt + activeDeal.datum.disputeTimeoutMs,
              )}
            </p>
          )}
        </div>

        <select
          value={activeDeal.dealId}
          onChange={(e) => props.onSelectDeal(e.target.value)}
          className="max-w-full border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-900 focus:border-zinc-950 focus:outline-none"
          aria-label="Select deal"
        >
          {disputeFirstDeals.map((deal) => (
            <option key={deal.dealId} value={deal.dealId}>
              {shortenHex(deal.dealId, 6, 4)} · {deal.settledOutcome ? "Closed" : deal.datum.status.kind === "AwaitingFunding" ? "Unfunded" : deal.datum.status.kind}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
        {/* Left: Sealed Evidence Ledger */}
        <section className="space-y-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
              Local evidence ({envelopes.length})
            </h2>
            {envelopes.length > 0 && <div className="flex items-center gap-3 text-xs">
              <span className="text-zinc-500">Viewing key</span>
              {(["arbiter", "buyer", "seller", "public"] as const).map((role) => (
                <button
                  key={role}
                  type="button"
                  aria-pressed={inspectorRole === role}
                  onClick={() => setInspectorRole(role)}
                  className={`capitalize transition ${
                    inspectorRole === role
                      ? "font-medium text-zinc-950 underline underline-offset-4"
                      : "text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  {role}
                </button>
              ))}
            </div>}
          </div>

          {envelopes.length === 0 ? (
            <div className="border-y border-zinc-200 py-8 text-xs text-zinc-500">
              No evidence for this deal is stored in this browser.
            </div>
          ) : (
            <div className="divide-y divide-zinc-200 border-y border-zinc-200">
              {envelopes.map((env, idx) => {
                const res = decryptionResults[idx];
                const cipherHash = env.envelope.ciphertextHashHex;
                const firstAttachment = res?.payload?.attachmentDigests?.[0];
                return (
                  <div key={`${cipherHash}-${idx}`} className="space-y-2 py-4 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] text-zinc-500">
                        #{idx + 1} · {shortenHex(cipherHash, 10, 8)}
                      </span>
                      <span
                        className={`text-[11px] font-medium ${
                          res?.status === "decrypted" ? "text-emerald-700" : "text-zinc-500"
                        }`}
                      >
                        {res?.status === "decrypted" ? "Decrypted" : "Ciphertext only"}
                      </span>
                    </div>

                    {res?.status === "decrypted" && res.payload ? (
                      <div className="space-y-1">
                        <div className="font-medium text-zinc-950">{res.payload.summary}</div>
                        <p className="leading-relaxed text-zinc-600">{res.payload.narrative}</p>
                        {firstAttachment && (
                          <div className="font-mono text-[11px] text-zinc-500">
                            File digest · {firstAttachment.filename} · {shortenHex(firstAttachment.sha256Hex)}
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="font-mono text-[11px] text-zinc-500">
                        Access denied for {inspectorRole} key (AES-256-GCM).
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Submit Evidence / Raise Dispute Form */}
          {!activeDeal.settledOutcome && activeDeal.datum.status.kind === "AwaitingFunding" && (
            <p className="text-sm text-zinc-600">A deal must be funded before a dispute can be raised.</p>
          )}
          {activeDeal.datum.status.kind === "Disputed" && (
            <p className="text-xs text-zinc-600">
              Opening evidence hash <code>{shortenHex(activeDeal.datum.status.evidenceRoot, 10, 8)}</code>
            </p>
          )}
          {!activeDeal.settledOutcome && activeDeal.datum.status.kind !== "AwaitingFunding" && (!activeDeal.privateVault ? (
            <p className="text-sm text-zinc-600">
              {activeDeal.kycCheckout
                ? "This signed KYC checkout does not include the private keys needed to submit dispute evidence."
                : "Open this deal in the browser holding its private keys to submit evidence."}
            </p>
          ) : (
            <div className="space-y-3 pt-2">
              <div className="text-xs font-medium text-zinc-900">
                {isDisputed ? "Add sealed evidence" : "Raise dispute with evidence"}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  value={evidenceSummary}
                  onChange={(e) => setEvidenceSummary(e.target.value)}
                  placeholder="Summary"
                  className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                />
                <input
                  type="file"
                  aria-label="Include file digest only"
                  onChange={(e) => setAttachment(e.target.files?.[0])}
                  className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                />
              </div>
              <p className="text-xs text-zinc-600">Only the file name and SHA-256 digest are recorded. Files stay on your device.</p>
              <textarea
                rows={2}
                value={evidenceNarrative}
                onChange={(e) => setEvidenceNarrative(e.target.value)}
                placeholder="Evidence details"
                className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
              />
              {!canSubmit && (
                <p className="text-xs text-zinc-600">Connect the buyer or seller wallet to add evidence.</p>
              )}
              <button
                type="button"
                disabled={!canSubmit || props.busyAction !== null || !evidenceSummary.trim() || !evidenceNarrative.trim()}
                onClick={() => {
                  const payload = {
                    summary: evidenceSummary,
                    narrative: evidenceNarrative,
                    attachment,
                  };
                  if (isDisputed) void props.onSubmitEvidence(activeDeal.dealId, payload);
                  else void props.onRaiseDispute(activeDeal.dealId, payload);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-900 transition hover:bg-zinc-50 disabled:opacity-40"
              >
                {busyEvidence && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{isDisputed ? "Add local evidence" : "Raise dispute"}</span>
              </button>
            </div>
          ))}
        </section>

        {/* Right: Arbiter Ruling */}
        <section className="space-y-6 lg:col-span-5 lg:border-l lg:border-zinc-200 lg:pl-8">
          <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
            {isDisputed && canRule && canAttest && activeDeal.privateVault ? "Proposed ruling" : "Arbitration"}
          </h2>
          {!isDisputed || !canRule || !canAttest || !activeDeal.privateVault ? (
            <p className="text-sm text-zinc-600">
              {!isDisputed ? "This deal has no open dispute."
                : !canRule ? "Connect an arbiter wallet to issue a ruling."
                : !canAttest ? "Rulings require a local setup with matching Preprod attestors."
                : "Open this deal in the browser holding its private keys to issue a ruling."}
            </p>
          ) : (
            <>
              <div className="space-y-3">
                <div className="flex justify-between font-mono text-xs tabular-nums text-zinc-900">
                  <span>Buyer {buyerBps / 100}%</span>
                  <span>Seller {sellerBps / 100}%</span>
                </div>
                <input
                  aria-label="Buyer refund share"
                  type="range"
                  min={0}
                  max={10000}
                  step={250}
                  value={buyerBps}
                  onChange={(e) => setBuyerBps(Number(e.target.value))}
                  className="w-full accent-zinc-950"
                />
              </div>

              <dl className="space-y-2 border-y border-zinc-200 py-4 font-mono text-xs tabular-nums">
                <div className="flex justify-between text-zinc-700">
                  <dt>Buyer refund</dt>
                  <dd>{formatTokenAmount(split.buyerShare, coin.symbol)}</dd>
                </div>
                <div className="flex justify-between text-zinc-500">
                  <dt>Protocol ({formatBps(activeDeal.datum.protocolFeeBps)})</dt>
                  <dd>{formatTokenAmount(split.protocolFee, coin.symbol)}</dd>
                </div>
                {activeDeal.datum.broker && (
                  <div className="flex justify-between text-zinc-500">
                    <dt>Broker ({formatBps(activeDeal.datum.broker.feeBps)})</dt>
                    <dd>{formatTokenAmount(split.brokerFee, coin.symbol)}</dd>
                  </div>
                )}
                <div className="flex justify-between border-t border-zinc-100 pt-2 font-medium text-zinc-950">
                  <dt>Seller net</dt>
                  <dd>{formatTokenAmount(split.sellerNet, coin.symbol)}</dd>
                </div>
              </dl>

              <div className="space-y-1.5">
                <label className="block text-xs text-zinc-600">Ruling rationale (private)</label>
                <textarea
                  rows={3}
                  value={verdictRationale}
                  onChange={(e) => setVerdictRationale(e.target.value)}
                  className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                />
              </div>

              <button
                type="button"
                disabled={props.busyAction !== null || !verdictRationale.trim()}
                onClick={() =>
                  void props.onResolveDispute(activeDeal.dealId, {
                    buyerBps,
                    sellerBps,
                    rationale: verdictRationale,
                  })
                }
                className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-zinc-950 px-4 py-2.5 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-35"
              >
                {busyResolve && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Commit ruling &amp; settle</span>
              </button>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
