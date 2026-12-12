import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  MAX_RULING_FILE_BYTES, verifyDisputeRuling, type SealedDisputeEvidence,
} from "3scrow-off-chain";
import { downloadCaseFile, type ArbitrationBackup, type RulingInput } from "../lib/dispute.js";
import { PortableEvidence } from "./PortableEvidence.js";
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
  formatDuration,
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
  readonly onOpenDeals: (dealId: string) => void;
  readonly onExportArbitration: (dealId: string) => Promise<ArbitrationBackup | undefined>;
  readonly busyAction: string | null;
  readonly onRaiseDispute: (
    dealId: string,
    payload: SealedDisputeEvidence,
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
    params: RulingInput,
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

  if (!activeDeal) {
    return <p className="border-y border-zinc-200 py-10 text-sm text-zinc-600">No deals available.</p>;
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 pb-5">
        <div>
          <h1 className="text-3xl font-medium tracking-tight sm:text-4xl text-zinc-950">Dispute room</h1>
          <p className="mt-2 text-sm text-zinc-600">Review the deal and share evidence privately.</p>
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

      <DealCase {...props} activeDeal={activeDeal}
        key={[activeDeal.dealId, activeDeal.txHash, activeDeal.outputIndex, props.walletState.status,
          props.walletState.status === "connected" && props.walletState.address].join("/")} />
    </div>
  );
}

type CaseProps = DisputeRoomProps & { activeDeal: UnifiedDeal };

function DealCase(props: CaseProps) {
  const { activeDeal: deal, walletState, deploymentState } = props;
  const { datum, parsedUtxo } = deal;
  const { status } = datum;
  if (deal.settledOutcome) return <p className="text-sm">This deal has closed.</p>;
  if (!parsedUtxo) return <p className="text-sm">Sync to review the latest deal.</p>;

  const canAct = (role: DemoRole) => canActAs(deal, role, walletState, deploymentState);
  const party = canAct("buyer") ? "buyer" : canAct("seller") ? "seller" : null;
  const isArbiter = canAct("arbiter");
  const backup = !datum.requireMidnightKyc && party === "buyer" && deal.privateVault
    ? <ArbitrationRecord {...props} /> : null;
  if (status.kind === "AwaitingFunding") {
    return (
      <div className="max-w-2xl space-y-5 text-sm">
        <p>A deal must be funded before a dispute can be raised.</p>
        {backup}
        <button type="button" onClick={() => props.onOpenDeals(deal.dealId)} className="text-blue-700 hover:underline">
          Back to Deals
        </button>
      </div>
    );
  }
  const coin = describeStablecoin(datum.stablecoin, deploymentState.defaults);
  const delivered = status.kind === "Disputed" ? status.wasDelivered : status.deliveredAt !== null;
  const fallback = delivered ? "a 50/50 split" : "a full refund to the buyer";
  const localGate = datum.midnightGate.kind === "script" && datum.midnightGate.hash === props.attestorGate;

  return (
    <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
      <section className="min-w-0 space-y-5 lg:col-span-7">
        <div>
          <h2 className="text-2xl font-medium tracking-tight">
            {formatTokenAmount(deal.remainingStablecoin, coin.symbol)} {status.kind === "Disputed" ? "frozen" : "in escrow"}
          </h2>
          <p className="mt-2 text-sm text-zinc-600">
            {delivered ? "The seller marked this milestone delivered." : "No delivery has been recorded for this milestone."}
          </p>
          {status.kind === "Disputed" && (
            <div className="mt-2 space-y-2 text-xs text-zinc-600">
              <p>Opened by the {status.raisedByBuyer ? "buyer" : "seller"} · Evidence hash{" "}
                <code title={status.evidenceRoot}>{shortenHex(status.evidenceRoot, 10, 8)}</code>
              </p>
              <details>
                <summary className="cursor-pointer text-blue-700">Case details for the issuer</summary>
                <dl className="mt-2 space-y-2">
                  <div><dt>Deal ID</dt><dd className="select-all break-all font-mono">{datum.dealId}</dd></div>
                  <div><dt>Disputed output</dt><dd className="select-all break-all font-mono">{parsedUtxo.txHash}#{parsedUtxo.outputIndex}</dd></div>
                </dl>
              </details>
            </div>
          )}
        </div>
        <PortableEvidence input={parsedUtxo} party={party} isArbiter={isArbiter}
          busy={props.busyAction !== null} onOpen={packet => props.onRaiseDispute(deal.dealId, packet)} />
        {status.kind === "Disputed" && deal.privateVault && (party || isArbiter) && <LocalEvidence {...props} canSubmit={!!party} />}
      </section>

      <aside className="min-w-0 space-y-4 text-sm leading-relaxed text-zinc-600 lg:col-span-5 lg:border-l lg:border-zinc-200 lg:pl-8">
        <h2 className="text-base font-medium text-zinc-950">How the funds can move</h2>
        <p>Opening a dispute pauses normal payouts. The buyer and seller can agree on a split and both sign it under Deals.</p>
        <p>The designated arbiter can sign a ruling with approval from the Midnight attestors.{" "}
          {datum.requireMidnightKyc
            ? "Check that the issuer can access the original Midnight record before relying on a ruling."
            : "The issuer will need a signed arbitration record from the buyer’s original browser."}
        </p>
        {backup}
        <p>
          {status.kind === "Disputed"
            ? "From " + new Date(status.disputedAt + datum.disputeTimeoutMs).toLocaleString(undefined, { timeZoneName: "short" })
            : "After " + formatDuration(datum.disputeTimeoutMs) + " in dispute"}
          , either party can request {fallback}. Someone must sign to start the payout.
        </p>
        <p className="border-t border-zinc-200 pt-3 text-xs">
          Arbiter {datum.arbiter.kind === "script" ? "script" : "key hash"}
          <code className="mt-1 block break-all">{datum.arbiter.hash}</code>
        </p>
        <button type="button" onClick={() => props.onOpenDeals(deal.dealId)} className="text-blue-700 hover:underline">
          {status.kind === "Disputed" ? "View settlement options in Deals" : "Back to Deals"}
        </button>
        {status.kind === "Disputed" && isArbiter && (
          <Ruling {...props} allowLocal={!!deal.privateVault && localGate} symbol={coin.symbol} />
        )}
      </aside>
    </div>
  );
}

