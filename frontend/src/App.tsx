import { Settlements } from "./components/Settlements.js";
import { useEffect, useMemo, useState } from "react";
import { credentialsEqual } from "3scrow-off-chain";
import { walletRole } from "./lib/deal-actions.js";
import { ArrowRight, ExternalLink, X } from "lucide-react";

import { CreateDealFlow } from "./components/CreateDealFlow.js";
import { DealDashboard } from "./components/DealDashboard.js";
import { DisputeRoom } from "./components/DisputeRoom.js";
import { FaucetBar } from "./components/FaucetBar.js";
import { Header } from "./components/Header.js";
import { ObserverCompare } from "./components/ObserverCompare.js";
import { ProviderModal } from "./components/ProviderModal.js";
import { cardanoscanTxUrl, shortenHex } from "./lib/fees.js";
import { useEscrowApp } from "./lib/useEscrowApp.js";
import { canAttest } from "./lib/midnight-store.js";

export function App() {
  const app = useEscrowApp();
  const [walletMenu, setWalletMenu] = useState(false);
  const openWallet = () => {
    window.scrollTo(0, 0);
    setWalletMenu(true);
  };
  const [providerModalOpen, setProviderModalOpen] = useState(false);

  const [returnDealId, setReturnDealId] = useState<string | null>(null);
  const latest = app.activityLog[0];
  const deployment = app.deploymentState.status === "loaded" ? app.deploymentState.deployment : null;
  const seed = app.runtimeSettings.midnight.attestorSeed;
  const attestorGate = useMemo(() => {
    if (!deployment) return null;
    const hash = deployment.midnightGate.scriptHash;
    return canAttest(seed, deployment, { kind: "script", hash }) ? hash : null;
  }, [deployment, seed]);
  useEffect(() => {
    if (!latest || latest.kind === "error" || latest.isLiveTx) return;
    const timer = setTimeout(() => app.dismissActivity(latest.id), 6000);
    return () => clearTimeout(timer);
  }, [latest, app.dismissActivity]);

  const wallet = app.walletState;
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [app.activeTab]);
  const publicView = app.activeTab === "vault";
  const home = app.activeTab === "dashboard" && wallet.status !== "connected";
  const myDeals = useMemo(() => app.deals.filter(deal =>
    walletRole(deal.datum, wallet, app.deploymentState)
  ), [app.deals, wallet, app.deploymentState]);
  const publicDeals = useMemo(() => app.deals.map(deal => ({
    ...deal, privateVault: null, kycCheckout: undefined,
  })), [app.deals]);
  const holdbacks = publicView ? app.holdbacks : app.holdbacks.filter(({ datum }) =>
    wallet.status === "connected" &&
    (credentialsEqual(wallet.credential, datum.locker) || credentialsEqual(wallet.credential, datum.beneficiary))
  );
  const disputedDealCount = myDeals.filter(
    (d) => !d.settledOutcome && d.datum.status.kind === "Disputed",
  ).length;

  return (
    <div className="flex min-h-screen flex-col bg-white text-zinc-950">
      <Header
        open={walletMenu}
        setOpen={setWalletMenu}
        activeTab={app.activeTab}
        onChangeTab={(tab) => {
          setReturnDealId(null);
          if (tab === "dispute") {
            const current = myDeals.find((d) => d.dealId === app.selectedDealId);
            if (!current || current.datum.status.kind !== "Disputed" || current.settledOutcome) {
              const firstDisputed = myDeals.find(
                (d) => !d.settledOutcome && d.datum.status.kind === "Disputed",
              );
              if (firstDisputed) app.setSelectedDealId(firstDisputed.dealId);
            }
          }
          app.setActiveTab(tab);
        }}
        onOpenProviderModal={() => setProviderModalOpen(true)}
        detectedWallets={app.detectedWallets}
        walletState={app.walletState}
        onConnectWallet={app.connectWallet}
        onDisconnectWallet={app.disconnectWallet}
        disputedDealCount={app.providerSynced ? disputedDealCount : 0}
      />

      <FaucetBar
        walletState={app.walletState}
        activeBalances={app.activeBalances}
        deploymentState={app.deploymentState}
        protocolConfig={app.providerSynced ? app.protocolConfig : null}
        busyAction={app.busyAction}
        isLoadingChain={app.isLoadingChain}
        onMintFaucet={app.mintFaucet}
        onRefresh={app.refreshLiveState}
      />

      {app.pendingTx && (
        <div role="status" className="border-b border-zinc-200">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm sm:px-8">
            <span>Waiting for Preprod confirmation. No further signature needed.</span>
            <a className="font-mono text-xs text-blue-700 hover:underline"
              href={cardanoscanTxUrl(app.pendingTx.hash)} target="_blank" rel="noreferrer">
              {shortenHex(app.pendingTx.hash, 10, 6)} ↗
            </a>
            {app.confirmationSlow && (
              <div className="w-full text-xs text-zinc-600">
                Check the transaction on Cardanoscan and select Sync. Only stop waiting if it failed or expired.{" "}
                <button type="button" className="text-blue-700 underline" onClick={app.clearPendingTx}>
                  Stop waiting
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-8 sm:py-11">
        {home && (
          <section className="pb-8 pt-3 sm:pt-10">
            <h1 className="max-w-3xl text-balance text-[42px] font-medium leading-[1.04] tracking-[-0.055em] sm:text-7xl">
              Escrow for <span className="text-blue-700">milestone payments.</span>
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-zinc-600 sm:text-lg">
              The buyer locks stablecoins on Cardano. The seller can confirm funding before starting work. The buyer reviews each delivery before releasing payment.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm font-medium">
              <button type="button" onClick={() => app.setActiveTab("create")}
                className="inline-flex h-12 items-center gap-4 bg-zinc-950 px-5 text-white hover:bg-zinc-800">
                Start a deal <ArrowRight size={17} />
              </button>
              <button type="button" className="py-2 text-blue-700 hover:underline" onClick={() => app.setActiveTab("vault")}>
                Browse public vault
              </button>
            </div>
            <ol className="mt-12 grid border-y border-zinc-200 sm:mt-16 sm:grid-cols-3 sm:divide-x sm:divide-zinc-200 sm:py-7">
              {[
                ["Agree on terms", "Set the price, delivery dates and inspection period. Name an independent arbiter and agree on any broker commission."],
                ["Fund the deal", "The buyer signs to create the deal, then funds it. The seller connects the wallet named in the deal to mark each milestone delivered."],
                ["Review and release", "The buyer can approve delivery. After inspection expires, the seller can request payment. Either party can open a dispute to freeze the remaining funds."],
              ].map(([title, copy], i) => (
                <li key={title} className="py-5 sm:px-7 sm:py-0 sm:first:pl-0 sm:last:pr-0">
                  <h2 className="text-lg font-medium tracking-tight"><span className="mr-3 font-mono text-xs text-blue-700">0{i + 1}</span>{title}</h2>
                  <p className="mt-2 text-sm leading-6 text-zinc-600">{copy}</p>
                </li>
              ))}
            </ol>
            <p className="mt-6 text-sm leading-6 text-zinc-600">
              Already part of a deal? <button type="button" onClick={openWallet} className="text-blue-700 hover:underline">Connect your wallet</button> to see your deals and payments.
              {" "}Preprod funds have no cash value.
            </p>
          </section>
        )}
        {!app.providerSynced && (!home || app.chainError) && (
          <section className="space-y-3">
            <h1 className="text-3xl font-medium tracking-tight">Cardano Preprod</h1>
            {app.deploymentState.status !== "loaded" ? (
              <p role="status" className="break-words text-sm text-zinc-600">{app.deploymentState.reason}</p>
            ) : app.chainError ? (
              <>
                <p role="alert" className="break-words text-sm text-red-700">Could not load Preprod balances. {app.chainError}</p>
                <button type="button" className="text-sm text-blue-700 hover:underline" onClick={() => void app.refreshLiveState()}>Retry</button>
                <button type="button" className="ml-5 text-sm text-blue-700 hover:underline" onClick={() => setProviderModalOpen(true)}>Provider settings</button>
              </>
            ) : (
              <p role="status" className="text-sm text-zinc-600">Loading Preprod deals…</p>
            )}
          </section>
        )}
        {home || app.deploymentState.status !== "loaded" || !app.protocolConfig ? null : app.activeTab === "create" ? (
          <div hidden={!app.providerSynced}>
            <CreateDealFlow
              onConnect={openWallet}
              kycAvailable={app.protocolConfig.midnightGate.kind === "script" && app.protocolConfig.midnightGate.hash === attestorGate}
              activeAddress={app.activeAddress}
              deals={app.deals}
              protocolConfig={app.protocolConfig}
              busyAction={app.busyAction}
              onSubmitDeal={app.createDeal}
              onImportCheckout={app.importKycCheckout}
              onCreateCheckout={app.createKycDeal}
              onOpenDeals={() => app.setActiveTab("dashboard")}
            />
          </div>
        ) : !app.providerSynced ? null : app.activeTab === "dashboard" || publicView ? (
          <>
            <DealDashboard
              key={publicView ? "vault" : app.activeAddress}
              publicView={publicView}
              attestorGate={attestorGate}
              initialDealId={publicView ? null : returnDealId}
              walletState={app.walletState}
              deploymentState={app.deploymentState}
              protocolConfig={app.protocolConfig}
              deals={publicView ? publicDeals : myDeals}
              holdbacks={holdbacks}
              busyAction={app.busyAction}
              onOpenCreate={() => app.setActiveTab("create")}
              onInspectPrivacy={(dealId) => {
                app.setSelectedDealId(dealId);
                app.setActiveTab("privacy");
              }}
              onOpenDisputeRoom={(dealId) => {
                app.setSelectedDealId(dealId);
                app.setActiveTab("dispute");
                window.scrollTo(0, 0);
              }}
              onFundDeal={app.fundDeal}
              onCancelUnfunded={app.cancelUnfundedDeal}
              onMarkDelivered={app.markDelivered}
              onApproveMilestone={app.approveMilestone}
              onApproveFinal={app.approveFinal}
              onAutoRelease={app.autoRelease}
              onMutualOverride={app.mutualOverride}
              pendingPartialTx={app.pendingPartialTx}
              onCosignPartialTx={app.cosignAndSubmitPartialTx}
              onClearPendingPartialTx={app.clearPendingPartialTx}
              onTimeoutRefund={app.timeoutRefund}
              onArbiterTimeoutFallback={app.arbiterTimeoutFallback}
              onClaimHoldback={app.claimHoldback}
              onCancelHoldback={app.cancelHoldback}
            />
            <Settlements key={publicView ? "vault" : app.activeAddress}
              wallet={publicView ? null : wallet} deployment={app.deploymentState}
              config={app.runtimeSettings.cardano} defaults={app.deploymentState.defaults}
              vault={app.deploymentState.deployment.escrowVault} refreshKey={app.syncVersion} />
          </>
        ) : !myDeals.length ? (
          <section className="space-y-4">
            <h1 className="text-3xl font-medium tracking-tight">{app.activeTab === "dispute" ? "Disputes" : "Privacy"}</h1>
            <p className="max-w-xl text-sm leading-6 text-zinc-600">
              {app.activeTab === "dispute"
                ? "Buyers and sellers can open a dispute on a funded deal. The designated arbiter can review a case and sign a ruling."
                : "Cardano records payment amounts and a fingerprint of your terms. Private terms and viewing keys stay in the browser that created the deal."}
            </p>
            {wallet.status === "connected" ? <p className="text-sm">This wallet has no open deals.</p> :
              <button type="button" onClick={openWallet} className="text-sm text-blue-700 hover:underline">Connect your wallet</button>}
            <button type="button" onClick={() => app.setActiveTab("vault")} className="block text-sm text-blue-700 hover:underline">Browse public vault</button>
          </section>
        ) : app.activeTab === "dispute" ? (
          <DisputeRoom
            attestorGate={attestorGate}
            key={[app.selectedDealId, app.activeAddress, app.walletState.status].join("/")}
            walletState={app.walletState}
            deals={myDeals}
            selectedDealId={app.selectedDealId}
            onSelectDeal={app.setSelectedDealId}
            onOpenDeals={(dealId) => {
              setReturnDealId(dealId);
              app.setActiveTab("dashboard");
              requestAnimationFrame(() => document.getElementById("deal-" + dealId)?.focus());
            }}
            onExportArbitration={app.exportArbitration}
            deploymentState={app.deploymentState}
            busyAction={app.busyAction}
            onRaiseDispute={app.raiseDispute}
            onSubmitEvidence={app.submitEvidence}
            onResolveDispute={app.resolveDispute}
          />
        ) : (
          <ObserverCompare
            key={app.activeAddress + app.selectedDealId}
            walletState={wallet}
            deals={myDeals}
            selectedDealId={app.selectedDealId}
            onSelectDeal={app.setSelectedDealId}
            onViewSettlements={() => {
              app.setActiveTab("dashboard");
              requestAnimationFrame(() => document.getElementById("settlements")?.focus());
            }}
            deploymentState={app.deploymentState}
          />
        )}
      </main>

      {app.activityLog.length > 0 && (
        <aside
          aria-label="Notifications" aria-live="polite"
          className="fixed bottom-4 right-4 z-40 flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2"
        >
          {app.activityLog.slice(0, 1).map((entry) => (
            <div
              key={entry.id}
              className="flex items-start justify-between gap-3 border border-zinc-200 bg-white px-4 py-3 text-xs shadow-sm"
            >
              <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
                <div className="flex items-center gap-2 font-medium text-zinc-950">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      entry.kind === "error"
                        ? "bg-red-600"
                        : entry.kind === "success"
                          ? "bg-emerald-600"
                          : "bg-zinc-400"
                    }`}
                  />
                  <span className="truncate">{entry.title}</span>
                </div>
                <p className="text-zinc-500">{entry.detail}</p>
                {entry.txHash && entry.isLiveTx && (
                  <a
                    href={cardanoscanTxUrl(entry.txHash)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-700 underline underline-offset-2 hover:text-zinc-950"
                  >
                    {shortenHex(entry.txHash, 10, 6)}
                    <ExternalLink className="h-2.5 w-2.5" />
                  </a>
                )}
              </div>
              <button
                type="button"
                onClick={() => app.dismissActivity(entry.id)}
                className="p-0.5 text-zinc-400 hover:text-zinc-900"
                aria-label="Dismiss"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </aside>
      )}

      <footer className="border-t border-zinc-200 py-4">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 text-xs text-zinc-400 sm:px-8">
          <span>3scrow</span>
          <span className="font-mono">Cardano Preprod · No cash value</span>
        </div>
      </footer>

      {providerModalOpen && <ProviderModal
        open={providerModalOpen}
        onClose={() => setProviderModalOpen(false)}
        settings={app.runtimeSettings}
        hasCustomOverride={app.hasCustomProviderOverride}
        onSave={app.updateRuntimeSettings}
        onReset={app.resetRuntimeSettings}
        midnightDiagnostics={app.midnightDiagnostics}
        onProbeMidnight={app.refreshMidnightDiagnostics}
        attestorsReady={attestorGate !== null}
      />}
    </div>
  );
}

export default App;
