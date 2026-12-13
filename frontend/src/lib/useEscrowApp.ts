import {
  checkWallet,
  createActionGate,
  initialActionState,
  observeTransaction,
  slowAfterMs,
  stillUnspent,
  WalletChangedError,
  walletError,
  type PendingTx,
} from "./wallet-actions.js";
import { reviewMutualSplit, type CosignSplit, type PendingPartial } from "./cosign.js";
import { currentDisputeInput, reviewOpening, type ArbitrationBackup, type RulingInput } from "./dispute.js";
import { createCheckoutStore } from "./checkout-store.js";
import { originatedInVault } from "./vesting-origin.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserWallet, TxBuilder, type UTxO } from "@meshsdk/core";
import {
  arbitrationRecordMessage,
  assertCheckoutDatum,
  assetClassUnit,
  buildMultisigArbiterAuthorizer,
  cancelVestingHoldback,
  chainTime,
  checkoutCreateParams,
  claimVestingHoldback,
  computeDealId,
  credentialFromAddress,
  credentialsEqual,
  decodeProtocolSettingsUtxo,
  deriveMidnightGate,
  deriveMultisigArbiter,
  type Credential,
  type EscrowConfig,
  EscrowContract,
  findSettingsUtxo,
  type KycCheckout,
  listVestingHoldbacks,
  mintTestStablecoin,
  parseKycCheckout,
  parseStablecoinUnits,
  type ParsedEscrowUtxo,
  type SealedDisputeEvidence,
  verifyArbitrationSignature,
  verifyDisputeRuling,
} from "3scrow-off-chain";
import {
  blake2b256Hex,
  createDisputeEvidenceEnvelope,
  type DisputeEvidencePayload,
  type MidnightGateRedeemerData,
  type MidnightLiveDiagnostics,
  type MidnightPrivacyEngine,
  type MidnightProofStatus,
  type PrivateDealTerms,
  utf8ToBytes,
  type VerdictRuling,
} from "3scrow-midnight";

import {
  DEFAULT_DEPLOYMENT_MANIFEST_URL,
  type DeploymentLoadState,
  getPreDeployDefaults,
  loadDeploymentManifest,
} from "./deployment.js";
import type {
  ActivityEntry,
  AppTab,
  CreateDealFormInput,
  DealPrivateVault,
  DetectedWallet,
  UnifiedDeal,
  UnifiedVestingHoldback,
  WalletBalances,
  WalletConnectionState,
} from "./domain.js";
import { canActAs } from "./deal-actions.js";
import { formatTokenAmount } from "./fees.js";
import {
  canAttest,
  createPrivacyEngine,
  digestAttachment,
  getKycAttestation,
  hashMilestoneSpec,
  loadStoredPrivateVaults,
  openDealVault,
  prepareArbitrationRecord,
  prepareLiveDeal,
  saveStoredPrivateVaults,
} from "./midnight-store.js";
import {
  clearRuntimeSettings,
  createCardanoProvider,
  loadRuntimeSettings,
  loadRuntimeSettingsFromEnv,
  resolveCardanoEndpoint,
  type RuntimeSettings,
  saveRuntimeSettings,
} from "./provider.js";
function makeActivityId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function parseWalletBalances(
  assets: Array<{ unit: string; quantity: string }>,
  tUsdcxUnit: string,
  usdcxUnit: string,
): WalletBalances {
  let lovelace = 0n;
  let tUsdcx = 0n;
  let usdcx = 0n;
  for (const item of assets) {
    const qty = BigInt(item.quantity);
    if (item.unit === "lovelace") lovelace += qty;
    else if (item.unit === tUsdcxUnit) tUsdcx += qty;
    else if (item.unit === usdcxUnit) usdcx += qty;
  }
  return { lovelace, tUsdcx, usdcx };
}

function pickSeedUtxo(utxos: readonly UTxO[]): UTxO {
  const pureAda = utxos.find((u) =>
    u.output.amount.every((asset) => asset.unit === "lovelace"),
  );
  const selected = pureAda ?? utxos[0];
  if (!selected) {
    throw new Error(
      "Wallet has no available UTxOs on Cardano Preprod. Fund wallet with tADA first.",
    );
  }
  return selected;
}

interface EvidenceInput {
  readonly summary: string;
  readonly narrative: string;
  readonly attachment?: File;
}

export interface UseEscrowAppReturn {
  readonly activeTab: AppTab;
  readonly setActiveTab: (tab: AppTab) => void;
  readonly runtimeSettings: RuntimeSettings;
  readonly hasCustomProviderOverride: boolean;
  readonly updateRuntimeSettings: (next: RuntimeSettings) => void;
  readonly resetRuntimeSettings: () => void;
  readonly deploymentState: DeploymentLoadState;
  readonly protocolConfig: EscrowConfig | null;
  readonly providerSynced: boolean;
  readonly midnightDiagnostics: MidnightLiveDiagnostics | null;
  readonly refreshMidnightDiagnostics: () => Promise<void>;
  readonly detectedWallets: readonly DetectedWallet[];
  readonly walletState: WalletConnectionState;
  readonly activeBalances: WalletBalances;
  readonly activeAddress: string;
  readonly connectWallet: (walletId: string) => Promise<void>;
  readonly disconnectWallet: () => void;
  readonly deals: readonly UnifiedDeal[];
  readonly holdbacks: readonly UnifiedVestingHoldback[];
  readonly selectedDealId: string | null;
  readonly setSelectedDealId: (dealId: string | null) => void;
  readonly isLoadingChain: boolean;
  readonly busyAction: string | null;
  readonly pendingTx: PendingTx | null;
  readonly confirmationSlow: boolean;
  readonly clearPendingTx: () => void;
  readonly syncVersion: number;
  readonly chainError: string | null;
  readonly activityLog: readonly ActivityEntry[];
  readonly dismissActivity: (id: string) => void;
  readonly refreshLiveState: () => Promise<void>;
  readonly mintFaucet: (amountUsd: number) => Promise<void>;
  readonly createDeal: (form: CreateDealFormInput) => Promise<string>;
  readonly importKycCheckout: (text: string) => KycCheckout;
  readonly createKycDeal: (checkout: KycCheckout) => Promise<string>;
  readonly fundDeal: (dealId: string) => Promise<void>;
  readonly cancelUnfundedDeal: (dealId: string) => Promise<void>;
  readonly markDelivered: (dealId: string, artifactNote: string) => Promise<void>;
  readonly approveMilestone: (dealId: string) => Promise<void>;
  readonly approveFinal: (dealId: string) => Promise<void>;
  readonly autoRelease: (dealId: string) => Promise<void>;
  readonly exportArbitration: (dealId: string) => Promise<ArbitrationBackup | undefined>;
  readonly raiseDispute: (
    dealId: string,
    payload: SealedDisputeEvidence,
  ) => Promise<void>;
  readonly submitEvidence: (
    dealId: string,
    payload: EvidenceInput,
  ) => Promise<void>;
  readonly resolveDispute: (
    dealId: string,
    params: RulingInput,
  ) => Promise<void>;
  readonly mutualOverride: (
    dealId: string,
    params: { readonly buyerBps: number; readonly sellerBps: number },
  ) => Promise<void>;
  readonly pendingPartialTx: PendingPartial | null;
  readonly clearPendingPartialTx: () => void;
  readonly cosignAndSubmitPartialTx: CosignSplit;
  readonly timeoutRefund: (dealId: string) => Promise<void>;
  readonly arbiterTimeoutFallback: (dealId: string) => Promise<void>;
  readonly claimHoldback: (holdbackId: string) => Promise<void>;
  readonly cancelHoldback: (holdbackId: string) => Promise<void>;
}

