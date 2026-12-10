import {
  applyParamsToScript,
  type Asset,
  type BuiltTx,
  deserializeDatum,
  guard,
  type IFetcher,
  mConStr0,
  networkConfig,
  type NetworkInput,
  type PartEntry,
  type PlutusScript,
  resolveScriptHash,
  serializeRewardAddress,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  authorizationParts,
  type DelegatedScript,
  launchParts,
  lovelaceSpendingLimitScript,
  registerWithdrawalScript,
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
  type Blueprint,
  type CardanoNetworkId,
  type CardanoProvider,
  chainTime,
  type Credential,
  credentialFromAddress,
  decodeBytes,
  expectConstr,
  getBundledValidators,
  getEscrowValidators,
  isStakeCredentialRegistered,
  LANGUAGE_VERSION,
  normalizeHex,
  type PlutusJson,
  plutusJsonToData,
  type SeedUtxo,
  type SmartWalletDeploymentRecord,
} from "./types.js";

/** Hex-encoded "3scrow-treasury". */
export const DEFAULT_TREASURY_TOKEN_NAME = "337363726f772d7472656173757279";
/** Hex-encoded "3scrow-arbiter". */
export const DEFAULT_ARBITER_TOKEN_NAME = "337363726f772d61726269746572";

// ---------------------------------------------------------------------------
// Multisig Arbiter withdraw-0 validator (`on-chain/validators/multisig_arbiter.ak`)
// ---------------------------------------------------------------------------

export type MultisigArbiterInfo = {
  script: PlutusScript;
  scriptHash: string;
  credential: Credential;
  rewardAddress: string;
  members: string[];
  threshold: number;
  networkId: CardanoNetworkId;
};

export type MultisigArbiterAuthorization = {
  authorizer: ScriptAuthorizer;
  requiredSignerHashes: string[];
  signerParts: PartEntry[];
};

export function isMultisigArbiterAuthorization(
  value: unknown,
): value is MultisigArbiterAuthorization {
  return (
    typeof value === "object" &&
    value !== null &&
    "authorizer" in value &&
    "requiredSignerHashes" in value &&
    "signerParts" in value
  );
}

function validateUniqueKeyHashes(
  members: readonly string[],
  threshold: number,
  label: string,
): string[] {
  if (members.length === 0) {
    throw new Error(`${label} requires at least one member key hash`);
  }
  const normalized = members.map((m, idx) =>
    normalizeHex(m, 28, `${label}.members[${idx}]`),
  );
  const seen = new Set<string>();
  for (let i = 0; i < normalized.length; i++) {
    const hash = normalized[i]!;
    if (seen.has(hash)) {
      throw new Error(`Duplicate member key hash at ${label}.members[${i}]`);
    }
    seen.add(hash);
  }
  if (!Number.isInteger(threshold) || threshold < 1 || threshold > normalized.length) {
    throw new Error(
      `${label} threshold must be in 1..=${normalized.length}, got ${threshold}`,
    );
  }
  return normalized;
}

/**
 * Derive parameterized `multisig_arbiter` Plutus V3 withdraw-0 script, hash,
 * credential, and reward address.
 * Parameters match `on-chain/validators/multisig_arbiter.ak`:
 * `(members: List<VerificationKeyHash>, threshold: Int)`.
 */
export function deriveMultisigArbiter(
  members: readonly string[],
  threshold: number,
  networkId: CardanoNetworkId,
  blueprint?: Blueprint,
): MultisigArbiterInfo {
  const normalizedMembers = validateUniqueKeyHashes(
    members,
    threshold,
    "multisig_arbiter",
  );
  if (networkId !== 0 && networkId !== 1) {
    throw new Error(`multisig_arbiter networkId must be 0 or 1, got ${String(networkId)}`);
  }

  const compiled = blueprint
    ? getEscrowValidators(blueprint).multisigArbiter
    : getBundledValidators().multisigArbiter;

  const code = applyParamsToScript(
    compiled,
    [normalizedMembers, threshold],
    "Mesh",
  );
  const script: PlutusScript = { code, version: LANGUAGE_VERSION };
  const scriptHash = resolveScriptHash(script.code, script.version);
  const rewardAddress = serializeRewardAddress(scriptHash, true, networkId);

  return {
    script,
    scriptHash,
    credential: { kind: "script", hash: scriptHash },
    rewardAddress,
    members: normalizedMembers,
    threshold,
    networkId,
  };
}

