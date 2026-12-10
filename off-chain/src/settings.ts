import {
  type BuiltTx,
  deserializeDatum,
  type IFetcher,
  networkConfig,
  type NetworkInput,
  resolveScriptHash,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  applyParts,
  closeParts,
  launchParts,
  proposalTiming,
  proposeParts,
  type ScriptAuthorizer,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScriptAddress,
  settingsTypedScript,
} from "@contracts-library/meshjs";

import {
  type CardanoNetworkId,
  type CardanoProvider,
  chainTime,
  type Credential,
  credentialFromAddress,
  decodeNumber,
  decodeOption,
  decodeProtocolSettingsJson,
  type EscrowConfig,
  MAX_PROTOCOL_FEE_BPS,
  type PlutusJson,
  protocolSettingsToData,
  type SeedUtxo,
  type SettingsRef,
} from "./types.js";

export { SETTINGS_TOKEN_NAME };

/** Default propose tx validity window on public networks (3 minutes). */
export const PROPOSE_TTL_MS = 180_000;

/**
 * Min-ADA locked on the ProtocolSettings UTxO. Must cover both `current` and
 * `next` EscrowConfig inline datums during `proposeConfig`.
 */
export const DEFAULT_SETTINGS_MIN_ADA = 5_000_000n;

export type SettingsDeployment = {
  seedUtxo: SeedUtxo;
  authCredential: Credential;
  applyDelay: number;
};

export type ProtocolSettingsState = {
  current: EscrowConfig;
  pending: { config: EscrowConfig; applyAfter: number } | null;
};

export type ProtocolSettingsInput = {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
  /** Override propose validity window (use e.g. 15_000 ms on fast local Yaci DevKit tests). */
  ttlMs?: number;
};

export function assertValidEscrowConfig(config: EscrowConfig): void {
  if (
    !Number.isInteger(config.protocolFeeBps) ||
    config.protocolFeeBps < 0 ||
    config.protocolFeeBps > MAX_PROTOCOL_FEE_BPS
  ) {
    throw new Error(
      `protocolFeeBps must be an integer in 0..=${MAX_PROTOCOL_FEE_BPS}, got ${config.protocolFeeBps}`,
    );
  }
  if (!Number.isSafeInteger(config.minInspectionMs) || config.minInspectionMs < 0) {
    throw new Error(`minInspectionMs must be >= 0, got ${config.minInspectionMs}`);
  }
  if (!Number.isSafeInteger(config.disputeTimeoutMs) || config.disputeTimeoutMs <= 0) {
    throw new Error(`disputeTimeoutMs must be > 0, got ${config.disputeTimeoutMs}`);
  }
  if (!/^[0-9a-f]{56}$/i.test(config.vestingScriptHash)) {
    throw new Error(
      `vestingScriptHash must be a 28-byte hex script hash, got "${config.vestingScriptHash}"`,
    );
  }
}

export function settingsDeploymentFromKey(
  seedUtxo: SeedUtxo,
  authKeyHash: string,
  applyDelay = 0,
): SettingsDeployment {
  return {
    seedUtxo,
    authCredential: { kind: "key", hash: authKeyHash },
    applyDelay,
  };
}

