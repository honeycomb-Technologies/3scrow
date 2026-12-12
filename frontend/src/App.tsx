import { Settlements } from "./components/Settlements.js";
import { useEffect, useMemo, useState } from "react";
import { ExternalLink, X } from "lucide-react";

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

  const disputedDealCount = app.deals.filter(
    (d) => !d.settledOutcome && d.datum.status.kind === "Disputed",
  ).length;

  return (
    <div className="flex min-h-screen flex-col bg-white text-zinc-950">
      <Header
        activeTab={app.activeTab}
        onChangeTab={(tab) => {
          setReturnDealId(null);
          if (tab === "dispute") {
            const current = app.deals.find((d) => d.dealId === app.selectedDealId);
            if (!current || current.datum.status.kind !== "Disputed" || current.settledOutcome) {
              const firstDisputed = app.deals.find(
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
        {!app.providerSynced && (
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
        {app.deploymentState.status !== "loaded" || !app.protocolConfig ? null : app.activeTab === "create" ? (
          <div hidden={!app.providerSynced}>
            <CreateDealFlow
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
        ) : !app.providerSynced ? null : app.activeTab === "dashboard" ? (
          <>
            <DealDashboard
              attestorGate={attestorGate}
              initialDealId={returnDealId}
              walletState={app.walletState}
              deploymentState={app.deploymentState}
              protocolConfig={app.protocolConfig}
              deals={app.deals}
              holdbacks={app.holdbacks}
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
            <Settlements config={app.runtimeSettings.cardano} defaults={app.deploymentState.defaults}
              vault={app.deploymentState.deployment.escrowVault} refreshKey={app.syncVersion} />
          </>
        ) : app.activeTab === "dispute" ? (
          <DisputeRoom
            attestorGate={attestorGate}
            key={[app.selectedDealId, app.activeAddress, app.walletState.status].join("/")}
            walletState={app.walletState}
            deals={app.deals}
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
            deals={app.deals}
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
          <span>3scrow v0.2.0</span>
          <span className="font-mono">Cardano Preprod · Test funds</span>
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
