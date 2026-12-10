import {
  type AssetClass,
  type Credential,
  type EscrowDeployment,
  getTestStablecoinInfo,
  getVestingScriptInfo,
  hasBundledBlueprint,
  type MultisigArbiterDeploymentRecord,
  OFFICIAL_MAINNET_USDCX,
  OFFICIAL_MAINNET_USDM,
  OFFICIAL_PREPROD_USDCX,
  type SeedUtxo,
  type SmartWalletDeploymentRecord,
  type StablecoinDescriptor,
  TEST_STABLECOIN_ASSET_NAME,
} from "3scrow-off-chain";

export const FALLBACK_TUSDCX_POLICY_ID =
  "8f8c28a5d79c3e71bc10584827486ffc6282dfa2e4791d73b27dcfb7";

export const DEFAULT_DEPLOYMENT_MANIFEST_URL = "/preprod.deployment.json";

export interface PreDeployDefaults {
  readonly officialUsdcx: StablecoinDescriptor;
  readonly testUsdcx: StablecoinDescriptor;
  readonly vesting: {
    readonly scriptHash: string;
    readonly address: string;
  };
}

export type DeploymentLoadState =
  | {
      readonly status: "loaded";
      readonly deployment: EscrowDeployment;
      readonly sourceUrl: string;
      readonly defaults: PreDeployDefaults;
    }
  | {
      readonly status: "pre-deploy";
      readonly reason: string;
      readonly sourceUrl: string;
      readonly defaults: PreDeployDefaults;
    };