export function settingsParams(deployment: SettingsDeployment): SettingsParams {
  return {
    seedUtxo: deployment.seedUtxo,
    proposeAuth: deployment.authCredential,
    applyAuth: deployment.authCredential,
    applyDelay: deployment.applyDelay,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

/**
 * Parameterized ContractsLibrary `settings_typed` script requiring `Constr(0, [_])`,
 * satisfied by `ProtocolSettings { config: EscrowConfig }`.
 */
export function settingsScriptFor(deployment: SettingsDeployment) {
  return settingsTypedScript(settingsParams(deployment));
}

export function settingsRefFor(
  deployment: SettingsDeployment,
  networkId: CardanoNetworkId,
): SettingsRef {
  const script = settingsScriptFor(deployment);
  return {
    policyId: resolveScriptHash(script.code, script.version),
    tokenName: SETTINGS_TOKEN_NAME,
    address: settingsScriptAddress(script, networkId),
  };
}

export async function findSettingsUtxo(
  fetcher: IFetcher,
  settings: SettingsRef,
): Promise<UTxO | undefined> {
  const utxos = await fetcher.fetchAddressUTxOs(
    settings.address,
    settings.policyId + settings.tokenName,
  );
  return utxos.find((u) => u.output.plutusData !== undefined);
}

export function decodeProtocolSettingsUtxo(
  datumCbor: string,
  networkId: CardanoNetworkId,
): { state: ProtocolSettingsState; datum: SettingsDatum } {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const [currentRaw, nextRaw, nextApplyRaw] = json.fields ?? [];
  const current = decodeProtocolSettingsJson(currentRaw, networkId).config;
  const nextVal = decodeOption(nextRaw, (v) => decodeProtocolSettingsJson(v, networkId).config);
  const nextApplyVal = decodeOption(nextApplyRaw, (v) =>
    decodeNumber(v, "SettingsDatum.nextApply"),
  );
  const pending =
    nextVal !== null && nextApplyVal !== null
      ? { config: nextVal, applyAfter: nextApplyVal }
      : null;

  return {
    state: { current, pending },
    datum: {
      current: protocolSettingsToData({ config: current }),
      next: pending ? protocolSettingsToData({ config: pending.config }) : null,
      nextApply: pending ? pending.applyAfter : null,
    },
  };
}

export async function launchProtocolSettings(
  input: ProtocolSettingsInput & {
    config: EscrowConfig;
    applyDelay?: number;
    authCredential?: Credential;
    authorizer?: ScriptAuthorizer;
    seedUtxo?: UTxO;
    minUtxoLovelace?: bigint;
  },
): Promise<{ built: BuiltTx; deployment: SettingsDeployment; ref: SettingsRef }> {
  assertValidEscrowConfig(input.config);
  const builder = new TxBuilder({ network: input.network, provider: input.provider });
  const { utxos, changeAddress } = await builder.readPayer(input.wallet);

  const resolvedSeed =
    input.seedUtxo ??
    (() => {
      const picked =
        utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
        utxos[0];
      if (picked === undefined) {
        throw new Error("No UTxOs found in wallet to seed ProtocolSettings");
      }
      return toMeshUtxo(picked);
    })();

  const authCredential = input.authCredential ?? credentialFromAddress(changeAddress);
  const deployment: SettingsDeployment = {
    seedUtxo: {
      txHash: resolvedSeed.input.txHash,
      outputIndex: resolvedSeed.input.outputIndex,
    },
    authCredential,
    applyDelay: input.applyDelay ?? 0,
  };

  const networkId: CardanoNetworkId =
    networkConfig(input.network).networkId === 1 ? 1 : 0;
  const script = settingsScriptFor(deployment);
  const parts = launchParts({
    script,
    seedUtxo: resolvedSeed,
    datum: {
      current: protocolSettingsToData({ config: input.config }),
      next: null,
      nextApply: null,
    },
    applyAuth: authCredential,
    authorizer: input.authorizer,
    networkId,
    minUtxoLovelace: input.minUtxoLovelace ?? DEFAULT_SETTINGS_MIN_ADA,
  });

  const built = await builder.build(parts, { payer: input.wallet });
  return {
    built,
    deployment,
    ref: settingsRefFor(deployment, networkId),
  };
}

export class ProtocolSettingsClient {
  readonly ref: SettingsRef;
  readonly networkId: CardanoNetworkId;
  readonly deployment: SettingsDeployment;
  private readonly input: ProtocolSettingsInput;
  private readonly builder: TxBuilder;
  private readonly defaultTtlMs: number;

  constructor(input: ProtocolSettingsInput & { deployment: SettingsDeployment }) {
    this.input = input;
    this.deployment = input.deployment;
    this.networkId = networkConfig(input.network).networkId === 1 ? 1 : 0;
    this.ref = settingsRefFor(input.deployment, this.networkId);
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.defaultTtlMs = input.ttlMs ?? PROPOSE_TTL_MS;
  }

  async fetch(): Promise<{
    utxo: UTxO;
    state: ProtocolSettingsState;
    datum: SettingsDatum;
  }> {
    const utxo = await findSettingsUtxo(this.input.provider, this.ref);
    if (utxo === undefined) {
      throw new Error(
        `ProtocolSettings UTxO not found at ${this.ref.address}. Deploy settings first.`,
      );
    }
    return { utxo, ...decodeProtocolSettingsUtxo(utxo.output.plutusData!, this.networkId) };
  }

  async read(): Promise<ProtocolSettingsState> {
    return (await this.fetch()).state;
  }

  async proposeConfig(
    nextConfig: EscrowConfig,
    options: {
      now?: number;
      ttlMs?: number;
      authorizer?: ScriptAuthorizer;
    } = {},
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    assertValidEscrowConfig(nextConfig);
    const validFrom = options.now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const timing = {
      validFrom,
      applyDelay: this.deployment.applyDelay,
      ttlMs: options.ttlMs ?? this.defaultTtlMs,
    };
    const parts = proposeParts({
      ...timing,
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      newValue: protocolSettingsToData({ config: nextConfig }),
      proposeAuth: this.deployment.authCredential,
      authorizer: options.authorizer,
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  async proposePaused(
    paused: boolean,
    options: {
      now?: number;
      ttlMs?: number;
      authorizer?: ScriptAuthorizer;
    } = {},
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    const { state } = await this.fetch();
    return this.proposeConfig({ ...state.current, paused }, options);
  }

  async apply(
    options: {
      now?: number;
      authorizer?: ScriptAuthorizer;
    } = {},
  ): Promise<BuiltTx> {
    const validFrom = options.now ?? (await chainTime(this.input.provider));
    const { utxo, datum } = await this.fetch();
    const parts = applyParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      datum,
      validFrom,
      applyAuth: this.deployment.authCredential,
      authorizer: options.authorizer,
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }

  async close(options: { authorizer?: ScriptAuthorizer } = {}): Promise<BuiltTx> {
    const { utxo } = await this.fetch();
    const parts = closeParts({
      script: settingsScriptFor(this.deployment),
      settingsUtxo: utxo,
      applyAuth: this.deployment.authCredential,
      authorizer: options.authorizer,
    });
    return this.builder.build(parts, { payer: this.input.wallet });
  }
}
