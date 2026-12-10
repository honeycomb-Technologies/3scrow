import {
  applyParamsToScript,
  type BuiltTx,
  mint,
  networkConfig,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  type PlutusScriptInput,
  referenceInput,
  resolveScriptHash,
  serializePlutusScript,
  type Signer,
  slotAt,
  spend,
  toMeshUtxo,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import { authorizationParts, type ScriptAuthorizer } from "@contracts-library/meshjs";
import {
  computeVerdictCommitment,
  type MidnightAttestation,
  type MidnightGateRedeemerData,
} from "3scrow-midnight";

import { buildMidnightGateAuthorizer } from "./midnight-gate.js";
import { decodeProtocolSettingsUtxo, findSettingsUtxo } from "./settings.js";
import {
  ACTION_DISPUTE_VERDICT,
  type AssetClass,
  assetClassUnit,
  type Blueprint,
  BPS_DENOMINATOR,
  type BrokerConfig,
  calcDisputeSplit,
  calcFinalSplit,
  calcMilestoneSplit,
  calcMutualSplit,
  type CardanoNetworkId,
  type CardanoProvider,
  chainTime,
  computeDealId,
  type Credential,
  credentialFromAddress,
  credentialsEqual,
  decodeEscrowDatum,
  DEFAULT_ESCROW_MIN_ADA,
  DEFAULT_PAYOUT_MIN_ADA,
  type EscrowConfig,
  type EscrowDatum,
  escrowDatumToData,
  escrowMintRedeemerToData,
  escrowSpendRedeemerToData,
  getBundledValidators,
  getEscrowValidators,
  LANGUAGE_VERSION,
  MAX_BROKER_FEE_BPS,
  MAX_HOLDBACK_BPS,
  MAX_MILESTONES,
  MAX_TOTAL_FEE_BPS,
  MIN_ESCROW_ADA,
  normalizeHex,
  type ParsedEscrowUtxo,
  type PayoutTag,
  payoutTagToData,
  ROLE_BROKER,
  ROLE_BUYER,
  ROLE_SELLER,
  ROLE_TREASURY,
  type SeedUtxo,
  type SettingsRef,
  TERMINAL_MILESTONE_IDX,
} from "./types.js";
import { buildHoldbackOutputParts, type VestingDatum } from "./vesting-holdback.js";

/** Default validity window (ms) for transactions that anchor timestamps to the upper bound. */
export const DEFAULT_TX_TTL_MS = 120_000;

export type EscrowScripts = {
  script: PlutusScript;
  scriptHash: string;
  policyId: string;
  address: string;
};

export type EscrowContractInput = {
  provider: CardanoProvider;
  network: NetworkInput;
  wallet: TxWallet;
  settings: SettingsRef;
  midnightGateScript?: PlutusScript;
  /** Optional CIP-33 reference script UTxO for `escrow_vault` (recommended so KYC/dispute txs stay well below 16 KB). */
  escrowReferenceScript?: UTxO | SeedUtxo;
  /** Optional CIP-33 reference script UTxO for `midnight_gate`. */
  midnightGateReferenceScript?: UTxO | SeedUtxo;
  blueprint?: Blueprint;
  /** Default validity window (ms) for timestamp-anchored actions. */
  defaultTtlMs?: number;
};

export type CreateDealInput = {
  buyerAddress: string;
  sellerAddress: string;
  arbiter: Credential;
  buyer?: Credential;
  seller?: Credential;
  broker?: BrokerConfig | null;
  stablecoin: AssetClass;
  milestones: Array<{ amount: bigint; specHash: string }>;
  deliveryDeadline: number;
  inspectionPeriodMs: number;
  holdbackBps?: number;
  holdbackDurationMs?: number;
  requireMidnightKyc?: boolean;
  termsHash: string;
  minAdaLovelace?: bigint;
  seedUtxo?: UTxO;
};

export type CreateDealResult = {
  built: BuiltTx;
  dealId: string;
  datum: EscrowDatum;
  seedUtxo: SeedUtxo;
};

export type MidnightAuthOptions = {
  midnightAttestation?: MidnightAttestation | MidnightGateRedeemerData;
  midnightGateScript?: PlutusScript;
  midnightGateReferenceScript?: UTxO | SeedUtxo;
  midnightAuthorizer?: ScriptAuthorizer;
};

export type EscrowUtxoInput = UTxO | ParsedEscrowUtxo;

/**
 * Deploy any Plutus V3 validator as a CIP-33 reference script UTxO.
 * Omitting explicit lovelace lets MeshJS v2 compute exact Conway min-UTxO deposit.
 */
export async function deployReferenceScript(params: {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
  script: PlutusScript;
  holderAddress?: string;
}): Promise<{ built: BuiltTx; scriptHash: string; outputIndex: number }> {
  const builder = new TxBuilder({ network: params.network, provider: params.provider });
  const { changeAddress } = await builder.readPayer(params.wallet);
  const built = await builder.build(
    [
      output({
        address: params.holderAddress ?? changeAddress,
        value: {},
        scriptRef: params.script,
        label: "refScript",
      }),
    ],
    { payer: params.wallet },
  );
  const refOut = built.outputs.find((o) => o.label === "refScript") ?? built.outputs[0]!;
  return {
    built,
    scriptHash: resolveScriptHash(params.script.code, params.script.version),
    outputIndex: refOut.outputIndex,
  };
}

/** Pure derivation of the parameterized `escrow_vault` multivalidator script and address. */
export function deriveEscrowScripts(
  settings: Pick<SettingsRef, "policyId" | "tokenName">,
  networkId: CardanoNetworkId,
  blueprint?: Blueprint,
): EscrowScripts {
  const compiled = blueprint
    ? getEscrowValidators(blueprint).escrowVault
    : getBundledValidators().escrowVault;
  const code = applyParamsToScript(
    compiled,
    [settings.policyId, settings.tokenName],
    "Mesh",
  );
  const script: PlutusScript = { code, version: LANGUAGE_VERSION };
  const policyId = resolveScriptHash(script.code, script.version);
  const address = serializePlutusScript(script, undefined, networkId).address;
  return { script, scriptHash: policyId, policyId, address };
}

function utxoAssetQuantity(utxo: UTxO, unit: string): bigint {
  let total = 0n;
  for (const entry of utxo.output.amount) {
    if (entry.unit === unit) total += BigInt(entry.quantity);
  }
  return total;
}

function maxBigInt(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

function taggedPayoutOutput(
  recipient: string,
  stablecoin: AssetClass,
  stablecoinAmount: bigint,
  minLovelace: bigint,
  tag: PayoutTag,
  label: string,
): PartEntry {
  const value: Record<string, bigint> = { lovelace: minLovelace };
  if (stablecoinAmount > 0n) {
    value[assetClassUnit(stablecoin)] = stablecoinAmount;
  }
  return output({
    address: recipient,
    value,
    datum: { type: "inline", data: payoutTagToData(tag) },
    label,
  });
}

function buildOptionalPayoutOutputs(params: {
  datum: EscrowDatum;
  config: EscrowConfig;
  milestoneIdx: number;
  sellerAmount: bigint;
  brokerAmount: bigint;
  treasuryAmount: bigint;
  payoutMinAda: bigint;
}): PartEntry[] {
  const parts: PartEntry[] = [];
  if (params.sellerAmount > 0n) {
    parts.push(
      taggedPayoutOutput(
        params.datum.sellerAddress,
        params.datum.stablecoin,
        params.sellerAmount,
        params.payoutMinAda,
        {
          dealId: params.datum.dealId,
          milestoneIdx: params.milestoneIdx,
          roleTag: ROLE_SELLER,
        },
        "payoutSeller",
      ),
    );
  }
  if (params.brokerAmount > 0n) {
    if (params.datum.broker === null) {
      throw new Error("Broker payout computed without broker config in datum");
    }
    parts.push(
      taggedPayoutOutput(
        params.datum.broker.address,
        params.datum.stablecoin,
        params.brokerAmount,
        params.payoutMinAda,
        {
          dealId: params.datum.dealId,
          milestoneIdx: params.milestoneIdx,
          roleTag: ROLE_BROKER,
        },
        "payoutBroker",
      ),
    );
  }
  if (params.treasuryAmount > 0n) {
    parts.push(
      taggedPayoutOutput(
        params.config.feeTreasury,
        params.datum.stablecoin,
        params.treasuryAmount,
        params.payoutMinAda,
        {
          dealId: params.datum.dealId,
          milestoneIdx: params.milestoneIdx,
          roleTag: ROLE_TREASURY,
        },
        "payoutTreasury",
      ),
    );
  }
  return parts;
}

export class EscrowContract {
  readonly networkId: CardanoNetworkId;
  readonly settings: SettingsRef;
  private readonly provider: CardanoProvider;
  private readonly network: NetworkInput;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly scripts: EscrowScripts;
  private readonly midnightGateScript?: PlutusScript;
  private readonly escrowRefConfig?: UTxO | SeedUtxo;
  private readonly midnightGateRefConfig?: UTxO | SeedUtxo;
  private cachedEscrowRefUtxo?: UTxO;
  private cachedMidnightGateRefUtxo?: UTxO;
  private readonly defaultTtlMs: number;

  constructor(input: EscrowContractInput) {
    this.provider = input.provider;
    this.network = input.network;
    this.wallet = input.wallet;
    this.settings = input.settings;
    this.midnightGateScript = input.midnightGateScript;
    this.escrowRefConfig = input.escrowReferenceScript;
    this.midnightGateRefConfig = input.midnightGateReferenceScript;
    this.defaultTtlMs = input.defaultTtlMs ?? DEFAULT_TX_TTL_MS;
    const netCfg = networkConfig(input.network);
    this.networkId = netCfg.networkId === 1 ? 1 : 0;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.scripts = deriveEscrowScripts(input.settings, this.networkId, input.blueprint);
  }

  private async resolveRefUtxo(ref: UTxO | SeedUtxo): Promise<UTxO> {
    if ("input" in ref && "output" in ref) return ref;
    const utxos = await this.provider.fetchUTxOs(ref.txHash, ref.outputIndex);
    const match = utxos.find((u) => u.input.outputIndex === ref.outputIndex) ?? utxos[0];
    if (match === undefined) {
      throw new Error(
        `CIP-33 reference script UTxO ${ref.txHash}#${ref.outputIndex} not found on-chain`,
      );
    }
    return match;
  }

  private async escrowScriptInput(): Promise<PlutusScriptInput> {
    if (!this.escrowRefConfig) return this.scripts.script;
    this.cachedEscrowRefUtxo ??= await this.resolveRefUtxo(this.escrowRefConfig);
    return {
      reference: this.cachedEscrowRefUtxo,
      scriptHash: this.scripts.scriptHash,
      version: LANGUAGE_VERSION,
    };
  }

  private async midnightGateRefUtxo(
    override?: UTxO | SeedUtxo,
  ): Promise<UTxO | undefined> {
    const target = override ?? this.midnightGateRefConfig;
    if (!target) return undefined;
    if (override) return this.resolveRefUtxo(override);
    this.cachedMidnightGateRefUtxo ??= await this.resolveRefUtxo(target);
    return this.cachedMidnightGateRefUtxo;
  }

  getScripts(): EscrowScripts {
    return this.scripts;
  }

  /**
   * Align a target upper bound (POSIX ms) down to an exact slot start so Plutus V3
   * sees the exact integer written in `funded_at`, `delivered_at`, `disputed_at`, or `start_time`.
   */
  private alignUpperBound(targetMs: number): number {
    const slot = slotAt(networkConfig(this.network), targetMs, "down");
    return this.builder.timeAt(slot);
  }

  /** Align a target lower bound (POSIX ms) up to an exact slot start (`>= targetMs`). */
  private alignLowerBound(targetMs: number): number {
    const slot = slotAt(networkConfig(this.network), targetMs, "up");
    return this.builder.timeAt(slot);
  }

  private parseEscrowUtxo(utxo: UTxO): ParsedEscrowUtxo | null {
    if (!utxo.output.plutusData) return null;
    try {
      const datum = decodeEscrowDatum(utxo.output.plutusData, this.networkId);
      const beaconUnit = this.scripts.policyId + datum.dealId;
      if (utxoAssetQuantity(utxo, beaconUnit) !== 1n) return null;
      return {
        utxo,
        datum,
        remainingStablecoin: utxoAssetQuantity(utxo, assetClassUnit(datum.stablecoin)),
        lovelace: utxoAssetQuantity(utxo, "lovelace"),
        txHash: utxo.input.txHash,
        outputIndex: utxo.input.outputIndex,
      };
    } catch {
      return null;
    }
  }

  private resolveEscrowInput(input: EscrowUtxoInput): ParsedEscrowUtxo {
    if ("datum" in input && "utxo" in input) {
      return input;
    }
    const parsed = this.parseEscrowUtxo(input);
    if (parsed === null) {
      throw new Error(
        `UTxO ${input.input.txHash}#${input.input.outputIndex} does not carry a valid 3scrow beacon NFT and EscrowDatum`,
      );
    }
    return parsed;
  }

  private async requireSettings(): Promise<{ utxo: UTxO; config: EscrowConfig }> {
    const settingsUtxo = await findSettingsUtxo(this.provider, this.settings);
    if (settingsUtxo === undefined || !settingsUtxo.output.plutusData) {
      throw new Error(
        `ProtocolSettings UTxO not found at ${this.settings.address}. Launch settings first.`,
      );
    }
    const { state } = decodeProtocolSettingsUtxo(
      settingsUtxo.output.plutusData,
      this.networkId,
    );
    return { utxo: settingsUtxo, config: state.current };
  }

  private async resolveMidnightAuthParts(
    datum: EscrowDatum,
    config: EscrowConfig,
    options: MidnightAuthOptions,
  ): Promise<PartEntry[]> {
    if (options.midnightAuthorizer) {
      return authorizationParts(config.midnightGate, options.midnightAuthorizer);
    }
    if (config.midnightGate.kind === "key") {
      return authorizationParts(config.midnightGate, undefined);
    }
    const gateScript = options.midnightGateScript ?? this.midnightGateScript;
    if (!options.midnightAttestation || !gateScript) {
      throw new Error(
        "This transition requires Midnight gate authorization: provide `midnightAttestation` and `midnightGateScript` (or `midnightAuthorizer`).",
      );
    }
    if (options.midnightAttestation.dealId.toLowerCase() !== datum.dealId.toLowerCase()) {
      throw new Error(
        `Midnight attestation dealId (${options.midnightAttestation.dealId}) does not match escrow dealId (${datum.dealId})`,
      );
    }
    if (
      options.midnightAttestation.termsHash.toLowerCase() !==
      datum.termsHash.toLowerCase()
    ) {
      throw new Error("Midnight attestation termsHash does not match escrow termsHash");
    }
    const refUtxo = await this.midnightGateRefUtxo(options.midnightGateReferenceScript);
    return authorizationParts(
      config.midnightGate,
      buildMidnightGateAuthorizer(gateScript, options.midnightAttestation, refUtxo),
    );
  }

  private async detectActor(
    datum: EscrowDatum,
    explicit?: "buyer" | "seller",
  ): Promise<"buyer" | "seller"> {
    if (explicit) return explicit;
    try {
      const { changeAddress } = await this.builder.readPayer(this.wallet);
      const payerCred = credentialFromAddress(changeAddress);
      if (credentialsEqual(payerCred, datum.buyer)) return "buyer";
      if (credentialsEqual(payerCred, datum.seller)) return "seller";
    } catch {
      // Fall back to buyer when payer address is unavailable.
    }
    return "buyer";
  }

  async listDeals(): Promise<ParsedEscrowUtxo[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.scripts.address);
    const deals: ParsedEscrowUtxo[] = [];
    for (const utxo of utxos) {
      const parsed = this.parseEscrowUtxo(utxo);
      if (parsed !== null) deals.push(parsed);
    }
    return deals;
  }

  async getDeal(dealId: string): Promise<ParsedEscrowUtxo | undefined> {
    const cleanId = normalizeHex(dealId, 32, "dealId");
    const utxos = await this.provider.fetchAddressUTxOs(
      this.scripts.address,
      this.scripts.policyId + cleanId,
    );
    for (const utxo of utxos) {
      const parsed = this.parseEscrowUtxo(utxo);
      if (parsed !== null && parsed.datum.dealId === cleanId) return parsed;
    }
    return undefined;
  }

  async findDealUtxo(txHash: string): Promise<ParsedEscrowUtxo | undefined> {
    const utxos = await this.provider.fetchUTxOs(txHash);
    for (const utxo of utxos) {
      if (utxo.output.address !== this.scripts.address) continue;
      const parsed = this.parseEscrowUtxo(utxo);
      if (parsed !== null) return parsed;
    }
    return undefined;
  }

  async createDeal(input: CreateDealInput): Promise<CreateDealResult> {
    const { utxo: settingsUtxo, config } = await this.requireSettings();
    if (config.paused) {
      throw new Error("Protocol is currently paused; new deals cannot be created");
    }

    const buyerCred = input.buyer ?? credentialFromAddress(input.buyerAddress);
    const sellerCred = input.seller ?? credentialFromAddress(input.sellerAddress);
    if (!credentialsEqual(credentialFromAddress(input.buyerAddress), buyerCred)) {
      throw new Error("buyerAddress payment credential must match buyer credential");
    }
    if (!credentialsEqual(credentialFromAddress(input.sellerAddress), sellerCred)) {
      throw new Error("sellerAddress payment credential must match seller credential");
    }

    const isAllowedCoin = config.allowedStablecoins.some(
      (c) =>
        c.policyId.toLowerCase() === input.stablecoin.policyId.toLowerCase() &&
        c.assetName.toLowerCase() === input.stablecoin.assetName.toLowerCase(),
    );
    if (!isAllowedCoin) {
      throw new Error(
        `Stablecoin ${assetClassUnit(input.stablecoin)} is not allowlisted in ProtocolSettings`,
      );
    }

    if (input.milestones.length < 1 || input.milestones.length > MAX_MILESTONES) {
      throw new Error(
        `Deal requires 1..=${MAX_MILESTONES} milestones, got ${input.milestones.length}`,
      );
    }
    let totalAmount = 0n;
    const milestones = input.milestones.map((m, idx) => {
      if (m.amount <= 0n) {
        throw new Error(`Milestone ${idx} amount must be > 0`);
      }
      totalAmount += m.amount;
      return {
        amount: m.amount,
        specHash: normalizeHex(m.specHash, 32, `milestones[${idx}].specHash`),
        released: false,
      };
    });

    if (input.inspectionPeriodMs < config.minInspectionMs) {
      throw new Error(
        `inspectionPeriodMs (${input.inspectionPeriodMs}) is below protocol minimum (${config.minInspectionMs})`,
      );
    }
    const holdbackBps = input.holdbackBps ?? 0;
    const holdbackDurationMs = input.holdbackDurationMs ?? 0;
    if (holdbackBps < 0 || holdbackBps > MAX_HOLDBACK_BPS) {
      throw new Error(`holdbackBps must be in 0..=${MAX_HOLDBACK_BPS}`);
    }
    if (holdbackBps > 0 && holdbackDurationMs <= 0) {
      throw new Error("holdbackDurationMs must be > 0 when holdbackBps > 0");
    }
    const broker = input.broker ?? null;
    if (broker !== null) {
      if (broker.feeBps < 1 || broker.feeBps > MAX_BROKER_FEE_BPS) {
        throw new Error(`broker.feeBps must be in 1..=${MAX_BROKER_FEE_BPS}`);
      }
      if (config.protocolFeeBps + broker.feeBps > MAX_TOTAL_FEE_BPS) {
        throw new Error(
          `Combined protocol + broker fee (${config.protocolFeeBps + broker.feeBps} bps) exceeds ${MAX_TOTAL_FEE_BPS} bps`,
        );
      }
    }

    const computedDefaultAda =
      DEFAULT_ESCROW_MIN_ADA +
      BigInt(Math.max(0, milestones.length - 2)) * 250_000n;
    const minAdaLovelace = input.minAdaLovelace ?? computedDefaultAda;
    if (minAdaLovelace < MIN_ESCROW_ADA) {
      throw new Error(`minAdaLovelace must be >= ${MIN_ESCROW_ADA}`);
    }
    const termsHash = normalizeHex(input.termsHash, 32, "termsHash");

    const { utxos } = await this.builder.readPayer(this.wallet);
    const seed =
      input.seedUtxo ??
      (() => {
        const picked =
          utxos.find((u) => Object.keys(u.value).every((k) => k === "lovelace")) ??
          utxos[0];
        if (picked === undefined) {
          throw new Error("No UTxOs found in wallet to seed deal");
        }
        return toMeshUtxo(picked);
      })();

    const seedUtxo: SeedUtxo = {
      txHash: seed.input.txHash,
      outputIndex: seed.input.outputIndex,
    };
    const dealId = computeDealId(seedUtxo.txHash, seedUtxo.outputIndex);

    const datum: EscrowDatum = {
      dealId,
      buyer: buyerCred,
      buyerAddress: input.buyerAddress,
      seller: sellerCred,
      sellerAddress: input.sellerAddress,
      arbiter: input.arbiter,
      broker,
      stablecoin: input.stablecoin,
      totalAmount,
      milestones,
      currentMilestone: 0,
      deliveryDeadline: input.deliveryDeadline,
      inspectionPeriodMs: input.inspectionPeriodMs,
      holdbackBps,
      holdbackDurationMs,
      requireMidnightKyc: input.requireMidnightKyc ?? false,
      termsHash,
      minAdaLovelace,
      status: { kind: "AwaitingFunding" },
    };

    const beaconUnit = this.scripts.policyId + dealId;
    const escrowScript = await this.escrowScriptInput();
    const built = await this.builder.build(
      [
        spend.pubKey({ utxo: seed, label: "seed" }),
        mint.plutus({
          script: escrowScript,
          redeemer: {
            data: escrowMintRedeemerToData({ kind: "CreateDeal", seedUtxo }),
          },
          assets: { [dealId]: 1n },
        }),
        output({
          address: this.scripts.address,
          value: { lovelace: minAdaLovelace, [beaconUnit]: 1n },
          datum: { type: "inline", data: escrowDatumToData(datum) },
          label: "escrow",
        }),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
      ],
      { payer: this.wallet },
    );

    return { built, dealId, datum, seedUtxo };
  }

  async fundEscrow(
    escrowInput: EscrowUtxoInput,
    options: MidnightAuthOptions & {
      buyerAuthorizer?: ScriptAuthorizer;
      now?: number;
      ttlMs?: number;
    } = {},
  ): Promise<{ built: BuiltTx; nextDatum: EscrowDatum }> {
    const { utxo, datum } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "AwaitingFunding") {
      throw new Error(`Cannot fund deal in status ${datum.status.kind}`);
    }

    const { utxo: settingsUtxo, config } = await this.requireSettings();
    const now = options.now ?? (await chainTime(this.provider));
    const upperMs = this.alignUpperBound(now + (options.ttlMs ?? this.defaultTtlMs));

    const nextDatum: EscrowDatum = {
      ...datum,
      status: {
        kind: "Funded",
        fundedAt: upperMs,
        deliveredAt: null,
        deliveryHash: null,
      },
    };

    const beaconUnit = this.scripts.policyId + datum.dealId;
    const stableUnit = assetClassUnit(datum.stablecoin);
    const escrowScript = await this.escrowScriptInput();
    const midnightParts = datum.requireMidnightKyc
      ? await this.resolveMidnightAuthParts(datum, config, options)
      : [];
    const parts: PartEntry[] = [
      spend.plutus({
        utxo,
        script: escrowScript,
        redeemer: { data: escrowSpendRedeemerToData({ kind: "FundEscrow" }) },
        label: "escrow",
      }),
      output({
        address: utxo.output.address,
        value: {
          lovelace: datum.minAdaLovelace,
          [beaconUnit]: 1n,
          [stableUnit]: datum.totalAmount,
        },
        datum: { type: "inline", data: escrowDatumToData(nextDatum) },
        label: "escrowContinuing",
      }),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      validity({ until: upperMs }),
      authorizationParts(datum.buyer, options.buyerAuthorizer),
      ...midnightParts,
    ];

    const built = await this.builder.build(parts, { payer: this.wallet });
    return { built, nextDatum };
  }

  async cancelUnfunded(
    escrowInput: EscrowUtxoInput,
    options: {
      actor?: "buyer" | "seller";
      authorizer?: ScriptAuthorizer;
    } = {},
  ): Promise<BuiltTx> {
    const { utxo, datum } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "AwaitingFunding") {
      throw new Error(`Cannot cancelUnfunded deal in status ${datum.status.kind}`);
    }

    const actor = await this.detectActor(datum, options.actor);
    const actorCred = actor === "seller" ? datum.seller : datum.buyer;
    const escrowScript = await this.escrowScriptInput();

    return this.builder.build(
      [
        spend.plutus({
          utxo,
          script: escrowScript,
          redeemer: { data: escrowSpendRedeemerToData({ kind: "CancelUnfunded" }) },
          label: "escrow",
        }),
        mint.plutus({
          script: escrowScript,
          redeemer: {
            data: escrowMintRedeemerToData({ kind: "BurnDeal", dealId: datum.dealId }),
          },
          assets: { [datum.dealId]: -1n },
        }),
        taggedPayoutOutput(
          datum.buyerAddress,
          datum.stablecoin,
          0n,
          datum.minAdaLovelace,
          {
            dealId: datum.dealId,
            milestoneIdx: TERMINAL_MILESTONE_IDX,
            roleTag: ROLE_BUYER,
          },
          "buyerMinAdaReturn",
        ),
        authorizationParts(actorCred, options.authorizer),
      ],
      { payer: this.wallet },
    );
  }

  async markDelivered(
    escrowInput: EscrowUtxoInput,
    deliveryHash: string,
    options: {
      sellerAuthorizer?: ScriptAuthorizer;
      now?: number;
      ttlMs?: number;
    } = {},
  ): Promise<{ built: BuiltTx; nextDatum: EscrowDatum }> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "Funded" || datum.status.deliveredAt !== null) {
      throw new Error("Deal must be Funded with no pending delivery to markDelivered");
    }

    const cleanDeliveryHash = normalizeHex(deliveryHash, 32, "deliveryHash");
    const now = options.now ?? (await chainTime(this.provider));
    const rawUpper = Math.min(
      now + (options.ttlMs ?? this.defaultTtlMs),
      datum.deliveryDeadline,
    );
    const upperMs = this.alignUpperBound(rawUpper);
    if (upperMs > datum.deliveryDeadline) {
      throw new Error(
        `Validity upper bound (${upperMs}) exceeds deliveryDeadline (${datum.deliveryDeadline})`,
      );
    }

    const nextDatum: EscrowDatum = {
      ...datum,
      status: {
        kind: "Funded",
        fundedAt: datum.status.fundedAt,
        deliveredAt: upperMs,
        deliveryHash: cleanDeliveryHash,
      },
    };

    const beaconUnit = this.scripts.policyId + datum.dealId;
    const stableUnit = assetClassUnit(datum.stablecoin);
    const escrowScript = await this.escrowScriptInput();
    const built = await this.builder.build(
      [
        spend.plutus({
          utxo,
          script: escrowScript,
          redeemer: {
            data: escrowSpendRedeemerToData({
              kind: "MarkDelivered",
              deliveryHash: cleanDeliveryHash,
            }),
          },
          label: "escrow",
        }),
        output({
          address: utxo.output.address,
          value: {
            lovelace: datum.minAdaLovelace,
            [beaconUnit]: 1n,
            [stableUnit]: remainingStablecoin,
          },
          datum: { type: "inline", data: escrowDatumToData(nextDatum) },
          label: "escrowContinuing",
        }),
        validity({ until: upperMs }),
        authorizationParts(datum.seller, options.sellerAuthorizer),
      ],
      { payer: this.wallet },
    );

    return { built, nextDatum };
  }

  async approveMilestone(
    escrowInput: EscrowUtxoInput,
    options: MidnightAuthOptions & {
      buyerAuthorizer?: ScriptAuthorizer;
      payoutMinAda?: bigint;
    } = {},
  ): Promise<{ built: BuiltTx; nextDatum: EscrowDatum }> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "Funded") {
      throw new Error(`Cannot approveMilestone in status ${datum.status.kind}`);
    }
    if (datum.currentMilestone >= datum.milestones.length - 1) {
      throw new Error("Active milestone is final; call approveFinal instead");
    }

    const activeMilestone = datum.milestones[datum.currentMilestone];
    if (!activeMilestone || activeMilestone.released) {
      throw new Error(`Milestone ${datum.currentMilestone} is not releasable`);
    }

    const { utxo: settingsUtxo, config } = await this.requireSettings();
    const split = calcMilestoneSplit(
      activeMilestone.amount,
      config.protocolFeeBps,
      datum.broker,
    );
    const nextRemaining = remainingStablecoin - activeMilestone.amount;
    if (nextRemaining <= 0n) {
      throw new Error("Continuing escrow output would have non-positive stablecoin balance");
    }

    const updatedMilestones = datum.milestones.map((m, idx) =>
      idx === datum.currentMilestone ? { ...m, released: true } : m,
    );
    const nextDatum: EscrowDatum = {
      ...datum,
      milestones: updatedMilestones,
      currentMilestone: datum.currentMilestone + 1,
      status: {
        kind: "Funded",
        fundedAt: datum.status.fundedAt,
        deliveredAt: null,
        deliveryHash: null,
      },
    };

    const beaconUnit = this.scripts.policyId + datum.dealId;
    const stableUnit = assetClassUnit(datum.stablecoin);
    const payoutMinAda = options.payoutMinAda ?? DEFAULT_PAYOUT_MIN_ADA;
    const escrowScript = await this.escrowScriptInput();
    const midnightParts = datum.requireMidnightKyc
      ? await this.resolveMidnightAuthParts(datum, config, options)
      : [];

    const parts: PartEntry[] = [
      spend.plutus({
        utxo,
        script: escrowScript,
        redeemer: { data: escrowSpendRedeemerToData({ kind: "ApproveMilestone" }) },
        label: "escrow",
      }),
      ...buildOptionalPayoutOutputs({
        datum,
        config,
        milestoneIdx: datum.currentMilestone,
        sellerAmount: split.sellerNet,
        brokerAmount: split.brokerFee,
        treasuryAmount: split.protocolFee,
        payoutMinAda,
      }),
      output({
        address: utxo.output.address,
        value: {
          lovelace: datum.minAdaLovelace,
          [beaconUnit]: 1n,
          [stableUnit]: nextRemaining,
        },
        datum: { type: "inline", data: escrowDatumToData(nextDatum) },
        label: "escrowContinuing",
      }),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      authorizationParts(datum.buyer, options.buyerAuthorizer),
      ...midnightParts,
    ];

    const built = await this.builder.build(parts, { payer: this.wallet });
    return { built, nextDatum };
  }

  async approveFinal(
    escrowInput: EscrowUtxoInput,
    options: MidnightAuthOptions & {
      buyerAuthorizer?: ScriptAuthorizer;
      now?: number;
      ttlMs?: number;
      payoutMinAda?: bigint;
      holdbackMinAda?: bigint;
    } = {},
  ): Promise<{ built: BuiltTx; holdbackDatum: VestingDatum | null }> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "Funded") {
      throw new Error(`Cannot approveFinal in status ${datum.status.kind}`);
    }
    if (datum.currentMilestone !== datum.milestones.length - 1) {
      throw new Error("Active milestone is not the final milestone");
    }

    const { utxo: settingsUtxo, config } = await this.requireSettings();
    const split = calcFinalSplit(
      remainingStablecoin,
      config.protocolFeeBps,
      datum.broker,
      datum.holdbackBps,
    );
    const payoutMinAda = options.payoutMinAda ?? DEFAULT_PAYOUT_MIN_ADA;

    let holdbackDatum: VestingDatum | null = null;
    const holdbackParts: PartEntry[] = [];
    if (split.holdbackAmount > 0n) {
      const now = options.now ?? (await chainTime(this.provider));
      const upperMs = this.alignUpperBound(now + (options.ttlMs ?? this.defaultTtlMs));
      const holdback = buildHoldbackOutputParts({
        vestingScriptHash: config.vestingScriptHash,
        seller: datum.seller,
        buyer: datum.buyer,
        stablecoin: datum.stablecoin,
        holdbackAmount: split.holdbackAmount,
        startTime: upperMs,
        holdbackDurationMs: datum.holdbackDurationMs,
        networkId: this.networkId,
        minUtxoLovelace: options.holdbackMinAda,
      });
      holdbackDatum = holdback.datum;
      holdbackParts.push(...holdback.parts, validity({ until: upperMs }));
    }

    const escrowScript = await this.escrowScriptInput();
    const midnightParts = datum.requireMidnightKyc
      ? await this.resolveMidnightAuthParts(datum, config, options)
      : [];

    const parts: PartEntry[] = [
      spend.plutus({
        utxo,
        script: escrowScript,
        redeemer: { data: escrowSpendRedeemerToData({ kind: "ApproveFinal" }) },
        label: "escrow",
      }),
      mint.plutus({
        script: escrowScript,
        redeemer: {
          data: escrowMintRedeemerToData({ kind: "BurnDeal", dealId: datum.dealId }),
        },
        assets: { [datum.dealId]: -1n },
      }),
      ...buildOptionalPayoutOutputs({
        datum,
        config,
        milestoneIdx: TERMINAL_MILESTONE_IDX,
        sellerAmount: split.immediateSeller,
        brokerAmount: split.brokerFee,
        treasuryAmount: split.protocolFee,
        payoutMinAda,
      }),
      taggedPayoutOutput(
        datum.buyerAddress,
        datum.stablecoin,
        0n,
        datum.minAdaLovelace,
        {
          dealId: datum.dealId,
          milestoneIdx: TERMINAL_MILESTONE_IDX,
          roleTag: ROLE_BUYER,
        },
        "buyerMinAdaReturn",
      ),
      ...holdbackParts,
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      authorizationParts(datum.buyer, options.buyerAuthorizer),
      ...midnightParts,
    ];

    const built = await this.builder.build(parts, { payer: this.wallet });
    return { built, holdbackDatum };
  }

  async autoRelease(
    escrowInput: EscrowUtxoInput,
    options: MidnightAuthOptions & {
      sellerAuthorizer?: ScriptAuthorizer;
      now?: number;
      ttlMs?: number;
      payoutMinAda?: bigint;
      holdbackMinAda?: bigint;
    } = {},
  ): Promise<{
    built: BuiltTx;
    isFinal: boolean;
    nextDatum: EscrowDatum | null;
    holdbackDatum: VestingDatum | null;
  }> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "Funded" || datum.status.deliveredAt === null) {
      throw new Error("Deal must be Funded and marked delivered before autoRelease");
    }

    const { utxo: settingsUtxo, config } = await this.requireSettings();
    const now = options.now ?? (await chainTime(this.provider));
    const threshold = datum.status.deliveredAt + datum.inspectionPeriodMs;
    const validFrom = this.alignLowerBound(Math.max(now, threshold));
    const payoutMinAda = options.payoutMinAda ?? DEFAULT_PAYOUT_MIN_ADA;
    const isFinal = datum.currentMilestone === datum.milestones.length - 1;

    const escrowScript = await this.escrowScriptInput();
    const optionalMidnight =
      options.midnightAttestation || options.midnightAuthorizer
        ? await this.resolveMidnightAuthParts(datum, config, options)
        : [];

    if (!isFinal) {
      const activeMilestone = datum.milestones[datum.currentMilestone]!;
      const split = calcMilestoneSplit(
        activeMilestone.amount,
        config.protocolFeeBps,
        datum.broker,
      );
      const nextRemaining = remainingStablecoin - activeMilestone.amount;
      const updatedMilestones = datum.milestones.map((m, idx) =>
        idx === datum.currentMilestone ? { ...m, released: true } : m,
      );
      const nextDatum: EscrowDatum = {
        ...datum,
        milestones: updatedMilestones,
        currentMilestone: datum.currentMilestone + 1,
        status: {
          kind: "Funded",
          fundedAt: datum.status.fundedAt,
          deliveredAt: null,
          deliveryHash: null,
        },
      };
      const beaconUnit = this.scripts.policyId + datum.dealId;
      const stableUnit = assetClassUnit(datum.stablecoin);

      const built = await this.builder.build(
        [
          spend.plutus({
            utxo,
            script: escrowScript,
            redeemer: { data: escrowSpendRedeemerToData({ kind: "AutoRelease" }) },
            label: "escrow",
          }),
          ...buildOptionalPayoutOutputs({
            datum,
            config,
            milestoneIdx: datum.currentMilestone,
            sellerAmount: split.sellerNet,
            brokerAmount: split.brokerFee,
            treasuryAmount: split.protocolFee,
            payoutMinAda,
          }),
          output({
            address: utxo.output.address,
            value: {
              lovelace: datum.minAdaLovelace,
              [beaconUnit]: 1n,
              [stableUnit]: nextRemaining,
            },
            datum: { type: "inline", data: escrowDatumToData(nextDatum) },
            label: "escrowContinuing",
          }),
          referenceInput({ utxo: settingsUtxo, label: "settings" }),
          validity({ from: validFrom }),
          authorizationParts(datum.seller, options.sellerAuthorizer),
          ...optionalMidnight,
        ],
        { payer: this.wallet },
      );

      return { built, isFinal: false, nextDatum, holdbackDatum: null };
    }

    const split = calcFinalSplit(
      remainingStablecoin,
      config.protocolFeeBps,
      datum.broker,
      datum.holdbackBps,
    );
    let holdbackDatum: VestingDatum | null = null;
    const holdbackParts: PartEntry[] = [];
    let validityPart: PartEntry = validity({ from: validFrom });

    if (split.holdbackAmount > 0n) {
      const upperMs = this.alignUpperBound(
        validFrom + (options.ttlMs ?? this.defaultTtlMs),
      );
      const holdback = buildHoldbackOutputParts({
        vestingScriptHash: config.vestingScriptHash,
        seller: datum.seller,
        buyer: datum.buyer,
        stablecoin: datum.stablecoin,
        holdbackAmount: split.holdbackAmount,
        startTime: upperMs,
        holdbackDurationMs: datum.holdbackDurationMs,
        networkId: this.networkId,
        minUtxoLovelace: options.holdbackMinAda,
      });
      holdbackDatum = holdback.datum;
      holdbackParts.push(...holdback.parts);
      validityPart = validity({ from: validFrom, until: upperMs });
    }

    const built = await this.builder.build(
      [
        spend.plutus({
          utxo,
          script: escrowScript,
          redeemer: { data: escrowSpendRedeemerToData({ kind: "AutoRelease" }) },
          label: "escrow",
        }),
        mint.plutus({
          script: escrowScript,
          redeemer: {
            data: escrowMintRedeemerToData({ kind: "BurnDeal", dealId: datum.dealId }),
          },
          assets: { [datum.dealId]: -1n },
        }),
        ...buildOptionalPayoutOutputs({
          datum,
          config,
          milestoneIdx: TERMINAL_MILESTONE_IDX,
          sellerAmount: split.immediateSeller,
          brokerAmount: split.brokerFee,
          treasuryAmount: split.protocolFee,
          payoutMinAda,
        }),
        taggedPayoutOutput(
          datum.buyerAddress,
          datum.stablecoin,
          0n,
          datum.minAdaLovelace,
          {
            dealId: datum.dealId,
            milestoneIdx: TERMINAL_MILESTONE_IDX,
            roleTag: ROLE_BUYER,
          },
          "buyerMinAdaReturn",
        ),
        ...holdbackParts,
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        validityPart,
        authorizationParts(datum.seller, options.sellerAuthorizer),
        ...optionalMidnight,
      ],
      { payer: this.wallet },
    );

    return { built, isFinal: true, nextDatum: null, holdbackDatum };
  }

  async raiseDispute(
    escrowInput: EscrowUtxoInput,
    evidenceRoot: string,
    options: {
      raisedBy?: "buyer" | "seller";
      authorizer?: ScriptAuthorizer;
      now?: number;
      ttlMs?: number;
    } = {},
  ): Promise<{ built: BuiltTx; nextDatum: EscrowDatum }> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "Funded") {
      throw new Error(`Cannot raiseDispute in status ${datum.status.kind}`);
    }

    const cleanEvidenceRoot = normalizeHex(evidenceRoot, 32, "evidenceRoot");
    const actor = await this.detectActor(datum, options.raisedBy);
    const raisedByBuyer = actor === "buyer";
    const actorCred = raisedByBuyer ? datum.buyer : datum.seller;

    const now = options.now ?? (await chainTime(this.provider));
    const upperMs = this.alignUpperBound(now + (options.ttlMs ?? this.defaultTtlMs));

    const nextDatum: EscrowDatum = {
      ...datum,
      status: {
        kind: "Disputed",
        disputedAt: upperMs,
        raisedByBuyer,
        evidenceRoot: cleanEvidenceRoot,
      },
    };

    const beaconUnit = this.scripts.policyId + datum.dealId;
    const stableUnit = assetClassUnit(datum.stablecoin);
    const escrowScript = await this.escrowScriptInput();
    const built = await this.builder.build(
      [
        spend.plutus({
          utxo,
          script: escrowScript,
          redeemer: {
            data: escrowSpendRedeemerToData({
              kind: "RaiseDispute",
              evidenceRoot: cleanEvidenceRoot,
            }),
          },
          label: "escrow",
        }),
        output({
          address: utxo.output.address,
          value: {
            lovelace: datum.minAdaLovelace,
            [beaconUnit]: 1n,
            [stableUnit]: remainingStablecoin,
          },
          datum: { type: "inline", data: escrowDatumToData(nextDatum) },
          label: "escrowContinuing",
        }),
        validity({ until: upperMs }),
        authorizationParts(actorCred, options.authorizer),
      ],
      { payer: this.wallet },
    );

    return { built, nextDatum };
  }

  async resolveDispute(
    escrowInput: EscrowUtxoInput,
    options: MidnightAuthOptions & {
      buyerBps: number;
      sellerBps: number;
      verdictHash: string;
      arbiterAuthorizer?: ScriptAuthorizer;
      payoutMinAda?: bigint;
    },
  ): Promise<BuiltTx> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "Disputed") {
      throw new Error(`Cannot resolveDispute in status ${datum.status.kind}`);
    }
    if (
      !Number.isInteger(options.buyerBps) ||
      !Number.isInteger(options.sellerBps) ||
      options.buyerBps < 0 ||
      options.sellerBps < 0 ||
      options.buyerBps + options.sellerBps !== BPS_DENOMINATOR
    ) {
      throw new Error(
        `Dispute split must sum to ${BPS_DENOMINATOR} bps, got ${options.buyerBps} + ${options.sellerBps}`,
      );
    }

    const cleanVerdictHash = normalizeHex(options.verdictHash, 32, "verdictHash");
    if (options.midnightAttestation) {
      if (options.midnightAttestation.actionCode !== ACTION_DISPUTE_VERDICT) {
        throw new Error(
          `resolveDispute requires Midnight actionCode=${ACTION_DISPUTE_VERDICT}, got ${options.midnightAttestation.actionCode}`,
        );
      }
      const expectedCommitment = computeVerdictCommitment(
        datum.dealId,
        options.buyerBps,
        options.sellerBps,
        cleanVerdictHash,
      );
      if (
        options.midnightAttestation.payloadHash.toLowerCase() !==
        expectedCommitment.toLowerCase()
      ) {
        throw new Error(
          "Midnight attestation payloadHash does not match verdict commitment for (dealId, buyerBps, sellerBps, verdictHash)",
        );
      }
    }

    const { utxo: settingsUtxo, config } = await this.requireSettings();
    const split = calcDisputeSplit(
      remainingStablecoin,
      config.protocolFeeBps,
      datum.broker,
      options.buyerBps,
    );
    const payoutMinAda = options.payoutMinAda ?? DEFAULT_PAYOUT_MIN_ADA;
    const buyerLovelace = maxBigInt(datum.minAdaLovelace, payoutMinAda);

    const escrowScript = await this.escrowScriptInput();
    const midnightParts = await this.resolveMidnightAuthParts(datum, config, options);

    const parts: PartEntry[] = [
      spend.plutus({
        utxo,
        script: escrowScript,
        redeemer: {
          data: escrowSpendRedeemerToData({
            kind: "ResolveDispute",
            buyerBps: options.buyerBps,
            sellerBps: options.sellerBps,
            verdictHash: cleanVerdictHash,
          }),
        },
        label: "escrow",
      }),
      mint.plutus({
        script: escrowScript,
        redeemer: {
          data: escrowMintRedeemerToData({ kind: "BurnDeal", dealId: datum.dealId }),
        },
        assets: { [datum.dealId]: -1n },
      }),
      ...buildOptionalPayoutOutputs({
        datum,
        config,
        milestoneIdx: TERMINAL_MILESTONE_IDX,
        sellerAmount: split.sellerNet,
        brokerAmount: split.brokerFee,
        treasuryAmount: split.protocolFee,
        payoutMinAda,
      }),
      taggedPayoutOutput(
        datum.buyerAddress,
        datum.stablecoin,
        split.buyerShare,
        buyerLovelace,
        {
          dealId: datum.dealId,
          milestoneIdx: TERMINAL_MILESTONE_IDX,
          roleTag: ROLE_BUYER,
        },
        "payoutBuyer",
      ),
      referenceInput({ utxo: settingsUtxo, label: "settings" }),
      authorizationParts(datum.arbiter, options.arbiterAuthorizer),
      ...midnightParts,
    ];

    return this.builder.build(parts, { payer: this.wallet });
  }

  /**
   * Build a MutualOverride transaction requiring both Buyer and Seller authorization.
   * Returns an unsigned `BuiltTx` for multi-wallet co-signing, or signs directly when
   * `coSigners` is supplied.
   */
  async mutualOverride(
    escrowInput: EscrowUtxoInput,
    options: {
      buyerBps: number;
      sellerBps: number;
      buyerAuthorizer?: ScriptAuthorizer;
      sellerAuthorizer?: ScriptAuthorizer;
      coSigners?: Signer[];
      payoutMinAda?: bigint;
    },
  ): Promise<BuiltTx> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind === "AwaitingFunding") {
      throw new Error("Cannot mutualOverride an unfunded deal; use cancelUnfunded");
    }
    if (
      !Number.isInteger(options.buyerBps) ||
      !Number.isInteger(options.sellerBps) ||
      options.buyerBps < 0 ||
      options.sellerBps < 0 ||
      options.buyerBps + options.sellerBps !== BPS_DENOMINATOR
    ) {
      throw new Error(
        `MutualOverride split must sum to ${BPS_DENOMINATOR} bps, got ${options.buyerBps} + ${options.sellerBps}`,
      );
    }

    const { utxo: settingsUtxo, config } = await this.requireSettings();
    const split = calcMutualSplit(
      remainingStablecoin,
      config.protocolFeeBps,
      datum.broker,
      options.buyerBps,
    );
    const payoutMinAda = options.payoutMinAda ?? DEFAULT_PAYOUT_MIN_ADA;
    const buyerLovelace = maxBigInt(datum.minAdaLovelace, payoutMinAda);

    const escrowScript = await this.escrowScriptInput();
    const built = await this.builder.build(
      [
        spend.plutus({
          utxo,
          script: escrowScript,
          redeemer: {
            data: escrowSpendRedeemerToData({
              kind: "MutualOverride",
              buyerBps: options.buyerBps,
              sellerBps: options.sellerBps,
            }),
          },
          label: "escrow",
        }),
        mint.plutus({
          script: escrowScript,
          redeemer: {
            data: escrowMintRedeemerToData({ kind: "BurnDeal", dealId: datum.dealId }),
          },
          assets: { [datum.dealId]: -1n },
        }),
        ...buildOptionalPayoutOutputs({
          datum,
          config,
          milestoneIdx: TERMINAL_MILESTONE_IDX,
          sellerAmount: split.sellerNet,
          brokerAmount: split.brokerFee,
          treasuryAmount: split.protocolFee,
          payoutMinAda,
        }),
        taggedPayoutOutput(
          datum.buyerAddress,
          datum.stablecoin,
          split.buyerShare,
          buyerLovelace,
          {
            dealId: datum.dealId,
            milestoneIdx: TERMINAL_MILESTONE_IDX,
            roleTag: ROLE_BUYER,
          },
          "payoutBuyer",
        ),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        authorizationParts(datum.buyer, options.buyerAuthorizer),
        authorizationParts(datum.seller, options.sellerAuthorizer),
      ],
      { payer: this.wallet },
    );

    if (options.coSigners && options.coSigners.length > 0) {
      await built.sign({ signers: options.coSigners });
    }
    return built;
  }

  async timeoutRefund(
    escrowInput: EscrowUtxoInput,
    options: {
      buyerAuthorizer?: ScriptAuthorizer;
      now?: number;
    } = {},
  ): Promise<BuiltTx> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "Funded" || datum.status.deliveredAt !== null) {
      throw new Error(
        "Deal must be Funded with no delivery recorded to claim timeoutRefund",
      );
    }

    const now = options.now ?? (await chainTime(this.provider));
    const validFrom = this.alignLowerBound(Math.max(now, datum.deliveryDeadline));
    const buyerLovelace = maxBigInt(datum.minAdaLovelace, DEFAULT_PAYOUT_MIN_ADA);

    const escrowScript = await this.escrowScriptInput();
    return this.builder.build(
      [
        spend.plutus({
          utxo,
          script: escrowScript,
          redeemer: { data: escrowSpendRedeemerToData({ kind: "TimeoutRefund" }) },
          label: "escrow",
        }),
        mint.plutus({
          script: escrowScript,
          redeemer: {
            data: escrowMintRedeemerToData({ kind: "BurnDeal", dealId: datum.dealId }),
          },
          assets: { [datum.dealId]: -1n },
        }),
        taggedPayoutOutput(
          datum.buyerAddress,
          datum.stablecoin,
          remainingStablecoin,
          buyerLovelace,
          {
            dealId: datum.dealId,
            milestoneIdx: TERMINAL_MILESTONE_IDX,
            roleTag: ROLE_BUYER,
          },
          "buyerRefund",
        ),
        validity({ from: validFrom }),
        authorizationParts(datum.buyer, options.buyerAuthorizer),
      ],
      { payer: this.wallet },
    );
  }

  async arbiterTimeoutFallback(
    escrowInput: EscrowUtxoInput,
    options: {
      buyerAuthorizer?: ScriptAuthorizer;
      now?: number;
    } = {},
  ): Promise<BuiltTx> {
    const { utxo, datum, remainingStablecoin } = this.resolveEscrowInput(escrowInput);
    if (datum.status.kind !== "Disputed") {
      throw new Error(`Cannot claim arbiterTimeoutFallback in status ${datum.status.kind}`);
    }

    const { utxo: settingsUtxo, config } = await this.requireSettings();
    const now = options.now ?? (await chainTime(this.provider));
    const threshold = datum.status.disputedAt + config.disputeTimeoutMs;
    const validFrom = this.alignLowerBound(Math.max(now, threshold));
    const buyerLovelace = maxBigInt(datum.minAdaLovelace, DEFAULT_PAYOUT_MIN_ADA);

    const escrowScript = await this.escrowScriptInput();
    return this.builder.build(
      [
        spend.plutus({
          utxo,
          script: escrowScript,
          redeemer: {
            data: escrowSpendRedeemerToData({ kind: "ArbiterTimeoutFallback" }),
          },
          label: "escrow",
        }),
        mint.plutus({
          script: escrowScript,
          redeemer: {
            data: escrowMintRedeemerToData({ kind: "BurnDeal", dealId: datum.dealId }),
          },
          assets: { [datum.dealId]: -1n },
        }),
        taggedPayoutOutput(
          datum.buyerAddress,
          datum.stablecoin,
          remainingStablecoin,
          buyerLovelace,
          {
            dealId: datum.dealId,
            milestoneIdx: TERMINAL_MILESTONE_IDX,
            roleTag: ROLE_BUYER,
          },
          "buyerRefund",
        ),
        referenceInput({ utxo: settingsUtxo, label: "settings" }),
        validity({ from: validFrom }),
        authorizationParts(datum.buyer, options.buyerAuthorizer),
      ],
      { payer: this.wallet },
    );
  }
}
