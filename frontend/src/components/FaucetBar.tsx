import { useState } from "react";
import {
  Check,
  Coins,
  Copy,
  ExternalLink,
  Layers,
  Loader2,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type { EscrowConfig } from "3scrow-off-chain";

import type { DeploymentLoadState } from "../lib/deployment.js";
import type { AppMode } from "../lib/domain.js";
import {
  cardanoscanAddressUrl,
  cardanoscanPolicyUrl,
  formatBps,
  formatDuration,
  shortenHex,
} from "../lib/fees.js";

export interface FaucetBarProps {
  readonly appMode: AppMode;
  readonly deploymentState: DeploymentLoadState;
  readonly protocolConfig: EscrowConfig;
  readonly busyAction: string | null;
  readonly isLoadingChain: boolean;
  readonly onMintFaucet: (amountUsd: number) => Promise<void>;
  readonly onRefresh: () => Promise<void>;
}

const MINT_PRESETS = [10_000, 50_000, 100_000] as const;

export function FaucetBar(props: FaucetBarProps) {
  const [mintAmount, setMintAmount] = useState<number>(10_000);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showContracts, setShowContracts] = useState(false);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // Clipboard API may be blocked in insecure contexts.
    }
  };

  const isMinting = props.busyAction === "faucet";
  const isLiveDeployed = props.deploymentState.status === "loaded";

  const registryRows = [
    {
      key: "tusdcx",
      label: "tUSDCx Faucet Policy (6 dec)",
      value: props.deploymentState.defaults.testUsdcx.policyId,
      href: cardanoscanPolicyUrl(props.deploymentState.defaults.testUsdcx.policyId),
    },
    {
      key: "usdcx",
      label: "Official Preprod USDCx Policy (6 dec)",
      value: props.deploymentState.defaults.officialUsdcx.policyId,
      href: cardanoscanPolicyUrl(props.deploymentState.defaults.officialUsdcx.policyId),
    },
    {
      key: "vesting",
      label: "ContractsLibrary Linear Vesting Address",
      value:
        props.deploymentState.status === "loaded"
          ? props.deploymentState.deployment.vesting.address
          : props.deploymentState.defaults.vesting.address,
      href: cardanoscanAddressUrl(
        props.deploymentState.status === "loaded"
          ? props.deploymentState.deployment.vesting.address
          : props.deploymentState.defaults.vesting.address,
      ),
    },
    ...(props.deploymentState.status === "loaded"
      ? [
          {
            key: "vault",
            label: "Escrow Vault Plutus V3 Address",
            value: props.deploymentState.deployment.escrowVault.address,
            href: cardanoscanAddressUrl(props.deploymentState.deployment.escrowVault.address),
          },
          {
            key: "settings",
            label: "ProtocolSettings Reference UTxO Address",
            value: props.deploymentState.deployment.settings.address,
            href: cardanoscanAddressUrl(props.deploymentState.deployment.settings.address),
          },
          {
            key: "gate",
            label: "Midnight Gate Withdraw-0 Reward Address",
            value: props.deploymentState.deployment.midnightGate.rewardAddress,
            href: cardanoscanAddressUrl(
              props.deploymentState.deployment.midnightGate.rewardAddress,
            ),
          },
          ...(props.deploymentState.deployment.multisigArbiter
            ? [
                {
                  key: "multisig-arbiter",
                  label: `Multisig Arbiter Script Hash (${props.deploymentState.deployment.multisigArbiter.threshold}-of-${props.deploymentState.deployment.multisigArbiter.members.length})`,
                  value: props.deploymentState.deployment.multisigArbiter.scriptHash,
                  href: cardanoscanAddressUrl(
                    props.deploymentState.deployment.multisigArbiter.rewardAddress,
                  ),
                },
              ]
            : []),
          {
            key: "fee-collector",
            label: "Spendable Fee Collector Address",
            value: props.deploymentState.deployment.feeCollectorAddress,
            href: cardanoscanAddressUrl(props.deploymentState.deployment.feeCollectorAddress),
          },
          {
            key: "treasury-wallet",
            label: `SmartWallet Treasury (${props.deploymentState.deployment.treasuryWallet.threshold}-of-${props.deploymentState.deployment.treasuryWallet.members.length})`,
            value: props.deploymentState.deployment.treasuryWallet.walletAddress,
            href: cardanoscanAddressUrl(
              props.deploymentState.deployment.treasuryWallet.walletAddress,
            ),
          },
          {
            key: "ref-holder",
            label: "CIP-33 Reference Script Holder Address",
            value: props.deploymentState.deployment.refScriptHolderAddress,
            href: cardanoscanAddressUrl(
              props.deploymentState.deployment.refScriptHolderAddress,
            ),
          },
        ]
      : []),
  ];

  return (
    <section className="border-b border-slate-800/80 bg-[#0c1118]">
      <div className="mx-auto max-w-7xl px-4 py-3 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Left: One-click Preprod tUSDCx Faucet + tADA link */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center rounded-lg border border-slate-800 bg-[#090d12] p-0.5">
              {MINT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setMintAmount(preset)}
                  className={`rounded-md px-2 py-1 font-mono text-[11px] tabular-nums transition ${
                    mintAmount === preset
                      ? "bg-slate-800 font-semibold text-emerald-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {(preset / 1000).toFixed(0)}k
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void props.onMintFaucet(mintAmount)}
              disabled={isMinting}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-60"
            >
              {isMinting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Coins className="h-3.5 w-3.5 text-emerald-400" />
              )}
              <span>Mint {mintAmount.toLocaleString("en-US")} tUSDCx</span>
            </button>

            <a
              href="https://docs.cardano.org/cardano-testnets/tools/faucet"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#090d12] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-slate-700 hover:text-slate-100"
            >
              Preprod tADA Faucet
              <ExternalLink className="h-3 w-3 text-slate-500" />
            </a>
          </div>

          {/* Right: Live ProtocolSettings Telemetry */}
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <div className="flex items-center gap-1.5">
              {props.protocolConfig.paused ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-red-500/40 bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-300">
                  <PauseCircle className="h-3 w-3" />
                  Paused
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  Protocol Active
                </span>
              )}
            </div>

            <div className="hidden items-center gap-3 font-mono text-[11px] tabular-nums text-slate-400 sm:flex">
              <span>
                Fee:{" "}
                <strong className="text-slate-100">
                  {formatBps(props.protocolConfig.protocolFeeBps)}
                </strong>
              </span>
              <span className="text-slate-700">·</span>
              <span>
                Min Inspect:{" "}
                <strong className="text-slate-200">
                  {formatDuration(props.protocolConfig.minInspectionMs)}
                </strong>
              </span>
              <span className="text-slate-700">·</span>
              <span>
                Allowlist: <strong className="text-emerald-300">tUSDCx, USDCx</strong>
              </span>
            </div>

            <button
              type="button"
              onClick={() => setShowContracts((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#090d12] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-slate-700 hover:text-slate-100"
            >
              <Layers className="h-3 w-3 text-indigo-400" />
              {isLiveDeployed ? "Preprod Contracts" : "Contract Registry"}
            </button>

            {props.appMode === "live" && (
              <button
                type="button"
                onClick={() => void props.onRefresh()}
                disabled={props.isLoadingChain}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#090d12] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 transition hover:border-slate-700 hover:text-slate-100 disabled:opacity-50"
                title="Refresh live Cardano Preprod UTxOs"
              >
                <RefreshCw
                  className={`h-3 w-3 ${props.isLoadingChain ? "animate-spin" : ""}`}
                />
                Sync
              </button>
            )}
          </div>
        </div>

        {/* Expandable Deployed Script & Policy Addresses Panel */}
        {showContracts && (
          <div className="mt-3 rounded-xl border border-slate-800 bg-[#090d12] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-200">
                Cardano Preprod Script &amp; Stablecoin Registry
              </div>
              {props.deploymentState.status === "loaded" ? (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-emerald-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  Synced from <code>{props.deploymentState.sourceUrl}</code>
                  {props.deploymentState.deployment.escrowVault.referenceScriptUtxo && (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px]">
                      CIP-33 Ref Scripts Active (~2 KB txs)
                    </span>
                  )}
                </div>
              ) : (
                <div className="text-[11px] text-amber-300">
                  {props.deploymentState.reason}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {registryRows.map((row) => (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#0f151e] px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-slate-400">{row.label}</div>
                    <div className="truncate font-mono text-xs text-slate-200">
                      {shortenHex(row.value, 18, 12)}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void copyValue(row.key, row.value)}
                      className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                      title="Copy full identifier"
                    >
                      {copiedKey === row.key ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <a
                      href={row.href}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-emerald-300"
                      title="View on Preprod Cardanoscan"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
