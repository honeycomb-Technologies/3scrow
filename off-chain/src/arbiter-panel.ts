import {
  type Asset,
  type BuiltTx,
  networkConfig,
  type NetworkInput,
  type PlutusScript,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  type DelegatedScript,
  launchParts,
  lovelaceSpendingLimitScript,
  type ScriptAuthorizer,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  slotStart,
  smartWalletScript,
  smartWalletScriptAddress,
  spendingWindowScript,
  spendingWindowStateToData,
  type WalletConfig,
  walletCloseParts,
  walletConfigToData,
  type WalletDatum,
  walletDepositParts,
  walletMintParts,
  walletSpendParts,
} from "@contracts-library/meshjs";

import {
  type CardanoNetworkId,
  type CardanoProvider,
  chainTime,
  type Credential,
  credentialFromAddress,
  type SeedUtxo,
  type SmartWalletDeploymentRecord,
} from "./types.js";

/** Hex-encoded "3scrow-treasury". */
export const DEFAULT_TREASURY_TOKEN_NAME = "337363726f772d7472656173757279";
/** Hex-encoded "3scrow-arbiter". */
export const DEFAULT_ARBITER_TOKEN_NAME = "337363726f772d61726269746572";

export type SmartWalletDerivedInfo = {
  settingsScript: PlutusScript;
  settingsPolicyId: string;
  settingsAddress: string;
  walletScript: PlutusScript;
  walletPolicyId: string;
  walletAddress: string;
  walletCredential: Credential;
  spenderScripts: PlutusScript[];
  initialDatum: WalletDatum;
};

export type SmartWalletInput = {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
};

function assertValidWalletConfig(config: WalletConfig): void {
  const uniqueMembers = new Set(config.members.map((m) => m.toLowerCase()));
  if (uniqueMembers.size === 0) {
    throw new Error("SmartWallet requires at least one member key hash");
  }
  if (
    !Number.isInteger(config.threshold) ||
    config.threshold < 1 ||
    config.threshold > uniqueMembers.size
  ) {
    throw new Error(
      `SmartWallet threshold must be in 1..=${uniqueMembers.size}, got ${config.threshold}`,
    );
  }
}

