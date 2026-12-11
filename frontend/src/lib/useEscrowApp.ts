import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserWallet, TxBuilder, type UTxO } from "@meshsdk/core";
import {
  assetClassUnit,
  BPS_DENOMINATOR,
  buildHoldbackDatum,
  buildMultisigArbiterAuthorizer,
  calcDisputeSplit,
  calcFinalSplit,
  calcMilestoneSplit,
  calcMutualSplit,
  cancelVestingHoldback,
  chainTime,
  claimVestingHoldback,
  computeDealId,
  credentialFromAddress,
  credentialsEqual,
  decodeProtocolSettingsUtxo,
  DEFAULT_ESCROW_MIN_ADA,
  deriveMidnightGate,
  deriveMultisigArbiter,
  type EscrowConfig,
  EscrowContract,
  type EscrowDatum,
  findSettingsUtxo,
  listVestingHoldbacks,
  mintTestStablecoin,
  parseStablecoinUnits,
  requiredRemainder,
  vestedQuantity,
} from "3scrow-off-chain";
import {
  blake2b256Hex,
  buildMidnightGateMessageHex,
  canonicalJsonBytes,
  computeCompactComplianceNullifier,
  computeVerdictCommitment,
  createThresholdAttestationSignatures,
  type DisputeEvidencePayload,
  MIDNIGHT_ACTION_CODES,
  type MidnightAttestation,
  type MidnightLiveDiagnostics,
  type MidnightPrivacyEngine,
  type PrivateDealTerms,
  randomHex,
  utf8ToBytes,
  type VerdictRuling,
} from "3scrow-midnight";