function ArbitrationRecord({ activeDeal, onExportArbitration, busyAction }: CaseProps) {
  const [record, setRecord] = useState<ArbitrationBackup>();
  return (
    <div className="space-y-3 border-y border-zinc-200 py-4 text-sm">
      <h3 className="font-medium text-zinc-950">Save an arbitration record</h3>
      <p className="text-zinc-600">
        This encrypted backup lets the issuer prove a ruling if you lose this browser. It contains only this deal’s
        private proof inputs. Your wallet signs a message and no funds move.
      </p>
      {record ? (
        <>
          <button type="button" className="text-blue-700 hover:underline"
            onClick={() => downloadCaseFile(record.fileText, activeDeal.dealId, "arbitration")}>
            Download signed record
          </button>
          <label className="block text-xs text-zinc-700">Arbitration record code
            <textarea readOnly autoComplete="off" spellCheck={false} rows={3} value={record.code}
              onFocus={event => event.target.select()}
              className="mt-1 block w-full break-all border border-zinc-200 p-2 font-mono" />
          </label>
          <p className="text-xs text-zinc-600">Keep the code separate. Share these only with the issuer, through separate private channels.</p>
          <button type="button" className="text-blue-700 hover:underline" onClick={() => setRecord(undefined)}>Close record</button>
        </>
      ) : (
        <button type="button" className="text-blue-700 hover:underline disabled:opacity-40" disabled={busyAction !== null}
          onClick={async () => setRecord(await onExportArbitration(activeDeal.dealId))}>
          Sign a backup with the buyer wallet
        </button>
      )}
    </div>
  );
}

function LocalEvidence(props: CaseProps & { canSubmit: boolean }) {
  const { activeDeal, canSubmit } = props;
  const [inspectorRole, setInspectorRole] = useState<InspectorKeyRole>("public");
  const [publicDummyKey] = useState<string>(() => generateViewingKey());
  const [decryptionResults, setDecryptionResults] = useState<
    Record<number, DecryptedEvidenceResult>
  >({});

  const [evidenceSummary, setEvidenceSummary] = useState("");
  const [evidenceNarrative, setEvidenceNarrative] = useState("");
  const [attachment, setAttachment] = useState<File>();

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

  const envelopes = activeDeal.privateVault?.evidenceEnvelopes ?? [];
  const busyEvidence = props.busyAction === `evidence:${activeDeal.dealId}`;
  return (
    <details className="border-t border-zinc-200 pt-4 text-sm">
      <summary className="mb-4 cursor-pointer font-medium">Evidence in this browser</summary>
      <p className="mb-3 text-xs leading-5 text-zinc-600">
        Additional statements stay in this browser. They do not change the opening hash on Cardano.
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          Local evidence ({envelopes.length})
        </h2>
        {envelopes.length > 0 && <div className="flex flex-wrap items-center gap-3 text-xs">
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
              <div key={`${cipherHash}-${idx}`} className="space-y-2 break-words py-4 text-xs">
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
      <div className="space-y-3 pt-2">
        <div className="text-xs font-medium text-zinc-900">
          Add sealed evidence
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <input
            type="text"
            value={evidenceSummary}
            onChange={(e) => setEvidenceSummary(e.target.value)}
            placeholder="Summary"
            className="border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
          />
          <input
            type="file"
            aria-label="Include file digest only"
            onChange={(e) => setAttachment(e.target.files?.[0])}
            className="border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
          />
        </div>
        <p className="text-xs text-zinc-600">Only the file name and SHA-256 digest are recorded. Files stay on your device.</p>
        <textarea
          rows={2}
          value={evidenceNarrative}
          onChange={(e) => setEvidenceNarrative(e.target.value)}
          placeholder="Evidence details"
          className="w-full border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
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
            void props.onSubmitEvidence(activeDeal.dealId, payload);
          }}
          className="inline-flex items-center gap-1.5 border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-900 transition hover:bg-zinc-50 disabled:opacity-40"
        >
          {busyEvidence && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          <span>Add local evidence</span>
        </button>
      </div>
    </details>
  );
}