export function useEscrowApp(): UseEscrowAppReturn {
  const initialDefaults = useMemo(() => getPreDeployDefaults(), []);

  const initialSettingsBundle = useMemo(
    () => loadRuntimeSettings(import.meta.env),
    [],
  );

  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeSettings>(
    initialSettingsBundle.settings,
  );
  const [hasCustomProviderOverride, setHasCustomProviderOverride] = useState<boolean>(
    initialSettingsBundle.hasCustomOverride,
  );

  const [deploymentState, setDeploymentState] = useState<DeploymentLoadState>(() => ({
    status: "pre-deploy",
    reason: "Loading Preprod deployment manifest…",
    sourceUrl:
      import.meta.env.VITE_DEPLOYMENT_JSON_URL?.trim() || DEFAULT_DEPLOYMENT_MANIFEST_URL,
    defaults: initialDefaults,
  }));

  const [activeTab, setActiveTab] = useState<AppTab>("dashboard");
  const [detectedWallets, setDetectedWallets] = useState<DetectedWallet[]>([]);
  const [walletState, setWalletState] = useState<WalletConnectionState>({
    status: "disconnected",
  });

  const [liveConfig, setLiveConfig] = useState<{
    provider: RuntimeSettings["cardano"];
    config: EscrowConfig;
  } | null>(null);
  const [liveDeals, setLiveDeals] = useState<UnifiedDeal[]>([]);
  const [checkouts] = useState(createCheckoutStore);
  const [liveHoldbacks, setLiveHoldbacks] = useState<UnifiedVestingHoldback[]>([]);
  const privateVaultsRef = useRef<Record<string, DealPrivateVault> | null>(null);
  if (!privateVaultsRef.current) privateVaultsRef.current = loadStoredPrivateVaults();

  const [selectedDealId, setSelectedDealId] = useState<string | null>(null);
  const [isLoadingChain, setIsLoadingChain] = useState<boolean>(false);
  const [action, setAction] = useState(initialActionState);
  const [gate] = useState(() => createActionGate(action, setAction));
  const pendingTx = action.kind === "confirming" ? action.tx : null;
  const [slowHash, setSlowHash] = useState<string | null>(null);
  const confirmationSlow = !!pendingTx && slowHash === pendingTx.hash;
  const [syncVersion, setSyncVersion] = useState(0);
  const walletRef = useRef<BrowserWallet | null>(null);
  const [chainError, setChainError] = useState<string | null>(null);
  const [activityLog, setActivityLog] = useState<ActivityEntry[]>([]);
  const [pendingPartialTx, setPendingPartialTx] = useState<PendingPartial | null>(null);
  const [midnightDiagnostics, setMidnightDiagnostics] =
    useState<MidnightLiveDiagnostics | null>(null);

  const getActiveEngine = useCallback(() => createPrivacyEngine(runtimeSettings.midnight, "live"), [runtimeSettings.midnight]);

  const pushActivity = useCallback(
    (entry: Omit<ActivityEntry, "id" | "timestampMs">) => {
      setActivityLog((prev) => [
        { ...entry, id: makeActivityId(), timestampMs: Date.now() },
        ...prev.slice(0, 14),
      ]);
    },
    [],
  );

  const dismissActivity = useCallback((id: string) => {
    setActivityLog((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const persistVault = useCallback((dealId: string, vault: DealPrivateVault) => {
    const next = { ...privateVaultsRef.current, [dealId]: vault };
    privateVaultsRef.current = next;
    setLiveDeals((prev) => prev.map((deal) =>
      deal.dealId === dealId ? { ...deal, privateVault: vault } : deal,
    ));
    if (!saveStoredPrivateVaults(next)) {
      pushActivity({
        kind: "error",
        title: "Private data is only in memory",
        detail: "Browser storage failed. Reloading this page will lose these local changes.",
        isLiveTx: false,
      });
    }
  }, [pushActivity]);

  useEffect(() => {
    let cancelled = false;
    const manifestUrl =
      import.meta.env.VITE_DEPLOYMENT_JSON_URL?.trim() || DEFAULT_DEPLOYMENT_MANIFEST_URL;
    loadDeploymentManifest(manifestUrl).then((result) => {
      if (!cancelled) setDeploymentState(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    try {
      const wallets = BrowserWallet.getInstalledWallets();
      setDetectedWallets(
        wallets.map((w) => ({
          id: w.id,
          name: w.name,
          icon: w.icon,
          version: w.version,
        })),
      );
    } catch {
      setDetectedWallets([]);
    }
  }, []);

  const refreshMidnightDiagnostics = useCallback(async () => {
    const diag = await createPrivacyEngine(runtimeSettings.midnight, "live").checkLiveConnectivity();
    setMidnightDiagnostics(diag);
  }, [runtimeSettings.midnight]);

  useEffect(() => {
    if (runtimeSettings.midnight.mode === "live") {
      void refreshMidnightDiagnostics();
    } else {
      setMidnightDiagnostics(null);
    }
  }, [refreshMidnightDiagnostics, runtimeSettings.midnight.mode]);

  const updateRuntimeSettings = useCallback(
    (next: RuntimeSettings) => {
      saveRuntimeSettings(next);
      setChainError(null);
      setRuntimeSettings(next);
      setHasCustomProviderOverride(true);
      pushActivity({
        kind: "info",
        title: "Provider settings updated",
        detail: `${resolveCardanoEndpoint(next.cardano).label} · Midnight ${next.midnight.mode}`,
        isLiveTx: false,
      });
    },
    [pushActivity],
  );

  const resetRuntimeSettings = useCallback(() => {
    clearRuntimeSettings();
    const envSettings = loadRuntimeSettingsFromEnv(import.meta.env);
    setChainError(null);
    setRuntimeSettings(envSettings);
    setHasCustomProviderOverride(false);
    pushActivity({
      kind: "info",
      title: "Provider settings restored",
      detail: "The default network connection is active.",
      isLiveTx: false,
    });
  }, [pushActivity]);

  const refreshWalletBalances = useCallback(
    async (wallet: BrowserWallet): Promise<WalletBalances> => {
      const assets = await wallet.getBalance();
      return parseWalletBalances(
        assets,
        deploymentState.defaults.testUsdcx.unit,
        deploymentState.defaults.officialUsdcx.unit,
      );
    },
    [deploymentState.defaults],
  );

  const connectWallet = useCallback(
    async (walletId: string) => {
      const meta = detectedWallets.find((w) => w.id === walletId);
      setWalletState({ status: "connecting", walletName: meta?.name ?? walletId });
      try {
        const wallet = await BrowserWallet.enable(walletId);
        const networkId = await wallet.getNetworkId();
        if (networkId !== 0) {
          throw new Error("Switch your wallet to Cardano Preprod before connecting.");
        }
        const [address, balances] = await Promise.all([
          wallet.getChangeAddress(),
          refreshWalletBalances(wallet),
        ]);
        const [first] = await wallet.getUtxos();
        if (!first) throw new Error("Fund this wallet on Cardano Preprod before connecting.");
        const provider = createCardanoProvider(runtimeSettings.cardano);
        const outputs = await provider.fetchUTxOs(first.input.txHash, first.input.outputIndex);
        if (!outputs.some(o => o.input.txHash === first.input.txHash &&
          o.input.outputIndex === first.input.outputIndex && o.output.address === first.output.address)) {
          throw new Error("Cannot verify this wallet on Preprod. Check the wallet network.");
        }
        const credential = credentialFromAddress(address);
        walletRef.current = wallet;
        setActiveTab(tab => tab === "vault" ? "dashboard" : tab);
        setWalletState({
          status: "connected",
          walletId,
          walletName: meta?.name ?? walletId,
          walletIcon: meta?.icon,
          address,
          networkId,
          credential,
          balances,
          wallet,
        });
        pushActivity({
          kind: "success",
          title: `Connected ${meta?.name ?? walletId}`,
          detail: `Preprod wallet connected (${formatTokenAmount(balances.tUsdcx, "tUSDCx")}). Confirm Preprod in your wallet.`,
          isLiveTx: false,
        });
      } catch (error) {
        walletRef.current = null;
        setWalletState({ status: "disconnected" });
        const { message } = walletError(error);
        pushActivity({
          kind: "error",
          title: "Wallet connection failed",
          detail: message,
          isLiveTx: false,
        });
      }
    },
    [detectedWallets, pushActivity, refreshWalletBalances, runtimeSettings.cardano],
  );

  const clearWallet = useCallback(() => {
    walletRef.current = null;
    setWalletState({ status: "disconnected" });
    setActiveTab("dashboard");
    setSelectedDealId(null);
    setPendingPartialTx(null);
    setActivityLog([]);
  }, []);

  const disconnectWallet = useCallback(() => {
    clearWallet();
    pushActivity({
      kind: "info",
      title: "Wallet disconnected",
      detail: "You can still browse the public vault.",
      isLiveTx: false,
    });
  }, [clearWallet, pushActivity]);

  const createLiveEscrowClient = useCallback(
    (
      wallet: BrowserWallet,
    ): { escrow: EscrowContract; provider: ReturnType<typeof createCardanoProvider> } => {
      if (deploymentState.status !== "loaded") {
        throw new Error(
          "Live Preprod deployment manifest is not synced yet.",
        );
      }
      const endpoint = resolveCardanoEndpoint(runtimeSettings.cardano);
      if (!endpoint.configured) {
        throw new Error(
          `${endpoint.label} requires an API key. Open Provider Settings in the top bar or switch to Koios Preprod.`,
        );
      }
      const provider = createCardanoProvider(runtimeSettings.cardano);
      const { deployment } = deploymentState;
      const gateInfo = deriveMidnightGate({
        attestorPks: deployment.midnightGate.attestorPks,
        threshold: deployment.midnightGate.threshold,
        networkId: deployment.midnightGate.networkId,
        escrowScriptHash: deployment.midnightGate.escrowScriptHash,
      });

      const escrow = new EscrowContract({
        provider,
        network: "preprod",
        wallet,
        settings: {
          policyId: deployment.settings.policyId,
          tokenName: deployment.settings.tokenName,
          address: deployment.settings.address,
        },
        midnightGateScript: gateInfo.script,
        escrowReferenceScript: deployment.escrowVault.referenceScriptUtxo,
        midnightGateReferenceScript: deployment.midnightGate.referenceScriptUtxo,
      });
      return { escrow, provider };
    },
    [deploymentState, runtimeSettings.cardano],
  );

  const connectedWallet =
    walletState.status === "connected" ? walletState.wallet : null;

  const activeAddress = walletState.status === "connected" ? walletState.address : "";

  const actionError = useCallback((error: unknown) => {
    const { message, disconnect } = walletError(error);
    if (disconnect && walletRef.current === connectedWallet) {
      clearWallet();
    }
    return message;
  }, [clearWallet, connectedWallet]);

  const verifyWallet = useCallback(async () => {
    if (!connectedWallet || walletRef.current !== connectedWallet) throw new WalletChangedError();
    await checkWallet(connectedWallet, activeAddress);
    if (walletRef.current !== connectedWallet) throw new WalletChangedError();
  }, [connectedWallet, activeAddress]);

  const refreshWallet = useCallback(async () => {
    if (!connectedWallet) return;
    try {
      await verifyWallet();
      const balances = await refreshWalletBalances(connectedWallet);
      setWalletState(prev => prev.status === "connected" && prev.wallet === connectedWallet
        ? { ...prev, balances } : prev);
    } catch (error) {
      if (walletRef.current !== connectedWallet) return;
      pushActivity({
        kind: "error",
        title: "Wallet refresh failed",
        detail: actionError(error),
        isLiveTx: false,
      });
    }
  }, [connectedWallet, verifyWallet, refreshWalletBalances, pushActivity, actionError]);

  useEffect(() => {
    if (!connectedWallet) return;
    const onFocus = () => void refreshWallet();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [connectedWallet, refreshWallet]);

  const refreshGeneration = useRef(0);
  const refreshing = useRef(false);
  const refreshLiveState = useCallback(async (confirmationOnly = false) => {
    if (confirmationOnly && refreshing.current) return;
    const generation = ++refreshGeneration.current;
    refreshing.current = false;
    if (deploymentState.status !== "loaded") {
      setLiveDeals([]);
      setLiveHoldbacks([]);
      setLiveConfig(null);
      return;
    }

    const endpoint = resolveCardanoEndpoint(runtimeSettings.cardano);
    if (!endpoint.configured) {
      setIsLoadingChain(false);
      setChainError(`${endpoint.label} needs an API key to query Cardano Preprod.`);
      return;
    }

    refreshing.current = true;
    setIsLoadingChain(true);
    try {
      const provider = createCardanoProvider(runtimeSettings.cardano);
      const pending = gate.pending;
      const status = pending ? await observeTransaction(provider, pending) : "pending";
      if (generation !== refreshGeneration.current || (confirmationOnly && status === "pending")) return;
      const { deployment } = deploymentState;
      const settingsRef = {
        policyId: deployment.settings.policyId,
        tokenName: deployment.settings.tokenName,
        address: deployment.settings.address,
      };

      const settingsUtxo = await findSettingsUtxo(provider, settingsRef);
      const vestingList = await listVestingHoldbacks(provider, 0);

      if (!settingsUtxo?.output.plutusData) throw new Error("Protocol settings unavailable.");
      const config = decodeProtocolSettingsUtxo(settingsUtxo.output.plutusData, 0).state.current;
      const allowedUnits = new Set(config.allowedStablecoins.map((coin) => assetClassUnit(coin).toLowerCase()));
      const candidates = vestingList.filter((entry) => {
        if (entry.datum.vesting.length !== 1) return false;
        const asset = entry.datum.vesting[0]!;
        const unit = assetClassUnit({
          policyId: asset.policyId,
          assetName: asset.assetName,
        }).toLowerCase();
        return allowedUnits.has(unit);
      });

      const readonlyWallet = connectedWallet ?? {
        getChangeAddress: async () => deployment.feeCollectorAddress,
      };

      const escrow = new EscrowContract({
        provider,
        network: "preprod",
        wallet: readonlyWallet,
        settings: settingsRef,
        escrowReferenceScript: deployment.escrowVault.referenceScriptUtxo,
        midnightGateReferenceScript: deployment.midnightGate.referenceScriptUtxo,
      });

      const parsedDeals = await escrow.listDeals();
      const protocolHoldbacks = [];
      for (const candidate of candidates) {
        if (await originatedInVault(provider, deployment.escrowVault, candidate)) {
          protocolHoldbacks.push(candidate);
        }
      }
      if (generation !== refreshGeneration.current) return;
      setChainError(null);
      setLiveConfig({ provider: runtimeSettings.cardano, config });
      const currentVaults = privateVaultsRef.current;
      const mappedDeals: UnifiedDeal[] = parsedDeals.map((parsed) => ({
        dealId: parsed.datum.dealId,
        datum: parsed.datum,
        remainingStablecoin: parsed.remainingStablecoin,
        lovelace: parsed.lovelace,
        txHash: parsed.txHash,
        outputIndex: parsed.outputIndex,
        source: "live",
        parsedUtxo: parsed,
        privateVault: currentVaults?.[parsed.datum.dealId] ?? null,
        kycCheckout: checkouts.read(deployment, parsed.datum),
      }));

      setLiveDeals(mappedDeals);
      setLiveHoldbacks(
        protocolHoldbacks.map((entry) => {
          const asset = entry.datum.vesting[0];
          const unit = asset
            ? assetClassUnit({ policyId: asset.policyId, assetName: asset.assetName })
            : "";
          const lockedQty = entry.utxo.output.amount
            .filter((a) => a.unit === unit)
            .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
          return {
            id: `${entry.txHash}#${entry.outputIndex}`,
            txHash: entry.txHash,
            outputIndex: entry.outputIndex,
            datum: entry.datum,
            currentLockedAmount: lockedQty,
            source: "live",
            parsedHoldback: entry,
          };
        }),
      );

      setSyncVersion(value => value + 1);
      if (pending && status !== "pending" &&
        (status === "failed" || !stillUnspent(pending, [...mappedDeals, ...vestingList])) &&
        gate.clear(pending.hash)) {
        pushActivity({
          ...(status === "failed" ? {
            kind: "error",
            title: "Contract execution failed",
            detail: "Check the Preprod transaction and collateral before trying again.",
          } : {
            kind: "success",
            title: "Transaction confirmed on Preprod",
            detail: "The updated vault is now visible.",
            ...pending.success,
          }),
          txHash: pending.hash,
          isLiveTx: true,
        });
      }
      void refreshWallet();
    } catch (error) {
      if (generation === refreshGeneration.current) setChainError(walletError(error).message);
    } finally {
      if (generation === refreshGeneration.current) {
        refreshing.current = false;
        setIsLoadingChain(false);
      }
    }
  }, [
    checkouts,
    connectedWallet,
    deploymentState,
    gate,
    pushActivity,
    refreshWallet,
    runtimeSettings.cardano,
  ]);

  useEffect(() => {
    if (deploymentState.status === "loaded") {
      void refreshLiveState();
      const timer = window.setInterval(() => {
        if (!document.hidden) void refreshLiveState();
      }, 90_000);
      return () => window.clearInterval(timer);
    }
  }, [deploymentState.status, refreshLiveState]);

  useEffect(() => {
    if (!pendingTx) return;
    const delay = Math.max(0, pendingTx.submittedAtMs + slowAfterMs - Date.now());
    const warning = window.setTimeout(() => setSlowHash(pendingTx.hash), delay);
    let stopped = false;
    let timer: number;
    const poll = async () => {
      if (!document.hidden) await refreshLiveState(true);
      const slow = Date.now() - pendingTx.submittedAtMs >= slowAfterMs;
      if (!stopped) timer = window.setTimeout(poll, slow ? 30_000 : 10_000);
    };
    timer = window.setTimeout(poll, 10_000);
    return () => {
      stopped = true;
      window.clearTimeout(warning);
      window.clearTimeout(timer);
    };
  }, [pendingTx, refreshLiveState]);

  const clearPendingTx = useCallback(() => {
    if (pendingTx && confirmationSlow && gate.clear(pendingTx.hash)) {
      void refreshLiveState();
    }
  }, [pendingTx, confirmationSlow, gate, refreshLiveState]);

  const protocolConfig = liveConfig?.config ?? null;
  const deals = liveDeals;
  const holdbacks = liveHoldbacks;

  useEffect(() => {
    if (pendingTx || deals.length === 0) return;
    if (!selectedDealId || !deals.some((d) => d.dealId === selectedDealId)) {
      setSelectedDealId(deals[0]!.dealId);
    }
  }, [deals, selectedDealId, pendingTx]);

  const activeBalances = walletState.status === "connected" ? walletState.balances : { lovelace: 0n, tUsdcx: 0n, usdcx: 0n };
  const assertLiveAttestorSeedMatches = useCallback((credential: Credential) => {
    if (deploymentState.status !== "loaded") throw new Error("Preprod deployment is unavailable.");
    if (!canAttest(runtimeSettings.midnight.attestorSeed, deploymentState.deployment, credential)) {
      throw new Error("This step needs a matching Midnight test attestor. Switching Cardano wallets will not enable it.");
    }
  }, [deploymentState, runtimeSettings.midnight.attestorSeed]);

  const mintFaucet = useCallback(
    async (amountUsd: number) => {
      const units = BigInt(Math.round(amountUsd)) * 1_000_000n;
      if (!gate.begin("faucet")) return;
      try {

        if (walletState.status !== "connected") {
          throw new Error("Connect a Cardano Preprod CIP-30 wallet to mint live tUSDCx.");
        }
        if (walletState.networkId !== 0) {
          throw new Error("Wallet must be on Cardano Preprod (networkId=0) to mint tUSDCx.");
        }
        const endpoint = resolveCardanoEndpoint(runtimeSettings.cardano);
        if (!endpoint.configured) {
          throw new Error(
            `${endpoint.label} requires an API key. Update Provider Settings first.`,
          );
        }

        const provider = createCardanoProvider(runtimeSettings.cardano);
        const { built } = await mintTestStablecoin({
          provider,
          wallet: walletState.wallet,
          network: "preprod",
          amount: units,
        });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: `Minted ${formatTokenAmount(units, "tUSDCx")} on Preprod`,
          detail: "Test tokens are available in the connected wallet.",
        });
      } catch (error) {
        const message = actionError(error);
        pushActivity({
          kind: "error",
          title: "Faucet mint failed",
          detail: message,
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [pushActivity, actionError, gate, verifyWallet, runtimeSettings.cardano, walletState],
  );

  const importKycCheckout = useCallback((text: string) => {
    if (deploymentState.status !== "loaded") throw new Error("Preprod deployment is unavailable.");
    const { deployment } = deploymentState;
    const { checkout, persisted } = checkouts.import(text, deployment, deals);
    setLiveDeals(previous => previous.map(deal => deal.dealId === checkout.plan.dealId
      ? { ...deal, kycCheckout: checkouts.read(deployment, deal.datum) }
      : deal));
    if (!persisted) {
      pushActivity({
        kind: "error",
        title: "KYC checkout is only in memory",
        detail: "Browser storage failed. Keep your checkout file and import it again after reloading.",
        isLiveTx: false,
      });
    }
    return checkout;
  }, [checkouts, deals, deploymentState, pushActivity]);

  const createKycDeal = useCallback(async (checkout: KycCheckout) => {
    if (!gate.begin("create-deal")) throw new Error("Wait for the pending transaction.");
    try {
      if (deploymentState.status !== "loaded" || !protocolConfig) {
        throw new Error("Preprod settings are unavailable.");
      }
      if (!connectedWallet) throw new Error("Connect the buyer wallet for this KYC checkout.");
      const verified = parseKycCheckout(JSON.stringify(checkout), deploymentState.deployment);
      const { plan } = verified;
      if (deals.some(deal => deal.dealId === plan.dealId)) {
        throw new Error("This deal already exists. Open it on the dashboard.");
      }
      const { escrow } = createLiveEscrowClient(connectedWallet);
      if (escrow.getScripts().policyId !== plan.vaultPolicyId) {
        throw new Error("The signed KYC checkout uses a different escrow vault.");
      }
      const params = checkoutCreateParams(
        verified, protocolConfig, activeAddress, await connectedWallet.getUtxos(),
      );
      const created = await escrow.createDeal(params);
      assertCheckoutDatum(verified, created.datum);
      if (!checkouts.read(deploymentState.deployment, created.datum)) {
        throw new Error("The saved KYC checkout changed. Import the original file again.");
      }
      await verifyWallet();
      await created.built.sign();
      await gate.submit(created.built, {
        title: "KYC deal creation confirmed on Preprod",
        detail: `${formatTokenAmount(created.datum.totalAmount, "tUSDCx")} · Sample KYC required.`,
      });
      setSelectedDealId(plan.dealId);
      setActiveTab("dashboard");
      return plan.dealId;
    } catch (error) {
      const message = actionError(error);
      pushActivity({ kind: "error", title: "Create deal failed", detail: message, isLiveTx: true });
      throw new Error(message);
    } finally {
      gate.finish();
    }
  }, [
    actionError, activeAddress, checkouts, connectedWallet, createLiveEscrowClient, deals, deploymentState,
    gate, protocolConfig, pushActivity, verifyWallet,
  ]);

  const createDeal = useCallback(
    async (form: CreateDealFormInput): Promise<string> => {
      if (!gate.begin("create-deal")) throw new Error("Wait for the pending transaction.");
      try {
        const stablecoin =
          form.stablecoinSymbol === "USDCx"
            ? {
                policyId: deploymentState.defaults.officialUsdcx.policyId,
                assetName: deploymentState.defaults.officialUsdcx.assetName,
              }
            : {
                policyId: deploymentState.defaults.testUsdcx.policyId,
                assetName: deploymentState.defaults.testUsdcx.assetName,
              };

        const now = Date.now();
        const dayMs = 86_400_000;
        let prevDeadline = 0;

        const parsedMilestones = form.milestones.map((m, idx) => {
          const amount = parseStablecoinUnits(m.amountUsd, 6);
          if (amount <= 0n) {
            throw new Error(`Milestone ${idx + 1} must be positive`);
          }
          if (!Number.isFinite(m.deadlineDays) || m.deadlineDays < 1) {
            throw new Error(`Milestone ${idx + 1} deadline must be at least 1 day from now`);
          }
          const deadline = now + Math.round(m.deadlineDays) * dayMs;
          if (idx > 0 && deadline < prevDeadline) {
            throw new Error(
              `Milestone ${idx + 1} deadline (+${m.deadlineDays}d) must be >= Milestone ${idx} deadline`,
            );
          }
          prevDeadline = deadline;
          const spec = {
            title: m.title.trim(),
            deliverables: m.deliverables.trim(),
            acceptanceCriteria: m.acceptanceCriteria.trim(),
          };
          return {
            ...spec,
            index: idx,
            amount,
            deadline,
            specHash: hashMilestoneSpec(spec),
          };
        });

        const totalAmount = parsedMilestones.reduce((acc, m) => acc + m.amount, 0n);
        if (!protocolConfig) throw new Error("Preprod settings unavailable.");
        const inspectionPeriodMs = Math.max(
          protocolConfig.minInspectionMs,
          Math.round(form.inspectionPeriodHours * 3_600_000),
        );
        const holdbackBps = form.enableHoldback ? form.holdbackBps : 0;
        const holdbackDurationMs = form.enableHoldback
          ? Math.max(1, form.holdbackDurationDays) * dayMs
          : 0;
        const broker =
          form.enableBroker && form.brokerAddress.trim()
            ? { address: form.brokerAddress.trim(), feeBps: form.brokerFeeBps }
            : null;

        if (walletState.status !== "connected") {
          throw new Error("Connect a Preprod CIP-30 wallet before creating a live deal.");
        }
        if (form.requireMidnightKyc) assertLiveAttestorSeedMatches(protocolConfig.midnightGate);
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const utxos = await walletState.wallet.getUtxos();
        const seedUtxo = pickSeedUtxo(utxos);
        const dealId = computeDealId(seedUtxo.input.txHash, seedUtxo.input.outputIndex);
        const terms: PrivateDealTerms = {
          dealId,
          title: form.title.trim(),
          description: form.description.trim(),
          ndaText: form.ndaText.trim(),
          governingLaw: form.governingLaw.trim(),
          buyerLegalName: form.buyerLegalName.trim() || undefined,
          sellerLegalName: form.sellerLegalName.trim() || undefined,
          milestones: parsedMilestones.map((m) => ({
            index: m.index,
            title: m.title,
            deliverables: m.deliverables,
            acceptanceCriteria: m.acceptanceCriteria,
            amountBaseUnits: m.amount.toString(),
          })),
          createdAtIso: new Date(now).toISOString(),
        };

        const { committed, vault } = await prepareLiveDeal(
          runtimeSettings.midnight,
          terms,
          broker !== null,
        );

        const arbiterCred = credentialFromAddress(form.arbiterAddress.trim());
        const created = await escrow.createDeal({
          buyerAddress: walletState.address,
          sellerAddress: form.sellerAddress.trim(),
          arbiter: arbiterCred,
          broker,
          stablecoin,
          milestones: parsedMilestones.map((m) => ({
            amount: m.amount,
            specHash: m.specHash,
            deadline: m.deadline,
          })),
          inspectionPeriodMs,
          holdbackBps,
          holdbackDurationMs,
          requireMidnightKyc: form.requireMidnightKyc,
          termsHash: committed.termsCommitmentHex,
          seedUtxo,
        });

        await verifyWallet();
        await created.built.sign();
        await gate.submit(created.built, {
          title: "Deal creation confirmed on Preprod",
          detail: `${formatTokenAmount(totalAmount, form.stablecoinSymbol)} · Open My deals to fund it.`,
          midnightProofStatus: committed.proofStatus,
        });

        persistVault(dealId, vault);
        setSelectedDealId(dealId);
        setActiveTab("dashboard");
        return dealId;
      } catch (error) {
        const message = actionError(error);
        pushActivity({
          kind: "error",
          title: "Create deal failed",
          detail: message,
          isLiveTx: true,
        });
        throw new Error(message);
      } finally {
        gate.finish();
      }
    },
    [
      assertLiveAttestorSeedMatches,
      runtimeSettings.midnight,
      createLiveEscrowClient,
      deploymentState.defaults,
      getActiveEngine,
      persistVault,
      protocolConfig,
      pushActivity,
      actionError,
      gate,
      verifyWallet,
      walletState,
    ],
  );

  const findDeal = useCallback(
    (dealId: string): UnifiedDeal => {
      const match = deals.find((d) => d.dealId === dealId);
      if (!match) throw new Error(`Deal ${dealId.slice(0, 12)} not found`);
      return match;
    },
    [deals],
  );

  const prepareKycSpend = useCallback(async (dealId: string, role: "buyer" | "seller"): Promise<{
    deal: UnifiedDeal;
    escrow: EscrowContract;
    input: ParsedEscrowUtxo;
    attestation?: MidnightGateRedeemerData;
    proofStatus?: MidnightProofStatus;
    updatedVault?: DealPrivateVault;
  }> => {
    const deal = findDeal(dealId);
    if (!connectedWallet || !deal.parsedUtxo || !canActAs(deal, role, walletState, deploymentState)) {
      throw new Error(`Connect the ${role} wallet for this Preprod deal.`);
    }
    const { escrow } = createLiveEscrowClient(connectedWallet);
    if (deal.kycCheckout) {
      if (deploymentState.status !== "loaded" ||
        escrow.getScripts().policyId !== deploymentState.deployment.escrowVault.policyId) {
        throw new Error("The Preprod vault does not match the deployment.");
      }
      const current = await escrow.getDeal(dealId);
      const reviewed = checkouts.reviewSpend(deploymentState.deployment, deal, current, role, activeAddress);
      return { deal, escrow, ...reviewed };
    }
    const spend = { deal, escrow, input: deal.parsedUtxo };
    if (!deal.datum.requireMidnightKyc) return spend;
    assertLiveAttestorSeedMatches(deal.datum.midnightGate);
    const result = await getKycAttestation(getActiveEngine(), deal, role);
    return {
      ...spend,
      attestation: result.attestation,
      proofStatus: result.attestation.proofStatus,
      updatedVault: result.newlyProved ? result.vault : undefined,
    };
  }, [
    activeAddress, assertLiveAttestorSeedMatches, checkouts, connectedWallet, createLiveEscrowClient,
    deploymentState, findDeal, getActiveEngine, walletState,
  ]);

  const fundDeal = useCallback(
    async (dealId: string) => {
      if (!gate.begin(`fund:${dealId}`)) return;
      try {
        const { deal, escrow, input, attestation, proofStatus, updatedVault } =
          await prepareKycSpend(dealId, "buyer");
        const { built } = await escrow.fundEscrow(input, {
          midnightAttestation: attestation,
        });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Funding confirmed on Preprod",
          detail: deal.datum.requireMidnightKyc
            ? "Preprod funds locked with a sample KYC attestation."
            : "Funds locked inside Cardano Escrow Vault.",
          midnightProofStatus: proofStatus,
        }, deal);

        if (updatedVault) persistVault(dealId, updatedVault);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Fund escrow failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [actionError, gate, persistVault, prepareKycSpend, pushActivity, verifyWallet],
  );

  const cancelUnfundedDeal = useCallback(
    async (dealId: string) => {
      if (!gate.begin(`cancel:${dealId}`)) return;
      try {
        const deal = findDeal(dealId);

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect a Preprod wallet to cancel this deal.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const built = await escrow.cancelUnfunded(deal.parsedUtxo);
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Unfunded deal cancelled on Preprod",
          detail: "State-Thread NFT burned and min-ADA returned.",
        }, deal);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Cancel deal failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [createLiveEscrowClient, findDeal, pushActivity, actionError, gate, verifyWallet, walletState],
  );

  const markDelivered = useCallback(
    async (dealId: string, artifactNote: string) => {
      if (!gate.begin(`deliver:${dealId}`)) return;
      try {
        const deal = findDeal(dealId);
        if (walletState.status !== "connected" || !deal.parsedUtxo ||
          !canActAs(deal, "seller", walletState, deploymentState)) {
          throw new Error("Connect the seller wallet for this Preprod deal.");
        }
        const artifactDigestHex = blake2b256Hex(
          utf8ToBytes(artifactNote.trim() || `delivery:${dealId}:m${deal.datum.currentMilestone}`),
        );
        const engine = deal.privateVault && !deal.kycCheckout ? getActiveEngine() : null;
        const vault = engine ? await openDealVault(engine, deal) : null;
        const delivery = engine && vault
          ? await engine.commitDelivery({
              dealId,
              milestoneIdx: deal.datum.currentMilestone,
              artifactDigestHex,
              sellerSecretHex: vault.partySecrets.sellerSecretHex,
              termsHashHex: deal.datum.termsHash,
            })
          : null;
        const deliveryHashHex = delivery?.deliveryCommitmentHex ?? artifactDigestHex;
        const deliveryAttestation = delivery?.attestation;

        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const { built } = await escrow.markDelivered(deal.parsedUtxo, deliveryHashHex);
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Delivery recorded on Preprod",
          detail: delivery
            ? "Buyer inspection is now active."
            : "Cardano recorded the delivery digest. This browser has no private keys for a Midnight commitment.",
          midnightProofStatus: deliveryAttestation?.proofStatus,
        }, deal);

        if (deal.privateVault && deliveryAttestation) {
          persistVault(dealId, {
            ...deal.privateVault,
            attestations: [...deal.privateVault.attestations, deliveryAttestation],
            ledgerSnapshot: {
              ...deal.privateVault.ledgerSnapshot,
              deliveryCommitmentHex: deliveryHashHex,
            },
          });
        }
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Mark delivered failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [
      createLiveEscrowClient,
      deploymentState,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      actionError,
      gate,
      verifyWallet,
      walletState,
    ],
  );

  const approveMilestone = useCallback(
    async (dealId: string) => {
      if (!gate.begin(`approve-m:${dealId}`)) return;
      try {
        const { deal, escrow, input, attestation, proofStatus, updatedVault } =
          await prepareKycSpend(dealId, "buyer");
        const { built } = await escrow.approveMilestone(input, {
          midnightAttestation: attestation,
        });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: `Milestone ${deal.datum.currentMilestone + 1} released on Preprod`,
          detail: "The milestone payouts were distributed.",
          midnightProofStatus: proofStatus,
        }, deal);
        if (updatedVault) persistVault(dealId, updatedVault);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Approve milestone failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [actionError, gate, persistVault, prepareKycSpend, pushActivity, verifyWallet],
  );

  const approveFinal = useCallback(
    async (dealId: string) => {
      if (!gate.begin(`approve-final:${dealId}`)) return;
      try {
        const { deal, escrow, input, attestation, proofStatus, updatedVault } =
          await prepareKycSpend(dealId, "buyer");
        const { built, holdbackDatum } = await escrow.approveFinal(input, {
          midnightAttestation: attestation,
        });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: holdbackDatum
            ? "Final release + Linear Vesting confirmed on Preprod"
            : "Final release confirmed on Preprod",
          detail: "Beacon NFT burned and atomic payouts dispatched.",
          midnightProofStatus: proofStatus,
        }, deal);
        if (updatedVault) persistVault(dealId, updatedVault);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Approve final failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [actionError, gate, persistVault, prepareKycSpend, pushActivity, verifyWallet],
  );

  const autoRelease = useCallback(
    async (dealId: string) => {
      if (!gate.begin(`auto-release:${dealId}`)) return;
      try {
        const { deal, escrow, input, attestation, proofStatus, updatedVault } =
          await prepareKycSpend(dealId, "seller");
        const { built } = await escrow.autoRelease(input, {
          midnightAttestation: attestation,
        });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Auto-Release confirmed on Preprod",
          detail: deal.datum.requireMidnightKyc
            ? "Inspection ended. Funds released with a sample KYC attestation."
            : "The inspection window ended and the seller received payment.",
          midnightProofStatus: proofStatus,
        }, deal);

        if (updatedVault) persistVault(dealId, updatedVault);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Auto-Release failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [actionError, gate, persistVault, prepareKycSpend, pushActivity, verifyWallet],
  );

  const prepareEvidence = useCallback(
    async (engine: MidnightPrivacyEngine, deal: UnifiedDeal, payload: EvidenceInput) => {
      let submittedBy: "buyer" | "seller";
      if (canActAs(deal, "buyer", walletState, deploymentState)) {
        submittedBy = "buyer";
      } else if (canActAs(deal, "seller", walletState, deploymentState)) {
        submittedBy = "seller";
      } else {
        throw new Error("Only this deal's buyer or seller can add evidence.");
      }
      const vault = await openDealVault(engine, deal);
      const evidence: DisputeEvidencePayload = {
        dealId: deal.dealId,
        submittedBy,
        summary: payload.summary.trim(),
        narrative: payload.narrative.trim(),
        attachmentDigests: payload.attachment ? [await digestAttachment(payload.attachment)] : undefined,
        submittedAtIso: new Date().toISOString(),
      };
      return {
        vault,
        params: {
          dealId: deal.dealId,
          evidence,
          viewingKeys: [{ role: "arbiter" as const, viewingKeyHex: vault.viewingKeys.arbiter }],
          partySecretHex: submittedBy === "buyer"
            ? vault.partySecrets.buyerSecretHex
            : vault.partySecrets.sellerSecretHex,
          createdAtIso: evidence.submittedAtIso,
        },
      };
    },
    [deploymentState, walletState],
  );

  const exportArbitration = useCallback(async (dealId: string) => {
    if (!gate.begin("record:" + dealId)) return;
    try {
      const deal = findDeal(dealId);
      if (!connectedWallet || !canActAs(deal, "buyer", walletState, deploymentState) ||
          !deal.privateVault || deal.datum.requireMidnightKyc) {
        throw new Error("Use the buyer wallet and the original browser for this custom deal.");
      }
      const { escrow } = createLiveEscrowClient(connectedWallet);
      const input = currentDisputeInput(deal, await escrow.getDeal(dealId), deal.datum.status.kind);
      const { fileText, code } = await prepareArbitrationRecord(getActiveEngine(), deal, input);
      const message = arbitrationRecordMessage(input, fileText);
      await verifyWallet();
      const signature = await connectedWallet.signData(message, activeAddress);
      await verifyWallet();
      await verifyArbitrationSignature(input, fileText, signature);
      return { fileText: JSON.stringify({ fileText, signature }), code };
    } catch (error) {
      pushActivity({
        kind: "error", title: "Could not sign the arbitration record", detail: actionError(error), isLiveTx: false,
      });
    } finally {
      gate.finish();
    }
  }, [
    actionError, activeAddress, connectedWallet, createLiveEscrowClient, deploymentState, findDeal, gate,
    getActiveEngine, pushActivity, verifyWallet, walletState,
  ]);

  const raiseDispute = useCallback(
    async (dealId: string, payload: SealedDisputeEvidence) => {
      if (!gate.begin("dispute:" + dealId)) return;
      try {
        const deal = findDeal(dealId);
        if (walletState.status !== "connected" || walletState.networkId !== 0 ||
          !deal.parsedUtxo || deal.datum.status.kind !== "Funded" || deal.settledOutcome) {
          throw new Error("Connect the buyer or seller wallet for a funded Preprod deal.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const current = currentDisputeInput(deal, await escrow.getDeal(dealId), "Funded");
        const opening = await reviewOpening(current, payload, walletState.credential);
        const { built } = await escrow.raiseDispute(current, opening.evidenceRoot, {
          raisedBy: opening.raisedBy,
        });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Dispute opened on Preprod",
          detail: "Keep the encrypted file and code separate. Share them privately with the arbiter.",
        }, deal);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Raise dispute failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [
      actionError, createLiveEscrowClient, findDeal, gate, pushActivity, verifyWallet, walletState,
    ],
  );

  const submitEvidence = useCallback(
    async (
      dealId: string,
      payload: EvidenceInput,
    ) => {
      if (!gate.begin(`evidence:${dealId}`)) return;
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        if (deal.datum.status.kind !== "Disputed" || deal.settledOutcome) {
          throw new Error("Evidence can only be added to an open dispute.");
        }
        const { vault, params } = await prepareEvidence(engine, deal, payload);
        const envelope = await createDisputeEvidenceEnvelope(params);
        persistVault(dealId, {
          ...vault,
          evidenceEnvelopes: [...vault.evidenceEnvelopes, envelope],
        });
        pushActivity({
          kind: "info",
          title: "Evidence encrypted in this browser",
          detail: "Only the original evidence root is on Cardano. This addition stays local.",
          isLiveTx: false,
        });
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Evidence encryption failed",
          detail: actionError(error),
          isLiveTx: false,
        });
      } finally {
        gate.finish();
      }
    },
    [
      prepareEvidence,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      actionError,
      gate,
    ],
  );

  const resolveDispute = useCallback(
    async (
      dealId: string,
      params: RulingInput,
    ) => {
      if (!gate.begin(`resolve:${dealId}`)) return;
      try {
        const deal = findDeal(dealId);
        if (walletState.status !== "connected" || deploymentState.status !== "loaded" ||
          !canActAs(deal, "arbiter", walletState, deploymentState)) {
          throw new Error("Only this deal's arbiter can sign a ruling.");
        }
        const { escrow, provider } = createLiveEscrowClient(walletState.wallet);
        const input = currentDisputeInput(deal, await escrow.getDeal(dealId), "Disputed");
        const status = input.datum.status;
        if (status.kind !== "Disputed") throw new Error("Sync to review the latest deal.");

        let decision: ReturnType<typeof verifyDisputeRuling>;
        let nextVault: DealPrivateVault | undefined;
        let proofStatus: MidnightProofStatus | undefined;
        if ("signedFile" in params) {
          decision = verifyDisputeRuling(input, deploymentState.deployment, params.signedFile);
        } else {
          assertLiveAttestorSeedMatches(input.datum.midnightGate);
          const engine = getActiveEngine();
          const vault = await openDealVault(engine, deal);
          const ruling: VerdictRuling = {
            dealId, buyerBps: params.buyerBps, sellerBps: params.sellerBps,
            rationale: params.rationale.trim(), evidenceRootHex: status.evidenceRoot,
            ruledAtIso: new Date().toISOString(),
          };
          if (!ruling.rationale) throw new Error("Enter a reason for the ruling.");
          const { verdictHashHex, attestation } = await engine.commitVerdict({
            dealId, buyerBps: params.buyerBps, sellerBps: params.sellerBps, ruling,
            arbiterSecretHex: vault.partySecrets.arbiterSecretHex,
            termsHashHex: input.datum.termsHash,
          });
          if (attestation.proofStatus !== "compact-runtime-verified") {
            throw new Error("This ruling needs a verified Compact result. Import a signed ruling from the issuer.");
          }
          decision = {
            buyerBps: params.buyerBps, sellerBps: params.sellerBps,
            verdictHash: verdictHashHex, midnightAttestation: attestation,
          };
          proofStatus = attestation.proofStatus;
          nextVault = {
            ...vault, verdictRuling: ruling, attestations: [...vault.attestations, attestation],
            ledgerSnapshot: { ...vault.ledgerSnapshot, verdictCommitmentHex: attestation.midnightCommitmentHex },
          };
        }
        let arbiterAuthorizer:
          | ReturnType<typeof buildMultisigArbiterAuthorizer>
          | undefined;
        if (
          deal.datum.arbiter.kind === "script" &&
          deploymentState.status === "loaded" &&
          deploymentState.deployment.multisigArbiter &&
          deploymentState.deployment.multisigArbiter.scriptHash.toLowerCase() ===
            deal.datum.arbiter.hash.toLowerCase()
        ) {
          const cfg = deploymentState.deployment.multisigArbiter;
          const arbiterInfo = deriveMultisigArbiter(
            cfg.members,
            cfg.threshold,
            cfg.networkId,
          );
          let arbiterRefUtxo: UTxO | undefined;
          if (cfg.referenceScriptUtxo) {
            const refUtxos = await provider.fetchUTxOs(
              cfg.referenceScriptUtxo.txHash,
              cfg.referenceScriptUtxo.outputIndex,
            );
            arbiterRefUtxo =
              refUtxos.find(
                (u) => u.input.outputIndex === cfg.referenceScriptUtxo!.outputIndex,
              ) ?? refUtxos[0];
          }
          const connectedHash =
            walletState.credential.kind === "key"
              ? walletState.credential.hash.toLowerCase()
              : null;
          const orderedSigners =
            connectedHash && cfg.members.some((m) => m.toLowerCase() === connectedHash)
              ? [
                  connectedHash,
                  ...cfg.members.filter((m) => m.toLowerCase() !== connectedHash),
                ].slice(0, cfg.threshold)
              : cfg.members.slice(0, cfg.threshold);
          arbiterAuthorizer = buildMultisigArbiterAuthorizer(
            arbiterInfo,
            orderedSigners,
            arbiterRefUtxo,
          );
        }

        const built = await escrow.resolveDispute(input, {
          ...decision,
          ...(arbiterAuthorizer ? { arbiterAuthorizer } : {}),
        });
        await verifyWallet();
        await built.sign();
        if (built.missing.length > 0) {
          setPendingPartialTx({
            dealId,
            action: "Resolve dispute",
            partialTxHex: built.partialTx,
            missingCount: built.missing.length,
          });
          pushActivity({
            kind: "info",
            title: "Dispute ruling partially signed",
            detail: `${built.missing.length} additional arbiter signature(s) required. Copy the partial CBOR to co-sign.`,
            isLiveTx: true,
          });
          return;
        }
        await gate.submit(built, {
          title: "Dispute verdict executed on Preprod",
          detail: "Preprod received the signed split and verdict attestation.",
          midnightProofStatus: proofStatus,
        }, deal);
        if (nextVault) persistVault(dealId, nextVault);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Resolve dispute failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [
      assertLiveAttestorSeedMatches,
      createLiveEscrowClient,
      deploymentState,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      actionError,
      gate,
      verifyWallet,
      walletState,
    ],
  );

  const mutualOverride = useCallback(
    async (
      dealId: string,
      params: { readonly buyerBps: number; readonly sellerBps: number },
    ) => {
      if (!gate.begin(`mutual:${dealId}`)) return;
      try {
        const deal = findDeal(dealId);

        if (walletState.status !== "connected" || !deal.parsedUtxo ||
          ![deal.datum.buyer, deal.datum.seller].some(party => credentialsEqual(party, walletState.credential))) {
          throw new Error("Reconnect the buyer or seller Preprod wallet to sign the split.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const built = await escrow.mutualOverride(deal.parsedUtxo, {
          buyerBps: params.buyerBps,
          sellerBps: params.sellerBps,
        });
        await verifyWallet();
        await built.sign();
        if (built.missing.length > 0) {
          setPendingPartialTx({
            dealId,
            action: "Mutual split",
            buyerBps: params.buyerBps,
            input: { txHash: deal.txHash, outputIndex: deal.outputIndex },
            partialTxHex: built.partialTx,
            missingCount: built.missing.length,
          });
          pushActivity({
            kind: "info",
            title: "Mutual split partially signed",
            detail: `Copy the partial CBOR below for the counterparty to co-sign (${built.missing.length} signature missing).`,
            isLiveTx: true,
          });
          return;
        }
        setPendingPartialTx(null);
        await gate.submit(built, {
          title: "Mutual Override confirmed on Preprod",
          detail: "Co-signed settlement dispatched.",
        }, deal);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Mutual Override failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      pushActivity,
      actionError,
      gate,
      verifyWallet,
      walletState,
    ],
  );

  const cosignAndSubmitPartialTx = useCallback<CosignSplit>(
    async request => {
      if (!gate.begin(`cosign:${request.dealId}`)) return;
      try {
        const selected = findDeal(request.dealId);
        const hex = request.partialTxHex.trim();
        if (hex.length < 40 || hex.length > 32768 || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) {
          throw new Error("Paste the complete partial transaction in CBOR hex.");
        }
        if (walletState.status !== "connected" || walletState.networkId !== 0 || !selected.parsedUtxo) {
          throw new Error("Connect the other party’s Preprod wallet.");
        }
        const { wallet, credential } = walletState;
        const { escrow, provider } = createLiveEscrowClient(wallet);
        const builder = new TxBuilder({ network: "preprod", provider });
        const restored = await builder.fromCbor(hex);
        const current = await escrow.getDeal(request.dealId);
        const review = reviewMutualSplit(
          restored, selected, current, credential, escrow.getScripts().policyId, request,
        );
        if (!request.reviewedHash) return review;
        await verifyWallet();
        await restored.sign({ signers: wallet, partial: false });
        await gate.submit(restored, {
          title: "Co-signed transaction confirmed on Preprod",
          detail: "The settlement was co-signed and confirmed.",
        }, selected);
        setPendingPartialTx(null);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Co-sign failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [createLiveEscrowClient, findDeal, pushActivity, actionError, gate, verifyWallet, walletState],
  );

  const timeoutRefund = useCallback(
    async (dealId: string) => {
      if (!gate.begin(`timeout:${dealId}`)) return;
      try {
        const deal = findDeal(dealId);

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect the Buyer Preprod wallet to claim Timeout Refund.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const built = await escrow.timeoutRefund(deal.parsedUtxo);
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Timeout Refund confirmed on Preprod",
          detail: "Full remaining balance returned to Buyer.",
        }, deal);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Timeout Refund failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      pushActivity,
      actionError,
      gate,
      verifyWallet,
      walletState,
    ],
  );

  const arbiterTimeoutFallback = useCallback(
    async (dealId: string) => {
      if (!gate.begin(`arbiter-timeout:${dealId}`)) return;
      try {
        const deal = findDeal(dealId);
        if (deal.datum.status.kind !== "Disputed") {
          throw new Error("Deal must be in Disputed status to execute Arbiter Timeout Fallback.");
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error(
            "Connect the Buyer or Seller Preprod wallet to execute Arbiter Timeout Fallback.",
          );
        }
        const actor: "buyer" | "seller" = credentialsEqual(
          walletState.credential,
          deal.datum.seller,
        )
          ? "seller"
          : "buyer";
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const built = await escrow.arbiterTimeoutFallback(deal.parsedUtxo, { actor });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Arbiter Timeout Fallback confirmed on Preprod",
          detail: deal.datum.status.wasDelivered
            ? "Post-delivery 50/50 liveness fallback dispatched."
            : "Pre-delivery 100% buyer liveness refund dispatched.",
        }, deal);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Arbiter Timeout Fallback failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      pushActivity,
      actionError,
      gate,
      verifyWallet,
      walletState,
    ],
  );

  const claimHoldback = useCallback(
    async (holdbackId: string) => {
      if (!gate.begin(`vesting-claim:${holdbackId}`)) return;
      try {
        const entry = holdbacks.find((h) => h.id === holdbackId);
        if (!entry) throw new Error("Vesting holdback not found");
        const asset = entry.datum.vesting[0];
        if (!asset) throw new Error("Vesting holdback carries no assets");

        if (walletState.status !== "connected" || !entry.parsedHoldback) {
          throw new Error("Connect the Seller Preprod wallet to claim vested holdback.");
        }
        const provider = createCardanoProvider(runtimeSettings.cardano);
        const validFrom = await chainTime(provider);
        const built = await claimVestingHoldback({
          provider,
          wallet: walletState.wallet,
          network: "preprod",
          vestingUtxo: entry.parsedHoldback.utxo,
          datum: entry.datum,
          validFrom,
        });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Linear Vesting claim confirmed on Preprod",
          detail: "ContractsLibrary linear_vesting claim executed.",
        }, entry);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Vesting claim failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [
      deploymentState.defaults,
      holdbacks,
      pushActivity,
      actionError,
      gate,
      verifyWallet,
      runtimeSettings.cardano,
      walletState,
    ],
  );

  const cancelHoldback = useCallback(
    async (holdbackId: string) => {
      if (!gate.begin(`vesting-cancel:${holdbackId}`)) return;
      try {
        const entry = holdbacks.find((h) => h.id === holdbackId);
        if (!entry) throw new Error("Vesting holdback not found");

        if (walletState.status !== "connected" || !entry.parsedHoldback) {
          throw new Error("Connect the Buyer Preprod wallet to execute recovery cancel.");
        }
        const provider = createCardanoProvider(runtimeSettings.cardano);
        const validFrom = await chainTime(provider);
        const built = await cancelVestingHoldback({
          provider,
          wallet: walletState.wallet,
          network: "preprod",
          vestingUtxo: entry.parsedHoldback.utxo,
          datum: entry.datum,
          validFrom,
        });
        await verifyWallet();
        await built.sign();
        await gate.submit(built, {
          title: "Vesting recovery cancel confirmed on Preprod",
          detail: "Unclaimed funds returned to locker.",
        }, entry);
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Vesting cancel failed",
          detail: actionError(error),
          isLiveTx: true,
        });
      } finally {
        gate.finish();
      }
    },
    [
      holdbacks,
      pushActivity,
      actionError,
      gate,
      verifyWallet,
      runtimeSettings.cardano,
      walletState,
    ],
  );

  return {
    activeTab,
    setActiveTab,
    runtimeSettings,
    hasCustomProviderOverride,
    updateRuntimeSettings,
    resetRuntimeSettings,
    deploymentState,
    protocolConfig,
    providerSynced: liveConfig?.provider === runtimeSettings.cardano && !chainError,
    midnightDiagnostics,
    refreshMidnightDiagnostics,
    detectedWallets,
    walletState,
    activeBalances,
    activeAddress,
    connectWallet,
    disconnectWallet,
    deals,
    holdbacks,
    selectedDealId,
    setSelectedDealId,
    isLoadingChain,
    busyAction: action.kind === "busy" ? action.action : action.kind === "confirming" ? "confirming" : null,
    pendingTx,
    confirmationSlow,
    clearPendingTx,
    syncVersion,
    chainError,
    activityLog,
    dismissActivity,
    refreshLiveState,
    mintFaucet,
    createDeal,
    importKycCheckout,
    createKycDeal,
    fundDeal,
    cancelUnfundedDeal,
    markDelivered,
    approveMilestone,
    approveFinal,
    autoRelease,
    exportArbitration,
    raiseDispute,
    submitEvidence,
    resolveDispute,
    mutualOverride,
    pendingPartialTx,
    clearPendingPartialTx: () => setPendingPartialTx(null),
    cosignAndSubmitPartialTx,
    timeoutRefund,
    arbiterTimeoutFallback,
    claimHoldback,
    cancelHoldback,
  };
}