export function deriveSmartWalletInfo(
  deployment: {
    walletSettingsSeedUtxo: SeedUtxo;
    walletSeedUtxo: SeedUtxo;
    walletTokenName: string;
    admin: Credential;
    lovelaceSpendingLimit?: number;
    spendingWindowMs?: number;
  },
  networkId: CardanoNetworkId,
): SmartWalletDerivedInfo {
  const wSettingsScript = settingsScript({
    seedUtxo: deployment.walletSettingsSeedUtxo,
    proposeAuth: deployment.admin,
    applyAuth: deployment.admin,
    applyDelay: 0,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const settingsPolicyId = resolveScriptHash(
    wSettingsScript.code,
    wSettingsScript.version,
  );
  const settingsAddress = settingsScriptAddress(wSettingsScript, networkId);

  const wScript = smartWalletScript({
    seedUtxo: deployment.walletSeedUtxo,
    settingsPolicy: settingsPolicyId,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: deployment.walletTokenName,
    admin: deployment.admin,
  });
  const walletPolicyId = resolveScriptHash(wScript.code, wScript.version);
  const walletAddress = smartWalletScriptAddress(wScript, networkId);
  const walletCredential: Credential = { kind: "script", hash: walletPolicyId };

  const spenderScripts: PlutusScript[] = [];
  const spenders: DelegatedScript[] = [];

  if (
    deployment.lovelaceSpendingLimit !== undefined &&
    deployment.lovelaceSpendingLimit > 0
  ) {
    const limitScript = lovelaceSpendingLimitScript({
      wallet: walletCredential,
      walletTokenName: deployment.walletTokenName,
      bound: deployment.lovelaceSpendingLimit,
    });
    const limitHash = resolveScriptHash(limitScript.code, limitScript.version);
    spenderScripts.push(limitScript);
    // Stateless ContractsLibrary delegated scripts require canonical Plutus Int `0`.
    spenders.push({ scriptHash: limitHash, data: 0 });
  }

  if (deployment.spendingWindowMs !== undefined && deployment.spendingWindowMs > 0) {
    const windowScript = spendingWindowScript({
      wallet: walletCredential,
      walletTokenName: deployment.walletTokenName,
      window: deployment.spendingWindowMs,
    });
    const windowHash = resolveScriptHash(windowScript.code, windowScript.version);
    spenderScripts.push(windowScript);
    spenders.push({
      scriptHash: windowHash,
      data: spendingWindowStateToData({ lastUpper: 0 }),
    });
  }

  return {
    settingsScript: wSettingsScript,
    settingsPolicyId,
    settingsAddress,
    walletScript: wScript,
    walletPolicyId,
    walletAddress,
    walletCredential,
    spenderScripts,
    initialDatum: { spenders, depositors: [] },
  };
}

/**
 * Step 1 of SmartWallet launch: mint the companion untyped Settings UTxO holding
 * `WalletConfig { members, threshold }` (2-field record).
 */
export async function launchSmartWalletConfig(
  input: SmartWalletInput & {
    members: string[];
    threshold: number;
    admin?: Credential;
    authorizer?: ScriptAuthorizer;
    seedUtxo?: UTxO;
  },
): Promise<{
  built: BuiltTx;
  walletSettingsSeedUtxo: SeedUtxo;
  walletSettingsPolicyId: string;
  walletSettingsAddress: string;
  admin: Credential;
}> {
  assertValidWalletConfig({ members: input.members, threshold: input.threshold });
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);

  const seed =
    input.seedUtxo ??
    (() => {
      const picked =
        utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
        utxos[0];
      if (picked === undefined) {
        throw new Error("No UTxOs found in wallet to launch SmartWallet config");
      }
      return toMeshUtxo(picked);
    })();

  const admin = input.admin ?? credentialFromAddress(changeAddress);
  const walletSettingsSeedUtxo: SeedUtxo = {
    txHash: seed.input.txHash,
    outputIndex: seed.input.outputIndex,
  };
  const networkId: CardanoNetworkId =
    networkConfig(input.network).networkId === 1 ? 1 : 0;

  const wSettingsScript = settingsScript({
    seedUtxo: walletSettingsSeedUtxo,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: 0,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const walletSettingsPolicyId = resolveScriptHash(
    wSettingsScript.code,
    wSettingsScript.version,
  );
  const walletSettingsAddress = settingsScriptAddress(wSettingsScript, networkId);

  const parts = launchParts({
    script: wSettingsScript,
    seedUtxo: seed,
    datum: {
      current: walletConfigToData({
        members: input.members,
        threshold: input.threshold,
      }),
      next: null,
      nextApply: null,
    },
    applyAuth: admin,
    authorizer: input.authorizer,
    networkId,
    minUtxoLovelace: 2_000_000n,
  });

  const built = await builder.build(parts, { payer: input.wallet });
  return {
    built,
    walletSettingsSeedUtxo,
    walletSettingsPolicyId,
    walletSettingsAddress,
    admin,
  };
}

/**
 * Step 2 of SmartWallet launch: mint the one-shot SmartWallet NFT and register any
 * delegated spending guards (`lovelaceSpendingLimitScript`, `spendingWindowScript`).
 */
export async function mintSmartWallet(
  input: SmartWalletInput & {
    walletSettingsSeedUtxo: SeedUtxo;
    members: string[];
    threshold: number;
    admin: Credential;
    walletTokenName?: string;
    lovelaceSpendingLimit?: number;
    spendingWindowMs?: number;
    authorizer?: ScriptAuthorizer;
    seedUtxo?: UTxO;
  },
): Promise<{
  built: BuiltTx;
  deployment: SmartWalletDeploymentRecord;
  info: SmartWalletDerivedInfo;
}> {
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos } = await builder.readPayer(input.wallet);

  const seed =
    input.seedUtxo ??
    (() => {
      const picked =
        utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
        utxos[0];
      if (picked === undefined) {
        throw new Error("No UTxOs found in wallet to mint SmartWallet");
      }
      return toMeshUtxo(picked);
    })();

  const walletTokenName = input.walletTokenName ?? DEFAULT_TREASURY_TOKEN_NAME;
  const walletSeedUtxo: SeedUtxo = {
    txHash: seed.input.txHash,
    outputIndex: seed.input.outputIndex,
  };
  const networkId: CardanoNetworkId =
    networkConfig(input.network).networkId === 1 ? 1 : 0;

  const info = deriveSmartWalletInfo(
    {
      walletSettingsSeedUtxo: input.walletSettingsSeedUtxo,
      walletSeedUtxo,
      walletTokenName,
      admin: input.admin,
      lovelaceSpendingLimit: input.lovelaceSpendingLimit,
      spendingWindowMs: input.spendingWindowMs,
    },
    networkId,
  );

  const parts = walletMintParts({
    script: info.walletScript,
    walletTokenName,
    seedUtxo: seed,
    datum: info.initialDatum,
    admin: input.admin,
    authorizer: input.authorizer,
    registerScripts: info.spenderScripts,
    networkId,
  });

  const built = await builder.build(parts, { payer: input.wallet });
  const deployment: SmartWalletDeploymentRecord = {
    walletSettingsSeedUtxo: input.walletSettingsSeedUtxo,
    walletSettingsPolicyId: info.settingsPolicyId,
    walletSettingsAddress: info.settingsAddress,
    walletSeedUtxo,
    walletTokenName,
    walletPolicyId: info.walletPolicyId,
    walletAddress: info.walletAddress,
    admin: input.admin,
    members: [...input.members],
    threshold: input.threshold,
    ...(input.lovelaceSpendingLimit !== undefined
      ? { lovelaceSpendingLimit: input.lovelaceSpendingLimit }
      : {}),
    ...(input.spendingWindowMs !== undefined
      ? { spendingWindowMs: input.spendingWindowMs }
      : {}),
  };

  return { built, deployment, info };
}

function subtractAssets(total: Asset[], outflow: Asset[]): Asset[] {
  const balances = new Map<string, bigint>();
  for (const asset of total) {
    balances.set(asset.unit, (balances.get(asset.unit) ?? 0n) + BigInt(asset.quantity));
  }
  for (const asset of outflow) {
    const have = balances.get(asset.unit) ?? 0n;
    const need = BigInt(asset.quantity);
    if (need > have) {
      throw new Error(`SmartWallet insufficient ${asset.unit}: have ${have}, need ${need}`);
    }
    balances.set(asset.unit, have - need);
  }
  const change: Asset[] = [];
  for (const [unit, qty] of balances) {
    if (qty > 0n) change.push({ unit, quantity: qty.toString() });
  }
  return change;
}

/**
 * Manages a deployed ContractsLibrary SmartWallet used as either the 3scrow
 * Protocol Fee Treasury or an M-of-N Arbitrator Panel.
 */
export class ManagedSmartWallet {
  readonly deployment: SmartWalletDeploymentRecord;
  readonly info: SmartWalletDerivedInfo;
  readonly networkId: CardanoNetworkId;
  private readonly input: SmartWalletInput;
  private readonly builder: TxBuilder;

  constructor(input: SmartWalletInput & { deployment: SmartWalletDeploymentRecord }) {
    this.input = input;
    this.deployment = input.deployment;
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.info = deriveSmartWalletInfo(input.deployment, this.networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
  }

  get address(): string {
    return this.info.walletAddress;
  }

  get credential(): Credential {
    return this.info.walletCredential;
  }

  async fetchWalletUtxo(): Promise<UTxO | undefined> {
    const nftUnit = this.info.walletPolicyId + this.deployment.walletTokenName;
    const utxos = await this.input.provider.fetchAddressUTxOs(
      this.info.walletAddress,
      nftUnit,
    );
    return utxos.find((u) => u.output.plutusData !== undefined);
  }

  async fetchSettingsUtxo(): Promise<UTxO | undefined> {
    const nftUnit = this.info.settingsPolicyId + SETTINGS_TOKEN_NAME;
    const utxos = await this.input.provider.fetchAddressUTxOs(
      this.info.settingsAddress,
      nftUnit,
    );
    return utxos.find((u) => u.output.plutusData !== undefined);
  }

  async deposit(
    assets: Asset[],
    currentDatum?: WalletDatum,
  ): Promise<BuiltTx> {
    const walletUtxo = await this.fetchWalletUtxo();
    if (walletUtxo === undefined) {
      throw new Error(`SmartWallet UTxO not found at ${this.info.walletAddress}`);
    }
    const parts = walletDepositParts({
      script: this.info.walletScript,
      walletUtxo,
      datum: currentDatum ?? this.info.initialDatum,
      deposit: assets,
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  async spend(options: {
    payoutAddress: string;
    payoutAmount: Asset[];
    signers: string[];
    now?: number;
    windowTtlMs?: number;
  }): Promise<BuiltTx> {
    const [walletUtxo, settingsUtxo] = await Promise.all([
      this.fetchWalletUtxo(),
      this.fetchSettingsUtxo(),
    ]);
    if (walletUtxo === undefined) {
      throw new Error(`SmartWallet UTxO not found at ${this.info.walletAddress}`);
    }
    if (settingsUtxo === undefined) {
      throw new Error(`SmartWallet settings UTxO not found at ${this.info.settingsAddress}`);
    }

    const changeAmount = subtractAssets(walletUtxo.output.amount, options.payoutAmount);
    const hasWindow =
      this.deployment.spendingWindowMs !== undefined &&
      this.deployment.spendingWindowMs > 0;

    let validFrom: number | undefined;
    let validUntil: number | undefined;
    let nextDatum: WalletDatum = this.info.initialDatum;

    if (hasWindow) {
      const now = options.now ?? (await chainTime(this.input.provider));
      const span = Math.min(
        options.windowTtlMs ?? this.deployment.spendingWindowMs!,
        this.deployment.spendingWindowMs!,
      );
      validFrom = slotStart(this.builder, now);
      validUntil = slotStart(this.builder, validFrom + span);
      const windowScript = spendingWindowScript({
        wallet: this.info.walletCredential,
        walletTokenName: this.deployment.walletTokenName,
        window: this.deployment.spendingWindowMs!,
      });
      const windowHash = resolveScriptHash(windowScript.code, windowScript.version);
      nextDatum = {
        depositors: [],
        spenders: this.info.initialDatum.spenders.map((entry) =>
          entry.scriptHash === windowHash
            ? {
                scriptHash: windowHash,
                data: spendingWindowStateToData({ lastUpper: validUntil! }),
              }
            : entry,
        ),
      };
    }

    const parts = walletSpendParts({
      script: this.info.walletScript,
      walletUtxo,
      settingsUtxo,
      datum: nextDatum,
      payoutAddress: options.payoutAddress,
      payoutAmount: options.payoutAmount,
      changeAmount,
      signers: options.signers,
      spenderScripts: this.info.spenderScripts,
      validFrom,
      validUntil,
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  async close(options: { authorizer?: ScriptAuthorizer } = {}): Promise<BuiltTx> {
    const walletUtxo = await this.fetchWalletUtxo();
    if (walletUtxo === undefined) {
      throw new Error(`SmartWallet UTxO not found at ${this.info.walletAddress}`);
    }
    const parts = walletCloseParts({
      script: this.info.walletScript,
      walletTokenName: this.deployment.walletTokenName,
      walletUtxo,
      admin: this.deployment.admin,
      authorizer: options.authorizer,
      deregisterScripts: this.info.spenderScripts,
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}
