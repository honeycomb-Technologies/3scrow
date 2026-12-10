import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  FileKey2,
  FileLock2,
  Fingerprint,
  GitBranch,
  KeyRound,
  Loader2,
  Lock,
  Paperclip,
  Scale,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Unlock,
} from "lucide-react";
import type { EscrowConfig } from "3scrow-off-chain";
import {
  decryptEvidenceWithViewingKey,
  type DisputeEvidencePayload,
  generateViewingKey,
} from "3scrow-midnight";

import { describeStablecoin, type DeploymentLoadState } from "../lib/deployment.js";
import type { UnifiedDeal } from "../lib/domain.js";
import {
  BPS_DENOMINATOR,
  calcDisputeSplit,
  calcMutualSplit,
  formatBps,
  formatDuration,
  formatRelativeCountdown,
  formatTokenAmount,
  shortenHex,
} from "../lib/fees.js";
import {
  PROOF_STATUS_METADATA,
  verifyDealPartyAuthenticity,
} from "../lib/midnight-store.js";

export interface DisputeRoomProps {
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
      readonly attachmentName?: string;
    },
  ) => Promise<void>;
  readonly onSubmitEvidence: (
    dealId: string,
    payload: {
      readonly summary: string;
      readonly narrative: string;
      readonly attachmentName?: string;
    },
  ) => Promise<void>;
  readonly onResolveDispute: (
    dealId: string,
    params: { readonly buyerBps: number; readonly sellerBps: number; readonly rationale: string },
  ) => Promise<void>;
}

type InspectorKeyRole = "public" | "buyer" | "seller" | "arbiter";

interface DecryptedEvidenceResult {
  readonly status: "decrypted" | "denied";
  readonly payload?: DisputeEvidencePayload;
  readonly errorReason?: string;
}

