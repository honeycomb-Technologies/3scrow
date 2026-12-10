import { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Info,
  X,
  XCircle,
} from "lucide-react";

import { CreateDealFlow } from "./components/CreateDealFlow.js";
import { DealDashboard } from "./components/DealDashboard.js";
import { DisputeRoom } from "./components/DisputeRoom.js";
import { FaucetBar } from "./components/FaucetBar.js";
import { Header } from "./components/Header.js";
import { ObserverCompare } from "./components/ObserverCompare.js";
import { ProviderModal } from "./components/ProviderModal.js";
import { cardanoscanTxUrl, shortenHex } from "./lib/fees.js";
import { PROOF_STATUS_METADATA } from "./lib/midnight-store.js";
import { useEscrowApp } from "./lib/useEscrowApp.js";

export function App() {
  const app = useEscrowApp();
  const [providerModalOpen, setProviderModalOpen] = useState(false);

  const activeDealCount = app.deals.filter((d) => !d.settledOutcome).length;
  const disputedDealCount = app.deals.filter(
    (d) => !d.settledOutcome && d.datum.status.kind === "Disputed",
  ).length;

  return (
    <div className="flex min-h-screen flex-col bg-[#090d12] text-slate-100">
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
        deploymentState={app.deploymentState}
        protocolConfig={app.protocolConfig}
        busyAction={app.busyAction}
        isLoadingChain={app.isLoadingChain}
        onMintFaucet={app.mintFaucet}
        onRefresh={app.refreshLiveState}
      />

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6">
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

      {/* Activity Feed Toasts */}
      {app.activityLog.length > 0 && (
        <aside
          aria-label="Recent protocol activity"
          className="fixed bottom-4 right-4 z-40 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0"
        >
          {app.activityLog.slice(0, 3).map((entry) => (
            <div
              key={entry.id}
              className={`rounded-xl border p-3.5 shadow-2xl backdrop-blur-md ${
                entry.kind === "error"
                  ? "border-red-500/40 bg-[#1a0f14]/95 text-red-100"
                  : entry.kind === "success"
                    ? "border-emerald-500/40 bg-[#0d1917]/95 text-emerald-50"
                    : "border-slate-700 bg-[#0f151e]/95 text-slate-100"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  {entry.kind === "error" ? (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                  ) : entry.kind === "success" ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                  ) : (
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-indigo-400" />
                  )}
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-semibold">{entry.title}</div>
                    <p className="text-[11px] leading-relaxed opacity-85">
                      {entry.detail}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                      {entry.txHash &&
                        (entry.isLiveTx ? (
                          <a
                            href={cardanoscanTxUrl(entry.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-300 underline"
                          >
                            {shortenHex(entry.txHash, 10, 6)}
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        ) : (
                          <span className="text-slate-400">
                            sim_tx: {shortenHex(entry.txHash, 10, 6)}
                          </span>
                        ))}
                      {entry.midnightProofStatus && (
                        <span
                          title={PROOF_STATUS_METADATA[entry.midnightProofStatus].description}
                          className={`rounded border px-1.5 py-0.5 ${PROOF_STATUS_METADATA[entry.midnightProofStatus].badgeClasses}`}
                        >
                          {PROOF_STATUS_METADATA[entry.midnightProofStatus].label}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => app.dismissActivity(entry.id)}
                  className="rounded p-1 opacity-60 transition hover:opacity-100"
                  aria-label="Dismiss notification"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </aside>
      )}

      <footer className="border-t border-slate-800/70 bg-[#0b1017] py-4">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 text-[11px] text-slate-500 sm:px-6">
          <div>
            3scrow Protocol v0.2.0 · Plutus V3 + ContractsLibrary v0.2.0 + Midnight Depth-4 Merkle Selective Disclosure
          </div>
          <div className="font-mono">
            0.40% On-Chain Fee · CIP-33 Reference Scripts · Zero-PII ZK-KYC
          </div>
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
      />
    </div>
  );
}
export default App;
