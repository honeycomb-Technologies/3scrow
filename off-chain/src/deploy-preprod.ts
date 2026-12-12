import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { toMeshUtxo, TxBuilder } from "@meshsdk/core";
import { deriveDeterministicAttestorKeyPairs } from "3scrow-midnight";

import {
  DEFAULT_TREASURY_TOKEN_NAME,
  deriveMultisigArbiter,
  isMultisigArbiterRegistered,
  launchSmartWalletConfig,
  ManagedSmartWallet,
  mintSmartWallet,
  registerMultisigArbiter,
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
  normalizeHex,
  type SeedUtxo,
  type SmartWalletDeploymentRecord,
} from "./types.js";
import { getVestingScriptInfo } from "./vesting-holdback.js";

const DEFAULT_PROTOCOL_FEE_BPS = 40;
const DEFAULT_MIN_INSPECTION_MS = 60_000;
const DEFAULT_DISPUTE_TIMEOUT_MS = 604_800_000;
const DEFAULT_TREASURY_SPENDING_LIMIT_LOVELACE = 500_000_000;
const DEFAULT_DEMO_TUSDCX_MINT = 100_000_000_000n;

export const DEFAULT_PREPROD_APPLY_DELAY_MS = 60_000;
export const DEFAULT_MAINNET_APPLY_DELAY_MS = 86_400_000;
export const DEFAULT_DEVNET_APPLY_DELAY_MS = 0;

export type DeployNetworkLabel = EscrowDeployment["network"];

export type DeployPreprodOptions = {
  env?: EscrowEnv;
  deploymentPath?: string;
  protocolFeeBps?: number;
  minInspectionMs?: number;
  disputeTimeoutMs?: number;
  applyDelayMs?: number;
  demoMintAmount?: bigint;
  /** Explicit Ed25519 attestor public keys (recommended for production/HSM deployments). */
  attestorPks?: readonly string[];
  /** Explicit deterministic seed for Ed25519 attestor derivation (overrides `MIDNIGHT_ATTESTOR_SEED`). */
  attestorSeed?: string;
  /**
   * Explicit opt-in to deterministic demo attestor keys on devnet or Preprod demos only.
   * Rejected on `mainnet`; omitting `attestorPks`, `MIDNIGHT_ATTESTOR_SEED`, and `allowDemoAttestors` throws.
   */
  allowDemoAttestors?: boolean;
  attestorCount?: number;
  attestorThreshold?: number;
  /** Verification key hashes for the deployed `multisig_arbiter` withdraw-0 credential. */
  arbiterMembers?: readonly string[];
  /** Signature threshold for `multisig_arbiter` (defaults to `1` for single-deployer bootstrap). */
  arbiterThreshold?: number;
  /** Spendable key address receiving protocol fee payouts before sweeping into `treasuryWallet`. */
  feeCollectorAddress?: string;
  /** Spendable key address holding CIP-33 reference script UTxOs (defaults to HD account index 1). */
  refScriptHolderAddress?: string;
};

/**
 * Default governance timelock by network: 0 on local Yaci devnet, 60s on Preprod/Preview,
 * and 24h on Mainnet.
 */
export function resolveDefaultApplyDelayMs(networkLabel: DeployNetworkLabel): number {
  switch (networkLabel) {
    case "devnet":
      return DEFAULT_DEVNET_APPLY_DELAY_MS;
    case "mainnet":
      return DEFAULT_MAINNET_APPLY_DELAY_MS;
    case "preprod":
    case "preview":
      return DEFAULT_PREPROD_APPLY_DELAY_MS;
  }
}

/**
 * Resolve Midnight gate Ed25519 attestor public keys without any silent hardcoded seed fallback.
 */
export function resolveDeployAttestorPks(params: {
  networkLabel: DeployNetworkLabel;
  attestorPks?: readonly string[];
  attestorSeed?: string;
  allowDemoAttestors?: boolean;
  attestorCount?: number;
}): string[] {
  if (params.attestorPks !== undefined) {
    if (params.attestorPks.length === 0) {
      throw new Error("attestorPks must contain at least one 32-byte Ed25519 public key");
    }
    return params.attestorPks.map((pk, idx) => normalizeHex(pk, 32, `attestorPks[${idx}]`));
  }

  const count = params.attestorCount ?? 3;
  const seed = params.attestorSeed?.trim();
  if (seed) {
    return deriveDeterministicAttestorKeyPairs(count, seed).map((a) => a.publicKeyHex);
  }

  if (params.allowDemoAttestors === true) {
    if (params.networkLabel === "mainnet") {
      throw new Error(
        "allowDemoAttestors is forbidden on mainnet; provide explicit attestorPks or MIDNIGHT_ATTESTOR_SEED",
      );
    }
    return deriveDeterministicAttestorKeyPairs(count).map((a) => a.publicKeyHex);
  }

  throw new Error(
    "MIDNIGHT_ATTESTOR_SEED (or explicit attestorPks) is required for fresh deployment. " +
      "Set MIDNIGHT_ATTESTOR_SEED in .env.local or pass allowDemoAttestors: true on devnet/Preprod demos.",
  );
}