/** Check whether the `multisig_arbiter` stake credential is registered on-chain. */
export async function isMultisigArbiterRegistered(
  provider: IFetcher,
  rewardAddress: string,
): Promise<boolean> {
  return isStakeCredentialRegistered(provider, rewardAddress);
}

export function registerMultisigArbiterParts(
  arbiterScript: PlutusScript,
): PartEntry[] {
  return [registerWithdrawalScript(arbiterScript)];
}

/**
 * Build the Conway registration transaction (`RegisterCredential` with script witness)
 * invoking `multisig_arbiter.publish`.
 */
export async function registerMultisigArbiter(params: {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
  arbiterScript: PlutusScript;
}): Promise<BuiltTx> {
  const builder = new TxBuilder({ network: params.network, provider: params.provider });
  return builder.build(registerMultisigArbiterParts(params.arbiterScript), {
    payer: params.wallet,
  });
}

/**
 * Build a ContractsLibrary `ScriptAuthorizer` and matching required signer key hashes
 * for invoking `multisig_arbiter` via `authorizationParts`.
 */
export function buildMultisigArbiterAuthorizer(
  info: MultisigArbiterInfo,
  requiredSigners?: readonly string[],
  referenceUtxo?: UTxO,
): MultisigArbiterAuthorization {
  const rawSigners = requiredSigners ?? info.members.slice(0, info.threshold);
  const memberSet = new Set(info.members.map((m) => m.toLowerCase()));
  const seen = new Set<string>();
  const normalizedSigners: string[] = [];

  for (let i = 0; i < rawSigners.length; i++) {
    const hash = normalizeHex(rawSigners[i]!, 28, `requiredSigners[${i}]`);
    if (seen.has(hash)) {
      throw new Error(`Duplicate signer key hash at requiredSigners[${i}]`);
    }
    if (!memberSet.has(hash)) {
      throw new Error(
        `Signer ${hash} at requiredSigners[${i}] is not a member of multisig_arbiter`,
      );
    }
    seen.add(hash);
    normalizedSigners.push(hash);
  }

  if (normalizedSigners.length < info.threshold) {
    throw new Error(
      `multisig_arbiter requires at least ${info.threshold} member signers, got ${normalizedSigners.length}`,
    );
  }

  const authorizer: ScriptAuthorizer = referenceUtxo
    ? {
        reference: referenceUtxo,
        scriptHash: info.scriptHash,
        version: info.script.version,
        redeemer: mConStr0([]),
      }
    : {
        scriptCbor: info.script.code,
        scriptHash: info.scriptHash,
        version: info.script.version,
        redeemer: mConStr0([]),
      };

  return {
    authorizer,
    requiredSignerHashes: normalizedSigners,
    signerParts: normalizedSigners.map((keyHash) => guard.pubKey({ keyHash })),
  };
}

export function multisigArbiterAuthorizationParts(
  info: MultisigArbiterInfo,
  requiredSigners?: readonly string[],
  referenceUtxo?: UTxO,
): PartEntry[] {
  const auth = buildMultisigArbiterAuthorizer(info, requiredSigners, referenceUtxo);
  return [
    ...authorizationParts(info.credential, auth.authorizer),
    ...auth.signerParts,
  ];
}

// ---------------------------------------------------------------------------
// Governed Protocol Fee Treasury Vault (`ContractsLibrary` `SmartWallet`)
// ---------------------------------------------------------------------------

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
  validateUniqueKeyHashes(config.members, config.threshold, "SmartWallet");
}

