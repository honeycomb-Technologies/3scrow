import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  Eye,
  FilePlus2,
  LayoutDashboard,
  Lock,
  LogOut,
  Plug,
  Radio,
  Scale,
  Server,
  ShieldCheck,
  Wallet,
} from "lucide-react";

import type {
  AppMode,
  AppTab,
  DetectedWallet,
  WalletBalances,
  WalletConnectionState,
} from "../lib/domain.js";
import { formatAda, formatTokenAmount, shortenHex } from "../lib/fees.js";
import { resolveCardanoEndpoint, type RuntimeSettings } from "../lib/provider.js";

export interface HeaderProps {
  readonly appMode: AppMode;
  readonly onChangeMode: (mode: AppMode) => void;
  readonly activeTab: AppTab;
  readonly onChangeTab: (tab: AppTab) => void;
  readonly runtimeSettings: RuntimeSettings;
  readonly hasCustomProviderOverride: boolean;
  readonly onOpenProviderModal: () => void;
  readonly detectedWallets: readonly DetectedWallet[];
  readonly walletState: WalletConnectionState;
  readonly activeBalances: WalletBalances;
  readonly onConnectWallet: (walletId: string) => Promise<void>;
  readonly onDisconnectWallet: () => void;
  readonly activeDealCount: number;
  readonly disputedDealCount: number;
}

const NAV_TABS: ReadonlyArray<{
  readonly id: AppTab;
  readonly label: string;
  readonly icon: typeof LayoutDashboard;
}> = [
  { id: "dashboard", label: "Active Deals", icon: LayoutDashboard },
  { id: "create", label: "Create Deal", icon: FilePlus2 },
  { id: "dispute", label: "Dispute Room", icon: Scale },
  { id: "privacy", label: "Privacy Inspector", icon: Eye },
];

