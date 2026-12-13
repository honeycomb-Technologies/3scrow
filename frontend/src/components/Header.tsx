import { useEffect, useRef } from "react";
import { ChevronDown, LogOut, Settings2 } from "lucide-react";
import type { AppTab, DetectedWallet, WalletConnectionState } from "../lib/domain.js";
import { shortenHex } from "../lib/fees.js";

export interface HeaderProps {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly activeTab: AppTab;
  readonly onChangeTab: (tab: AppTab) => void;
  readonly onOpenProviderModal: () => void;
  readonly detectedWallets: readonly DetectedWallet[];
  readonly walletState: WalletConnectionState;
  readonly onConnectWallet: (walletId: string) => Promise<void>;
  readonly onDisconnectWallet: () => void;
  readonly disputedDealCount: number;
}

const tabs = [
  ["dashboard", "My deals"],
  ["create", "New deal"],
  ["dispute", "Disputes"],
  ["privacy", "Privacy"],
  ["vault", "Public vault"],
] as const;

export function Header(props: HeaderProps) {
  const { open, setOpen } = props;
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wallet = props.walletState;

  useEffect(() => {
    if (!open) return;
    trigger.current?.focus();
    const outside = (event: MouseEvent) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, setOpen]);

  return (
    <header className="border-b border-zinc-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 px-4 sm:px-8 lg:flex-nowrap lg:gap-10">
        <button type="button" onClick={() => props.onChangeTab("dashboard")}
          className="flex h-16 items-center gap-2 text-xl font-semibold tracking-[-0.055em]">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" className="text-blue-700" aria-hidden="true">
            <path d="M0 1h24l-4 6H0zm4 8h16l-4 6H0zm-4 8h16l-4 6H0z"/>
          </svg>
          3scrow
        </button>
        <nav aria-label="Primary" className="order-last flex h-11 w-full justify-between gap-2 text-xs sm:justify-start sm:text-[13px] max-[380px]:overflow-x-auto sm:gap-7 lg:order-none lg:h-[72px] lg:flex-1">
          {tabs.map(([id, label]) => (
            <button type="button" key={id} onClick={() => props.onChangeTab(id)}
              aria-current={props.activeTab === id ? "page" : undefined}
              className="flex items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent text-zinc-600 hover:text-black aria-[current]:border-blue-700 aria-[current]:font-medium aria-[current]:text-blue-700">
              {id === "dashboard" && wallet.status !== "connected" ? "Home" : label}
              {id === "dispute" && props.disputedDealCount > 0 &&
                <span className="text-xs tabular-nums text-red-700">{props.disputedDealCount}</span>}
            </button>
          ))}
        </nav>
        <div className="flex items-center gap-2 text-xs font-medium sm:gap-5 sm:text-[13px]">
          <button type="button" onClick={props.onOpenProviderModal} aria-label="Provider settings" title="Provider settings"
            className="grid size-9 place-items-center text-zinc-600 hover:bg-zinc-50 hover:text-black">
            <Settings2 size={17}/>
          </button>
          {wallet.status === "connected" ? (
            <button type="button" onClick={props.onDisconnectWallet} title={`Disconnect ${wallet.walletName} to switch accounts`}
              aria-label="Disconnect wallet" className="flex items-center gap-2 py-2 font-mono">
              <span className="hidden sm:inline">{wallet.walletName}</span>
              {shortenHex(wallet.address, 6, 4)} <LogOut size={15}/>
            </button>
          ) : (
            <div className="relative" ref={menu}>
              <button ref={trigger} type="button" aria-expanded={open} disabled={wallet.status === "connecting"}
                onClick={() => setOpen(!open)}
                className="inline-flex h-10 items-center gap-2 bg-zinc-950 px-4 text-white hover:bg-zinc-800">
                {wallet.status === "connecting" ? "Connecting…" : "Connect wallet"}
                <ChevronDown size={14}/>
              </button>
              {open && (
                <div className="absolute right-0 z-30 mt-2 w-64 border border-zinc-200 bg-white p-4 text-[13px]">
                  <div className="border-b border-zinc-200 pb-3">Cardano Preprod wallets</div>
                  {props.detectedWallets.map(w => (
                    <button key={w.id} type="button" className="flex w-full items-center gap-2 py-3 capitalize hover:text-blue-700"
                      onClick={() => { setOpen(false); void props.onConnectWallet(w.id); }}>
                      {w.icon && <img src={w.icon} alt="" className="size-5"/>}
                      {w.name}
                    </button>
                  ))}
                  {props.detectedWallets.length > 0 && (
                    <p className="border-t border-zinc-200 pt-3 text-xs font-normal leading-5 text-zinc-600">
                      To switch accounts, select the new account in your wallet before reconnecting.
                    </p>
                  )}
                  {!props.detectedWallets.length && (
                    <p className="pt-3 font-normal leading-relaxed text-zinc-600">
                      No wallet detected. Open this site in your wallet’s browser or install a Cardano wallet extension. Select Preprod and add tADA before connecting.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