function Ruling(props: CaseProps & { allowLocal: boolean; symbol: string }) {
  const { activeDeal, allowLocal, symbol, deploymentState } = props;
  const [signed, setSigned] = useState<{ text: string; buyerBps: number }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [local, setLocal] = useState(false);
  const [proposed, setProposed] = useState(5000);
  const [verdictRationale, setVerdictRationale] = useState("");
  const buyerBps = local ? proposed : signed?.buyerBps ?? 0;
  const sellerBps = BPS_DENOMINATOR - buyerBps;
  const split = calcDisputeSplit(
    activeDeal.remainingStablecoin, activeDeal.datum.protocolFeeBps, activeDeal.datum.broker, buyerBps,
  );
  const busyResolve = props.busyAction === "resolve:" + activeDeal.dealId;

  async function review(file?: File) {
    setSigned(undefined);
    setError("");
    if (!file) return;
    if (!activeDeal.parsedUtxo || deploymentState.status !== "loaded" || !file.size || file.size > MAX_RULING_FILE_BYTES) {
      setError("Choose a signed ruling file up to 16 KiB.");
      return;
    }
    setLoading(true);
    try {
      const text = await file.text();
      const decision = verifyDisputeRuling(activeDeal.parsedUtxo, deploymentState.deployment, text);
      setSigned({ text, buyerBps: decision.buyerBps });
    } catch {
      setError("The ruling could not be verified for this dispute. Check the signed file and sync the deal.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <fieldset disabled={loading || props.busyAction !== null} className="min-w-0 space-y-4 border-t border-zinc-200 pt-4">
      <h3 className="font-medium text-zinc-950">Review a ruling</h3>
      {allowLocal && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={local} onChange={event => {
            setLocal(event.target.checked);
            setSigned(undefined);
            setError("");
          }} /> Use local vault and attestors
        </label>
      )}
      {local ? (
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
            onChange={(e) => setProposed(Number(e.target.value))}
            className="w-full accent-zinc-950"
          />
        </div>
      ) : (
        <label className="block">Signed ruling from the issuer
          <input type="file" accept=".json,application/json" onChange={e => void review(e.target.files?.[0])}
            className="mt-2 block w-full border border-zinc-200 p-2 text-xs" />
        </label>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {signed && (
        <p role="status">Attestor signatures verified. Buyer {formatBps(buyerBps)}, seller {formatBps(sellerBps)} after the protocol fee.</p>
      )}
      {(local || signed) && (
        <>
          <dl className="space-y-2 border-y border-zinc-200 py-4 font-mono text-xs tabular-nums">
            <div className="flex justify-between text-zinc-700">
              <dt>Buyer refund</dt>
              <dd>{formatTokenAmount(split.buyerShare, symbol)}</dd>
            </div>
            <div className="flex justify-between text-zinc-500">
              <dt>Protocol ({formatBps(activeDeal.datum.protocolFeeBps)})</dt>
              <dd>{formatTokenAmount(split.protocolFee, symbol)}</dd>
            </div>
            {activeDeal.datum.broker && (
              <div className="flex justify-between text-zinc-500">
                <dt>Broker ({formatBps(activeDeal.datum.broker.feeBps)})</dt>
                <dd>{formatTokenAmount(split.brokerFee, symbol)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t border-zinc-100 pt-2 font-medium text-zinc-950">
              <dt>Seller net</dt>
              <dd>{formatTokenAmount(split.sellerNet, symbol)}</dd>
            </div>
          </dl>
          {local && (
            <div className="space-y-1.5">
              <label htmlFor="ruling-reason" className="block text-xs text-zinc-600">Ruling rationale (private)</label>
              <textarea
                id="ruling-reason" rows={3}
                value={verdictRationale}
                onChange={(e) => setVerdictRationale(e.target.value)}
                className="w-full border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
              />
            </div>
          )}
          <button type="button"
            disabled={local ? !verdictRationale.trim() : !signed}
            onClick={() => void props.onResolveDispute(activeDeal.dealId, signed
              ? { signedFile: signed.text }
              : { buyerBps, sellerBps, rationale: verdictRationale })}
            className="inline-flex w-full items-center justify-center gap-2 bg-zinc-950 px-4 py-3 text-sm text-white disabled:opacity-40">
            {busyResolve && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Sign ruling and settle
          </button>
        </>
      )}
    </fieldset>
  );
}