function assertSpendableKeyAddress(
  address: string,
  treasuryWalletAddress: string,
  label: string,
): void {
  if (address === treasuryWalletAddress) {
    throw new Error(
      `${label} cannot be the NFT-only SmartWallet address (${treasuryWalletAddress}); use a spendable key address`,
    );
  }
  const cred = credentialFromAddress(address);
  if (cred.kind !== "key") {
    throw new Error(`${label} (${address}) must be a spendable payment key address`);
  }
}

export function formatDeploymentMarkdown(deployment: EscrowDeployment): string {
  const rows: Array<[string, string]> = [
    ["Network", `${deployment.network} (networkId=${deployment.networkId})`],
    ["Protocol Settings Policy", `\`${deployment.settings.policyId}\``],
    ["Protocol Settings Address", `\`${deployment.settings.address}\``],
    ["Protocol Settings Apply Delay", `${deployment.settings.applyDelay} ms`],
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
    ...(deployment.multisigArbiter
      ? ([
          [
            "Multisig Arbiter Script Hash",
            `\`${deployment.multisigArbiter.scriptHash}\``,
          ],
          [
            "Multisig Arbiter Reward Address",
            `\`${deployment.multisigArbiter.rewardAddress}\``,
          ],
          [
            "Multisig Arbiter Threshold",
            `${deployment.multisigArbiter.threshold}-of-${deployment.multisigArbiter.members.length}`,
          ],
          [
            "Multisig Arbiter Registered",
            deployment.multisigArbiter.registered ? "Yes" : "No",
          ],
          [
            "Multisig Arbiter CIP-33 Ref Script",
            deployment.multisigArbiter.referenceScriptUtxo
              ? `\`${deployment.multisigArbiter.referenceScriptUtxo.txHash}#${deployment.multisigArbiter.referenceScriptUtxo.outputIndex}\``
              : "inline",
          ],
        ] as Array<[string, string]>)
      : []),
    ["Linear Vesting Script Hash", `\`${deployment.vesting.scriptHash}\``],
    ["Linear Vesting Address", `\`${deployment.vesting.address}\``],
    ["Fee Collector Address (Spendable)", `\`${deployment.feeCollectorAddress}\``],
    ["Ref Script Holder Address (Spendable)", `\`${deployment.refScriptHolderAddress}\``],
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
    [
      "Multisig Arbiter Register Tx",
      deployment.txHashes.multisigArbiterRegister ?? "already registered",
    ],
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
 * 1. Deploys the governed Protocol Fee Treasury (`ContractsLibrary` `SmartWallet`)
 * 2. Launches `ProtocolSettings` pointing `feeTreasury` to a spendable key `feeCollectorAddress`
 * 3. Registers both `midnight_gate` and `multisig_arbiter` withdraw-0 credentials on-chain
 * 4. Publishes CIP-33 reference scripts to a spendable key `refScriptHolderAddress`
 * 5. Mints demo `tUSDCx` to the deployer wallet if balance is below target
 * 6. Writes `deployments/<network>.json` atomically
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

  const networkLabel: DeployNetworkLabel =
    env.provider.kind === "yaci" ? "devnet" : env.network;
  if (
    env.networkId !== 0 ||
    (networkLabel !== "preprod" && networkLabel !== "devnet") ||
    ("network" in env.provider && env.provider.network !== "preprod") ||
    (env.provider.kind === "blockfrost" &&
      !env.provider.url &&
      !env.provider.projectId.startsWith("preprod"))
  ) {
    throw new Error("deploy-preprod requires a Cardano Preprod provider or local Yaci devnet");
  }
  const deploymentPath =
    options.deploymentPath ??
    (networkLabel === "preprod"
      ? DEFAULT_DEPLOYMENT_PATH
      : `deployments/${networkLabel}.json`);

  const existing = loadEscrowDeployment(deploymentPath);
  if (existing && (existing.network !== networkLabel || existing.networkId !== env.networkId)) {
    throw new Error(`Deployment manifest does not match ${networkLabel}`);
  }

  const { wallet, provider } = await createWalletFromEnv(env, 0);
  const network = await resolveNetwork(env, provider);
  const deployerAddress = await wallet.getChangeAddress();
  const deployerCred = credentialFromAddress(deployerAddress);
  if (deployerCred.kind !== "key") {
    throw new Error("Deployer wallet must use a payment key address");
  }

  // Derive a separate spendable key address (HD accountIndex 1) for CIP-33 reference scripts
  // so reference UTxOs remain recoverable by the deployer mnemonic without entering account 0's coin pool.
  const refHolderAddress =
    options.refScriptHolderAddress ??
    env.refScriptHolderAddress ??
    existing?.refScriptHolderAddress ??
    (await (await createWalletFromEnv(env, 1, provider)).wallet.getChangeAddress());

  let settingsRecord = existing?.settings;
  const settingsLive = settingsRecord && await findSettingsUtxo(provider, settingsRecord);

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

  const arbiterMembers =
    options.arbiterMembers ??
    existing?.multisigArbiter?.members ??
    [deployerCred.hash];
  const arbiterThreshold =
    options.arbiterThreshold ??
    existing?.multisigArbiter?.threshold ??
    Math.min(1, arbiterMembers.length);
  const multisigArbiterInfo = deriveMultisigArbiter(
    arbiterMembers,
    arbiterThreshold,
    env.networkId,
  );

  const holderOutputs = existing ? await provider.fetchAddressUTxOs(refHolderAddress) : [];
  function verifiedReference(
    record: { scriptHash: string; referenceScriptUtxo?: SeedUtxo } | undefined,
    expectedHash: string | undefined,
  ): SeedUtxo | undefined {
    if (!record || !expectedHash) return undefined;
    if (record.scriptHash !== expectedHash) {
      throw new Error(`Deployment script hash differs from the current build: ${record.scriptHash}`);
    }
    const ref = record.referenceScriptUtxo;
    if (!ref) return undefined;
    const match = holderOutputs.find(
      ({ input }) => input.txHash === ref.txHash && input.outputIndex === ref.outputIndex,
    );
    if (!match) return undefined;
    if (match.output.scriptHash !== expectedHash) {
      throw new Error(`CIP-33 script hash mismatch at ${ref.txHash}#${ref.outputIndex}`);
    }
    return ref;
  }

  let escrowRefScript = verifiedReference(existing?.escrowVault, escrowScripts?.scriptHash);
  let gateRefScript = verifiedReference(existing?.midnightGate, midnightGateInfo?.scriptHash);
  let arbiterRefScript = verifiedReference(existing?.multisigArbiter, multisigArbiterInfo.scriptHash);

  if (await topupOnDevnet(provider, deployerAddress, "10000")) {
    await topupOnDevnet(provider, deployerAddress, "10");
  }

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
    await signAndSubmit(configLaunch.built);
    txHashes.treasurySettingsLaunch = await waitForTx(
      provider,
      configLaunch.built,
      deployerAddress,
    );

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
    await signAndSubmit(minted.built);
    txHashes.treasuryWalletMint = await waitForTx(
      provider,
      minted.built,
      deployerAddress,
    );
    treasuryWallet = minted.deployment;
  }

  assertSpendableKeyAddress(
    refHolderAddress,
    treasuryWallet.walletAddress,
    "refScriptHolderAddress",
  );

  const feeCollectorAddress =
    options.feeCollectorAddress ??
    env.feeCollectorAddress ??
    existing?.feeCollectorAddress ??
    deployerAddress;
  assertSpendableKeyAddress(
    feeCollectorAddress,
    treasuryWallet.walletAddress,
    "feeCollectorAddress",
  );

  const vestingInfo = getVestingScriptInfo(env.networkId);
  const testStablecoin = getTestStablecoinInfo();

  if (!settingsLive || !settingsRecord || !escrowScripts || !midnightGateInfo) {
    const attestorPks = resolveDeployAttestorPks({
      networkLabel,
      attestorPks: options.attestorPks,
      attestorSeed: options.attestorSeed ?? env.attestorSeed,
      allowDemoAttestors: options.allowDemoAttestors,
      attestorCount: options.attestorCount,
    });
    const attestorThreshold =
      options.attestorThreshold ?? Math.min(2, attestorPks.length);

    const applyDelay =
      options.applyDelayMs ?? resolveDefaultApplyDelayMs(networkLabel);
    if (!Number.isSafeInteger(applyDelay) || applyDelay < 0) {
      throw new Error(`applyDelayMs must be a non-negative integer, got ${applyDelay}`);
    }
    const builder = new TxBuilder({ network, provider });
    const { utxos } = await builder.readPayer(wallet);
    const seedRaw =
      utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
      utxos[0];
    if (seedRaw === undefined) {
      throw new Error("Deployer wallet has no UTxOs to seed ProtocolSettings");
    }
    const seedUtxo = toMeshUtxo(seedRaw);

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
    // Fresh Settings change both parameterized hashes, even with the same blueprint.
    escrowRefScript = undefined;
    gateRefScript = undefined;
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
      feeTreasury: feeCollectorAddress,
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
    await signAndSubmit(launched.built);
    txHashes.protocolSettingsLaunch = await waitForTx(
      provider,
      launched.built,
      deployerAddress,
    );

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
    await signAndSubmit(regTx);
    txHashes.midnightGateRegister = await waitForTx(
      provider,
      regTx,
      deployerAddress,
    );
    registered = true;
  }

  let arbiterRegistered = await isMultisigArbiterRegistered(
    provider,
    multisigArbiterInfo.rewardAddress,
  );
  if (!arbiterRegistered) {
    const regArbiterTx = await registerMultisigArbiter({
      provider,
      wallet,
      network,
      arbiterScript: multisigArbiterInfo.script,
    });
    await signAndSubmit(regArbiterTx);
    txHashes.multisigArbiterRegister = await waitForTx(
      provider,
      regArbiterTx,
      deployerAddress,
    );
    arbiterRegistered = true;
  }

  if (!escrowRefScript) {
    const deployedRef = await deployReferenceScript({
      provider,
      wallet,
      network,
      script: escrowScripts.script,
      holderAddress: refHolderAddress,
    });
    await signAndSubmit(deployedRef.built);
    txHashes.escrowRefScriptDeploy = await waitForTx(
      provider,
      deployedRef.built,
      refHolderAddress,
    );
    escrowRefScript = {
      txHash: txHashes.escrowRefScriptDeploy,
      outputIndex: deployedRef.outputIndex,
    };
  }

  if (!gateRefScript) {
    const deployedGateRef = await deployReferenceScript({
      provider,
      wallet,
      network,
      script: midnightGateInfo.script,
      holderAddress: refHolderAddress,
    });
    await signAndSubmit(deployedGateRef.built);
    txHashes.midnightGateRefScriptDeploy = await waitForTx(
      provider,
      deployedGateRef.built,
      refHolderAddress,
    );
    gateRefScript = {
      txHash: txHashes.midnightGateRefScriptDeploy,
      outputIndex: deployedGateRef.outputIndex,
    };
  }

  if (!arbiterRefScript) {
    const deployedArbiterRef = await deployReferenceScript({
      provider,
      wallet,
      network,
      script: multisigArbiterInfo.script,
      holderAddress: refHolderAddress,
    });
    await signAndSubmit(deployedArbiterRef.built);
    txHashes.multisigArbiterRefScriptDeploy = await waitForTx(
      provider,
      deployedArbiterRef.built,
      refHolderAddress,
    );
    arbiterRefScript = {
      txHash: txHashes.multisigArbiterRefScriptDeploy,
      outputIndex: deployedArbiterRef.outputIndex,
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
      await signAndSubmit(minted.built);
      txHashes.testStablecoinMint = await waitForTx(
        provider,
        minted.built,
        deployerAddress,
      );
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
    multisigArbiter: {
      members: [...multisigArbiterInfo.members],
      threshold: multisigArbiterInfo.threshold,
      networkId: multisigArbiterInfo.networkId,
      scriptHash: multisigArbiterInfo.scriptHash,
      rewardAddress: multisigArbiterInfo.rewardAddress,
      registered: arbiterRegistered,
      referenceScriptUtxo: arbiterRefScript,
    },
    vesting: {
      scriptHash: vestingInfo.scriptHash,
      address: vestingInfo.address,
    },
    feeCollectorAddress,
    refScriptHolderAddress: refHolderAddress,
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