export function getPreDeployDefaults(): PreDeployDefaults {
  const vestingInfo = getVestingScriptInfo(0);
  let testUsdcx: StablecoinDescriptor = {
    symbol: "tUSDCx",
    name: "3scrow Test USDCx Faucet",
    policyId: FALLBACK_TUSDCX_POLICY_ID,
    assetName: TEST_STABLECOIN_ASSET_NAME,
    decimals: 6,
    network: "testnet",
    unit: FALLBACK_TUSDCX_POLICY_ID + TEST_STABLECOIN_ASSET_NAME,
  };

  if (hasBundledBlueprint()) {
    try {
      testUsdcx = getTestStablecoinInfo().descriptor;
    } catch {
      // Keep deterministic fallback descriptor if bundled blueprint fails to decode.
    }
  }

  return {
    officialUsdcx: OFFICIAL_PREPROD_USDCX,
    testUsdcx,
    vesting: {
      scriptHash: vestingInfo.scriptHash,
      address: vestingInfo.address,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseSeedUtxo(raw: unknown): SeedUtxo | null {
  if (!isRecord(raw)) return null;
  if (!isNonEmptyString(raw.txHash)) return null;
  if (
    typeof raw.outputIndex !== "number" ||
    !Number.isInteger(raw.outputIndex) ||
    raw.outputIndex < 0
  ) {
    return null;
  }
  return { txHash: raw.txHash, outputIndex: raw.outputIndex };
}

function parseCredential(raw: unknown): Credential | null {
  if (!isRecord(raw)) return null;
  if ((raw.kind !== "key" && raw.kind !== "script") || !isNonEmptyString(raw.hash)) {
    return null;
  }
  return { kind: raw.kind, hash: raw.hash };
}

function parseAssetClass(raw: unknown): AssetClass | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.policyId !== "string" || typeof raw.assetName !== "string") return null;
  return { policyId: raw.policyId, assetName: raw.assetName };
}

function parseSmartWalletRecord(raw: unknown): SmartWalletDeploymentRecord | null {
  if (!isRecord(raw)) return null;
  const walletSettingsSeedUtxo = parseSeedUtxo(raw.walletSettingsSeedUtxo);
  const walletSeedUtxo = parseSeedUtxo(raw.walletSeedUtxo);
  const admin = parseCredential(raw.admin);
  if (!walletSettingsSeedUtxo || !walletSeedUtxo || !admin) return null;
  if (
    !isNonEmptyString(raw.walletSettingsPolicyId) ||
    !isNonEmptyString(raw.walletSettingsAddress) ||
    !isNonEmptyString(raw.walletTokenName) ||
    !isNonEmptyString(raw.walletPolicyId) ||
    !isNonEmptyString(raw.walletAddress) ||
    !Array.isArray(raw.members) ||
    !raw.members.every(isNonEmptyString) ||
    typeof raw.threshold !== "number"
  ) {
    return null;
  }
  return {
    walletSettingsSeedUtxo,
    walletSettingsPolicyId: raw.walletSettingsPolicyId,
    walletSettingsAddress: raw.walletSettingsAddress,
    walletSeedUtxo,
    walletTokenName: raw.walletTokenName,
    walletPolicyId: raw.walletPolicyId,
    walletAddress: raw.walletAddress,
    admin,
    members: [...raw.members],
    threshold: raw.threshold,
    ...(typeof raw.lovelaceSpendingLimit === "number"
      ? { lovelaceSpendingLimit: raw.lovelaceSpendingLimit }
      : {}),
    ...(typeof raw.spendingWindowMs === "number"
      ? { spendingWindowMs: raw.spendingWindowMs }
      : {}),
  };
}

function parseMultisigArbiterRecord(raw: unknown): MultisigArbiterDeploymentRecord | null {
  if (!isRecord(raw)) return null;
  if (
    !Array.isArray(raw.members) ||
    raw.members.length === 0 ||
    !raw.members.every(isNonEmptyString) ||
    typeof raw.threshold !== "number" ||
    !Number.isInteger(raw.threshold) ||
    raw.threshold < 1 ||
    raw.threshold > raw.members.length ||
    (raw.networkId !== 0 && raw.networkId !== 1) ||
    !isNonEmptyString(raw.scriptHash) ||
    !isNonEmptyString(raw.rewardAddress) ||
    typeof raw.registered !== "boolean"
  ) {
    return null;
  }
  const referenceScriptUtxo =
    raw.referenceScriptUtxo !== undefined
      ? parseSeedUtxo(raw.referenceScriptUtxo)
      : undefined;
  if (raw.referenceScriptUtxo !== undefined && referenceScriptUtxo === null) {
    return null;
  }
  return {
    members: [...raw.members],
    threshold: raw.threshold,
    networkId: raw.networkId,
    scriptHash: raw.scriptHash,
    rewardAddress: raw.rewardAddress,
    registered: raw.registered,
    ...(referenceScriptUtxo ? { referenceScriptUtxo } : {}),
  };
}

/**
 * Validate a raw JSON payload against the canonical v0.2.0 `EscrowDeployment` schema.
 * Returns `null` for placeholder manifests (`{ deployed: false }`) or incomplete deployments.
 */
export function parseEscrowDeployment(raw: unknown): EscrowDeployment | null {
  if (!isRecord(raw)) return null;
  if (raw.deployed === false) return null;

  const network = raw.network;
  if (
    network !== "preprod" &&
    network !== "preview" &&
    network !== "mainnet" &&
    network !== "devnet"
  ) {
    return null;
  }
  const networkId = raw.networkId;
  if (networkId !== 0 && networkId !== 1) return null;

  if (
    !isRecord(raw.settings) ||
    !isRecord(raw.escrowVault) ||
    !isRecord(raw.midnightGate) ||
    !isRecord(raw.vesting) ||
    !isRecord(raw.stablecoins)
  ) {
    return null;
  }

  const settingsSeed = parseSeedUtxo(raw.settings.seedUtxo);
  const settingsAuth = parseCredential(raw.settings.authCredential);
  if (
    !settingsSeed ||
    !settingsAuth ||
    typeof raw.settings.applyDelay !== "number" ||
    !isNonEmptyString(raw.settings.policyId) ||
    typeof raw.settings.tokenName !== "string" ||
    !isNonEmptyString(raw.settings.address)
  ) {
    return null;
  }

  if (
    !isNonEmptyString(raw.escrowVault.scriptHash) ||
    !isNonEmptyString(raw.escrowVault.policyId) ||
    !isNonEmptyString(raw.escrowVault.address)
  ) {
    return null;
  }
  const escrowRef =
    raw.escrowVault.referenceScriptUtxo !== undefined
      ? parseSeedUtxo(raw.escrowVault.referenceScriptUtxo)
      : undefined;
  if (raw.escrowVault.referenceScriptUtxo !== undefined && escrowRef === null) {
    return null;
  }

  if (
    !Array.isArray(raw.midnightGate.attestorPks) ||
    raw.midnightGate.attestorPks.length === 0 ||
    !raw.midnightGate.attestorPks.every(isNonEmptyString) ||
    typeof raw.midnightGate.threshold !== "number" ||
    (raw.midnightGate.networkId !== 0 && raw.midnightGate.networkId !== 1) ||
    !isNonEmptyString(raw.midnightGate.escrowScriptHash) ||
    !isNonEmptyString(raw.midnightGate.scriptHash) ||
    !isNonEmptyString(raw.midnightGate.rewardAddress) ||
    typeof raw.midnightGate.registered !== "boolean"
  ) {
    return null;
  }
  const gateRef =
    raw.midnightGate.referenceScriptUtxo !== undefined
      ? parseSeedUtxo(raw.midnightGate.referenceScriptUtxo)
      : undefined;
  if (raw.midnightGate.referenceScriptUtxo !== undefined && gateRef === null) {
    return null;
  }

  const multisigArbiter =
    raw.multisigArbiter !== undefined
      ? parseMultisigArbiterRecord(raw.multisigArbiter)
      : undefined;
  if (raw.multisigArbiter !== undefined && multisigArbiter === null) {
    return null;
  }

  if (!isNonEmptyString(raw.vesting.scriptHash) || !isNonEmptyString(raw.vesting.address)) {
    return null;
  }

  if (
    !isNonEmptyString(raw.feeCollectorAddress) ||
    !isNonEmptyString(raw.refScriptHolderAddress)
  ) {
    return null;
  }

  const treasuryWallet = parseSmartWalletRecord(raw.treasuryWallet);
  if (!treasuryWallet) return null;

  const arbiterPanel =
    raw.arbiterPanel !== undefined ? parseSmartWalletRecord(raw.arbiterPanel) : undefined;
  if (raw.arbiterPanel !== undefined && arbiterPanel === null) return null;

  const officialUsdcx = parseAssetClass(raw.stablecoins.officialUsdcx);
  const testUsdcx = parseAssetClass(raw.stablecoins.testUsdcx);
  if (!officialUsdcx || !testUsdcx) return null;

  const rawTxHashes = isRecord(raw.txHashes) ? raw.txHashes : {};
  const txHashes: EscrowDeployment["txHashes"] = {
    ...(isNonEmptyString(rawTxHashes.treasurySettingsLaunch)
      ? { treasurySettingsLaunch: rawTxHashes.treasurySettingsLaunch }
      : {}),
    ...(isNonEmptyString(rawTxHashes.treasuryWalletMint)
      ? { treasuryWalletMint: rawTxHashes.treasuryWalletMint }
      : {}),
    ...(isNonEmptyString(rawTxHashes.protocolSettingsLaunch)
      ? { protocolSettingsLaunch: rawTxHashes.protocolSettingsLaunch }
      : {}),
    ...(isNonEmptyString(rawTxHashes.midnightGateRegister)
      ? { midnightGateRegister: rawTxHashes.midnightGateRegister }
      : {}),
    ...(isNonEmptyString(rawTxHashes.multisigArbiterRegister)
      ? { multisigArbiterRegister: rawTxHashes.multisigArbiterRegister }
      : {}),
    ...(isNonEmptyString(rawTxHashes.escrowRefScriptDeploy)
      ? { escrowRefScriptDeploy: rawTxHashes.escrowRefScriptDeploy }
      : {}),
    ...(isNonEmptyString(rawTxHashes.midnightGateRefScriptDeploy)
      ? { midnightGateRefScriptDeploy: rawTxHashes.midnightGateRefScriptDeploy }
      : {}),
    ...(isNonEmptyString(rawTxHashes.multisigArbiterRefScriptDeploy)
      ? { multisigArbiterRefScriptDeploy: rawTxHashes.multisigArbiterRefScriptDeploy }
      : {}),
    ...(isNonEmptyString(rawTxHashes.testStablecoinMint)
      ? { testStablecoinMint: rawTxHashes.testStablecoinMint }
      : {}),
  };

  return {
    network,
    networkId,
    settings: {
      seedUtxo: settingsSeed,
      authCredential: settingsAuth,
      applyDelay: raw.settings.applyDelay,
      policyId: raw.settings.policyId,
      tokenName: raw.settings.tokenName,
      address: raw.settings.address,
    },
    escrowVault: {
      scriptHash: raw.escrowVault.scriptHash,
      policyId: raw.escrowVault.policyId,
      address: raw.escrowVault.address,
      ...(escrowRef ? { referenceScriptUtxo: escrowRef } : {}),
    },
    midnightGate: {
      attestorPks: [...raw.midnightGate.attestorPks],
      threshold: raw.midnightGate.threshold,
      networkId: raw.midnightGate.networkId,
      escrowScriptHash: raw.midnightGate.escrowScriptHash,
      scriptHash: raw.midnightGate.scriptHash,
      rewardAddress: raw.midnightGate.rewardAddress,
      registered: raw.midnightGate.registered,
      ...(gateRef ? { referenceScriptUtxo: gateRef } : {}),
    },
    ...(multisigArbiter ? { multisigArbiter } : {}),
    vesting: {
      scriptHash: raw.vesting.scriptHash,
      address: raw.vesting.address,
    },
    feeCollectorAddress: raw.feeCollectorAddress,
    refScriptHolderAddress: raw.refScriptHolderAddress,
    treasuryWallet,
    ...(arbiterPanel ? { arbiterPanel } : {}),
    stablecoins: {
      officialUsdcx,
      testUsdcx,
    },
    txHashes,
    deployedAtIso: isNonEmptyString(raw.deployedAtIso)
      ? raw.deployedAtIso
      : new Date(0).toISOString(),
  };
}

export async function loadDeploymentManifest(
  url = DEFAULT_DEPLOYMENT_MANIFEST_URL,
  fetchFn: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<DeploymentLoadState> {
  const defaults = getPreDeployDefaults();
  try {
    const response = await fetchFn(url, { cache: "no-store" });
    if (!response.ok) {
      return {
        status: "pre-deploy",
        reason: `Manifest ${url} returned HTTP ${response.status}`,
        sourceUrl: url,
        defaults,
      };
    }
    const raw: unknown = await response.json();
    const deployment = parseEscrowDeployment(raw);
    if (deployment === null) {
      return {
        status: "pre-deploy",
        reason:
          "Awaiting Preprod deployment sync (copy deployments/preprod.json to frontend/public/preprod.deployment.json)",
        sourceUrl: url,
        defaults,
      };
    }
    return {
      status: "loaded",
      deployment,
      sourceUrl: url,
      defaults,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      status: "pre-deploy",
      reason: `Unable to load ${url}: ${reason}`,
      sourceUrl: url,
      defaults,
    };
  }
}

export function describeStablecoin(
  asset: AssetClass,
  defaults: PreDeployDefaults,
): { symbol: string; name: string; decimals: number } {
  const policy = asset.policyId.toLowerCase();
  const name = asset.assetName.toLowerCase();

  if (
    policy === defaults.testUsdcx.policyId.toLowerCase() &&
    name === defaults.testUsdcx.assetName.toLowerCase()
  ) {
    return { symbol: "tUSDCx", name: "3scrow Test USDCx (Preprod Faucet)", decimals: 6 };
  }
  if (
    policy === OFFICIAL_PREPROD_USDCX.policyId.toLowerCase() &&
    name === OFFICIAL_PREPROD_USDCX.assetName.toLowerCase()
  ) {
    return { symbol: "USDCx", name: "Circle xReserve USDCx (Preprod)", decimals: 6 };
  }
  if (
    policy === OFFICIAL_MAINNET_USDCX.policyId.toLowerCase() &&
    name === OFFICIAL_MAINNET_USDCX.assetName.toLowerCase()
  ) {
    return { symbol: "USDCx", name: "Circle xReserve USDCx (Mainnet)", decimals: 6 };
  }
  if (
    policy === OFFICIAL_MAINNET_USDM.policyId.toLowerCase() &&
    name === OFFICIAL_MAINNET_USDM.assetName.toLowerCase()
  ) {
    return { symbol: "USDM", name: "Moneta USDM", decimals: 6 };
  }
  return {
    symbol: "USD-NA",
    name: `${asset.policyId.slice(0, 8)}…`,
    decimals: 6,
  };
}