export function Header(props: HeaderProps) {
  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setWalletMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const endpoint = resolveCardanoEndpoint(props.runtimeSettings.cardano);
  const midnightLabel =
    props.runtimeSettings.midnight.mode === "live"
      ? "Midnight Preprod"
      : "Midnight Local Sim";

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#090d12]/95 backdrop-blur-md">
      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="flex h-16 items-center justify-between gap-3">
          {/* Brand & Network Identity */}
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => props.onChangeTab("dashboard")}
              className="flex items-center gap-2.5 text-left focus:outline-none"
            >
              <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-400">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-base font-semibold tracking-tight text-slate-50">
                    3scrow
                  </span>
                  <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider text-slate-400">
                    Preprod
                  </span>
                </div>
                <p className="hidden text-[11px] text-slate-400 sm:block">
                  Cardano Settlement · Midnight Privacy
                </p>
              </div>
            </button>

            <div className="hidden items-center gap-2 border-l border-slate-800 pl-4 lg:flex">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Cardano Preprod
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-300">
                <Lock className="h-3 w-3" />
                {midnightLabel}
              </span>
            </div>
          </div>

          {/* Mode Toggle, Provider Settings, CIP-30 Wallet */}
          <div className="flex items-center gap-2 sm:gap-2.5">
            {/* Live Preprod vs Interactive Demo switch */}
            <div className="inline-flex rounded-lg border border-slate-800 bg-[#0f151e] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => props.onChangeMode("demo")}
                className={`rounded-md px-2.5 py-1.5 font-medium transition ${
                  props.appMode === "demo"
                    ? "bg-slate-800 text-slate-100 shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Sandbox Demo
              </button>
              <button
                type="button"
                onClick={() => props.onChangeMode("live")}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 font-medium transition ${
                  props.appMode === "live"
                    ? "bg-emerald-500/20 text-emerald-300 shadow-sm"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Radio className="h-3 w-3" />
                Live Preprod
              </button>
            </div>

            {/* Provider Config Trigger */}
            <button
              type="button"
              onClick={props.onOpenProviderModal}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0f151e] px-2.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:bg-slate-800/80"
              title="Configure Cardano Preprod RPC Provider (Demeter, Blockfrost, Koios) and Midnight endpoints"
            >
              <Server className="h-3.5 w-3.5 text-slate-400" />
              <span className="hidden md:inline">{endpoint.label}</span>
              <span
                className={`h-2 w-2 rounded-full ${
                  endpoint.configured ? "bg-emerald-400" : "bg-amber-400"
                }`}
              />
              {props.hasCustomProviderOverride && (
                <span className="hidden rounded bg-indigo-500/20 px-1 py-0.5 text-[10px] text-indigo-300 xl:inline">
                  UI Key
                </span>
              )}
            </button>

            {/* CIP-30 Wallet Dropdown */}
            <div className="relative" ref={menuRef}>
              {props.walletState.status === "connected" ? (
                <button
                  type="button"
                  onClick={() => setWalletMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-100 transition hover:bg-emerald-500/15"
                >
                  {props.walletState.walletIcon ? (
                    <img
                      src={props.walletState.walletIcon}
                      alt={props.walletState.walletName}
                      className="h-4 w-4 rounded-sm"
                    />
                  ) : (
                    <Wallet className="h-3.5 w-3.5 text-emerald-400" />
                  )}
                  <span className="font-mono tabular-nums">
                    {shortenHex(props.walletState.address, 10, 5)}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-emerald-400" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setWalletMenuOpen((v) => !v)}
                  disabled={props.walletState.status === "connecting"}
                  className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/50 bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-60"
                >
                  <Plug className="h-3.5 w-3.5" />
                  <span>
                    {props.walletState.status === "connecting"
                      ? `Connecting ${props.walletState.walletName}…`
                      : "Connect Wallet"}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 opacity-80" />
                </button>
              )}

              {walletMenuOpen && (
                <div className="absolute right-0 mt-2 w-80 rounded-xl border border-slate-800 bg-[#0f151e] p-3 shadow-2xl">
                  {props.walletState.status === "connected" ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                        <div>
                          <div className="text-xs font-semibold text-slate-100">
                            {props.walletState.walletName}
                          </div>
                          <div className="font-mono text-[11px] text-slate-400">
                            {shortenHex(props.walletState.address, 14, 8)}
                          </div>
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            props.walletState.networkId === 0
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-red-500/20 text-red-300"
                          }`}
                        >
                          {props.walletState.networkId === 0 ? "Preprod" : "Wrong Network"}
                        </span>
                      </div>

                      {props.walletState.networkId !== 0 && (
                        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                          <span>
                            Switch your CIP-30 wallet to Cardano Preprod testnet (networkId 0) before signing transactions.
                          </span>
                        </div>
                      )}

                      <div className="space-y-1.5 rounded-lg border border-slate-800/80 bg-[#090d12] p-2.5 font-mono text-xs tabular-nums">
                        <div className="flex justify-between">
                          <span className="text-slate-400">tADA</span>
                          <span className="text-slate-100">
                            {formatAda(props.walletState.balances.lovelace)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">tUSDCx</span>
                          <span className="text-emerald-300">
                            {formatTokenAmount(props.walletState.balances.tUsdcx, "tUSDCx")}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">USDCx</span>
                          <span className="text-slate-200">
                            {formatTokenAmount(props.walletState.balances.usdcx, "USDCx")}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          props.onDisconnectWallet();
                          setWalletMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        Disconnect Wallet
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="border-b border-slate-800 pb-2">
                        <div className="text-xs font-semibold text-slate-100">
                          Connect Cardano Preprod Wallet
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          Supports CIP-30 wallets (Lace, Eternl, Nami, Vespr).
                        </p>
                      </div>

                      {props.detectedWallets.length > 0 ? (
                        <div className="space-y-1.5">
                          {props.detectedWallets.map((wallet) => (
                            <button
                              key={wallet.id}
                              type="button"
                              onClick={() => {
                                void props.onConnectWallet(wallet.id);
                                setWalletMenuOpen(false);
                              }}
                              className="flex w-full items-center justify-between rounded-lg border border-slate-800 bg-[#090d12] px-3 py-2 text-left text-xs font-medium text-slate-100 transition hover:border-emerald-500/40 hover:bg-slate-900"
                            >
                              <span className="flex items-center gap-2.5">
                                {wallet.icon && (
                                  <img
                                    src={wallet.icon}
                                    alt={wallet.name}
                                    className="h-5 w-5 rounded"
                                  />
                                )}
                                <span className="capitalize">{wallet.name}</span>
                              </span>
                              <span className="font-mono text-[10px] text-slate-500">
                                v{wallet.version}
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="rounded-lg border border-slate-800 bg-[#090d12] p-3 text-xs text-slate-400">
                          <p className="font-medium text-slate-200">
                            No CIP-30 wallet extension detected.
                          </p>
                          <p className="mt-1 text-[11px] leading-relaxed">
                            Install Lace or Eternl set to Preprod, or continue exploring with{" "}
                            <span className="text-emerald-300">Sandbox Demo</span> using the live Midnight privacy engine and exact Plutus fee math.
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Navigation + Live Balances Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/60 py-2">
          <nav className="flex items-center gap-1" aria-label="Primary navigation">
            {NAV_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = props.activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => props.onChangeTab(tab.id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition ${
                    isActive
                      ? "bg-slate-800/90 text-slate-50 shadow-sm ring-1 ring-slate-700"
                      : "text-slate-400 hover:bg-slate-900 hover:text-slate-200"
                  }`}
                >
                  <Icon
                    className={`h-3.5 w-3.5 ${
                      isActive ? "text-emerald-400" : "text-slate-500"
                    }`}
                  />
                  <span>{tab.label}</span>
                  {tab.id === "dashboard" && props.activeDealCount > 0 && (
                    <span className="rounded-full bg-slate-700/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                      {props.activeDealCount}
                    </span>
                  )}
                  {tab.id === "dispute" && props.disputedDealCount > 0 && (
                    <span className="rounded-full bg-red-500/20 px-1.5 py-0.5 font-mono text-[10px] text-red-300">
                      {props.disputedDealCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Compact Balance Readout */}
          <div className="hidden items-center gap-3 font-mono text-[11px] tabular-nums text-slate-400 md:flex">
            {props.appMode === "live" && props.walletState.status !== "connected" ? (
              <span className="text-slate-400">
                Read-only Preprod view · Connect CIP-30 wallet to sign
              </span>
            ) : (
              <>
                <span className="text-slate-500">
                  {props.appMode === "demo" ? "Sandbox Balance:" : "Wallet Balance:"}
                </span>
                <span className="text-slate-200">{formatAda(props.activeBalances.lovelace)}</span>
                <span className="text-slate-700">|</span>
                <span className="text-emerald-300">
                  {formatTokenAmount(props.activeBalances.tUsdcx, "tUSDCx")}
                </span>
                <span className="text-slate-700">|</span>
                <span className="text-slate-300">
                  {formatTokenAmount(props.activeBalances.usdcx, "USDCx")}
                </span>
              </>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