function decodeDelegatedScriptPairs(
  value: PlutusJson | undefined,
  label: string,
): DelegatedScript[] {
  if (!Array.isArray(value?.map)) {
    throw new Error(`${label} is not a Plutus Map`);
  }
  return value.map.map((entry, idx) => ({
    scriptHash: decodeBytes(entry.k, `${label}[${idx}].scriptHash`),
    data: plutusJsonToData(entry.v, `${label}[${idx}].data`),
  }));
}

/**
 * Decode a live `ContractsLibrary` `WalletDatum` (`Constr 0 [spenders, depositors]`)
 * directly from a UTxO's inline CBOR so mutable delegated script state and depositors
 * are preserved across deposits and spends.
 */
export function decodeWalletDatum(datumCbor: string): WalletDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const { fields } = expectConstr(json, 0, 2, "WalletDatum");
  return {
    spenders: decodeDelegatedScriptPairs(fields[0], "WalletDatum.spenders"),
    depositors: decodeDelegatedScriptPairs(fields[1], "WalletDatum.depositors"),
  };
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
 * `WalletConfig { members, threshold }`.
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
  assertValidWalletConfig({ members: input.members, threshold: input.threshold });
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
 * Manages a deployed ContractsLibrary SmartWallet serving as the governed 3scrow
 * Protocol Fee Treasury Vault (fed by sweeping fees collected at the spendable fee collector address).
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

  async fetchLiveDatum(): Promise<WalletDatum> {
    const walletUtxo = await this.fetchWalletUtxo();
    if (walletUtxo === undefined || !walletUtxo.output.plutusData) {
      throw new Error(
        `SmartWallet UTxO with inline WalletDatum not found at ${this.info.walletAddress}`,
      );
    }
    return decodeWalletDatum(walletUtxo.output.plutusData);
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
    depositorScripts?: PlutusScript[],
  ): Promise<BuiltTx> {
    const walletUtxo = await this.fetchWalletUtxo();
    if (walletUtxo === undefined || !walletUtxo.output.plutusData) {
      throw new Error(`SmartWallet UTxO not found at ${this.info.walletAddress}`);
    }
    const liveDatum = currentDatum ?? decodeWalletDatum(walletUtxo.output.plutusData);
    const parts = walletDepositParts({
      script: this.info.walletScript,
      walletUtxo,
      datum: liveDatum,
      deposit: assets,
      depositorScripts,
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  async spend(options: {
    payoutAddress: string;
    payoutAmount: Asset[];
    signers: string[];
    now?: number;
    windowTtlMs?: number;
    spenderScripts?: PlutusScript[];
  }): Promise<BuiltTx> {
    const [walletUtxo, settingsUtxo] = await Promise.all([
      this.fetchWalletUtxo(),
      this.fetchSettingsUtxo(),
    ]);
    if (walletUtxo === undefined || !walletUtxo.output.plutusData) {
      throw new Error(`SmartWallet UTxO not found at ${this.info.walletAddress}`);
    }
    if (settingsUtxo === undefined) {
      throw new Error(`SmartWallet settings UTxO not found at ${this.info.settingsAddress}`);
    }

    const liveDatum = decodeWalletDatum(walletUtxo.output.plutusData);
    const changeAmount = subtractAssets(walletUtxo.output.amount, options.payoutAmount);
    const hasWindow =
      this.deployment.spendingWindowMs !== undefined &&
      this.deployment.spendingWindowMs > 0;

    let validFrom: number | undefined;
    let validUntil: number | undefined;
    let nextDatum: WalletDatum = liveDatum;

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
        depositors: liveDatum.depositors,
        spenders: liveDatum.spenders.map((entry) =>
          entry.scriptHash.toLowerCase() === windowHash.toLowerCase()
            ? {
                scriptHash: entry.scriptHash,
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
      spenderScripts: options.spenderScripts ?? this.info.spenderScripts,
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
