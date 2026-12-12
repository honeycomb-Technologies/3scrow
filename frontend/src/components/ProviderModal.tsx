import { useState, useEffect, useRef } from "react";
import { RefreshCw, X } from "lucide-react";
import type { MidnightLiveDiagnostics, MidnightMode } from "3scrow-midnight";

import { checkAttestorSeedMatch } from "../lib/midnight-store.js";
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
  readonly expectedAttestorPks?: readonly string[];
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

  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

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
    <dialog
      ref={dialog}
      onCancel={props.onClose}
      className="m-auto w-[calc(100%-2rem)] max-w-lg backdrop:bg-zinc-950/30"
      aria-label="Provider settings"
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto border border-zinc-200 bg-white shadow-lg">
        <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4">
          <h2 className="text-sm font-semibold text-zinc-950">Provider settings</h2>
          <button
            type="button"
            onClick={props.onClose}
            className="p-1 text-zinc-400 transition hover:text-zinc-950"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="divide-y divide-zinc-200 px-6">
          {/* Cardano Preprod Provider */}
          <section className="space-y-4 py-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-900">Cardano Preprod</span>
              <span className="font-mono text-[11px] text-zinc-400">
                {previewEndpoint.configured ? "Configured" : "Key required"}
              </span>
            </div>

            <div className="flex items-center gap-5 border-b border-zinc-100 pb-2 text-xs">
              {(["demeter", "blockfrost", "koios"] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setCardanoKind(kind)}
                  className={`capitalize transition ${
                    cardanoKind === kind
                      ? "font-medium text-zinc-950 underline underline-offset-8"
                      : "text-zinc-400 hover:text-zinc-800"
                  }`}
                >
                  {kind}
                </button>
              ))}
            </div>

            {cardanoKind === "demeter" && (
              <div className="space-y-1.5">
                <label className="block text-xs text-zinc-600">Demeter API key or URL</label>
                <input
                  type="password"
                  value={demeterKey}
                  onChange={(e) => setDemeterKey(e.target.value)}
                  placeholder="dmtr_blockfrost1..."
                  className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                />
              </div>
            )}

            {cardanoKind === "blockfrost" && (
              <div className="space-y-1.5">
                <label className="block text-xs text-zinc-600">Blockfrost project ID</label>
                <input
                  type="password"
                  value={blockfrostId}
                  onChange={(e) => setBlockfrostId(e.target.value)}
                  placeholder="preprod..."
                  className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                />
              </div>
            )}

            {cardanoKind === "koios" && (
              <div className="space-y-1.5">
                <label className="block text-xs text-zinc-600">
                  Koios bearer token (optional)
                </label>
                <input
                  type="password"
                  value={koiosKey}
                  onChange={(e) => setKoiosKey(e.target.value)}
                  placeholder="Leave blank for public Preprod"
                  className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                />
              </div>
            )}

            <div className="truncate font-mono text-[11px] text-zinc-400">
              {previewEndpoint.label}
            </div>
          </section>

          {/* Midnight Privacy Runtime */}
          <section className="space-y-4 py-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-medium text-zinc-900">Midnight privacy engine</span>
              <div className="flex items-center gap-3 text-xs">
                {(["local-sim", "live"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setMidnightMode(mode)}
                    className={`transition ${
                      midnightMode === mode
                        ? "font-medium text-zinc-950 underline underline-offset-4"
                        : "text-zinc-400 hover:text-zinc-800"
                    }`}
                  >
                    {mode === "local-sim" ? "Local" : "Diagnostics"}
                  </button>
                ))}
              </div>
            </div>

            <p className="text-xs leading-relaxed text-zinc-600">
              The browser checks test credentials locally. Diagnostics checks the connection only.
              Use test credentials only. Settings are saved in this browser.
            </p>
            {midnightMode === "live" && (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="block text-xs text-zinc-600">Proof server URL</label>
                  <input
                    type="text"
                    value={proofServerUrl}
                    onChange={(e) => setProofServerUrl(e.target.value)}
                    placeholder="http://localhost:6300"
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs text-zinc-600">
                    Blockfrost Midnight key (optional)
                  </label>
                  <input
                    type="password"
                    value={midnightBfId}
                    onChange={(e) => setMidnightBfId(e.target.value)}
                    placeholder="preprod..."
                    className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
                  />
                </div>
                <div className="flex items-center justify-between text-xs">
                  <button
                    type="button"
                    onClick={() => void handleProbe()}
                    disabled={probing}
                    className="inline-flex items-center gap-1.5 text-zinc-600 hover:text-zinc-950"
                  >
                    <RefreshCw className={`h-3 w-3 ${probing ? "animate-spin" : ""}`} />
                    <span>Check saved endpoint</span>
                  </button>
                  {props.midnightDiagnostics && (
                    <span className="font-mono text-[11px] text-zinc-500">
                      {props.midnightDiagnostics.proofServerReachable
                        ? "Reachable"
                        : "Offline"}
                    </span>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="block text-xs text-zinc-600">Preprod attestor seed</label>
                {props.expectedAttestorPks && props.expectedAttestorPks.length > 0 && (
                  <span
                    className={`font-mono text-[11px] ${
                      checkAttestorSeedMatch(attestorSeed, props.expectedAttestorPks)
                        ? "text-emerald-700"
                        : "text-amber-600"
                    }`}
                  >
                    {checkAttestorSeedMatch(attestorSeed, props.expectedAttestorPks)
                      ? "Matches Preprod gate"
                      : "Mismatch with Preprod gate"}
                  </span>
                )}
              </div>
              <input
                type="password"
                value={attestorSeed}
                onChange={(e) => setAttestorSeed(e.target.value)}
                className="w-full rounded-md border border-zinc-200 bg-white px-3 py-2 font-mono text-xs text-zinc-950 focus:border-zinc-950 focus:outline-none"
              />
            </div>
          </section>
        </div>

        <div className="flex items-center justify-between border-t border-zinc-200 px-6 py-3.5">
          {props.hasCustomOverride ? (
            <button
              type="button"
              onClick={() => {
                props.onReset();
                props.onClose();
              }}
              className="text-xs text-zinc-500 transition hover:text-zinc-950"
            >
              Reset settings
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={props.onClose}
              className="px-3 py-1.5 text-xs text-zinc-600 transition hover:text-zinc-950"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="rounded-md bg-zinc-950 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800"
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
