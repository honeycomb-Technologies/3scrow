import { useEffect, useRef, useState } from "react";
import { ChevronDown, LogOut } from "lucide-react";

import type {
  AppMode,
  AppTab,
  DetectedWallet,
  WalletBalances,
  WalletConnectionState,
} from "../lib/domain.js";
import { shortenHex } from "../lib/fees.js";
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

const NAV_TABS: ReadonlyArray<{ readonly id: AppTab; readonly label: string }> = [
  { id: "dashboard", label: "Deals" },
  { id: "create", label: "New deal" },
  { id: "dispute", label: "Disputes" },
  { id: "privacy", label: "Privacy" },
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

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <div className="flex h-full items-center gap-8">
          <button
            type="button"
            onClick={() => props.onChangeTab("dashboard")}
            className="text-sm font-semibold tracking-tight text-zinc-950 focus:outline-none"
          >
            3scrow
          </button>

          <nav className="hidden h-full items-center gap-6 sm:flex" aria-label="Primary">
            {NAV_TABS.map((tab) => {
              const isActive = props.activeTab === tab.id;
              const count =
                tab.id === "dashboard"
                  ? props.activeDealCount
                  : tab.id === "dispute"
                    ? props.disputedDealCount
                    : 0;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => props.onChangeTab(tab.id)}
                  className={`relative flex h-full items-center gap-1.5 text-[13px] transition ${
                    isActive
                      ? "font-medium text-zinc-950"
                      : "text-zinc-500 hover:text-zinc-900"
                  }`}
                >
                  <span>{tab.label}</span>
                  {count > 0 && (
                    <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                      {count}
                    </span>
                  )}
                  {isActive && (
                    <span className="absolute inset-x-0 bottom-0 h-[1.5px] bg-zinc-950" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-2.5 text-xs sm:gap-4 sm:text-[13px]">
          <div className="inline-flex items-center gap-0.5 sm:gap-1 sm:border-r sm:border-zinc-200 sm:pr-4">
            <button
              type="button"
              onClick={() => props.onChangeMode("live")}
              className={`px-1 py-1 transition sm:px-1.5 ${
                props.appMode === "live"
                  ? "font-medium text-zinc-950"
                  : "text-zinc-400 hover:text-zinc-700"
              }`}
            >
              Preprod
            </button>
            <span className="text-zinc-300">/</span>
            <button
              type="button"
              onClick={() => props.onChangeMode("demo")}
              className={`px-1 py-1 transition sm:px-1.5 ${
                props.appMode === "demo"
                  ? "font-medium text-zinc-950"
                  : "text-zinc-400 hover:text-zinc-700"
              }`}
            >
              Sandbox
            </button>
          </div>

          <button
            type="button"
            onClick={props.onOpenProviderModal}
            className="hidden items-center gap-1.5 text-zinc-500 transition hover:text-zinc-950 md:inline-flex"
            title={endpoint.url}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                endpoint.configured ? "bg-emerald-600" : "bg-amber-500"
              }`}
            />
            <span>{endpoint.label.replace(" Preprod", "")}</span>
          </button>

          {props.walletState.status === "connected" ? (
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-zinc-700">
                {shortenHex(props.walletState.address, 8, 5)}
              </span>
              {props.walletState.networkId !== 0 && (
                <span className="text-xs font-medium text-red-600">Wrong network</span>
              )}
              <button
                type="button"
                onClick={props.onDisconnectWallet}
                className="p-1 text-zinc-400 transition hover:text-zinc-950"
                title="Disconnect wallet"
                aria-label="Disconnect wallet"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setWalletMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-zinc-950 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800 sm:gap-1.5 sm:px-3"
              >
                <span>
                  {props.walletState.status === "connecting"
                    ? "Connecting..."
                    : "Connect wallet"}
                </span>
                <ChevronDown className="h-3 w-3 opacity-70" />
              </button>

              {walletMenuOpen && (
                <div className="absolute right-0 mt-2 w-64 border border-zinc-200 bg-white p-3 shadow-sm">
                  <div className="border-b border-zinc-100 pb-2 text-xs font-medium text-zinc-900">
                    Cardano Preprod wallets
                  </div>
                  {props.detectedWallets.length > 0 ? (
                    <div className="mt-2 divide-y divide-zinc-100">
                      {props.detectedWallets.map((wallet) => (
                        <button
                          key={wallet.id}
                          type="button"
                          onClick={() => {
                            void props.onConnectWallet(wallet.id);
                            setWalletMenuOpen(false);
                          }}
                          className="flex w-full items-center justify-between py-2 text-left text-xs text-zinc-800 transition hover:text-zinc-950"
                        >
                          <span className="flex items-center gap-2">
                            {wallet.icon && (
                              <img
                                src={wallet.icon}
                                alt={wallet.name}
                                className="h-4 w-4 rounded-sm"
                              />
                            )}
                            <span className="capitalize">{wallet.name}</span>
                          </span>
                          <span className="font-mono text-[11px] text-zinc-400">
                            v{wallet.version}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs leading-relaxed text-zinc-500">
                      No CIP-30 extension detected. Install Lace or Eternl for Preprod signing, or switch to Sandbox.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile navigation row */}
      <nav
        className="flex items-center gap-5 overflow-x-auto border-t border-zinc-100 px-5 sm:hidden"
        aria-label="Mobile navigation"
      >
        {NAV_TABS.map((tab) => {
          const isActive = props.activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => props.onChangeTab(tab.id)}
              className={`relative shrink-0 py-2.5 text-xs ${
                isActive ? "font-medium text-zinc-950" : "text-zinc-500"
              }`}
            >
              {tab.label}
              {isActive && (
                <span className="absolute inset-x-0 bottom-0 h-[1.5px] bg-zinc-950" />
              )}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
