import { useState } from "react";
import {
  CheckCircle2,
  Lock,
  RefreshCw,
  RotateCcw,
  Server,
  Shield,
  X,
} from "lucide-react";
import type { MidnightLiveDiagnostics, MidnightMode } from "3scrow-midnight";

import {
  type CardanoProviderKind,
  resolveCardanoEndpoint,
  type RuntimeSettings,
} from "../lib/provider.js";

export interface ProviderModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly settings: RuntimeSettings;
  readonly hasCustomOverride: boolean;
  readonly onSave: (next: RuntimeSettings) => void;
  readonly onReset: () => void;
  readonly midnightDiagnostics: MidnightLiveDiagnostics | null;
  readonly onProbeMidnight: () => Promise<void>;
}

export function ProviderModal(props: ProviderModalProps) {
  const [cardanoKind, setCardanoKind] = useState<CardanoProviderKind>(
    props.settings.cardano.kind,
  );
  const [demeterKey, setDemeterKey] = useState(
    props.settings.cardano.kind === "demeter" ? props.settings.cardano.apiKey : "",
  );
  const [blockfrostId, setBlockfrostId] = useState(
    props.settings.cardano.kind === "blockfrost" ? props.settings.cardano.projectId : "",
  );
  const [koiosKey, setKoiosKey] = useState(
    props.settings.cardano.kind === "koios" ? (props.settings.cardano.apiKey ?? "") : "",
  );

  const [midnightMode, setMidnightMode] = useState<MidnightMode>(
    props.settings.midnight.mode,
  );
  const [midnightBfId, setMidnightBfId] = useState(
    props.settings.midnight.blockfrostProjectId,
  );
  const [proofServerUrl, setProofServerUrl] = useState(
    props.settings.midnight.proofServerUrl,
  );
  const [attestorSeed, setAttestorSeed] = useState(
    props.settings.midnight.attestorSeed,
  );
  const [probing, setProbing] = useState(false);

  if (!props.open) return null;

  const draftCardano =
    cardanoKind === "demeter"
      ? ({ kind: "demeter", apiKey: demeterKey.trim() } as const)
      : cardanoKind === "blockfrost"
        ? ({ kind: "blockfrost", projectId: blockfrostId.trim() } as const)
        : koiosKey.trim()
          ? ({ kind: "koios", apiKey: koiosKey.trim() } as const)
          : ({ kind: "koios" } as const);

  const previewEndpoint = resolveCardanoEndpoint(draftCardano);

  const handleSave = () => {
    props.onSave({
      cardano: draftCardano,
      midnight: {
        mode: midnightMode,
        blockfrostProjectId: midnightBfId.trim(),
        proofServerUrl: proofServerUrl.trim() || "http://localhost:6300",
        attestorSeed: attestorSeed.trim() || "3scrow-preprod-attestors-v1",
      },
    });
    props.onClose();
  };

  const handleProbe = async () => {
    setProbing(true);
    try {
      await props.onProbeMidnight();
    } finally {
      setProbing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Provider and Network Settings"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-800 bg-[#0f151e] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Server className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Cardano Preprod &amp; Midnight Provider Settings
              </h2>
              <p className="text-xs text-slate-400">
                Supply your own Demeter, Blockfrost, or Koios Preprod key at runtime or via{" "}
                <code className="text-slate-300">frontend/.env.local</code>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={props.onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-6 p-6">
          {/* Cardano Preprod Provider Selection */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                1. Cardano Preprod Provider
              </h3>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                  previewEndpoint.configured
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-amber-500/15 text-amber-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    previewEndpoint.configured ? "bg-emerald-400" : "bg-amber-400"
                  }`}
                />
                {previewEndpoint.configured ? "Ready" : "Key Required"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {(
                [
                  {
                    id: "demeter",
                    title: "Demeter.run",
                    sub: "Blockfrost-m1 Preprod key",
                  },
                  {
                    id: "blockfrost",
                    title: "Blockfrost",
                    sub: "Preprod project_id",
                  },
                  {
                    id: "koios",
                    title: "Koios Preprod",
                    sub: "Public or Bearer token",
                  },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setCardanoKind(option.id)}
                  className={`rounded-xl border p-3 text-left transition ${
                    cardanoKind === option.id
                      ? "border-emerald-500/60 bg-emerald-500/10"
                      : "border-slate-800 bg-[#090d12] hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-100">
                      {option.title}
                    </span>
                    {cardanoKind === option.id && (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    )}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">{option.sub}</div>
                </button>
              ))}
            </div>

            {cardanoKind === "demeter" && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Demeter API Key or Full URL (<code className="text-slate-400">VITE_DEMETER_API_KEY</code>)
                </label>
                <input
                  type="password"
                  value={demeterKey}
                  onChange={(e) => setDemeterKey(e.target.value)}
                  placeholder="dmtr_blockfrost1..."
                  className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {cardanoKind === "blockfrost" && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Blockfrost Preprod Project ID (<code className="text-slate-400">VITE_BLOCKFROST_PROJECT_ID</code>)
                </label>
                <input
                  type="password"
                  value={blockfrostId}
                  onChange={(e) => setBlockfrostId(e.target.value)}
                  placeholder="preprodXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
                  className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            {cardanoKind === "koios" && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Koios Bearer API Key — Optional (<code className="text-slate-400">VITE_KOIOS_API_KEY</code>)
                </label>
                <input
                  type="password"
                  value={koiosKey}
                  onChange={(e) => setKoiosKey(e.target.value)}
                  placeholder="Leave blank for public Koios Preprod endpoint"
                  className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            )}

            <div className="rounded-lg border border-slate-800/80 bg-[#090d12] px-3 py-2 font-mono text-[11px] text-slate-400">
              <span className="text-slate-500">Resolved endpoint: </span>
              <span className="break-all text-slate-200">{previewEndpoint.url}</span>
            </div>
          </section>

          {/* Midnight Privacy Layer Settings */}
          <section className="space-y-3 border-t border-slate-800 pt-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 text-indigo-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  2. Midnight Privacy &amp; ZK Proof Engine
                </h3>
              </div>
              <button
                type="button"
                onClick={handleProbe}
                disabled={probing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/60 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-60"
              >
                <RefreshCw className={`h-3 w-3 ${probing ? "animate-spin" : ""}`} />
                Probe Proof Server
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  {
                    id: "local-sim",
                    title: "Local Simulation (Zero-Setup)",
                    sub: "Real AES-256-GCM + Blake2b + 2-of-3 Ed25519 attestations",
                  },
                  {
                    id: "live",
                    title: "Live Midnight Preprod",
                    sub: "Probes local proof server :6300 + Blockfrost Midnight",
                  },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setMidnightMode(option.id)}
                  className={`rounded-xl border p-3 text-left transition ${
                    midnightMode === option.id
                      ? "border-indigo-500/60 bg-indigo-500/10"
                      : "border-slate-800 bg-[#090d12] hover:border-slate-700"
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-100">{option.title}</div>
                  <div className="mt-1 text-[11px] text-slate-400">{option.sub}</div>
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-300">
                  Proof Server URL
                </label>
                <input
                  type="text"
                  value={proofServerUrl}
                  onChange={(e) => setProofServerUrl(e.target.value)}
                  placeholder="http://localhost:6300"
                  className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-300">
                  Midnight Blockfrost Project ID (Optional)
                </label>
                <input
                  type="password"
                  value={midnightBfId}
                  onChange={(e) => setMidnightBfId(e.target.value)}
                  placeholder="midnight-preprod project_id"
                  className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-300">
                Midnight Gate Attestor Seed (matches deployed Preprod withdraw-0 validator)
              </label>
              <input
                type="text"
                value={attestorSeed}
                onChange={(e) => setAttestorSeed(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#090d12] px-3 py-2 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            {props.midnightDiagnostics && (
              <div className="rounded-xl border border-slate-800 bg-[#090d12] p-3 text-[11px]">
                <div className="flex items-center justify-between font-medium text-slate-300">
                  <span className="flex items-center gap-1.5">
                    <Shield className="h-3.5 w-3.5 text-indigo-400" />
                    Midnight Diagnostics
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {props.midnightDiagnostics.contractCircuits.length} Compact circuits
                  </span>
                </div>
                <div className="mt-2 space-y-1 font-mono text-slate-400">
                  <div>
                    Proof Server:{" "}
                    <span
                      className={
                        props.midnightDiagnostics.proofServerReachable
                          ? "text-emerald-300"
                          : "text-slate-300"
                      }
                    >
                      {props.midnightDiagnostics.proofServerStatusText}
                    </span>
                  </div>
                  <div>
                    Indexer:{" "}
                    <span className="text-slate-300">
                      {props.midnightDiagnostics.blockfrostConfigured
                        ? props.midnightDiagnostics.indexerReachable
                          ? "Connected"
                          : "Configured (probe unreachable from browser CORS)"
                        : "Local simulation (no Blockfrost Midnight key set)"}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-[#0b1017] px-6 py-4">
          {props.hasCustomOverride ? (
            <button
              type="button"
              onClick={() => {
                props.onReset();
                props.onClose();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Revert to .env Defaults
            </button>
          ) : (
            <span className="text-[11px] text-slate-500">
              Saved locally in browser storage; never transmitted to third parties.
            </span>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={props.onClose}
              className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
            >
              Save Provider Settings
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
