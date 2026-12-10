import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { toMeshUtxo, TxBuilder } from "@meshsdk/core";
import { deriveDeterministicAttestorKeyPairs } from "3scrow-midnight";

import {
  DEFAULT_TREASURY_TOKEN_NAME,
  launchSmartWalletConfig,
  ManagedSmartWallet,
  mintSmartWallet,
} from "./arbiter-panel.js";
import { deployReferenceScript, deriveEscrowScripts } from "./escrow.js";
import {
  deriveMidnightGate,
  isMidnightGateRegistered,
  registerMidnightGate,
} from "./midnight-gate.js";
import {
  createWalletFromEnv,
  DEFAULT_DEPLOYMENT_PATH,
  type EscrowEnv,
  loadEnv,
  loadEscrowDeployment,
  resolveNetwork,
  saveEscrowDeployment,
  signAndSubmit,
  topupOnDevnet,
  waitForTx,
} from "./node.js";
import {
  findSettingsUtxo,
  launchProtocolSettings,
  settingsRefFor,
} from "./settings.js";
import {
  getTestStablecoinInfo,
  mintTestStablecoin,
  OFFICIAL_PREPROD_USDCX,
} from "./stablecoin-faucet.js";
import {
  credentialFromAddress,
  type EscrowConfig,
  type EscrowDeployment,
  hasBundledBlueprint,
  type SmartWalletDeploymentRecord,
} from "./types.js";
import { getVestingScriptInfo } from "./vesting-holdback.js";

const DEFAULT_PROTOCOL_FEE_BPS = 40;
const DEFAULT_MIN_INSPECTION_MS = 60_000;
const DEFAULT_DISPUTE_TIMEOUT_MS = 604_800_000;
const DEFAULT_TREASURY_SPENDING_LIMIT_LOVELACE = 500_000_000;
const DEFAULT_DEMO_TUSDCX_MINT = 100_000_000_000n;

export type DeployPreprodOptions = {
  env?: EscrowEnv;
  deploymentPath?: string;
  protocolFeeBps?: number;
  minInspectionMs?: number;
  disputeTimeoutMs?: number;
  applyDelayMs?: number;
  demoMintAmount?: bigint;
  attestorCount?: number;
  attestorThreshold?: number;
  /** Address that holds CIP-33 reference script UTxOs (defaults to Treasury SmartWallet address so deployer txs never spend them). */
  refScriptHolderAddress?: string;
};

export function formatDeploymentMarkdown(deployment: EscrowDeployment): string {
  const rows: Array<[string, string]> = [
    ["Network", `${deployment.network} (networkId=${deployment.networkId})`],
    ["Protocol Settings Policy", `\`${deployment.settings.policyId}\``],
    ["Protocol Settings Address", `\`${deployment.settings.address}\``],
    ["Escrow Vault Policy / Script Hash", `\`${deployment.escrowVault.policyId}\``],
    ["Escrow Vault Address", `\`${deployment.escrowVault.address}\``],
    [
      "Escrow Vault CIP-33 Ref Script",
      deployment.escrowVault.referenceScriptUtxo
        ? `\`${deployment.escrowVault.referenceScriptUtxo.txHash}#${deployment.escrowVault.referenceScriptUtxo.outputIndex}\``
        : "inline",
    ],
    ["Midnight Gate Script Hash", `\`${deployment.midnightGate.scriptHash}\``],
    ["Midnight Gate Reward Address", `\`${deployment.midnightGate.rewardAddress}\``],
    ["Midnight Gate Registered", deployment.midnightGate.registered ? "Yes" : "No"],
    [
      "Midnight Gate CIP-33 Ref Script",
      deployment.midnightGate.referenceScriptUtxo
        ? `\`${deployment.midnightGate.referenceScriptUtxo.txHash}#${deployment.midnightGate.referenceScriptUtxo.outputIndex}\``
        : "inline",
    ],
    ["Linear Vesting Script Hash", `\`${deployment.vesting.scriptHash}\``],
    ["Linear Vesting Address", `\`${deployment.vesting.address}\``],
    ["Fee Treasury SmartWallet Policy", `\`${deployment.treasuryWallet.walletPolicyId}\``],
    ["Fee Treasury SmartWallet Address", `\`${deployment.treasuryWallet.walletAddress}\``],
    [
      "Allowlisted Official USDCx",
      `\`${deployment.stablecoins.officialUsdcx.policyId}.${deployment.stablecoins.officialUsdcx.assetName}\``,
    ],
    [
      "Allowlisted Test tUSDCx",
      `\`${deployment.stablecoins.testUsdcx.policyId}.${deployment.stablecoins.testUsdcx.assetName}\``,
    ],
    ["Treasury Settings Launch Tx", deployment.txHashes.treasurySettingsLaunch ?? "reused"],
    ["Treasury SmartWallet Mint Tx", deployment.txHashes.treasuryWalletMint ?? "reused"],
    ["Protocol Settings Launch Tx", deployment.txHashes.protocolSettingsLaunch ?? "reused"],
    ["Midnight Gate Register Tx", deployment.txHashes.midnightGateRegister ?? "already registered"],
    ["Demo tUSDCx Faucet Mint Tx", deployment.txHashes.testStablecoinMint ?? "skipped"],
  ];

  const lines = [
    "| Component | Identifier / Status |",
    "| --- | --- |",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
  ];
  return lines.join("\n");
}

