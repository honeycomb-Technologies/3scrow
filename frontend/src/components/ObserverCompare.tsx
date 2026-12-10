import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Fingerprint,
  GitBranch,
  Globe,
  KeyRound,
  Lock,
  ShieldCheck,
  ShieldX,
  Unlock,
} from "lucide-react";
import {
  computeDealTermsHash,
  createPublicObserverView,
  decryptBundleWithViewingKey,
  type DecryptedTermsBundle,
  generateViewingKey,
  type PartyRole,
} from "3scrow-midnight";

import { describeStablecoin, type DeploymentLoadState } from "../lib/deployment.js";
import type { UnifiedDeal } from "../lib/domain.js";
import { formatBps, formatDuration, formatTokenAmount, shortenHex } from "../lib/fees.js";
import {
  PROOF_STATUS_METADATA,
  verifyDealPartyAuthenticity,
} from "../lib/midnight-store.js";

export interface ObserverCompareProps {
  readonly deals: readonly UnifiedDeal[];
  readonly selectedDealId: string | null;
  readonly onSelectDeal: (dealId: string) => void;
  readonly deploymentState: DeploymentLoadState;
}

type ViewerPerspective = PartyRole | "unauthorized";

export function ObserverCompare(props: ObserverCompareProps) {
  const activeDeal =
    props.deals.find((d) => d.dealId === props.selectedDealId) ?? props.deals[0] ?? null;

  const [perspective, setPerspective] = useState<ViewerPerspective>("buyer");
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
          "No local Midnight viewing key stored for this Preprod deal (only public 32-byte Cardano commitments are visible).",
        );
        setHashVerified(false);
        return;
      }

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
      } catch (error) {
        if (active) {
          setDecrypted(null);
          setDecryptError(error instanceof Error ? error.message : String(error));
          setHashVerified(false);
        }
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [activeDeal, perspective, unauthorizedKey]);

  if (!activeDeal) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-[#0f151e] p-10 text-center text-xs text-slate-400">
        No deals available to inspect yet.
      </div>
    );
  }

  const coin = describeStablecoin(
    activeDeal.datum.stablecoin,
    props.deploymentState.defaults,
  );
  const publicObserverView = activeDeal.privateVault
    ? createPublicObserverView(
        activeDeal.privateVault.bundle,
        activeDeal.privateVault.ledgerSnapshot,
      )
    : null;
  const partyAuth = activeDeal.privateVault
    ? verifyDealPartyAuthenticity(
        activeDeal.privateVault.partySecrets,
        activeDeal.privateVault.partyCommitments,
      )
    : null;

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-50">
            Privacy Comparison: Public Cardano Explorer vs. Midnight Authorized Party
          </h1>
          <p className="text-xs text-slate-400">
            Live cryptographic comparison proving zero commercial NDA text or KYC PII ever touches public Cardano L1.
          </p>
        </div>

        <select
          value={activeDeal.dealId}
          onChange={(e) => props.onSelectDeal(e.target.value)}
          className="rounded-lg border border-slate-700 bg-[#0f151e] px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
          aria-label="Select deal for privacy comparison"
        >
          {props.deals.map((deal) => (
            <option key={deal.dealId} value={deal.dealId}>
              {shortenHex(deal.dealId, 10, 6)} ·{" "}
              {formatTokenAmount(
                deal.datum.totalAmount,
                describeStablecoin(deal.datum.stablecoin, props.deploymentState.defaults).symbol,
              )}{" "}
              ({deal.datum.status.kind})
            </option>
          ))}
        </select>
      </div>

      {/* Side-by-Side Split Comparison */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* LEFT PANE: Public Cardano L1 Explorer View */}
        <section className="flex flex-col overflow-hidden rounded-2xl border border-slate-800 bg-[#0f151e]">
          <div className="flex items-center justify-between border-b border-slate-800 bg-[#0b1017] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-slate-400" />
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-100">
                  Public Cardano Explorer (Cardanoscan)
                </h2>
                <p className="text-[11px] text-slate-400">
                  What every public validator, competitor, and indexer observes on L1
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[10px] font-semibold text-slate-300">
              <EyeOff className="h-3 w-3" />
              Zero PII / NDA
            </span>
          </div>

          <div className="flex-1 space-y-4 p-5">
            {/* On-Chain Plutus V3 EscrowDatum JSON */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Inline Plutus V3 EscrowDatum (32-byte Commitments &amp; Snapshotted Terms)
              </div>
              <div className="space-y-2 rounded-xl border border-slate-800 bg-[#090d12] p-3.5 font-mono text-[11px]">
                {[
                  ["deal_id (Beacon NFT)", activeDeal.datum.dealId],
                  ["terms_hash (Midnight)", activeDeal.datum.termsHash],
                  [
                    "delivery_hash",
                    activeDeal.datum.status.kind === "Funded" &&
                    activeDeal.datum.status.deliveryHash
                      ? activeDeal.datum.status.deliveryHash
                      : "None",
                  ],
                  [
                    "evidence_root",
                    activeDeal.datum.status.kind === "Disputed"
                      ? activeDeal.datum.status.evidenceRoot
                      : "None",
                  ],
                  [
                    "ciphertext_hash",
                    publicObserverView?.ciphertextHashHex ?? "Off-chain encrypted",
                  ],
                  ["fee_treasury (snapshotted)", activeDeal.datum.feeTreasury],
                ].map(([label, val]) => (
                  <div key={label} className="space-y-0.5">
                    <div className="text-[10px] text-slate-500">{label}</div>
                    <div className="break-all text-slate-200">{val}</div>
                  </div>
                ))}

                <div className="grid grid-cols-2 gap-2 border-t border-slate-800 pt-2.5 text-[11px]">
                  <div>
                    <span className="text-slate-500">stablecoin: </span>
                    <span className="text-emerald-300">{coin.symbol}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">total_amount: </span>
                    <span className="text-slate-200">
                      {activeDeal.datum.totalAmount.toString()}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">protocol_fee_bps: </span>
                    <span className="text-slate-200">{activeDeal.datum.protocolFeeBps}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">dispute_timeout: </span>
                    <span className="text-slate-200">
                      {formatDuration(activeDeal.datum.disputeTimeoutMs)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">holdback_bps: </span>
                    <span className="text-slate-200">{activeDeal.datum.holdbackBps}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">require_kyc: </span>
                    <span className="text-indigo-300">
                      {String(activeDeal.datum.requireMidnightKyc)}
                    </span>
                  </div>
                  {activeDeal.datum.status.kind === "Disputed" && (
                    <div className="col-span-2">
                      <span className="text-slate-500">was_delivered: </span>
                      <span className="text-amber-300">
                        {String(activeDeal.datum.status.wasDelivered)} (
                        {activeDeal.datum.status.wasDelivered
                          ? "50/50 arbiter-timeout split"
                          : "100% buyer arbiter-timeout refund"}
                        )
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Public Milestone Hashes & Per-Milestone Deadlines */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Milestones on Cardano (Opaque Spec Hashes &amp; Deadlines)
              </div>
              <div className="space-y-1.5">
                {activeDeal.datum.milestones.map((m, idx) => (
                  <div
                    key={`pub-m-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#090d12] px-3 py-2 font-mono text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-slate-400">
                        #{idx} · spec_hash:{" "}
                        <span className="text-slate-300">{shortenHex(m.specHash, 12, 8)}</span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        deadline: {new Date(m.deadline).toLocaleDateString()}
                      </div>
                    </div>
                    <span className="shrink-0 text-slate-200">
                      {formatTokenAmount(m.amount, coin.symbol)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Explicitly Redacted Fields List */}
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Redacted from Public Chain ({publicObserverView?.redactedFields.length ?? 10} fields)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  publicObserverView?.redactedFields ?? [
                    "title",
                    "description",
                    "ndaText",
                    "governingLaw",
                    "buyerLegalName",
                    "sellerLegalName",
                    "milestones",
                    "customClauses",
                    "disputeEvidenceNarrative",
                    "kycSubjectIdentity",
                  ]
                ).map((field) => (
                  <span
                    key={field}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-[#090d12] px-2 py-1 font-mono text-[10px] text-slate-500"
                  >
                    <Lock className="h-2.5 w-2.5 text-slate-600" />
                    {field}: [REDACTED]
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT PANE: Authorized Party / Arbitrator Midnight View */}
        <section className="flex flex-col overflow-hidden rounded-2xl border border-indigo-500/40 bg-[#0f151e]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-500/20 bg-indigo-950/25 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-indigo-400" />
              <div>
                <h2 className="text-xs font-semibold uppercase tracking-wider text-indigo-100">
                  Midnight Selective-Disclosure Party View
                </h2>
                <p className="text-[11px] text-indigo-200/70">
                  Live client-side AES-256-GCM decryption using per-party viewing keys
                </p>
              </div>
            </div>

            <div className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/30 bg-[#090d12] p-0.5 text-[11px]">
              {(
                [
                  { id: "buyer", label: "Buyer" },
                  { id: "seller", label: "Seller" },
                  { id: "arbiter", label: "Arbiter" },
                  { id: "unauthorized", label: "Outsider" },
                ] as const
              ).map((role) => (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => setPerspective(role.id)}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    perspective === role.id
                      ? role.id === "unauthorized"
                        ? "bg-red-500/20 text-red-200"
                        : "bg-indigo-500/30 text-indigo-100"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {role.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 space-y-4 p-5">
            {decrypted ? (
              <>
                {/* Cryptographic Verification Banner */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-[11px]">
                  <span className="flex items-center gap-1.5 font-semibold text-emerald-200">
                    <Unlock className="h-3.5 w-3.5 text-emerald-400" />
                    Decrypted as {decrypted.decryptedAsRole.toUpperCase()}
                  </span>
                  {hashVerified && (
                    <span className="inline-flex items-center gap-1 font-mono text-[10px] text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Blake2b-256 Commitment Verified
                    </span>
                  )}
                </div>

                {/* Depth-4 Merkle KYC Root Verification Card */}
                {activeDeal.privateVault && (
                  <div className="space-y-2.5 rounded-xl border border-indigo-500/30 bg-[#0b1017] p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <GitBranch className="h-4 w-4 text-indigo-400" />
                        <div>
                          <div className="font-semibold text-slate-100">
                            Depth-{activeDeal.privateVault.kycMerkle.depth} Merkle KYC Root Verification
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Compact Merkle inclusion proof ({activeDeal.privateVault.kycMerkle.leafCount}/
                            {activeDeal.privateVault.kycMerkle.capacity} leaves) with zero PII on-chain.
                          </div>
                        </div>
                      </div>
                      <div className="flex gap-1.5 font-mono text-[10px]">
                        <span
                          className={`rounded-full px-2 py-0.5 ${
                            publicObserverView?.buyerKycVerified
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          Buyer #{activeDeal.privateVault.kycMerkle.buyerLeafIndex}:{" "}
                          {publicObserverView?.buyerKycVerified ? "ZK-OK" : "Pending"}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 ${
                            publicObserverView?.sellerKycVerified
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          Seller #{activeDeal.privateVault.kycMerkle.sellerLeafIndex}:{" "}
                          {publicObserverView?.sellerKycVerified ? "ZK-OK" : "Pending"}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-800 bg-[#090d12] px-2.5 py-2 font-mono text-[10px] text-slate-400">
                      <div className="truncate">
                        issuer_root:{" "}
                        <span className="text-indigo-200">
                          {activeDeal.privateVault.kycMerkle.issuerRootHex}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Party Commitment Authenticity Card */}
                {activeDeal.privateVault && partyAuth && (
                  <div className="space-y-2 rounded-xl border border-emerald-500/25 bg-[#0b1017] p-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-slate-100">
                        <Fingerprint className="h-4 w-4 text-emerald-400" />
                        Party Commitment Authenticity
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] text-emerald-300">
                        <ShieldCheck className="h-3 w-3" />
                        {partyAuth.allValid ? "Buyer/Seller/Arbiter Verified" : "Mismatch"}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 font-mono text-[10px] text-slate-400">
                      <div className="flex items-center justify-between gap-2">
                        <span>buyer_commit:</span>
                        <span className="truncate text-slate-200">
                          {shortenHex(activeDeal.privateVault.partyCommitments.buyerCommitHex, 12, 8)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>seller_commit:</span>
                        <span className="truncate text-slate-200">
                          {shortenHex(activeDeal.privateVault.partyCommitments.sellerCommitHex, 12, 8)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>arbiter_commit:</span>
                        <span className="truncate text-emerald-300">
                          {shortenHex(activeDeal.privateVault.partyCommitments.arbiterCommitHex, 12, 8)}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Decrypted Commercial Deal Details */}
                <div className="space-y-3 rounded-xl border border-slate-800 bg-[#090d12] p-4">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
                      Confidential Deal Title
                    </div>
                    <div className="mt-0.5 text-sm font-semibold text-slate-50">
                      {decrypted.terms.title}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-300">
                      {decrypted.terms.description}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2 border-t border-slate-800 pt-3 text-xs sm:grid-cols-2">
                    <div>
                      <span className="text-[10px] uppercase text-slate-500">Buyer Entity</span>
                      <div className="font-medium text-slate-200">
                        {decrypted.terms.buyerLegalName ?? "Undisclosed"}
                      </div>
                    </div>
                    <div>
                      <span className="text-[10px] uppercase text-slate-500">Seller Entity</span>
                      <div className="font-medium text-slate-200">
                        {decrypted.terms.sellerLegalName ?? "Undisclosed"}
                      </div>
                    </div>
                    <div className="sm:col-span-2">
                      <span className="text-[10px] uppercase text-slate-500">Governing Law</span>
                      <div className="font-medium text-slate-200">
                        {decrypted.terms.governingLaw}
                      </div>
                    </div>
                  </div>

                  <div className="border-t border-slate-800 pt-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
                      Encrypted NDA Covenant
                    </div>
                    <p className="mt-1 rounded-lg border border-slate-800/80 bg-[#0f151e] p-2.5 font-mono text-[11px] leading-relaxed text-slate-300">
                      {decrypted.terms.ndaText}
                    </p>
                  </div>
                </div>

                {/* Decrypted Milestone Acceptance Specs */}
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Decrypted Milestone Specifications
                  </div>
                  <div className="space-y-2">
                    {decrypted.terms.milestones.map((m) => (
                      <div
                        key={`priv-m-${m.index}`}
                        className="rounded-xl border border-slate-800 bg-[#090d12] p-3 text-xs"
                      >
                        <div className="flex items-center justify-between font-semibold text-slate-100">
                          <span>
                            Milestone {m.index + 1}: {m.title}
                          </span>
                          <span className="font-mono text-emerald-300">
                            {formatTokenAmount(BigInt(m.amountBaseUnits), coin.symbol)}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-300">
                          <strong className="text-slate-400">Deliverables:</strong> {m.deliverables}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          <strong>Acceptance:</strong> {m.acceptanceCriteria}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Truthful Proof Status Badges on Recorded Attestations */}
                {activeDeal.privateVault && activeDeal.privateVault.attestations.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border border-slate-800/80 bg-[#0b1017] p-3">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Midnight Circuit Proof Provenance
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeDeal.privateVault.attestations.map((att, idx) => {
                        const statusMeta = PROOF_STATUS_METADATA[att.proofStatus];
                        return (
                          <span
                            key={`${att.messageHashHex}-${idx}`}
                            title={statusMeta.description}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] ${statusMeta.badgeClasses}`}
                          >
                            <span>{att.circuitName}</span>
                            <span className="opacity-60">·</span>
                            <span>{statusMeta.label}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Key Fingerprint Footer */}
                {activeDeal.privateVault && (
                  <div className="flex items-center justify-between rounded-lg border border-slate-800/80 bg-[#0b1017] px-3 py-2 font-mono text-[10px] text-slate-400">
                    <span className="flex items-center gap-1.5">
                      <KeyRound className="h-3 w-3 text-indigo-400" />
                      Active Viewing Key ({perspective}):{" "}
                      {shortenHex(
                        perspective === "unauthorized"
                          ? unauthorizedKey
                          : activeDeal.privateVault.viewingKeys[perspective],
                        10,
                        8,
                      )}
                    </span>
                    <span>Holdback: {formatBps(activeDeal.datum.holdbackBps)}</span>
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-red-500/30 bg-[#090d12] p-8 text-center">
                <ShieldX className="h-10 w-10 text-red-400" />
                <h3 className="mt-3 text-sm font-semibold text-red-200">
                  Cryptographic Decryption Rejected
                </h3>
                <p className="mt-1.5 max-w-md font-mono text-[11px] leading-relaxed text-red-300/90">
                  {decryptError}
                </p>
                <p className="mt-3 max-w-md text-xs text-slate-400">
                  Without an authorized party viewing key wrapped into the AES-256-GCM envelope, an external observer can read zero deal terms, zero NDA clauses, and zero legal names.
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