import {
  DEFAULT_DEPLOYMENT_MANIFEST_URL,
  describeStablecoin,
  type DeploymentLoadState,
  getPreDeployDefaults,
  loadDeploymentManifest,
} from "./deployment.js";
import type {
  ActivityEntry,
  AppMode,
  AppTab,
  CreateDealFormInput,
  DealPrivateVault,
  DemoRole,
  DetectedWallet,
  UnifiedDeal,
  UnifiedVestingHoldback,
  WalletBalances,
  WalletConnectionState,
} from "./domain.js";
import { formatTokenAmount, formatUsd } from "./fees.js";
import {
  buildDealKycRegistry,
  checkAttestorSeedMatch,
  computeDealPartyCommitments,
  createPrivacyEngine,
  deriveDealPartySecrets,
  deriveDealViewingKeys,
  hashMilestoneSpec,
  loadStoredPrivateVaults,
  resolveEngineAttestorKeyPairs,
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
import {
  buildDemoProtocolConfig,
  createSeededSandbox,
  getDemoParties,
} from "./sandbox.js";

function makeActivityId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function fakeDemoTxHash(seed: string): string {
  return blake2b256Hex(utf8ToBytes(`3scrow-demo-tx:${seed}:${Date.now()}:${Math.random()}`));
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

export interface UseEscrowAppReturn {
  readonly appMode: AppMode;
  readonly setAppMode: (mode: AppMode) => void;
  readonly activeTab: AppTab;
  readonly setActiveTab: (tab: AppTab) => void;
  readonly demoRole: DemoRole;
  readonly setDemoRole: (role: DemoRole) => void;
  readonly runtimeSettings: RuntimeSettings;
  readonly hasCustomProviderOverride: boolean;
  readonly updateRuntimeSettings: (next: RuntimeSettings) => void;
  readonly resetRuntimeSettings: () => void;
  readonly deploymentState: DeploymentLoadState;
  readonly protocolConfig: EscrowConfig;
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
  readonly chainError: string | null;
  readonly activityLog: readonly ActivityEntry[];
  readonly dismissActivity: (id: string) => void;
  readonly refreshLiveState: () => Promise<void>;
  readonly resetDemoSandbox: () => Promise<void>;
  readonly mintFaucet: (amountUsd: number) => Promise<void>;
  readonly createDeal: (form: CreateDealFormInput) => Promise<string>;
  readonly fundDeal: (dealId: string) => Promise<void>;
  readonly cancelUnfundedDeal: (dealId: string) => Promise<void>;
  readonly markDelivered: (dealId: string, artifactNote: string) => Promise<void>;
  readonly approveMilestone: (dealId: string) => Promise<void>;
  readonly approveFinal: (dealId: string) => Promise<void>;
  readonly autoRelease: (dealId: string) => Promise<void>;
  readonly raiseDispute: (
    dealId: string,
    payload: {
      readonly summary: string;
      readonly narrative: string;
      readonly attachmentName?: string;
    },
  ) => Promise<void>;
  readonly submitEvidence: (
    dealId: string,
    payload: {
      readonly summary: string;
      readonly narrative: string;
      readonly attachmentName?: string;
    },
  ) => Promise<void>;
  readonly resolveDispute: (
    dealId: string,
    params: { readonly buyerBps: number; readonly sellerBps: number; readonly rationale: string },
  ) => Promise<void>;
  readonly mutualOverride: (
    dealId: string,
    params: { readonly buyerBps: number; readonly sellerBps: number },
  ) => Promise<void>;
  readonly pendingPartialTx: {
    readonly dealId: string;
    readonly action: string;
    readonly partialTxHex: string;
    readonly missingCount: number;
  } | null;
  readonly clearPendingPartialTx: () => void;
  readonly cosignAndSubmitPartialTx: (partialTxHex: string) => Promise<void>;
  readonly timeoutRefund: (dealId: string) => Promise<void>;
  readonly arbiterTimeoutFallback: (dealId: string) => Promise<void>;
  readonly claimHoldback: (holdbackId: string) => Promise<void>;
  readonly cancelHoldback: (holdbackId: string) => Promise<void>;
}

export function useEscrowApp(): UseEscrowAppReturn {
  const initialDefaults = useMemo(() => getPreDeployDefaults(), []);
  const demoParties = useMemo(() => getDemoParties(), []);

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

  const [appMode, setAppMode] = useState<AppMode>("demo");
  const [activeTab, setActiveTab] = useState<AppTab>("dashboard");
  const [demoRole, setDemoRole] = useState<DemoRole>("buyer");
  const [detectedWallets, setDetectedWallets] = useState<DetectedWallet[]>([]);
  const [walletState, setWalletState] = useState<WalletConnectionState>({
    status: "disconnected",
  });

  const [liveConfig, setLiveConfig] = useState<EscrowConfig | null>(null);
  const [liveDeals, setLiveDeals] = useState<UnifiedDeal[]>([]);
  const [liveHoldbacks, setLiveHoldbacks] = useState<UnifiedVestingHoldback[]>([]);
  const [privateVaults, setPrivateVaults] = useState<Record<string, DealPrivateVault>>(() =>
    loadStoredPrivateVaults(),
  );

  const [demoDeals, setDemoDeals] = useState<UnifiedDeal[]>([]);
  const [demoHoldbacks, setDemoHoldbacks] = useState<UnifiedVestingHoldback[]>([]);
  const [demoBalances, setDemoBalances] = useState<WalletBalances>({
    lovelace: 485_000_000n,
    tUsdcx: 150_000_000_000n,
    usdcx: 45_000_000_000n,
  });

  const [selectedDealId, setSelectedDealId] = useState<string | null>(null);
  const [isLoadingChain, setIsLoadingChain] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [chainError, setChainError] = useState<string | null>(null);
  const [activityLog, setActivityLog] = useState<ActivityEntry[]>([]);
  const [pendingPartialTx, setPendingPartialTx] = useState<{
    readonly dealId: string;
    readonly action: string;
    readonly partialTxHex: string;
    readonly missingCount: number;
  } | null>(null);
  const [midnightDiagnostics, setMidnightDiagnostics] =
    useState<MidnightLiveDiagnostics | null>(null);

  const demoEngineRef = useRef<MidnightPrivacyEngine>(
    createPrivacyEngine(runtimeSettings.midnight, "demo"),
  );
  const liveEngineRef = useRef<MidnightPrivacyEngine>(
    createPrivacyEngine(runtimeSettings.midnight, "live"),
  );

  const getActiveEngine = useCallback(
    (): MidnightPrivacyEngine =>
      appMode === "demo" ? demoEngineRef.current : liveEngineRef.current,
    [appMode],
  );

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
    setPrivateVaults((prev) => {
      const next = { ...prev, [dealId]: vault };
      saveStoredPrivateVaults(next);
      return next;
    });
  }, []);

  const hasAutoSelectedLiveRef = useRef(false);
  const privateVaultsRef = useRef(privateVaults);
  privateVaultsRef.current = privateVaults;

  useEffect(() => {
    let cancelled = false;
    const manifestUrl =
      import.meta.env.VITE_DEPLOYMENT_JSON_URL?.trim() || DEFAULT_DEPLOYMENT_MANIFEST_URL;
    loadDeploymentManifest(manifestUrl).then((result) => {
      if (!cancelled) {
        setDeploymentState(result);
        if (
          !hasAutoSelectedLiveRef.current &&
          result.status === "loaded" &&
          resolveCardanoEndpoint(runtimeSettings.cardano).configured
        ) {
          hasAutoSelectedLiveRef.current = true;
          setAppMode("live");
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [runtimeSettings.cardano]);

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

  // Re-initialize live Midnight engine whenever Midnight runtime settings change.
  useEffect(() => {
    liveEngineRef.current = createPrivacyEngine(runtimeSettings.midnight, "live");
  }, [runtimeSettings.midnight]);

  const initializeDemoSandbox = useCallback(async () => {
    const freshEngine = createPrivacyEngine(runtimeSettings.midnight, "demo");
    demoEngineRef.current = freshEngine;
    const seeded = await createSeededSandbox(freshEngine, deploymentState.defaults);
    setDemoDeals([...seeded.deals]);
    setDemoHoldbacks([...seeded.holdbacks]);
    setDemoBalances(seeded.balances);
    setSelectedDealId((prev) => prev ?? seeded.deals[0]?.dealId ?? null);
  }, [deploymentState.defaults, runtimeSettings.midnight]);

  useEffect(() => {
    let active = true;
    const freshEngine = createPrivacyEngine(runtimeSettings.midnight, "demo");
    createSeededSandbox(freshEngine, deploymentState.defaults).then((seeded) => {
      if (!active) return;
      demoEngineRef.current = freshEngine;
      setDemoDeals([...seeded.deals]);
      setDemoHoldbacks([...seeded.holdbacks]);
      setDemoBalances(seeded.balances);
      setSelectedDealId((prev) => prev ?? seeded.deals[0]?.dealId ?? null);
    });
    return () => {
      active = false;
    };
  }, [deploymentState.defaults, runtimeSettings.midnight]);

  const refreshMidnightDiagnostics = useCallback(async () => {
    const diag = await getActiveEngine().checkLiveConnectivity();
    setMidnightDiagnostics(diag);
  }, [getActiveEngine]);

  useEffect(() => {
    if (runtimeSettings.midnight.mode === "live") {
      void refreshMidnightDiagnostics();
    } else {
      setMidnightDiagnostics(null);
    }
  }, [refreshMidnightDiagnostics, runtimeSettings.midnight.mode, appMode]);

  const updateRuntimeSettings = useCallback(
    (next: RuntimeSettings) => {
      saveRuntimeSettings(next);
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
    setRuntimeSettings(envSettings);
    setHasCustomProviderOverride(false);
    pushActivity({
      kind: "info",
      title: "Provider settings restored",
      detail: "Reverted to .env defaults.",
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
        const [address, networkId, balances] = await Promise.all([
          wallet.getChangeAddress(),
          wallet.getNetworkId(),
          refreshWalletBalances(wallet),
        ]);
        const credential = credentialFromAddress(address);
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
        setAppMode("live");
        pushActivity({
          kind: networkId === 0 ? "success" : "error",
          title: `Connected ${meta?.name ?? walletId}`,
          detail:
            networkId === 0
              ? `Preprod wallet ready (${formatTokenAmount(balances.tUsdcx, "tUSDCx")}).`
              : "Wallet is connected to Mainnet (networkId=1). Switch wallet to Cardano Preprod.",
          isLiveTx: false,
        });
      } catch (error) {
        setWalletState({ status: "disconnected" });
        const message = error instanceof Error ? error.message : String(error);
        pushActivity({
          kind: "error",
          title: "Wallet connection cancelled",
          detail: message,
          isLiveTx: false,
        });
      }
    },
    [detectedWallets, pushActivity, refreshWalletBalances],
  );

  const disconnectWallet = useCallback(() => {
    setWalletState({ status: "disconnected" });
    setAppMode("demo");
    pushActivity({
      kind: "info",
      title: "Wallet disconnected",
      detail: "Switched back to Interactive Preprod Sandbox mode.",
      isLiveTx: false,
    });
  }, [pushActivity]);

  const createLiveEscrowClient = useCallback(
    (
      wallet: BrowserWallet,
    ): { escrow: EscrowContract; provider: ReturnType<typeof createCardanoProvider> } => {
      if (deploymentState.status !== "loaded") {
        throw new Error(
          "Live Preprod deployment manifest is not synced yet. Deploy Preprod contracts or switch to Interactive Sandbox mode.",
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

  const refreshLiveState = useCallback(async () => {
    if (deploymentState.status !== "loaded") {
      setLiveDeals([]);
      setLiveHoldbacks([]);
      setLiveConfig(null);
      return;
    }

    const endpoint = resolveCardanoEndpoint(runtimeSettings.cardano);
    if (!endpoint.configured) {
      setChainError(`${endpoint.label} needs an API key to query Cardano Preprod.`);
      return;
    }

    setIsLoadingChain(true);
    setChainError(null);
    try {
      const provider = createCardanoProvider(runtimeSettings.cardano);
      const { deployment } = deploymentState;
      const settingsRef = {
        policyId: deployment.settings.policyId,
        tokenName: deployment.settings.tokenName,
        address: deployment.settings.address,
      };

      const settingsUtxo = await findSettingsUtxo(provider, settingsRef);
      const vestingList = await listVestingHoldbacks(provider, 0);

      let decodedConfig: EscrowConfig | null = null;
      if (settingsUtxo?.output.plutusData) {
        const decoded = decodeProtocolSettingsUtxo(settingsUtxo.output.plutusData, 0);
        decodedConfig = decoded.state.current;
        setLiveConfig(decodedConfig);
      }

      const allowedUnits = new Set(
        (decodedConfig?.allowedStablecoins ?? [
          deployment.stablecoins.officialUsdcx,
          deployment.stablecoins.testUsdcx,
        ]).map((coin) => assetClassUnit(coin).toLowerCase()),
      );
      const protocolHoldbacks = vestingList.filter((entry) => {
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
        privateVault: currentVaults[parsed.datum.dealId] ?? null,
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

      if (connectedWallet) {
        const balances = await refreshWalletBalances(connectedWallet);
        setWalletState((prev) => {
          if (prev.status !== "connected") return prev;
          if (
            prev.balances.lovelace === balances.lovelace &&
            prev.balances.tUsdcx === balances.tUsdcx &&
            prev.balances.usdcx === balances.usdcx
          ) {
            return prev;
          }
          return { ...prev, balances };
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setChainError(message);
    } finally {
      setIsLoadingChain(false);
    }
  }, [
    connectedWallet,
    deploymentState,
    refreshWalletBalances,
    runtimeSettings.cardano,
  ]);

  useEffect(() => {
    if (appMode === "live" && deploymentState.status === "loaded") {
      void refreshLiveState();
    }
  }, [appMode, deploymentState.status, refreshLiveState]);

  const protocolConfig: EscrowConfig = useMemo(() => {
    if (appMode === "live" && liveConfig) return liveConfig;
    return buildDemoProtocolConfig(deploymentState.defaults, demoParties);
  }, [appMode, demoParties, deploymentState.defaults, liveConfig]);

  const deals = appMode === "live" ? liveDeals : demoDeals;
  const holdbacks = appMode === "live" ? liveHoldbacks : demoHoldbacks;

  useEffect(() => {
    if (deals.length === 0) return;
    if (!selectedDealId || !deals.some((d) => d.dealId === selectedDealId)) {
      setSelectedDealId(deals[0]!.dealId);
    }
  }, [deals, selectedDealId]);

  const activeBalances =
    appMode === "live" && walletState.status === "connected"
      ? walletState.balances
      : demoBalances;

  const activeAddress = useMemo(() => {
    if (appMode === "live" && walletState.status === "connected") {
      return walletState.address;
    }
    if (demoRole === "seller") return demoParties.seller.address;
    if (demoRole === "arbiter") return demoParties.arbiter.address;
    return demoParties.buyer.address;
  }, [appMode, demoParties, demoRole, walletState]);

  const assertLiveAttestorSeedMatches = useCallback(() => {
    if (appMode !== "live" || deploymentState.status !== "loaded") return;
    const matched = checkAttestorSeedMatch(
      runtimeSettings.midnight.attestorSeed,
      deploymentState.deployment.midnightGate.attestorPks,
    );
    if (!matched) {
      throw new Error(
        "Configured Midnight attestor seed does not match the deployed Preprod midnight_gate keys. Update Attestor seed in Provider settings.",
      );
    }
  }, [appMode, deploymentState, runtimeSettings.midnight.attestorSeed]);

  const buildFreshKycAttestation = useCallback(
    async (
      deal: UnifiedDeal,
      role: "buyer" | "seller",
    ): Promise<{ readonly attestation: MidnightAttestation; readonly newlyProved: boolean }> => {
      assertLiveAttestorSeedMatches();
      const engine = getActiveEngine();
      const snapshot = engine.getDealLedgerSnapshot(deal.dealId);
      const roleAlreadyProved =
        role === "buyer" ? snapshot.buyerCompliant : snapshot.sellerCompliant;

      const existing = deal.privateVault?.attestations.find(
        (att) =>
          att.actionCode === MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE &&
          att.termsHash.toLowerCase() === deal.datum.termsHash.toLowerCase(),
      );

      if (roleAlreadyProved && existing) {
        return { attestation: existing, newlyProved: false };
      }

      const partySecrets =
        deal.privateVault?.partySecrets ?? deriveDealPartySecrets(deal.dealId);
      const registry = buildDealKycRegistry({
        dealIdHex: deal.dealId,
        partySecrets,
      });

      try {
        const res = await engine.proveCompliance({
          dealId: deal.dealId,
          role,
          issuerRootHex: registry.tree.issuerRootHex,
          credential: registry.getCredential(role),
          termsHashHex: deal.datum.termsHash,
        });
        return { attestation: res.attestation, newlyProved: true };
      } catch {
        if (existing) {
          return { attestation: existing, newlyProved: false };
        }
        // Fallback when a live deal was created in a prior browser session absent from local engine memory.
        const attestors = resolveEngineAttestorKeyPairs(runtimeSettings.midnight, appMode);
        const subjectSecretHex =
          role === "buyer" ? partySecrets.buyerSecretHex : partySecrets.sellerSecretHex;
        const nullifierHex = computeCompactComplianceNullifier(
          deal.dealId,
          role,
          subjectSecretHex,
        );
        const messageHashHex = buildMidnightGateMessageHex({
          networkId: 0,
          dealId: deal.dealId,
          actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
          termsHash: deal.datum.termsHash,
          payloadHash: nullifierHex,
        });
        return {
          newlyProved: true,
          attestation: {
            networkId: 0,
            dealId: deal.dealId,
            actionCode: MIDNIGHT_ACTION_CODES.KYC_COMPLIANCE,
            termsHash: deal.datum.termsHash,
            payloadHash: nullifierHex,
            signatures: createThresholdAttestationSignatures(messageHashHex, attestors, 2),
            messageHashHex,
            midnightCommitmentHex: nullifierHex,
            mode: runtimeSettings.midnight.mode,
            circuitName: "proveCompliance",
            proofStatus: "local-sim",
            issuedAtIso: new Date().toISOString(),
          },
        };
      }
    },
    [appMode, assertLiveAttestorSeedMatches, getActiveEngine, runtimeSettings.midnight],
  );

  const buildVerdictAttestation = useCallback(
    async (
      deal: UnifiedDeal,
      buyerBps: number,
      sellerBps: number,
      ruling: VerdictRuling,
    ): Promise<{ verdictHashHex: string; attestation: MidnightAttestation }> => {
      assertLiveAttestorSeedMatches();
      const engine = getActiveEngine();
      const partySecrets =
        deal.privateVault?.partySecrets ?? deriveDealPartySecrets(deal.dealId);

      try {
        const res = await engine.commitVerdict({
          dealId: deal.dealId,
          buyerBps,
          sellerBps,
          ruling,
          arbiterSecretHex: partySecrets.arbiterSecretHex,
          termsHashHex: deal.datum.termsHash,
        });
        return {
          verdictHashHex: res.verdictHashHex,
          attestation: res.attestation,
        };
      } catch {
        const verdictHashHex = blake2b256Hex(canonicalJsonBytes(ruling));
        const verdictCommitmentHex = computeVerdictCommitment(
          deal.dealId,
          buyerBps,
          sellerBps,
          verdictHashHex,
        );
        const messageHashHex = buildMidnightGateMessageHex({
          networkId: 0,
          dealId: deal.dealId,
          actionCode: MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT,
          termsHash: deal.datum.termsHash,
          payloadHash: verdictCommitmentHex,
        });
        const attestors = resolveEngineAttestorKeyPairs(runtimeSettings.midnight, appMode);
        return {
          verdictHashHex,
          attestation: {
            networkId: 0,
            dealId: deal.dealId,
            actionCode: MIDNIGHT_ACTION_CODES.DISPUTE_VERDICT,
            termsHash: deal.datum.termsHash,
            payloadHash: verdictCommitmentHex,
            signatures: createThresholdAttestationSignatures(messageHashHex, attestors, 2),
            messageHashHex,
            midnightCommitmentHex: verdictCommitmentHex,
            mode: runtimeSettings.midnight.mode,
            circuitName: "commitVerdict",
            proofStatus: "local-sim",
            issuedAtIso: new Date().toISOString(),
          },
        };
      }
    },
    [appMode, assertLiveAttestorSeedMatches, getActiveEngine, runtimeSettings.midnight],
  );

  const mintFaucet = useCallback(
    async (amountUsd: number) => {
      const units = BigInt(Math.round(amountUsd)) * 1_000_000n;
      setBusyAction("faucet");
      try {
        if (appMode === "demo") {
          setDemoBalances((prev) => ({ ...prev, tUsdcx: prev.tUsdcx + units }));
          pushActivity({
            kind: "success",
            title: `Minted ${formatTokenAmount(units, "tUSDCx")}`,
            detail: "Credited to Sandbox wallet via 3scrow test_stablecoin faucet.",
            txHash: fakeDemoTxHash(`faucet-${amountUsd}`),
            isLiveTx: false,
          });
          return;
        }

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
        await built.sign();
        await built.submit();

        pushActivity({
          kind: "success",
          title: `Minted ${formatTokenAmount(units, "tUSDCx")} on Preprod`,
          detail: "Submitted test_stablecoin Plutus V3 mint transaction.",
          txHash: built.txHash,
          isLiveTx: true,
        });
        void refreshLiveState();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        pushActivity({
          kind: "error",
          title: "Faucet mint failed",
          detail: message,
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [appMode, pushActivity, refreshLiveState, runtimeSettings.cardano, walletState],
  );

  const createDeal = useCallback(
    async (form: CreateDealFormInput): Promise<string> => {
      setBusyAction("create-deal");
      try {
        const engine = getActiveEngine();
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
            throw new Error(`Milestone ${idx + 1} must be greater than $0.00`);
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
          return {
            index: idx,
            title: m.title.trim() || `Milestone ${idx + 1}`,
            deliverables:
              m.deliverables.trim() || "Milestone deliverables per confidential NDA.",
            acceptanceCriteria:
              m.acceptanceCriteria.trim() || "Buyer verification within inspection window.",
            amount,
            deadline,
            specHash: hashMilestoneSpec(m),
          };
        });

        const totalAmount = parsedMilestones.reduce((acc, m) => acc + m.amount, 0n);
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

        if (appMode === "demo") {
          const dealId = blake2b256Hex(
            utf8ToBytes(`3scrow-demo-create:${form.title}:${now}:${randomHex(8)}`),
          );
          const keys = deriveDealViewingKeys(dealId);
          const partySecrets = deriveDealPartySecrets(dealId);
          const partyCommitments = computeDealPartyCommitments(partySecrets);
          const kycRegistry = buildDealKycRegistry({
            dealIdHex: dealId,
            partySecrets,
            buyerLabel: form.buyerLegalName.trim() || demoParties.buyer.label,
            sellerLabel: form.sellerLegalName.trim() || demoParties.seller.label,
          });
          const sellerAddr = form.sellerAddress.trim() || demoParties.seller.address;
          const arbiterAddr = form.arbiterAddress.trim() || demoParties.arbiter.address;

          const terms: PrivateDealTerms = {
            dealId,
            title: form.title.trim(),
            description: form.description.trim(),
            ndaText: form.ndaText.trim(),
            governingLaw: form.governingLaw.trim() || "State of Delaware, United States",
            buyerLegalName: form.buyerLegalName.trim() || demoParties.buyer.label,
            sellerLegalName: form.sellerLegalName.trim() || demoParties.seller.label,
            milestones: parsedMilestones.map((m) => ({
              index: m.index,
              title: m.title,
              deliverables: m.deliverables,
              acceptanceCriteria: m.acceptanceCriteria,
              amountBaseUnits: m.amount.toString(),
            })),
            createdAtIso: new Date(now).toISOString(),
          };

          const committed = await engine.commitDealTerms({
            dealId,
            terms,
            viewingKeys: keys.list,
            buyerCommitHex: partyCommitments.buyerCommitHex,
            sellerCommitHex: partyCommitments.sellerCommitHex,
            arbiterCommitHex: partyCommitments.arbiterCommitHex,
            createdAtIso: terms.createdAtIso,
          });

          const datum: EscrowDatum = {
            dealId,
            buyer: demoParties.buyer.credential,
            buyerAddress: demoParties.buyer.address,
            seller: credentialFromAddress(sellerAddr),
            sellerAddress: sellerAddr,
            arbiter: credentialFromAddress(arbiterAddr),
            broker,
            stablecoin,
            totalAmount,
            milestones: parsedMilestones.map((m) => ({
              amount: m.amount,
              specHash: m.specHash,
              deadline: m.deadline,
              released: false,
            })),
            currentMilestone: 0,
            inspectionPeriodMs,
            holdbackBps,
            holdbackDurationMs,
            requireMidnightKyc: form.requireMidnightKyc,
            termsHash: committed.termsCommitmentHex,
            minAdaLovelace: DEFAULT_ESCROW_MIN_ADA,
            protocolFeeBps: protocolConfig.protocolFeeBps,
            feeTreasury: protocolConfig.feeTreasury,
            midnightGate: protocolConfig.midnightGate,
            disputeTimeoutMs: protocolConfig.disputeTimeoutMs,
            vestingScriptHash: protocolConfig.vestingScriptHash,
            status: { kind: "AwaitingFunding" },
          };

          const vault: DealPrivateVault = {
            dealId,
            bundle: committed.bundle,
            viewingKeys: keys.record,
            partySecrets,
            partyCommitments,
            kycMerkle: kycRegistry.audit,
            evidenceEnvelopes: [],
            verdictRuling: null,
            attestations: [],
            ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
          };

          const txHash = fakeDemoTxHash(`create-${dealId}`);
          const newDeal: UnifiedDeal = {
            dealId,
            datum,
            remainingStablecoin: 0n,
            lovelace: DEFAULT_ESCROW_MIN_ADA,
            txHash,
            outputIndex: 0,
            source: "demo",
            privateVault: vault,
          };

          setDemoDeals((prev) => [newDeal, ...prev]);
          setSelectedDealId(dealId);
          setActiveTab("dashboard");
          pushActivity({
            kind: "success",
            title: `Created deal: ${terms.title}`,
            detail:
              "Encrypted NDA via Midnight AES-256-GCM, committed party identities, and anchored terms_hash.",
            txHash,
            isLiveTx: false,
            midnightProofStatus: committed.proofStatus,
          });
          return dealId;
        }

        if (walletState.status !== "connected") {
          throw new Error("Connect a Preprod CIP-30 wallet before creating a live deal.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const utxos = await walletState.wallet.getUtxos();
        const seedUtxo = pickSeedUtxo(utxos);
        const dealId = computeDealId(seedUtxo.input.txHash, seedUtxo.input.outputIndex);
        const partySeed = `live:${walletState.address}`;
        const keys = deriveDealViewingKeys(dealId, partySeed);
        const partySecrets = deriveDealPartySecrets(dealId, partySeed);
        const partyCommitments = computeDealPartyCommitments(partySecrets);
        const kycRegistry = buildDealKycRegistry({
          dealIdHex: dealId,
          partySecrets,
          buyerLabel: form.buyerLegalName.trim() || undefined,
          sellerLabel: form.sellerLegalName.trim() || undefined,
        });

        const terms: PrivateDealTerms = {
          dealId,
          title: form.title.trim(),
          description: form.description.trim(),
          ndaText: form.ndaText.trim(),
          governingLaw: form.governingLaw.trim() || "State of Delaware, United States",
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

        const committed = await engine.commitDealTerms({
          dealId,
          terms,
          viewingKeys: keys.list,
          buyerCommitHex: partyCommitments.buyerCommitHex,
          sellerCommitHex: partyCommitments.sellerCommitHex,
          arbiterCommitHex: partyCommitments.arbiterCommitHex,
          createdAtIso: terms.createdAtIso,
        });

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

        await created.built.sign();
        await created.built.submit();

        const vault: DealPrivateVault = {
          dealId,
          bundle: committed.bundle,
          viewingKeys: keys.record,
          partySecrets,
          partyCommitments,
          kycMerkle: kycRegistry.audit,
          evidenceEnvelopes: [],
          verdictRuling: null,
          attestations: [],
          ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
        };
        persistVault(dealId, vault);
        setSelectedDealId(dealId);
        setActiveTab("dashboard");
        pushActivity({
          kind: "success",
          title: "Deal created on Preprod",
          detail: `${terms.title} · ${formatUsd(totalAmount)} · Beacon NFT minted.`,
          txHash: created.built.txHash,
          isLiveTx: true,
          midnightProofStatus: committed.proofStatus,
        });
        void refreshLiveState();
        return dealId;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        pushActivity({
          kind: "error",
          title: "Create deal failed",
          detail: message,
          isLiveTx: appMode === "live",
        });
        throw error;
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      createLiveEscrowClient,
      demoParties,
      deploymentState.defaults,
      getActiveEngine,
      persistVault,
      protocolConfig,
      pushActivity,
      refreshLiveState,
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

  const fundDeal = useCallback(
    async (dealId: string) => {
      setBusyAction(`fund:${dealId}`);
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        const kycResult = deal.datum.requireMidnightKyc
          ? await buildFreshKycAttestation(deal, "buyer")
          : undefined;

        if (appMode === "demo") {
          const coin = describeStablecoin(deal.datum.stablecoin, deploymentState.defaults);
          const isUsdcx = coin.symbol === "USDCx";
          const available = isUsdcx ? demoBalances.usdcx : demoBalances.tUsdcx;
          if (available < deal.datum.totalAmount) {
            throw new Error(
              `Insufficient ${coin.symbol} balance (${formatTokenAmount(available, coin.symbol)}). Use the Faucet bar to mint more tUSDCx.`,
            );
          }

          const now = Date.now();
          const txHash = fakeDemoTxHash(`fund-${dealId}`);
          setDemoBalances((prev) =>
            isUsdcx
              ? { ...prev, usdcx: prev.usdcx - deal.datum.totalAmount }
              : { ...prev, tUsdcx: prev.tUsdcx - deal.datum.totalAmount },
          );
          setDemoDeals((prev) =>
            prev.map((item) => {
              if (item.dealId !== dealId) return item;
              const nextVault: DealPrivateVault | null = item.privateVault
                ? {
                    ...item.privateVault,
                    attestations:
                      kycResult?.newlyProved
                        ? [...item.privateVault.attestations, kycResult.attestation]
                        : item.privateVault.attestations,
                    ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                  }
                : null;
              return {
                ...item,
                txHash,
                remainingStablecoin: item.datum.totalAmount,
                datum: {
                  ...item.datum,
                  status: {
                    kind: "Funded",
                    fundedAt: now,
                    deliveredAt: null,
                    deliveryHash: null,
                  },
                },
                privateVault: nextVault,
              };
            }),
          );
          pushActivity({
            kind: "success",
            title: `Funded ${formatTokenAmount(deal.datum.totalAmount, coin.symbol)}`,
            detail: deal.datum.requireMidnightKyc
              ? "Depth-4 Merkle Midnight ZK-KYC attestation verified (actionCode=1, 2-of-3 Ed25519)."
              : "Stablecoin locked inside Plutus V3 Escrow Vault.",
            txHash,
            isLiveTx: false,
            midnightProofStatus: kycResult?.attestation.proofStatus,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect a Preprod wallet to fund this live deal.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const { built } = await escrow.fundEscrow(deal.parsedUtxo, {
          midnightAttestation: kycResult?.attestation,
        });
        await built.sign();
        await built.submit();

        if (deal.privateVault && kycResult?.newlyProved) {
          persistVault(dealId, {
            ...deal.privateVault,
            attestations: [...deal.privateVault.attestations, kycResult.attestation],
            ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
          });
        }

        pushActivity({
          kind: "success",
          title: "Deal funded on Preprod",
          detail: deal.datum.requireMidnightKyc
            ? "Funds locked with Midnight Gate withdraw-0 ZK-KYC attestation."
            : "Funds locked inside Cardano Escrow Vault.",
          txHash: built.txHash,
          isLiveTx: true,
          midnightProofStatus: kycResult?.attestation.proofStatus,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Fund escrow failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      buildFreshKycAttestation,
      createLiveEscrowClient,
      demoBalances,
      deploymentState.defaults,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const cancelUnfundedDeal = useCallback(
    async (dealId: string) => {
      setBusyAction(`cancel:${dealId}`);
      try {
        const deal = findDeal(dealId);
        if (appMode === "demo") {
          const txHash = fakeDemoTxHash(`cancel-${dealId}`);
          setDemoDeals((prev) =>
            prev.map((item) =>
              item.dealId === dealId
                ? {
                    ...item,
                    txHash,
                    settledOutcome: {
                      kind: "Cancelled",
                      settledAtMs: Date.now(),
                      txHash,
                      summary:
                        "Cancelled prior to funding. State-Thread NFT burned and min-ADA returned to buyer.",
                    },
                  }
                : item,
            ),
          );
          pushActivity({
            kind: "info",
            title: "Unfunded deal cancelled",
            detail: "State-Thread beacon NFT burned; min-ADA deposit returned to buyer.",
            txHash,
            isLiveTx: false,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect a Preprod wallet to cancel this deal.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const built = await escrow.cancelUnfunded(deal.parsedUtxo);
        await built.sign();
        await built.submit();
        pushActivity({
          kind: "success",
          title: "Unfunded deal cancelled on Preprod",
          detail: "State-Thread NFT burned and min-ADA returned.",
          txHash: built.txHash,
          isLiveTx: true,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Cancel deal failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [appMode, createLiveEscrowClient, findDeal, pushActivity, refreshLiveState, walletState],
  );

  const markDelivered = useCallback(
    async (dealId: string, artifactNote: string) => {
      setBusyAction(`deliver:${dealId}`);
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        const artifactDigestHex = blake2b256Hex(
          utf8ToBytes(artifactNote.trim() || `delivery:${dealId}:m${deal.datum.currentMilestone}`),
        );
        const partySecrets =
          deal.privateVault?.partySecrets ?? deriveDealPartySecrets(dealId);

        let deliveryHashHex = artifactDigestHex;
        let deliveryAttestation: MidnightAttestation | undefined;
        try {
          const committed = await engine.commitDelivery({
            dealId,
            milestoneIdx: deal.datum.currentMilestone,
            artifactDigestHex,
            sellerSecretHex: partySecrets.sellerSecretHex,
            termsHashHex: deal.datum.termsHash,
          });
          deliveryHashHex = committed.deliveryCommitmentHex;
          deliveryAttestation = committed.attestation;
        } catch {
          // Deal created outside current local Midnight session; fall back to direct artifact digest.
        }

        if (appMode === "demo") {
          const now = Date.now();
          const txHash = fakeDemoTxHash(`deliver-${dealId}`);
          setDemoDeals((prev) =>
            prev.map((item) => {
              if (item.dealId !== dealId || item.datum.status.kind !== "Funded") return item;
              return {
                ...item,
                txHash,
                datum: {
                  ...item.datum,
                  status: {
                    kind: "Funded",
                    fundedAt: item.datum.status.fundedAt,
                    deliveredAt: now,
                    deliveryHash: deliveryHashHex,
                  },
                },
                privateVault: item.privateVault
                  ? {
                      ...item.privateVault,
                      attestations: deliveryAttestation
                        ? [...item.privateVault.attestations, deliveryAttestation]
                        : item.privateVault.attestations,
                      ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                    }
                  : null,
              };
            }),
          );
          pushActivity({
            kind: "success",
            title: `Milestone ${deal.datum.currentMilestone + 1} marked delivered`,
            detail:
              "Seller party commitment authenticated; 32-byte delivery hash anchored on-chain.",
            txHash,
            isLiveTx: false,
            midnightProofStatus: deliveryAttestation?.proofStatus,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect the Seller Preprod wallet to mark delivered.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const { built } = await escrow.markDelivered(deal.parsedUtxo, deliveryHashHex);
        await built.sign();
        await built.submit();

        if (deal.privateVault && deliveryAttestation) {
          persistVault(dealId, {
            ...deal.privateVault,
            attestations: [...deal.privateVault.attestations, deliveryAttestation],
            ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
          });
        }

        pushActivity({
          kind: "success",
          title: "Delivery recorded on Preprod",
          detail: "Buyer inspection countdown is now active.",
          txHash: built.txHash,
          isLiveTx: true,
          midnightProofStatus: deliveryAttestation?.proofStatus,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Mark delivered failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      createLiveEscrowClient,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const approveMilestone = useCallback(
    async (dealId: string) => {
      setBusyAction(`approve-m:${dealId}`);
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        const activeMilestone = deal.datum.milestones[deal.datum.currentMilestone];
        if (!activeMilestone) throw new Error("No active milestone found");
        const kycResult = deal.datum.requireMidnightKyc
          ? await buildFreshKycAttestation(deal, "buyer")
          : undefined;

        if (appMode === "demo") {
          const split = calcMilestoneSplit(
            activeMilestone.amount,
            deal.datum.protocolFeeBps,
            deal.datum.broker,
          );
          const coin = describeStablecoin(deal.datum.stablecoin, deploymentState.defaults);
          const txHash = fakeDemoTxHash(`approve-m-${dealId}`);
          setDemoDeals((prev) =>
            prev.map((item) => {
              if (item.dealId !== dealId || item.datum.status.kind !== "Funded") return item;
              return {
                ...item,
                txHash,
                remainingStablecoin: item.remainingStablecoin - activeMilestone.amount,
                datum: {
                  ...item.datum,
                  currentMilestone: item.datum.currentMilestone + 1,
                  milestones: item.datum.milestones.map((m, idx) =>
                    idx === item.datum.currentMilestone ? { ...m, released: true } : m,
                  ),
                  status: {
                    kind: "Funded",
                    fundedAt: item.datum.status.fundedAt,
                    deliveredAt: null,
                    deliveryHash: null,
                  },
                },
                privateVault: item.privateVault
                  ? {
                      ...item.privateVault,
                      attestations: kycResult?.newlyProved
                        ? [...item.privateVault.attestations, kycResult.attestation]
                        : item.privateVault.attestations,
                      ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                    }
                  : null,
              };
            }),
          );
          pushActivity({
            kind: "success",
            title: `Milestone ${deal.datum.currentMilestone + 1} approved & settled`,
            detail: `Seller ${formatTokenAmount(split.sellerNet, coin.symbol)} · Treasury ${formatTokenAmount(split.protocolFee, coin.symbol)}${split.brokerFee > 0n ? ` · Broker ${formatTokenAmount(split.brokerFee, coin.symbol)}` : ""}.`,
            txHash,
            isLiveTx: false,
            midnightProofStatus: kycResult?.attestation.proofStatus,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect the Buyer Preprod wallet to approve this milestone.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const { built } = await escrow.approveMilestone(deal.parsedUtxo, {
          midnightAttestation: kycResult?.attestation,
        });
        await built.sign();
        await built.submit();

        pushActivity({
          kind: "success",
          title: `Milestone ${deal.datum.currentMilestone + 1} released on Preprod`,
          detail: "Atomic PayoutTag payouts delivered to Seller, Broker, and Fee Collector.",
          txHash: built.txHash,
          isLiveTx: true,
          midnightProofStatus: kycResult?.attestation.proofStatus,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Approve milestone failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      buildFreshKycAttestation,
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      getActiveEngine,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const approveFinal = useCallback(
    async (dealId: string) => {
      setBusyAction(`approve-final:${dealId}`);
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        const kycResult = deal.datum.requireMidnightKyc
          ? await buildFreshKycAttestation(deal, "buyer")
          : undefined;

        if (appMode === "demo") {
          const split = calcFinalSplit(
            deal.remainingStablecoin,
            deal.datum.protocolFeeBps,
            deal.datum.broker,
            deal.datum.holdbackBps,
          );
          const coin = describeStablecoin(deal.datum.stablecoin, deploymentState.defaults);
          const now = Date.now();
          const txHash = fakeDemoTxHash(`approve-final-${dealId}`);

          if (split.holdbackAmount > 0n) {
            const vestingDatum = buildHoldbackDatum({
              seller: deal.datum.seller,
              buyer: deal.datum.buyer,
              stablecoin: deal.datum.stablecoin,
              holdbackAmount: split.holdbackAmount,
              startTime: now,
              holdbackDurationMs: deal.datum.holdbackDurationMs,
            });
            setDemoHoldbacks((prev) => [
              {
                id: `${txHash}#3`,
                txHash,
                outputIndex: 3,
                datum: vestingDatum,
                currentLockedAmount: split.holdbackAmount,
                source: "demo",
                dealTitle: `Holdback from deal ${dealId.slice(0, 10)}…`,
              },
              ...prev,
            ]);
          }

          setDemoDeals((prev) =>
            prev.map((item) =>
              item.dealId === dealId
                ? {
                    ...item,
                    txHash,
                    remainingStablecoin: 0n,
                    datum: {
                      ...item.datum,
                      milestones: item.datum.milestones.map((m) => ({ ...m, released: true })),
                    },
                    privateVault: item.privateVault
                      ? {
                          ...item.privateVault,
                          attestations: kycResult?.newlyProved
                            ? [...item.privateVault.attestations, kycResult.attestation]
                            : item.privateVault.attestations,
                          ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                        }
                      : null,
                    settledOutcome: {
                      kind: "ApprovedFinal",
                      settledAtMs: now,
                      txHash,
                      summary:
                        split.holdbackAmount > 0n
                          ? `Final release settled: ${formatTokenAmount(split.immediateSeller, coin.symbol)} immediate to Seller + ${formatTokenAmount(split.holdbackAmount, coin.symbol)} locked in Linear Vesting.`
                          : `Final release settled: ${formatTokenAmount(split.immediateSeller, coin.symbol)} to Seller. Beacon NFT burned.`,
                    },
                  }
                : item,
            ),
          );

          pushActivity({
            kind: "success",
            title:
              split.holdbackAmount > 0n
                ? "Final milestone approved + Linear Vesting locked"
                : "Final milestone approved & deal closed",
            detail: `Seller immediate ${formatTokenAmount(split.immediateSeller, coin.symbol)}${split.holdbackAmount > 0n ? ` · Vesting holdback ${formatTokenAmount(split.holdbackAmount, coin.symbol)}` : ""}.`,
            txHash,
            isLiveTx: false,
            midnightProofStatus: kycResult?.attestation.proofStatus,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect the Buyer Preprod wallet to approve final release.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const { built, holdbackDatum } = await escrow.approveFinal(deal.parsedUtxo, {
          midnightAttestation: kycResult?.attestation,
        });
        await built.sign();
        await built.submit();

        pushActivity({
          kind: "success",
          title: holdbackDatum
            ? "Final release + Linear Vesting submitted on Preprod"
            : "Final release submitted on Preprod",
          detail: "Beacon NFT burned and atomic payouts dispatched.",
          txHash: built.txHash,
          isLiveTx: true,
          midnightProofStatus: kycResult?.attestation.proofStatus,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Approve final failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      buildFreshKycAttestation,
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      getActiveEngine,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const autoRelease = useCallback(
    async (dealId: string) => {
      setBusyAction(`auto-release:${dealId}`);
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        // On-chain v0.2.0 auto_release requires ACTION_KYC_COMPLIANCE whenever requireMidnightKyc is true.
        const kycResult = deal.datum.requireMidnightKyc
          ? await buildFreshKycAttestation(deal, "seller")
          : undefined;

        if (appMode === "demo") {
          const isFinal = deal.datum.currentMilestone === deal.datum.milestones.length - 1;
          const coin = describeStablecoin(deal.datum.stablecoin, deploymentState.defaults);
          const now = Date.now();
          const txHash = fakeDemoTxHash(`auto-release-${dealId}`);

          if (!isFinal) {
            const activeMilestone = deal.datum.milestones[deal.datum.currentMilestone];
            if (!activeMilestone) throw new Error("No active milestone found");
            const split = calcMilestoneSplit(
              activeMilestone.amount,
              deal.datum.protocolFeeBps,
              deal.datum.broker,
            );
            setDemoDeals((prev) =>
              prev.map((item) => {
                if (item.dealId !== dealId || item.datum.status.kind !== "Funded") return item;
                return {
                  ...item,
                  txHash,
                  remainingStablecoin: item.remainingStablecoin - activeMilestone.amount,
                  datum: {
                    ...item.datum,
                    currentMilestone: item.datum.currentMilestone + 1,
                    milestones: item.datum.milestones.map((m, idx) =>
                      idx === item.datum.currentMilestone ? { ...m, released: true } : m,
                    ),
                    status: {
                      kind: "Funded",
                      fundedAt: item.datum.status.fundedAt,
                      deliveredAt: null,
                      deliveryHash: null,
                    },
                  },
                  privateVault: item.privateVault
                    ? {
                        ...item.privateVault,
                        attestations: kycResult?.newlyProved
                          ? [...item.privateVault.attestations, kycResult.attestation]
                          : item.privateVault.attestations,
                        ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                      }
                    : null,
                };
              }),
            );
            pushActivity({
              kind: "success",
              title: `Milestone ${deal.datum.currentMilestone + 1} auto-released`,
              detail: `Inspection window elapsed. Seller ${formatTokenAmount(split.sellerNet, coin.symbol)} · Treasury ${formatTokenAmount(split.protocolFee, coin.symbol)}${deal.datum.requireMidnightKyc ? " · KYC gate verified" : ""}.`,
              txHash,
              isLiveTx: false,
              midnightProofStatus: kycResult?.attestation.proofStatus,
            });
            return;
          }

          const split = calcFinalSplit(
            deal.remainingStablecoin,
            deal.datum.protocolFeeBps,
            deal.datum.broker,
            deal.datum.holdbackBps,
          );
          if (split.holdbackAmount > 0n) {
            const vestingDatum = buildHoldbackDatum({
              seller: deal.datum.seller,
              buyer: deal.datum.buyer,
              stablecoin: deal.datum.stablecoin,
              holdbackAmount: split.holdbackAmount,
              startTime: now,
              holdbackDurationMs: deal.datum.holdbackDurationMs,
            });
            setDemoHoldbacks((prev) => [
              {
                id: `${txHash}#3`,
                txHash,
                outputIndex: 3,
                datum: vestingDatum,
                currentLockedAmount: split.holdbackAmount,
                source: "demo",
                dealTitle: `Holdback from deal ${dealId.slice(0, 10)}…`,
              },
              ...prev,
            ]);
          }
          setDemoDeals((prev) =>
            prev.map((item) =>
              item.dealId === dealId
                ? {
                    ...item,
                    txHash,
                    remainingStablecoin: 0n,
                    datum: {
                      ...item.datum,
                      milestones: item.datum.milestones.map((m) => ({ ...m, released: true })),
                    },
                    privateVault: item.privateVault
                      ? {
                          ...item.privateVault,
                          attestations: kycResult?.newlyProved
                            ? [...item.privateVault.attestations, kycResult.attestation]
                            : item.privateVault.attestations,
                          ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                        }
                      : null,
                    settledOutcome: {
                      kind: "AutoReleased",
                      settledAtMs: now,
                      txHash,
                      summary:
                        split.holdbackAmount > 0n
                          ? `Auto-released after inspection: ${formatTokenAmount(split.immediateSeller, coin.symbol)} to Seller + ${formatTokenAmount(split.holdbackAmount, coin.symbol)} locked in Linear Vesting.`
                          : `Auto-released after inspection: ${formatTokenAmount(split.immediateSeller, coin.symbol)} to Seller. Beacon NFT burned.`,
                    },
                  }
                : item,
            ),
          );
          pushActivity({
            kind: "success",
            title: "Final Auto-Release settled",
            detail: `Seller ${formatTokenAmount(split.immediateSeller, coin.symbol)}${deal.datum.requireMidnightKyc ? " · Midnight KYC gate (actionCode=1) verified" : ""}.`,
            txHash,
            isLiveTx: false,
            midnightProofStatus: kycResult?.attestation.proofStatus,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect the Seller Preprod wallet to trigger Auto-Release.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const { built } = await escrow.autoRelease(deal.parsedUtxo, {
          midnightAttestation: kycResult?.attestation,
        });
        await built.sign();
        await built.submit();

        if (deal.privateVault && kycResult?.newlyProved) {
          persistVault(dealId, {
            ...deal.privateVault,
            attestations: [...deal.privateVault.attestations, kycResult.attestation],
            ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
          });
        }

        pushActivity({
          kind: "success",
          title: "Auto-Release submitted on Preprod",
          detail: deal.datum.requireMidnightKyc
            ? "Inspection window expired; funds released with Midnight KYC attestation (actionCode=1)."
            : "Inspection window expired; funds released to Seller.",
          txHash: built.txHash,
          isLiveTx: true,
          midnightProofStatus: kycResult?.attestation.proofStatus,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Auto-Release failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      buildFreshKycAttestation,
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const encryptAndCommitEvidence = useCallback(
    async (
      deal: UnifiedDeal,
      submittedBy: "buyer" | "seller",
      payload: {
        readonly summary: string;
        readonly narrative: string;
        readonly attachmentName?: string;
      },
    ) => {
      const engine = getActiveEngine();
      const keys = deal.privateVault?.viewingKeys ?? deriveDealViewingKeys(deal.dealId).record;
      const partySecrets =
        deal.privateVault?.partySecrets ?? deriveDealPartySecrets(deal.dealId);
      const partySecretHex =
        submittedBy === "seller" ? partySecrets.sellerSecretHex : partySecrets.buyerSecretHex;

      const evidence: DisputeEvidencePayload = {
        dealId: deal.dealId,
        submittedBy,
        summary: payload.summary.trim(),
        narrative: payload.narrative.trim(),
        attachmentDigests: payload.attachmentName?.trim()
          ? [
              {
                filename: payload.attachmentName.trim(),
                sha256Hex: blake2b256Hex(
                  utf8ToBytes(`${deal.dealId}:${payload.attachmentName.trim()}:${Date.now()}`),
                ),
                mimeType: "application/pdf",
              },
            ]
          : undefined,
        submittedAtIso: new Date().toISOString(),
      };

      // Seal strictly to the Arbiter viewing key and authenticate via the submitting party's secret.
      return engine.submitDisputeEvidence({
        dealId: deal.dealId,
        evidence,
        viewingKeys: [{ role: "arbiter", viewingKeyHex: keys.arbiter }],
        partySecretHex,
        createdAtIso: evidence.submittedAtIso,
      });
    },
    [getActiveEngine],
  );

  const raiseDispute = useCallback(
    async (
      dealId: string,
      payload: {
        readonly summary: string;
        readonly narrative: string;
        readonly attachmentName?: string;
      },
    ) => {
      setBusyAction(`dispute:${dealId}`);
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        const submittedBy: "buyer" | "seller" =
          appMode === "demo"
            ? demoRole === "seller"
              ? "seller"
              : "buyer"
            : walletState.status === "connected" &&
                credentialsEqual(walletState.credential, deal.datum.seller)
              ? "seller"
              : "buyer";

        const wasDelivered =
          deal.datum.status.kind === "Funded" && deal.datum.status.deliveredAt !== null;

        let evidenceRootHex = blake2b256Hex(
          utf8ToBytes(`evidence:${dealId}:${payload.summary}:${payload.narrative}`),
        );
        let evidenceResult: Awaited<ReturnType<typeof encryptAndCommitEvidence>> | null = null;
        try {
          evidenceResult = await encryptAndCommitEvidence(deal, submittedBy, payload);
          evidenceRootHex = evidenceResult.evidenceRootHex;
        } catch {
          // If deal terms aren't in local Midnight ledger state, fall back to direct Blake2b root.
        }

        if (appMode === "demo") {
          const now = Date.now();
          const txHash = fakeDemoTxHash(`dispute-${dealId}`);
          setDemoDeals((prev) =>
            prev.map((item) => {
              if (item.dealId !== dealId) return item;
              return {
                ...item,
                txHash,
                datum: {
                  ...item.datum,
                  status: {
                    kind: "Disputed",
                    disputedAt: now,
                    raisedByBuyer: submittedBy === "buyer",
                    wasDelivered,
                    evidenceRoot: evidenceRootHex,
                  },
                },
                privateVault: item.privateVault
                  ? {
                      ...item.privateVault,
                      evidenceEnvelopes: evidenceResult
                        ? [...item.privateVault.evidenceEnvelopes, evidenceResult.envelope]
                        : item.privateVault.evidenceEnvelopes,
                      ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                    }
                  : null,
              };
            }),
          );
          setSelectedDealId(dealId);
          setActiveTab("dispute");
          pushActivity({
            kind: "info",
            title: "Dispute raised and evidence sealed for Arbiter",
            detail: wasDelivered
              ? "Post-delivery dispute (wasDelivered=true): arbiter-timeout fallback is a 50/50 split."
              : "Pre-delivery dispute (wasDelivered=false): arbiter-timeout fallback refunds 100% to Buyer.",
            txHash,
            isLiveTx: false,
            midnightProofStatus: evidenceResult?.proofStatus,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect a Buyer or Seller Preprod wallet to raise a dispute.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const { built } = await escrow.raiseDispute(deal.parsedUtxo, evidenceRootHex, {
          raisedBy: submittedBy,
        });
        await built.sign();
        await built.submit();

        if (deal.privateVault && evidenceResult) {
          persistVault(dealId, {
            ...deal.privateVault,
            evidenceEnvelopes: [...deal.privateVault.evidenceEnvelopes, evidenceResult.envelope],
            ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
          });
        }
        pushActivity({
          kind: "success",
          title: "Dispute opened on Preprod",
          detail: "Escrow frozen for Arbiter resolution with Midnight evidence_root.",
          txHash: built.txHash,
          isLiveTx: true,
          midnightProofStatus: evidenceResult?.proofStatus,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Raise dispute failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      createLiveEscrowClient,
      demoRole,
      encryptAndCommitEvidence,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const submitEvidence = useCallback(
    async (
      dealId: string,
      payload: {
        readonly summary: string;
        readonly narrative: string;
        readonly attachmentName?: string;
      },
    ) => {
      setBusyAction(`evidence:${dealId}`);
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        const submittedBy: "buyer" | "seller" =
          appMode === "demo"
            ? demoRole === "seller"
              ? "seller"
              : "buyer"
            : walletState.status === "connected" &&
                credentialsEqual(walletState.credential, deal.datum.seller)
              ? "seller"
              : "buyer";

        const evidenceResult = await encryptAndCommitEvidence(deal, submittedBy, payload);

        if (appMode === "demo") {
          setDemoDeals((prev) =>
            prev.map((item) => {
              if (item.dealId !== dealId) return item;
              const nextStatus =
                item.datum.status.kind === "Disputed"
                  ? { ...item.datum.status, evidenceRoot: evidenceResult.evidenceRootHex }
                  : item.datum.status;
              return {
                ...item,
                datum: { ...item.datum, status: nextStatus },
                privateVault: item.privateVault
                  ? {
                      ...item.privateVault,
                      evidenceEnvelopes: [
                        ...item.privateVault.evidenceEnvelopes,
                        evidenceResult.envelope,
                      ],
                      ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                    }
                  : null,
              };
            }),
          );
        } else if (deal.privateVault) {
          persistVault(dealId, {
            ...deal.privateVault,
            evidenceEnvelopes: [...deal.privateVault.evidenceEnvelopes, evidenceResult.envelope],
            ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
          });
        }

        pushActivity({
          kind: "success",
          title: "Encrypted evidence attached via Midnight",
          detail: `Party secret authenticated; sealed with AES-256-GCM for Arbiter (root ${evidenceResult.evidenceRootHex.slice(0, 12)}…).`,
          isLiveTx: false,
          midnightProofStatus: evidenceResult.proofStatus,
        });
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Evidence encryption failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: false,
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      demoRole,
      encryptAndCommitEvidence,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      walletState,
    ],
  );

  const resolveDispute = useCallback(
    async (
      dealId: string,
      params: { readonly buyerBps: number; readonly sellerBps: number; readonly rationale: string },
    ) => {
      setBusyAction(`resolve:${dealId}`);
      try {
        const engine = getActiveEngine();
        const deal = findDeal(dealId);
        if (deal.datum.status.kind !== "Disputed") {
          throw new Error("Deal must be in Disputed status to commit a verdict.");
        }

        const ruling: VerdictRuling = {
          dealId,
          buyerBps: params.buyerBps,
          sellerBps: params.sellerBps,
          rationale:
            params.rationale.trim() || "Arbitrator ruling based on sealed Midnight evidence.",
          evidenceRootHex: deal.datum.status.evidenceRoot,
          ruledAtIso: new Date().toISOString(),
        };

        const { verdictHashHex, attestation } = await buildVerdictAttestation(
          deal,
          params.buyerBps,
          params.sellerBps,
          ruling,
        );

        const split = calcDisputeSplit(
          deal.remainingStablecoin,
          deal.datum.protocolFeeBps,
          deal.datum.broker,
          params.buyerBps,
        );
        const coin = describeStablecoin(deal.datum.stablecoin, deploymentState.defaults);

        if (appMode === "demo") {
          const txHash = fakeDemoTxHash(`resolve-${dealId}`);
          setDemoDeals((prev) =>
            prev.map((item) =>
              item.dealId === dealId
                ? {
                    ...item,
                    txHash,
                    remainingStablecoin: 0n,
                    privateVault: item.privateVault
                      ? {
                          ...item.privateVault,
                          verdictRuling: ruling,
                          attestations: [...item.privateVault.attestations, attestation],
                          ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
                        }
                      : null,
                    settledOutcome: {
                      kind: "DisputeResolved",
                      settledAtMs: Date.now(),
                      txHash,
                      summary: `Arbiter verdict (${(params.buyerBps / 100).toFixed(1)}% Buyer / ${(params.sellerBps / 100).toFixed(1)}% Seller): Buyer ${formatTokenAmount(split.buyerShare, coin.symbol)}, Seller ${formatTokenAmount(split.sellerNet, coin.symbol)}, Treasury ${formatTokenAmount(split.protocolFee, coin.symbol)}.`,
                    },
                  }
                : item,
            ),
          );
          pushActivity({
            kind: "success",
            title: "Dispute resolved with Midnight Verdict Attestation",
            detail: `Arbiter commitment authenticated; actionCode=3 verified (2-of-3 Ed25519) · Buyer ${formatTokenAmount(split.buyerShare, coin.symbol)} / Seller ${formatTokenAmount(split.sellerNet, coin.symbol)}.`,
            txHash,
            isLiveTx: false,
            midnightProofStatus: attestation.proofStatus,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect the Arbiter Preprod wallet to execute resolveDispute.");
        }
        const { escrow, provider } = createLiveEscrowClient(walletState.wallet);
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

        const built = await escrow.resolveDispute(deal.parsedUtxo, {
          buyerBps: params.buyerBps,
          sellerBps: params.sellerBps,
          verdictHash: verdictHashHex,
          midnightAttestation: attestation,
          ...(arbiterAuthorizer ? { arbiterAuthorizer } : {}),
        });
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
        await built.submit();

        if (deal.privateVault) {
          persistVault(dealId, {
            ...deal.privateVault,
            verdictRuling: ruling,
            attestations: [...deal.privateVault.attestations, attestation],
            ledgerSnapshot: engine.getDealLedgerSnapshot(dealId),
          });
        }

        pushActivity({
          kind: "success",
          title: "Dispute verdict executed on Preprod",
          detail: "Midnight Gate withdraw-0 verified actionCode=3; split settled atomically.",
          txHash: built.txHash,
          isLiveTx: true,
          midnightProofStatus: attestation.proofStatus,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Resolve dispute failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      buildVerdictAttestation,
      createLiveEscrowClient,
      deploymentState,
      findDeal,
      getActiveEngine,
      persistVault,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const mutualOverride = useCallback(
    async (
      dealId: string,
      params: { readonly buyerBps: number; readonly sellerBps: number },
    ) => {
      setBusyAction(`mutual:${dealId}`);
      try {
        const deal = findDeal(dealId);
        const split = calcMutualSplit(
          deal.remainingStablecoin,
          deal.datum.protocolFeeBps,
          deal.datum.broker,
          params.buyerBps,
        );
        const coin = describeStablecoin(deal.datum.stablecoin, deploymentState.defaults);

        if (appMode === "demo") {
          const txHash = fakeDemoTxHash(`mutual-${dealId}`);
          setDemoDeals((prev) =>
            prev.map((item) =>
              item.dealId === dealId
                ? {
                    ...item,
                    txHash,
                    remainingStablecoin: 0n,
                    settledOutcome: {
                      kind: "MutualOverride",
                      settledAtMs: Date.now(),
                      txHash,
                      summary: `Buyer + Seller co-signed Mutual Override (${(params.buyerBps / 100).toFixed(1)}% / ${(params.sellerBps / 100).toFixed(1)}%): Buyer ${formatTokenAmount(split.buyerShare, coin.symbol)}, Seller ${formatTokenAmount(split.sellerNet, coin.symbol)}.`,
                    },
                  }
                : item,
            ),
          );
          pushActivity({
            kind: "success",
            title: "Mutual Override settled without Arbiter",
            detail: `Buyer ${formatTokenAmount(split.buyerShare, coin.symbol)} · Seller ${formatTokenAmount(split.sellerNet, coin.symbol)} (0% protocol fee on Buyer refund).`,
            txHash,
            isLiveTx: false,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect a Preprod wallet to build Mutual Override.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const built = await escrow.mutualOverride(deal.parsedUtxo, {
          buyerBps: params.buyerBps,
          sellerBps: params.sellerBps,
        });
        await built.sign();
        if (built.missing.length > 0) {
          setPendingPartialTx({
            dealId,
            action: "Mutual split",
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
        await built.submit();
        pushActivity({
          kind: "success",
          title: "Mutual Override submitted on Preprod",
          detail: "Co-signed settlement dispatched.",
          txHash: built.txHash,
          isLiveTx: true,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Mutual Override failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const cosignAndSubmitPartialTx = useCallback(
    async (partialTxHex: string) => {
      const cleanHex = partialTxHex.trim();
      if (!/^[0-9a-fA-F]+$/.test(cleanHex) || cleanHex.length < 40) {
        pushActivity({
          kind: "error",
          title: "Invalid partial transaction CBOR",
          detail: "Paste a valid hex-encoded partially signed Cardano transaction.",
          isLiveTx: true,
        });
        return;
      }
      if (walletState.status !== "connected") {
        pushActivity({
          kind: "error",
          title: "Wallet required",
          detail: "Connect the counterparty Preprod wallet to co-sign and submit.",
          isLiveTx: true,
        });
        return;
      }
      setBusyAction("cosign");
      try {
        const provider = createCardanoProvider(runtimeSettings.cardano);
        const builder = new TxBuilder({ network: "preprod", provider });
        const restored = await builder.fromCbor(cleanHex);
        await restored.sign({ signers: walletState.wallet });
        if (restored.missing.length > 0) {
          setPendingPartialTx({
            dealId: pendingPartialTx?.dealId ?? "cosign",
            action: pendingPartialTx?.action ?? "Co-sign transaction",
            partialTxHex: restored.partialTx,
            missingCount: restored.missing.length,
          });
          pushActivity({
            kind: "info",
            title: "Additional witness added",
            detail: `${restored.missing.length} signature(s) still missing. Copy the updated CBOR for the remaining signer.`,
            isLiveTx: true,
          });
          return;
        }
        await restored.submit();
        setPendingPartialTx(null);
        pushActivity({
          kind: "success",
          title: "Co-signed transaction submitted on Preprod",
          detail: "All required witnesses verified and transaction dispatched.",
          txHash: restored.txHash,
          isLiveTx: true,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Co-sign failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: true,
        });
      } finally {
        setBusyAction(null);
      }
    },
    [pendingPartialTx, pushActivity, refreshLiveState, runtimeSettings.cardano, walletState],
  );

  const timeoutRefund = useCallback(
    async (dealId: string) => {
      setBusyAction(`timeout:${dealId}`);
      try {
        const deal = findDeal(dealId);
        const coin = describeStablecoin(deal.datum.stablecoin, deploymentState.defaults);
        if (appMode === "demo") {
          const txHash = fakeDemoTxHash(`timeout-${dealId}`);
          setDemoDeals((prev) =>
            prev.map((item) =>
              item.dealId === dealId
                ? {
                    ...item,
                    txHash,
                    remainingStablecoin: 0n,
                    settledOutcome: {
                      kind: "TimeoutRefunded",
                      settledAtMs: Date.now(),
                      txHash,
                      summary: `Seller missed milestone ${item.datum.currentMilestone + 1} deadline. Full ${formatTokenAmount(item.remainingStablecoin, coin.symbol)} refunded to Buyer with 0% fee.`,
                    },
                  }
                : item,
            ),
          );
          pushActivity({
            kind: "success",
            title: "Timeout Refund executed",
            detail: `Returned ${formatTokenAmount(deal.remainingStablecoin, coin.symbol)} to Buyer.`,
            txHash,
            isLiveTx: false,
          });
          return;
        }

        if (walletState.status !== "connected" || !deal.parsedUtxo) {
          throw new Error("Connect the Buyer Preprod wallet to claim Timeout Refund.");
        }
        const { escrow } = createLiveEscrowClient(walletState.wallet);
        const built = await escrow.timeoutRefund(deal.parsedUtxo);
        await built.sign();
        await built.submit();
        pushActivity({
          kind: "success",
          title: "Timeout Refund submitted on Preprod",
          detail: "Full remaining balance returned to Buyer.",
          txHash: built.txHash,
          isLiveTx: true,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Timeout Refund failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const arbiterTimeoutFallback = useCallback(
    async (dealId: string) => {
      setBusyAction(`arbiter-timeout:${dealId}`);
      try {
        const deal = findDeal(dealId);
        if (deal.datum.status.kind !== "Disputed") {
          throw new Error("Deal must be in Disputed status to execute Arbiter Timeout Fallback.");
        }

        const wasDelivered = deal.datum.status.wasDelivered;
        const buyerBps = wasDelivered ? 5_000 : BPS_DENOMINATOR;
        const split = calcMutualSplit(
          deal.remainingStablecoin,
          deal.datum.protocolFeeBps,
          deal.datum.broker,
          buyerBps,
        );
        const coin = describeStablecoin(deal.datum.stablecoin, deploymentState.defaults);

        if (appMode === "demo") {
          const txHash = fakeDemoTxHash(`arbiter-timeout-${dealId}`);
          const summary = wasDelivered
            ? `Arbiter liveness timeout elapsed (post-delivery dispute, wasDelivered=true). Fair 50/50 fallback settled: Buyer ${formatTokenAmount(split.buyerShare, coin.symbol)}, Seller ${formatTokenAmount(split.sellerNet, coin.symbol)}, Treasury ${formatTokenAmount(split.protocolFee, coin.symbol)}.`
            : `Arbiter liveness timeout elapsed (pre-delivery dispute, wasDelivered=false). Full 100% refund of ${formatTokenAmount(split.buyerShare, coin.symbol)} returned to Buyer with 0% fees.`;

          setDemoDeals((prev) =>
            prev.map((item) =>
              item.dealId === dealId
                ? {
                    ...item,
                    txHash,
                    remainingStablecoin: 0n,
                    settledOutcome: {
                      kind: "ArbiterTimeoutFallback",
                      settledAtMs: Date.now(),
                      txHash,
                      summary,
                    },
                  }
                : item,
            ),
          );
          pushActivity({
            kind: "success",
            title: wasDelivered
              ? "Arbiter Timeout Fallback (50/50 split)"
              : "Arbiter Timeout Fallback (100% buyer refund)",
            detail: wasDelivered
              ? `Buyer ${formatTokenAmount(split.buyerShare, coin.symbol)} · Seller ${formatTokenAmount(split.sellerNet, coin.symbol)} (post-delivery rule).`
              : `Buyer recovered 100% (${formatTokenAmount(split.buyerShare, coin.symbol)}) with 0% fees.`,
            txHash,
            isLiveTx: false,
          });
          return;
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
        await built.sign();
        await built.submit();
        pushActivity({
          kind: "success",
          title: "Arbiter Timeout Fallback submitted on Preprod",
          detail: wasDelivered
            ? "Post-delivery 50/50 liveness fallback dispatched."
            : "Pre-delivery 100% buyer liveness refund dispatched.",
          txHash: built.txHash,
          isLiveTx: true,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Arbiter Timeout Fallback failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      createLiveEscrowClient,
      deploymentState.defaults,
      findDeal,
      pushActivity,
      refreshLiveState,
      walletState,
    ],
  );

  const claimHoldback = useCallback(
    async (holdbackId: string) => {
      setBusyAction(`vesting-claim:${holdbackId}`);
      try {
        const entry = holdbacks.find((h) => h.id === holdbackId);
        if (!entry) throw new Error("Vesting holdback not found");
        const asset = entry.datum.vesting[0];
        if (!asset) throw new Error("Vesting holdback carries no assets");

        if (appMode === "demo") {
          const now = Date.now();
          const vested = vestedQuantity(asset.total, entry.datum.startTime, entry.datum.endTime, now);
          const remainder = requiredRemainder(entry.datum, now)[0]?.total ?? 0n;
          const claimable =
            entry.currentLockedAmount > remainder
              ? entry.currentLockedAmount - remainder
              : 0n;
          if (claimable <= 0n) {
            throw new Error(
              `No additional vested tokens claimable yet (${formatUsd(vested)} vested total).`,
            );
          }

          const coin = describeStablecoin(
            { policyId: asset.policyId, assetName: asset.assetName },
            deploymentState.defaults,
          );
          const txHash = fakeDemoTxHash(`vesting-claim-${holdbackId}`);
          setDemoHoldbacks((prev) =>
            remainder === 0n
              ? prev.filter((h) => h.id !== holdbackId)
              : prev.map((h) =>
                  h.id === holdbackId
                    ? { ...h, currentLockedAmount: remainder, txHash }
                    : h,
                ),
          );
          pushActivity({
            kind: "success",
            title: `Claimed ${formatTokenAmount(claimable, coin.symbol)} from Linear Vesting`,
            detail:
              remainder === 0n
                ? "Holdback fully vested and UTxO closed."
                : `${formatTokenAmount(remainder, coin.symbol)} remains locked until ${new Date(entry.datum.endTime).toLocaleDateString()}.`,
            txHash,
            isLiveTx: false,
          });
          return;
        }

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
        await built.sign();
        await built.submit();
        pushActivity({
          kind: "success",
          title: "Linear Vesting claim submitted on Preprod",
          detail: "ContractsLibrary linear_vesting claim executed.",
          txHash: built.txHash,
          isLiveTx: true,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Vesting claim failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      deploymentState.defaults,
      holdbacks,
      pushActivity,
      refreshLiveState,
      runtimeSettings.cardano,
      walletState,
    ],
  );

  const cancelHoldback = useCallback(
    async (holdbackId: string) => {
      setBusyAction(`vesting-cancel:${holdbackId}`);
      try {
        const entry = holdbacks.find((h) => h.id === holdbackId);
        if (!entry) throw new Error("Vesting holdback not found");

        if (appMode === "demo") {
          const txHash = fakeDemoTxHash(`vesting-cancel-${holdbackId}`);
          setDemoHoldbacks((prev) => prev.filter((h) => h.id !== holdbackId));
          pushActivity({
            kind: "info",
            title: "Holdback recovery cancel simulated",
            detail: "Unclaimed holdback funds recovered by Buyer after recoveryTime.",
            txHash,
            isLiveTx: false,
          });
          return;
        }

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
        await built.sign();
        await built.submit();
        pushActivity({
          kind: "success",
          title: "Vesting recovery cancel submitted on Preprod",
          detail: "Unclaimed funds returned to locker.",
          txHash: built.txHash,
          isLiveTx: true,
        });
        void refreshLiveState();
      } catch (error) {
        pushActivity({
          kind: "error",
          title: "Vesting cancel failed",
          detail: error instanceof Error ? error.message : String(error),
          isLiveTx: appMode === "live",
        });
      } finally {
        setBusyAction(null);
      }
    },
    [
      appMode,
      holdbacks,
      pushActivity,
      refreshLiveState,
      runtimeSettings.cardano,
      walletState,
    ],
  );

  return {
    appMode,
    setAppMode,
    activeTab,
    setActiveTab,
    demoRole,
    setDemoRole,
    runtimeSettings,
    hasCustomProviderOverride,
    updateRuntimeSettings,
    resetRuntimeSettings,
    deploymentState,
    protocolConfig,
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
    busyAction,
    chainError,
    activityLog,
    dismissActivity,
    refreshLiveState,
    resetDemoSandbox: initializeDemoSandbox,
    mintFaucet,
    createDeal,
    fundDeal,
    cancelUnfundedDeal,
    markDelivered,
    approveMilestone,
    approveFinal,
    autoRelease,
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