export function DisputeRoom(props: DisputeRoomProps) {
  const disputeFirstDeals = useMemo(() => {
    const sorted = [...props.deals].sort((a, b) => {
      const aDisputed = a.datum.status.kind === "Disputed" && !a.settledOutcome ? 0 : 1;
      const bDisputed = b.datum.status.kind === "Disputed" && !b.settledOutcome ? 0 : 1;
      return aDisputed - bDisputed;
    });
    return sorted;
  }, [props.deals]);

  const activeDeal =
    disputeFirstDeals.find((d) => d.dealId === props.selectedDealId) ??
    disputeFirstDeals[0] ??
    null;

  const [inspectorRole, setInspectorRole] = useState<InspectorKeyRole>("arbiter");
  const [publicDummyKey] = useState<string>(() => generateViewingKey());
  const [decryptionResults, setDecryptionResults] = useState<
    Record<number, DecryptedEvidenceResult>
  >({});

  const [evidenceSummary, setEvidenceSummary] = useState(
    "Counter-audit & customs telemetry logs confirming compliant packaging",
  );
  const [evidenceNarrative, setEvidenceNarrative] = useState(
    "Sealed evidence package encrypted via AES-256-GCM strictly to the Arbiter viewing key. Contains lot-level QA burn-in metrics and carrier handoff signatures.",
  );
  const [attachmentName, setAttachmentName] = useState("Carrier-Chain-Of-Custody.pdf");

  const [buyerBps, setBuyerBps] = useState(2500);
  const [verdictRationale, setVerdictRationale] = useState(
    "Independent SGS Rotterdam inspection verified 7.6% seal defect rate against 1.0% contractual tolerance. Awarding 25% refund to Buyer for rework and 75% settlement to Seller.",
  );

  const sellerBps = BPS_DENOMINATOR - buyerBps;

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!activeDeal || !activeDeal.privateVault) {
        setDecryptionResults({});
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
      <div className="rounded-2xl border border-slate-800 bg-[#0f151e] p-10 text-center text-xs text-slate-400">
        No deals available yet. Create a deal first to explore Midnight selective-disclosure arbitration.
      </div>
    );
  }

  const coin = describeStablecoin(
    activeDeal.datum.stablecoin,
    props.deploymentState.defaults,
  );
  const isDisputed = activeDeal.datum.status.kind === "Disputed" && !activeDeal.settledOutcome;
  const split = calcDisputeSplit(
    activeDeal.remainingStablecoin,
    activeDeal.datum.protocolFeeBps,
    activeDeal.datum.broker,
    buyerBps,
  );

  const disputeFallback =
    activeDeal.datum.status.kind === "Disputed"
      ? {
          wasDelivered: activeDeal.datum.status.wasDelivered,
          timeoutAt: activeDeal.datum.status.disputedAt + activeDeal.datum.disputeTimeoutMs,
          split: calcMutualSplit(
            activeDeal.remainingStablecoin,
            activeDeal.datum.protocolFeeBps,
            activeDeal.datum.broker,
            activeDeal.datum.status.wasDelivered ? 5_000 : BPS_DENOMINATOR,
          ),
        }
      : null;

  const partyAuth = activeDeal.privateVault
    ? verifyDealPartyAuthenticity(
        activeDeal.privateVault.partySecrets,
        activeDeal.privateVault.partyCommitments,
      )
    : null;

  const envelopes = activeDeal.privateVault?.evidenceEnvelopes ?? [];
  const attestations = activeDeal.privateVault?.attestations ?? [];
  const busyEvidence =
    props.busyAction === `evidence:${activeDeal.dealId}` ||
    props.busyAction === `dispute:${activeDeal.dealId}`;
  const busyResolve = props.busyAction === `resolve:${activeDeal.dealId}`;

  return (
    <div className="space-y-6">
      {/* Header & Deal Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-50">
            Midnight Selective-Disclosure Dispute Room
          </h1>
          <p className="text-xs text-slate-400">
            Evidence encrypts via AES-256-GCM to the Arbiter viewing key and authenticates against Midnight party commitments. Verdicts commit via actionCode=3.
          </p>
        </div>

        <select
          value={activeDeal.dealId}
          onChange={(e) => props.onSelectDeal(e.target.value)}
          className="rounded-lg border border-slate-700 bg-[#0f151e] px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          aria-label="Select deal for dispute room"
        >
          {disputeFirstDeals.map((deal) => (
            <option key={deal.dealId} value={deal.dealId}>
              {deal.settledOutcome
                ? "[SETTLED]"
                : deal.datum.status.kind === "Disputed"
                  ? "[DISPUTED]"
                  : `[${deal.datum.status.kind.toUpperCase()}]`}{" "}
              {shortenHex(deal.dealId, 10, 6)} ·{" "}
              {formatTokenAmount(
                deal.datum.totalAmount,
                describeStablecoin(deal.datum.stablecoin, props.deploymentState.defaults).symbol,
              )}
            </option>
          ))}
        </select>
      </div>

      {/* Cryptographic Authenticity & Depth-4 Merkle KYC Verification Strip */}
      {activeDeal.privateVault && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="rounded-xl border border-indigo-500/30 bg-[#0f151e] p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-100">
                <GitBranch className="h-3.5 w-3.5 text-indigo-400" />
                Depth-{activeDeal.privateVault.kycMerkle.depth} Merkle KYC Root Verified
              </span>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                {activeDeal.privateVault.kycMerkle.leafCount}/
                {activeDeal.privateVault.kycMerkle.capacity} leaves
              </span>
            </div>
            <div className="mt-2 space-y-1 font-mono text-[10px] text-slate-400">
              <div className="truncate">
                issuer_root:{" "}
                <span className="text-indigo-200">
                  {shortenHex(activeDeal.privateVault.kycMerkle.issuerRootHex, 14, 10)}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <span
                  className={
                    activeDeal.privateVault.ledgerSnapshot.buyerCompliant
                      ? "text-emerald-300"
                      : "text-slate-500"
                  }
                >
                  Buyer Leaf #{activeDeal.privateVault.kycMerkle.buyerLeafIndex}:{" "}
                  {activeDeal.privateVault.ledgerSnapshot.buyerCompliant ? "ZK-OK" : "Pending"}
                </span>
                <span>·</span>
                <span
                  className={
                    activeDeal.privateVault.ledgerSnapshot.sellerCompliant
                      ? "text-emerald-300"
                      : "text-slate-500"
                  }
                >
                  Seller Leaf #{activeDeal.privateVault.kycMerkle.sellerLeafIndex}:{" "}
                  {activeDeal.privateVault.ledgerSnapshot.sellerCompliant ? "ZK-OK" : "Pending"}
                </span>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-emerald-500/30 bg-[#0f151e] p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-100">
                <Fingerprint className="h-3.5 w-3.5 text-emerald-400" />
                Party Commitment Authenticity
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                  partyAuth?.allValid
                    ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                    : "border-red-500/35 bg-red-500/15 text-red-300"
                }`}
              >
                {partyAuth?.allValid ? "3/3 Secrets Match Ledger" : "Commitment Mismatch"}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-1 font-mono text-[10px] text-slate-400 sm:grid-cols-3">
              <div className="truncate">
                Buyer:{" "}
                <span className="text-slate-200">
                  {shortenHex(activeDeal.privateVault.partyCommitments.buyerCommitHex, 6, 4)}
                </span>
              </div>
              <div className="truncate">
                Seller:{" "}
                <span className="text-slate-200">
                  {shortenHex(activeDeal.privateVault.partyCommitments.sellerCommitHex, 6, 4)}
                </span>
              </div>
              <div className="truncate">
                Arbiter:{" "}
                <span className="text-emerald-300">
                  {shortenHex(activeDeal.privateVault.partyCommitments.arbiterCommitHex, 6, 4)}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Two-Column Dispute Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 7 Columns: Selective-Disclosure Evidence Vault + Viewing Key Proof */}
        <div className="space-y-4 lg:col-span-7">
          <section className="rounded-2xl border border-indigo-500/30 bg-[#0f151e] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3.5">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-indigo-400" />
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                    Active AES-256-GCM Viewing Key
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Switch keys to verify live WebCrypto decryption. Dispute evidence is wrapped strictly for the Arbiter.
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-3.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(
                [
                  { id: "public", label: "Public Observer", sub: "No viewing key" },
                  { id: "buyer", label: "Buyer Key", sub: "Counterparty" },
                  { id: "seller", label: "Seller Key", sub: "Counterparty" },
                  { id: "arbiter", label: "Arbiter Key", sub: "Authorized Judge" },
                ] as const
              ).map((item) => {
                const active = inspectorRole === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setInspectorRole(item.id)}
                    className={`rounded-xl border p-2.5 text-left transition ${
                      active
                        ? item.id === "arbiter"
                          ? "border-emerald-500/60 bg-emerald-500/15"
                          : "border-indigo-500/60 bg-indigo-500/15"
                        : "border-slate-800 bg-[#090d12] hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-100">
                      <span>{item.label}</span>
                      {item.id === "arbiter" ? (
                        <Unlock className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Lock className="h-3.5 w-3.5 text-slate-500" />
                      )}
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-400">{item.sub}</div>
                  </button>
                );
              })}
            </div>

            {/* Sealed Evidence Envelopes */}
            <div className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-slate-400">
                <span>Sealed Evidence Envelopes ({envelopes.length})</span>
                {activeDeal.datum.status.kind === "Disputed" && (
                  <span className="font-mono text-indigo-300">
                    On-Chain evidence_root:{" "}
                    {shortenHex(activeDeal.datum.status.evidenceRoot, 10, 6)}
                  </span>
                )}
              </div>

              {envelopes.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-[#090d12] p-6 text-center text-xs text-slate-500">
                  No encrypted evidence envelopes attached to this deal yet. Use the form below to seal evidence via Midnight AES-256-GCM.
                </div>
              ) : (
                envelopes.map((env, idx) => {
                  const dec = decryptionResults[idx];
                  return (
                    <div
                      key={`${env.envelope.ciphertextHashHex}-${idx}`}
                      className={`rounded-xl border p-4 ${
                        dec?.status === "decrypted"
                          ? "border-emerald-500/35 bg-emerald-500/5"
                          : "border-red-500/30 bg-[#090d12]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
                        <div className="flex items-center gap-2 text-xs font-semibold">
                          {dec?.status === "decrypted" ? (
                            <>
                              <FileKey2 className="h-4 w-4 text-emerald-400" />
                              <span className="text-emerald-200">
                                Decrypted as ARBITER (AES-256-GCM Verified)
                              </span>
                            </>
                          ) : (
                            <>
                              <FileLock2 className="h-4 w-4 text-red-400" />
                              <span className="text-red-300">
                                Access Denied: Ciphertext Locked ({inspectorRole.toUpperCase()})
                              </span>
                            </>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-slate-500">
                          Ciphertext hash: {shortenHex(env.envelope.ciphertextHashHex, 10, 6)}
                        </span>
                      </div>

                      {dec?.status === "decrypted" && dec.payload ? (
                        <div className="mt-3 space-y-2.5 text-xs">
                          <div className="font-semibold text-slate-100">
                            {dec.payload.summary}
                          </div>
                          <p className="leading-relaxed text-slate-300">
                            {dec.payload.narrative}
                          </p>
                          {dec.payload.attachmentDigests &&
                            dec.payload.attachmentDigests.length > 0 && (
                              <div className="space-y-1 pt-1">
                                {dec.payload.attachmentDigests.map((att) => (
                                  <div
                                    key={att.sha256Hex}
                                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0b1017] px-2.5 py-1.5 font-mono text-[11px]"
                                  >
                                    <span className="flex items-center gap-1.5 text-slate-200">
                                      <Paperclip className="h-3 w-3 text-emerald-400" />
                                      {att.filename}
                                    </span>
                                    <span className="text-slate-500">
                                      digest: {shortenHex(att.sha256Hex, 8, 6)}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          <div className="font-mono text-[10px] text-slate-500">
                            Submitted by {dec.payload.submittedBy.toUpperCase()} ·{" "}
                            {new Date(dec.payload.submittedAtIso).toLocaleString()}
                          </div>
                        </div>
                      ) : (
                        <div className="mt-3 space-y-2">
                          <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 font-mono text-[11px] text-red-200">
                            SelectiveDisclosureError:{" "}
                            {dec?.errorReason ?? "UNAUTHORIZED_VIEWING_KEY"}
                          </div>
                          <div className="break-all rounded-lg border border-slate-800 bg-[#0b1017] p-2.5 font-mono text-[10px] text-slate-500">
                            ciphertext_hex: {env.envelope.ciphertextHex.slice(0, 140)}…
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Attach & Seal New Private Evidence */}
          {!activeDeal.settledOutcome && (
            <section className="space-y-3 rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                Encrypt &amp; Attach Private Evidence (Arbiter-Only Envelope)
              </h2>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <input
                  type="text"
                  value={evidenceSummary}
                  onChange={(e) => setEvidenceSummary(e.target.value)}
                  placeholder="Evidence summary"
                  className="rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
                <input
                  type="text"
                  value={attachmentName}
                  onChange={(e) => setAttachmentName(e.target.value)}
                  placeholder="Attachment filename"
                  className="rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <textarea
                rows={3}
                value={evidenceNarrative}
                onChange={(e) => setEvidenceNarrative(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              />
              <div className="flex flex-wrap justify-end gap-2">
                {activeDeal.datum.status.kind === "Funded" ? (
                  <button
                    type="button"
                    disabled={busyEvidence}
                    onClick={() =>
                      void props.onRaiseDispute(activeDeal.dealId, {
                        summary: evidenceSummary,
                        narrative: evidenceNarrative,
                        attachmentName,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-500 disabled:opacity-50"
                  >
                    {busyEvidence ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ShieldAlert className="h-3.5 w-3.5" />
                    )}
                    Open Dispute &amp; Seal Evidence
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyEvidence || activeDeal.datum.status.kind !== "Disputed"}
                    onClick={() =>
                      void props.onSubmitEvidence(activeDeal.dealId, {
                        summary: evidenceSummary,
                        narrative: evidenceNarrative,
                        attachmentName,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-40"
                  >
                    {busyEvidence ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Lock className="h-3.5 w-3.5" />
                    )}
                    Encrypt &amp; Append Evidence
                  </button>
                )}
              </div>
            </section>
          )}

          {/* Recorded Midnight Proof Provenance Log */}
          {attestations.length > 0 && (
            <section className="space-y-2.5 rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                  Midnight Gate Attestations ({attestations.length})
                </h2>
                <span className="font-mono text-[10px] text-slate-500">
                  Truthful Proof Provenance
                </span>
              </div>
              <div className="space-y-2">
                {attestations.map((att, idx) => {
                  const statusMeta = PROOF_STATUS_METADATA[att.proofStatus];
                  return (
                    <div
                      key={`${att.messageHashHex}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#090d12] px-3 py-2 font-mono text-[11px]"
                    >
                      <div className="min-w-0">
                        <span className="text-slate-200">{att.circuitName}</span>
                        <span className="mx-1.5 text-slate-600">·</span>
                        <span className="text-slate-400">action={att.actionCode}</span>
                        <span className="mx-1.5 text-slate-600">·</span>
                        <span className="text-slate-400">
                          {att.signatures.length} Ed25519 sigs
                        </span>
                      </div>
                      <span
                        title={statusMeta.description}
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusMeta.badgeClasses}`}
                      >
                        {statusMeta.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* Right 5 Columns: Arbiter Verdict Terminal (Midnight actionCode=3 -> Cardano ResolveDispute) */}
        <div className="lg:col-span-5">
          <section className="sticky top-32 space-y-4 rounded-2xl border border-slate-800/90 bg-[#0f151e] p-5">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Scale className="h-4 w-4 text-emerald-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                  Arbiter Verdict Terminal
                </h2>
              </div>
              <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-300">
                action_code = 3
              </span>
            </div>

            {disputeFallback && !activeDeal.settledOutcome && (
              <div className="space-y-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-[11px] text-amber-100">
                <div className="flex items-center justify-between gap-2 font-semibold">
                  <span className="inline-flex items-center gap-1.5">
                    <Shield className="h-3.5 w-3.5 text-amber-300" />
                    Arbiter-Timeout Fallback Rule
                  </span>
                  <span className="font-mono text-[10px] text-amber-200">
                    {formatRelativeCountdown(disputeFallback.timeoutAt)}
                  </span>
                </div>
                <div className="font-mono text-[10px] text-amber-200/90">
                  wasDelivered = {String(disputeFallback.wasDelivered)} · timeout ={" "}
                  {formatDuration(activeDeal.datum.disputeTimeoutMs)}
                </div>
                <p className="leading-relaxed text-amber-100/85">
                  {disputeFallback.wasDelivered
                    ? `Post-delivery dispute: if no arbiter verdict lands before timeout, fallback splits remaining vault 50/50 (Buyer ${formatTokenAmount(disputeFallback.split.buyerShare, coin.symbol)}, Seller net ${formatTokenAmount(disputeFallback.split.sellerNet, coin.symbol)}).`
                    : `Pre-delivery dispute: if no arbiter verdict lands before timeout, fallback returns 100% (${formatTokenAmount(disputeFallback.split.buyerShare, coin.symbol)}) to Buyer with 0% fees.`}
                </p>
              </div>
            )}

            {activeDeal.settledOutcome ? (
              <div className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs">
                <div className="flex items-center gap-2 font-semibold text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  Verdict Executed ({activeDeal.settledOutcome.kind})
                </div>
                <p className="leading-relaxed text-emerald-100/90">
                  {activeDeal.settledOutcome.summary}
                </p>
                {activeDeal.privateVault?.verdictRuling && (
                  <div className="rounded-lg border border-emerald-500/20 bg-[#090d12] p-2.5 text-[11px] text-slate-300">
                    <div className="font-semibold text-slate-200">Committed Rationale</div>
                    <p className="mt-1">{activeDeal.privateVault.verdictRuling.rationale}</p>
                  </div>
                )}
              </div>
            ) : !isDisputed ? (
              <div className="rounded-xl border border-slate-800 bg-[#090d12] p-4 text-xs text-slate-400">
                This deal is currently{" "}
                <strong className="text-slate-200">{activeDeal.datum.status.kind}</strong>. Open a dispute using the panel on the left (or select a disputed deal in the dropdown above) to issue a binding Midnight verdict attestation.
              </div>
            ) : (
              <>
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-300">
                      Buyer Refund vs. Seller Award
                    </span>
                    <span className="font-mono text-xs font-semibold tabular-nums text-emerald-300">
                      {buyerBps} / {sellerBps} bps
                    </span>
                  </div>

                  <input
                    type="range"
                    min={0}
                    max={10000}
                    step={250}
                    value={buyerBps}
                    onChange={(e) => setBuyerBps(Number(e.target.value))}
                    className="w-full accent-emerald-500"
                    aria-label="Buyer refund basis points"
                  />

                  <div className="flex justify-between font-mono text-[11px] tabular-nums">
                    <span className="text-cyan-300">Buyer: {formatBps(buyerBps)}</span>
                    <span className="text-emerald-300">Seller: {formatBps(sellerBps)}</span>
                  </div>

                  <div className="grid grid-cols-5 gap-1.5 font-mono text-[11px]">
                    {[0, 2500, 5000, 7500, 10000].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setBuyerBps(preset)}
                        className={`rounded-md border py-1 transition ${
                          buyerBps === preset
                            ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200"
                            : "border-slate-800 bg-[#090d12] text-slate-400 hover:border-slate-700"
                        }`}
                      >
                        {preset / 100}%
                      </button>
                    ))}
                  </div>
                </div>

                {/* Live Exact calcDisputeSplit Payout Breakdown using snapshotted protocolFeeBps */}
                <div className="space-y-2 rounded-xl border border-slate-800 bg-[#090d12] p-3.5 font-mono text-xs tabular-nums">
                  <div className="font-sans text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Exact On-Chain Payout Breakdown
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>Remaining Vault Principal</span>
                    <span className="text-slate-100">
                      {formatTokenAmount(activeDeal.remainingStablecoin, coin.symbol)}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-400">
                    <span>
                      Protocol Treasury ({formatBps(activeDeal.datum.protocolFeeBps)})
                    </span>
                    <span>{formatTokenAmount(split.protocolFee, coin.symbol)}</span>
                  </div>
                  <div className="flex justify-between text-cyan-300">
                    <span>Buyer Refund ({formatBps(buyerBps)})</span>
                    <span className="font-semibold">
                      {formatTokenAmount(split.buyerShare, coin.symbol)}
                    </span>
                  </div>
                  {activeDeal.datum.broker && (
                    <div className="flex justify-between text-slate-400">
                      <span>
                        Broker Fee ({formatBps(activeDeal.datum.broker.feeBps)} of seller share)
                      </span>
                      <span>{formatTokenAmount(split.brokerFee, coin.symbol)}</span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-slate-800 pt-2 font-semibold text-emerald-300">
                    <span>Seller Net Settlement</span>
                    <span>{formatTokenAmount(split.sellerNet, coin.symbol)}</span>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-300">
                    Arbitration Ruling Rationale (hashed into 32-byte verdict_hash)
                  </label>
                  <textarea
                    rows={3}
                    value={verdictRationale}
                    onChange={(e) => setVerdictRationale(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
                  />
                </div>

                <button
                  type="button"
                  disabled={busyResolve}
                  onClick={() =>
                    void props.onResolveDispute(activeDeal.dealId, {
                      buyerBps,
                      sellerBps,
                      rationale: verdictRationale,
                    })
                  }
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-3 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {busyResolve ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Signing Midnight Verdict &amp; Settling on Cardano…
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-4 w-4" />
                      Commit Midnight Verdict &amp; Resolve on Cardano
                    </>
                  )}
                </button>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