/**
 * Idempotent Preprod (or devnet) bootstrapper:
 * 1. Deploys Protocol Fee Treasury (`ContractsLibrary` `SmartWallet` with spending limit)
 * 2. Launches `ProtocolSettings` (`settings_typed`, allowlisting Preprod `USDCx` + `tUSDCx`)
 * 3. Registers `midnight_gate` stake credential on-chain (Conway `RegisterCredential`)
 * 4. Mints demo `tUSDCx` to deployer wallet if balance is below target
 * 5. Writes `deployments/preprod.json` atomically
 */
export async function deployPreprod(
  options: DeployPreprodOptions = {},
): Promise<EscrowDeployment> {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first.");
  }

  let env = options.env;
  if (!env) {
    const loaded = loadEnv();
    if (!loaded.ok) {
      throw new Error(
        `Missing environment variables: ${loaded.missing.join(", ")}. See .env.example.`,
      );
    }
    env = loaded.env;
  }

  const networkLabel = env.provider.kind === "yaci" ? "devnet" : env.network;
  const deploymentPath =
    options.deploymentPath ??
    (networkLabel === "preprod"
      ? DEFAULT_DEPLOYMENT_PATH
      : `deployments/${networkLabel}.json`);

  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const deployerAddress = await wallet.getChangeAddress();
  const deployerCred = credentialFromAddress(deployerAddress);
  if (deployerCred.kind !== "key") {
    throw new Error("Deployer wallet must use a payment key address");
  }

  if (await topupOnDevnet(provider, deployerAddress, "10000")) {
    await topupOnDevnet(provider, deployerAddress, "10");
  }

  const existing = loadEscrowDeployment(deploymentPath);
  const txHashes: EscrowDeployment["txHashes"] = { ...(existing?.txHashes ?? {}) };

  let treasuryWallet: SmartWalletDeploymentRecord | null = null;
  if (existing?.treasuryWallet) {
    const managed = new ManagedSmartWallet({
      provider,
      wallet,
      network,
      deployment: existing.treasuryWallet,
    });
    if ((await managed.fetchWalletUtxo()) !== undefined) {
      treasuryWallet = existing.treasuryWallet;
    }
  }

  if (treasuryWallet === null) {
    const configLaunch = await launchSmartWalletConfig({
      provider,
      wallet,
      network,
      members: [deployerCred.hash],
      threshold: 1,
      admin: deployerCred,
    });
    txHashes.treasurySettingsLaunch = await signAndSubmit(configLaunch.built);
    await waitForTx(provider, txHashes.treasurySettingsLaunch, deployerAddress);

    const minted = await mintSmartWallet({
      provider,
      wallet,
      network,
      walletSettingsSeedUtxo: configLaunch.walletSettingsSeedUtxo,
      members: [deployerCred.hash],
      threshold: 1,
      admin: deployerCred,
      walletTokenName: DEFAULT_TREASURY_TOKEN_NAME,
      lovelaceSpendingLimit: DEFAULT_TREASURY_SPENDING_LIMIT_LOVELACE,
    });
    txHashes.treasuryWalletMint = await signAndSubmit(minted.built);
    await waitForTx(provider, txHashes.treasuryWalletMint, deployerAddress);
    treasuryWallet = minted.deployment;
  }

  const vestingInfo = getVestingScriptInfo(env.networkId);
  const testStablecoin = getTestStablecoinInfo();
  const attestorCount = options.attestorCount ?? 3;
  const attestorThreshold = options.attestorThreshold ?? 2;
  const attestors = deriveDeterministicAttestorKeyPairs(attestorCount, env.attestorSeed);
  const attestorPks = attestors.map((a) => a.publicKeyHex);

  let settingsRecord = existing?.settings;
  let settingsLive = false;
  if (settingsRecord) {
    const existingSettingsUtxo = await findSettingsUtxo(provider, {
      policyId: settingsRecord.policyId,
      tokenName: settingsRecord.tokenName,
      address: settingsRecord.address,
    });
    settingsLive = existingSettingsUtxo !== undefined;
  }

  let escrowScripts = settingsRecord
    ? deriveEscrowScripts(settingsRecord, env.networkId)
    : null;
  let midnightGateInfo =
    escrowScripts && existing?.midnightGate
      ? deriveMidnightGate({
          attestorPks: existing.midnightGate.attestorPks,
          threshold: existing.midnightGate.threshold,
          networkId: env.networkId,
          escrowScriptHash: escrowScripts.scriptHash,
        })
      : null;

  if (!settingsLive || !settingsRecord || !escrowScripts || !midnightGateInfo) {
    const builder = new TxBuilder({ network, provider });
    const { utxos } = await builder.readPayer(wallet);
    const seedRaw =
      utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
      utxos[0];
    if (seedRaw === undefined) {
      throw new Error("Deployer wallet has no UTxOs to seed ProtocolSettings");
    }
    const seedUtxo = toMeshUtxo(seedRaw);
    const applyDelay = options.applyDelayMs ?? 0;

    // Precompute deterministic policy & script hashes from the selected seed UTxO
    // so Settings, escrow_vault, and midnight_gate bind atomically in one launch tx.
    const predictedRef = settingsRefFor(
      {
        seedUtxo: {
          txHash: seedUtxo.input.txHash,
          outputIndex: seedUtxo.input.outputIndex,
        },
        authCredential: deployerCred,
        applyDelay,
      },
      env.networkId,
    );
    escrowScripts = deriveEscrowScripts(predictedRef, env.networkId);
    midnightGateInfo = deriveMidnightGate({
      attestorPks,
      threshold: attestorThreshold,
      networkId: env.networkId,
      escrowScriptHash: escrowScripts.scriptHash,
    });

    const initialConfig: EscrowConfig = {
      paused: false,
      protocolFeeBps: options.protocolFeeBps ?? DEFAULT_PROTOCOL_FEE_BPS,
      feeTreasury: treasuryWallet.walletAddress,
      allowedStablecoins: [
        {
          policyId: OFFICIAL_PREPROD_USDCX.policyId,
          assetName: OFFICIAL_PREPROD_USDCX.assetName,
        },
        {
          policyId: testStablecoin.descriptor.policyId,
          assetName: testStablecoin.descriptor.assetName,
        },
      ],
      midnightGate: midnightGateInfo.credential,
      minInspectionMs: options.minInspectionMs ?? DEFAULT_MIN_INSPECTION_MS,
      disputeTimeoutMs: options.disputeTimeoutMs ?? DEFAULT_DISPUTE_TIMEOUT_MS,
      vestingScriptHash: vestingInfo.scriptHash,
    };

    const launched = await launchProtocolSettings({
      provider,
      wallet,
      network,
      config: initialConfig,
      applyDelay,
      authCredential: deployerCred,
      seedUtxo,
    });
    txHashes.protocolSettingsLaunch = await signAndSubmit(launched.built);
    await waitForTx(provider, txHashes.protocolSettingsLaunch, deployerAddress);

    settingsRecord = {
      seedUtxo: launched.deployment.seedUtxo,
      authCredential: launched.deployment.authCredential,
      applyDelay: launched.deployment.applyDelay,
      policyId: launched.ref.policyId,
      tokenName: launched.ref.tokenName,
      address: launched.ref.address,
    };
  }

  let registered = await isMidnightGateRegistered(
    provider,
    midnightGateInfo.rewardAddress,
  );
  if (!registered) {
    const regTx = await registerMidnightGate({
      provider,
      wallet,
      network,
      gateScript: midnightGateInfo.script,
    });
    txHashes.midnightGateRegister = await signAndSubmit(regTx);
    await waitForTx(provider, txHashes.midnightGateRegister, deployerAddress);
    registered = true;
  }

  const refHolderAddress =
    options.refScriptHolderAddress ?? treasuryWallet.walletAddress;

  const refStillUnspent = async (ref?: { txHash: string; outputIndex: number }) => {
    if (!ref) return false;
    try {
      const utxos = await provider.fetchAddressUTxOs(refHolderAddress);
      return utxos.some(
        (u) => u.input.txHash === ref.txHash && u.input.outputIndex === ref.outputIndex,
      );
    } catch {
      return false;
    }
  };

  let escrowRefScript = existing?.escrowVault.referenceScriptUtxo;
  if (!(await refStillUnspent(escrowRefScript))) {
    const deployedRef = await deployReferenceScript({
      provider,
      wallet,
      network,
      script: escrowScripts.script,
      holderAddress: refHolderAddress,
    });
    txHashes.escrowRefScriptDeploy = await signAndSubmit(deployedRef.built);
    await waitForTx(provider, txHashes.escrowRefScriptDeploy, refHolderAddress);
    escrowRefScript = {
      txHash: txHashes.escrowRefScriptDeploy,
      outputIndex: deployedRef.outputIndex,
    };
  }

  let gateRefScript = existing?.midnightGate.referenceScriptUtxo;
  if (!(await refStillUnspent(gateRefScript))) {
    const deployedGateRef = await deployReferenceScript({
      provider,
      wallet,
      network,
      script: midnightGateInfo.script,
      holderAddress: refHolderAddress,
    });
    txHashes.midnightGateRefScriptDeploy = await signAndSubmit(deployedGateRef.built);
    await waitForTx(provider, txHashes.midnightGateRefScriptDeploy, refHolderAddress);
    gateRefScript = {
      txHash: txHashes.midnightGateRefScriptDeploy,
      outputIndex: deployedGateRef.outputIndex,
    };
  }

  const demoMintAmount = options.demoMintAmount ?? DEFAULT_DEMO_TUSDCX_MINT;
  if (demoMintAmount > 0n) {
    const walletUtxos = await provider.fetchAddressUTxOs(deployerAddress);
    let currentBalance = 0n;
    for (const u of walletUtxos) {
      for (const a of u.output.amount) {
        if (a.unit === testStablecoin.descriptor.unit) {
          currentBalance += BigInt(a.quantity);
        }
      }
    }
    if (currentBalance < demoMintAmount) {
      const minted = await mintTestStablecoin({
        provider,
        wallet,
        network,
        amount: demoMintAmount,
      });
      txHashes.testStablecoinMint = await signAndSubmit(minted.built);
      await waitForTx(provider, txHashes.testStablecoinMint, deployerAddress);
    }
  }

  const deployment: EscrowDeployment = {
    network: networkLabel,
    networkId: env.networkId,
    settings: settingsRecord,
    escrowVault: {
      scriptHash: escrowScripts.scriptHash,
      policyId: escrowScripts.policyId,
      address: escrowScripts.address,
      referenceScriptUtxo: escrowRefScript,
    },
    midnightGate: {
      attestorPks: [...midnightGateInfo.params.attestorPks],
      threshold: midnightGateInfo.params.threshold,
      networkId: midnightGateInfo.params.networkId,
      escrowScriptHash: midnightGateInfo.params.escrowScriptHash,
      scriptHash: midnightGateInfo.scriptHash,
      rewardAddress: midnightGateInfo.rewardAddress,
      registered,
      referenceScriptUtxo: gateRefScript,
    },
    vesting: {
      scriptHash: vestingInfo.scriptHash,
      address: vestingInfo.address,
    },
    treasuryWallet,
    stablecoins: {
      officialUsdcx: {
        policyId: OFFICIAL_PREPROD_USDCX.policyId,
        assetName: OFFICIAL_PREPROD_USDCX.assetName,
      },
      testUsdcx: {
        policyId: testStablecoin.descriptor.policyId,
        assetName: testStablecoin.descriptor.assetName,
      },
    },
    txHashes,
    deployedAtIso: new Date().toISOString(),
  };

  saveEscrowDeployment(deployment, deploymentPath);
  return deployment;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  deployPreprod()
    .then((deployment) => {
      console.log("\n3scrow deployment complete.\n");
      console.log(formatDeploymentMarkdown(deployment));
      console.log("");
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
