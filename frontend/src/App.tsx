import { useState } from "react";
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

export function App() {
  const app = useEscrowApp();
  const [providerModalOpen, setProviderModalOpen] = useState(false);

  const activeDealCount = app.deals.filter((d) => !d.settledOutcome).length;
  const disputedDealCount = app.deals.filter(
    (d) => !d.settledOutcome && d.datum.status.kind === "Disputed",
  ).length;

  return (
    <div className="flex min-h-screen flex-col bg-white text-zinc-950">
      <Header
        appMode={app.appMode}
        onChangeMode={app.setAppMode}
        activeTab={app.activeTab}
        onChangeTab={(tab) => {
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
        runtimeSettings={app.runtimeSettings}
        hasCustomProviderOverride={app.hasCustomProviderOverride}
        onOpenProviderModal={() => setProviderModalOpen(true)}
        detectedWallets={app.detectedWallets}
        walletState={app.walletState}
        activeBalances={app.activeBalances}
        onConnectWallet={app.connectWallet}
        onDisconnectWallet={app.disconnectWallet}
        activeDealCount={activeDealCount}
        disputedDealCount={disputedDealCount}
      />

      <FaucetBar
        appMode={app.appMode}
        demoRole={app.demoRole}
        onChangeDemoRole={app.setDemoRole}
        onResetDemoSandbox={app.resetDemoSandbox}
        walletState={app.walletState}
        activeBalances={app.activeBalances}
        deploymentState={app.deploymentState}
        protocolConfig={app.protocolConfig}
        busyAction={app.busyAction}
        isLoadingChain={app.isLoadingChain}
        onMintFaucet={app.mintFaucet}
        onRefresh={app.refreshLiveState}
      />

      <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-8 sm:px-8">
        {app.activeTab === "dashboard" && (
          <DealDashboard
            appMode={app.appMode}
            demoRole={app.demoRole}
            onChangeDemoRole={app.setDemoRole}
            onResetDemoSandbox={app.resetDemoSandbox}
            walletState={app.walletState}
            deploymentState={app.deploymentState}
            protocolConfig={app.protocolConfig}
            deals={app.deals}
            holdbacks={app.holdbacks}
            busyAction={app.busyAction}
            chainError={app.chainError}
            onOpenCreate={() => app.setActiveTab("create")}
            onInspectPrivacy={(dealId) => {
              app.setSelectedDealId(dealId);
              app.setActiveTab("privacy");
            }}
            onOpenDisputeRoom={(dealId) => {
              app.setSelectedDealId(dealId);
              app.setActiveTab("dispute");
            }}
            onFundDeal={app.fundDeal}
            onCancelUnfunded={app.cancelUnfundedDeal}
            onMarkDelivered={app.markDelivered}
            onApproveMilestone={app.approveMilestone}
            onApproveFinal={app.approveFinal}
            onAutoRelease={app.autoRelease}
            onRaiseDispute={app.raiseDispute}
            onMutualOverride={app.mutualOverride}
            pendingPartialTx={app.pendingPartialTx}
            onCosignPartialTx={app.cosignAndSubmitPartialTx}
            onClearPendingPartialTx={app.clearPendingPartialTx}
            onTimeoutRefund={app.timeoutRefund}
            onArbiterTimeoutFallback={app.arbiterTimeoutFallback}
            onClaimHoldback={app.claimHoldback}
            onCancelHoldback={app.cancelHoldback}
          />
        )}

        {app.activeTab === "create" && (
          <CreateDealFlow
            appMode={app.appMode}
            protocolConfig={app.protocolConfig}
            busyAction={app.busyAction}
            onSubmitDeal={app.createDeal}
          />
        )}

        {app.activeTab === "dispute" && (
          <DisputeRoom
            deals={app.deals}
            selectedDealId={app.selectedDealId}
            onSelectDeal={app.setSelectedDealId}
            deploymentState={app.deploymentState}
            protocolConfig={app.protocolConfig}
            busyAction={app.busyAction}
            onRaiseDispute={app.raiseDispute}
            onSubmitEvidence={app.submitEvidence}
            onResolveDispute={app.resolveDispute}
          />
        )}

        {app.activeTab === "privacy" && (
          <ObserverCompare
            deals={app.deals}
            selectedDealId={app.selectedDealId}
            onSelectDeal={app.setSelectedDealId}
            deploymentState={app.deploymentState}
          />
        )}
      </main>

      {app.activityLog.length > 0 && (
        <aside
          aria-label="Notifications"
          className="fixed bottom-5 right-5 z-40 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0"
        >
          {app.activityLog.slice(0, 2).map((entry) => (
            <div
              key={entry.id}
              className="flex items-start justify-between gap-3 border border-zinc-200 bg-white px-4 py-3 text-xs shadow-sm"
            >
              <div className="min-w-0 space-y-0.5">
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
                {entry.txHash &&
                  (entry.isLiveTx ? (
                    <a
                      href={cardanoscanTxUrl(entry.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-700 underline underline-offset-2 hover:text-zinc-950"
                    >
                      {shortenHex(entry.txHash, 10, 6)}
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  ) : (
                    <span className="block font-mono text-[11px] text-zinc-400">
                      sim {shortenHex(entry.txHash, 10, 6)}
                    </span>
                  ))}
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
          <span className="font-mono">Cardano Preprod · Midnight</span>
        </div>
      </footer>

      <ProviderModal
        open={providerModalOpen}
        onClose={() => setProviderModalOpen(false)}
        settings={app.runtimeSettings}
        hasCustomOverride={app.hasCustomProviderOverride}
        onSave={app.updateRuntimeSettings}
        onReset={app.resetRuntimeSettings}
        midnightDiagnostics={app.midnightDiagnostics}
        onProbeMidnight={app.refreshMidnightDiagnostics}
        expectedAttestorPks={
          app.deploymentState.status === "loaded"
            ? app.deploymentState.deployment.midnightGate.attestorPks
            : undefined
        }
      />
    </div>
  );
}

export default App;
