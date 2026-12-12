import { useState } from "react";
import { Check, ChevronDown, Copy, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import type { EscrowConfig } from "3scrow-off-chain";

import type { DeploymentLoadState } from "../lib/deployment.js";
import type {
  WalletBalances,
  WalletConnectionState,
} from "../lib/domain.js";
import {
  cardanoscanAddressUrl,
  cardanoscanPolicyUrl,
  formatTokenAmount,
  shortenHex,
} from "../lib/fees.js";

export interface FaucetBarProps {
  readonly walletState: WalletConnectionState;
  readonly activeBalances: WalletBalances;
  readonly deploymentState: DeploymentLoadState;
  readonly protocolConfig: EscrowConfig | null;
  readonly busyAction: string | null;
  readonly isLoadingChain: boolean;
  readonly onMintFaucet: (amountUsd: number) => Promise<void>;
  readonly onRefresh: () => Promise<void>;
}

const MINT_PRESETS = [10_000, 50_000, 100_000] as const;

export function FaucetBar(props: FaucetBarProps) {
  const [openDrawer, setOpenDrawer] = useState<"faucet" | "contracts" | null>(null);
  const [mintAmount, setMintAmount] = useState<number>(10_000);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Clipboard API unavailable in restricted contexts.
    }
  };

  const isMinting = props.busyAction === "faucet";

  const registryRows = [
    {
      key: "tusdcx",
      label: "tUSDCx policy",
      value: props.deploymentState.defaults.testUsdcx.policyId,
      href: cardanoscanPolicyUrl(props.deploymentState.defaults.testUsdcx.policyId),
    },
    {
      key: "usdcx",
      label: "Preprod USDCx policy",
      value: props.deploymentState.defaults.officialUsdcx.policyId,
      href: cardanoscanPolicyUrl(props.deploymentState.defaults.officialUsdcx.policyId),
    },
    {
      key: "vesting",
      label: "Linear vesting",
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
            label: "Escrow vault",
            value: props.deploymentState.deployment.escrowVault.address,
            href: cardanoscanAddressUrl(props.deploymentState.deployment.escrowVault.address),
          },
          {
            key: "settings",
            label: "Protocol settings",
            value: props.deploymentState.deployment.settings.address,
            href: cardanoscanAddressUrl(props.deploymentState.deployment.settings.address),
          },
          {
            key: "gate",
            label: "Midnight gate",
            value: props.deploymentState.deployment.midnightGate.rewardAddress,
            href: `https://preprod.cardanoscan.io/stakeKey/${props.deploymentState.deployment.midnightGate.rewardAddress}`,
          },
          ...(props.deploymentState.deployment.multisigArbiter
            ? [
                {
                  key: "arbiter",
                  label: "Multisig arbiter",
                  value: props.deploymentState.deployment.multisigArbiter.rewardAddress,
                  href: `https://preprod.cardanoscan.io/stakeKey/${props.deploymentState.deployment.multisigArbiter.rewardAddress}`,
                },
              ]
            : []),
          {
            key: "treasury",
            label: "SmartWallet treasury",
            value: props.deploymentState.deployment.treasuryWallet.walletAddress,
            href: cardanoscanAddressUrl(
              props.deploymentState.deployment.treasuryWallet.walletAddress,
            ),
          },
          {
            key: "collector",
            label: "Fee collector",
            value: props.deploymentState.deployment.feeCollectorAddress,
            href: cardanoscanAddressUrl(props.deploymentState.deployment.feeCollectorAddress),
          },
          {
            key: "ref-holder",
            label: "CIP-33 reference scripts",
            value: props.deploymentState.deployment.refScriptHolderAddress,
            href: cardanoscanAddressUrl(
              props.deploymentState.deployment.refScriptHolderAddress,
            ),
          },
        ]
      : []),
  ];

  const toggleDrawer = (target: "faucet" | "contracts") => {
    setOpenDrawer((cur) => (cur === target ? null : target));
  };

  return (
    <div className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex min-h-10 max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-xs text-zinc-500 sm:px-8">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="flex items-center gap-2 py-1 text-zinc-800">
            <span className="size-1.5 bg-blue-700" />
            Cardano Preprod
          </span>
          {props.protocolConfig?.paused && <span className="text-red-700">New deals paused</span>}
          {props.walletState.status === "connected" ? (
            <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-zinc-700">
              <span>{formatTokenAmount(props.activeBalances.lovelace, "tADA")}</span>
              <span className="text-zinc-300">·</span>
              <span>{formatTokenAmount(props.activeBalances.tUsdcx, "tUSDCx")}</span>
              <span className="text-zinc-300">·</span>
              <span>{formatTokenAmount(props.activeBalances.usdcx, "USDCx")}</span>
            </div>
          ) : (
            <span>Read only</span>
          )}
        </div>

        {/* Right utilities: Faucet, Contracts, Sync */}
        <div className="flex items-center gap-5 py-1">
          <button
            type="button"
            onClick={() => toggleDrawer("faucet")}
            className={`inline-flex items-center gap-1 transition ${
              openDrawer === "faucet"
                ? "font-medium text-zinc-950"
                : "text-zinc-500 hover:text-zinc-950"
            }`}
          >
            <span>Test funds</span>
            <ChevronDown
              className={`h-3 w-3 transition-transform ${openDrawer === "faucet" ? "rotate-180" : ""}`}
            />
          </button>

          <button
            type="button"
            onClick={() => toggleDrawer("contracts")}
            disabled={props.deploymentState.status !== "loaded"}
            className={`inline-flex items-center gap-1 transition ${
              openDrawer === "contracts"
                ? "font-medium text-zinc-950"
                : "text-zinc-500 hover:text-zinc-950"
            }`}
          >
            <span>Contracts</span>
            <ChevronDown
              className={`h-3 w-3 transition-transform ${openDrawer === "contracts" ? "rotate-180" : ""}`}
            />
          </button>

          <button
            type="button"
            onClick={() => void props.onRefresh()}
            disabled={props.isLoadingChain || props.deploymentState.status !== "loaded"}
            className="inline-flex items-center gap-1 text-zinc-500 transition hover:text-zinc-950 disabled:opacity-40"
            title="Refresh Preprod UTxOs"
          >
            <RefreshCw className={`h-3 w-3 ${props.isLoadingChain ? "animate-spin" : ""}`} />
            <span>Sync</span>
          </button>
        </div>
      </div>

      {/* Inline Faucet Drawer */}
      {openDrawer === "faucet" && (
        <div className="border-t border-zinc-200 bg-white">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs sm:px-8">
            <div className="flex flex-wrap items-center gap-4">
              <span className="text-zinc-500">{props.walletState.status !== "connected" ? "Connect a Preprod wallet to mint" : "Test stablecoin faucet"}</span>
              <div className="flex items-center gap-3 font-mono tabular-nums">
                {MINT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setMintAmount(preset)}
                    className={`transition ${
                      mintAmount === preset
                        ? "font-medium text-blue-700"
                        : "text-zinc-400 hover:text-zinc-800"
                    }`}
                  >
                    {(preset / 1000).toFixed(0)}k
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void props.onMintFaucet(mintAmount)}
                disabled={props.busyAction !== null || !props.protocolConfig || props.walletState.status !== "connected"}
                className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50"
              >
                {isMinting && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>Mint {mintAmount.toLocaleString("en-US")} tUSDCx</span>
              </button>
            </div>
            <a
              href="https://docs.cardano.org/cardano-testnets/tools/faucet"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-zinc-500 transition hover:text-zinc-950"
            >
              <span>Preprod tADA faucet</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>
      )}

      {/* Inline Contracts Registry Table */}
      {openDrawer === "contracts" && (
        <div className="border-t border-zinc-200 bg-white">
          <div className="mx-auto max-w-6xl px-5 py-4 sm:px-8">
            <div className="mb-3 flex items-center justify-between text-xs">
              <span className="font-medium text-zinc-900">Cardano Preprod contracts</span>
              <span className="font-mono text-[11px] text-zinc-400">
                {props.deploymentState.status === "loaded"
                  ? "Deployment registry"
                  : props.deploymentState.reason}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-x-8 divide-y divide-zinc-100 border-t border-zinc-100 md:grid-cols-2">
              {registryRows.map((row) => (
                <div
                  key={row.key}
                  className="flex items-center justify-between gap-3 py-2 text-xs"
                >
                  <span className="text-zinc-500">{row.label}</span>
                  <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-800">
                    <span>{shortenHex(row.value, 12, 8)}</span>
                    <button
                      type="button"
                      onClick={() => void copyValue(row.key, row.value)}
                      className="text-zinc-400 transition hover:text-zinc-950"
                      title="Copy"
                      aria-label={`Copy ${row.label}`}
                    >
                      {copiedKey === row.key ? (
                        <Check className="h-3 w-3 text-emerald-600" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                    </button>
                    <a
                      href={row.href}
                      target="_blank"
                      rel="noreferrer"
                      className="text-zinc-400 transition hover:text-zinc-950"
                      title="Cardanoscan"
                      aria-label={`Open ${row.label} on Cardanoscan`}
                    >
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
