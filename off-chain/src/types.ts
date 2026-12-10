import {
  type Data,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  type ISubmitter,
  mConStr,
  mConStr0,
  mConStr1,
  mConStr2,
  pubKeyAddress,
  resolveDataHash,
  scriptAddress,
  serializeAddressObj,
  type UTxO,
} from "@meshsdk/core";
import {
  addressToData,
  type Credential,
  credentialToData,
  option,
} from "@contracts-library/meshjs";
import type { AttestorSig, CardanoNetworkId, MidnightActionCode } from "3scrow-midnight";

import { bundledBlueprint } from "./blueprint.generated.js";

export type { AttestorSig, CardanoNetworkId, Credential, MidnightActionCode };
export { addressToData, credentialToData };

export const LANGUAGE_VERSION = "V3" as const;

export const ROLE_SELLER = 0 as const;
export const ROLE_BUYER = 1 as const;
export const ROLE_BROKER = 2 as const;
export const ROLE_TREASURY = 3 as const;
export type PayoutRoleTag =
  | typeof ROLE_SELLER
  | typeof ROLE_BUYER
  | typeof ROLE_BROKER
  | typeof ROLE_TREASURY;

export const TERMINAL_MILESTONE_IDX = -1 as const;

export const ACTION_KYC_COMPLIANCE = 1 as const;
export const ACTION_DELIVERY_PROOF = 2 as const;
export const ACTION_DISPUTE_VERDICT = 3 as const;

export const BPS_DENOMINATOR = 10_000 as const;
export const BPS_DENOMINATOR_BIGINT = 10_000n;
export const MAX_PROTOCOL_FEE_BPS = 200 as const;
export const MAX_BROKER_FEE_BPS = 2_000 as const;
export const MAX_TOTAL_FEE_BPS = 2_500 as const;
export const MAX_HOLDBACK_BPS = 5_000 as const;
export const MIN_ESCROW_ADA = 2_000_000n;
export const DEFAULT_ESCROW_MIN_ADA = 5_000_000n;
export const DEFAULT_PAYOUT_MIN_ADA = 2_000_000n;
export const MAX_MILESTONES = 10 as const;
export const MAX_TX_WINDOW_MS = 1_800_000 as const;
export const HOLDBACK_RECOVERY_BUFFER_MS = 2_592_000_000 as const;

export type Blueprint = {
  validators: { title: string; compiledCode: string; hash?: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export type EscrowValidators = {
  escrowVault: string;
  midnightGate: string;
  multisigArbiter: string;
  testStablecoin: string;
};

export type CardanoProvider = IFetcher & ISubmitter;

export type SeedUtxo = {
  txHash: string;
  outputIndex: number;
};

export type SettingsRef = {
  policyId: string;
  tokenName: string;
  address: string;
};

export type AssetClass = {
  policyId: string;
  assetName: string;
};

export type EscrowConfig = {
  paused: boolean;
  protocolFeeBps: number;
  feeTreasury: string;
  allowedStablecoins: AssetClass[];
  midnightGate: Credential;
  minInspectionMs: number;
  disputeTimeoutMs: number;
  vestingScriptHash: string;
};

export type ProtocolSettings = {
  config: EscrowConfig;
};

export type EscrowStatus =
  | { kind: "AwaitingFunding" }
  | {
      kind: "Funded";
      fundedAt: number;
      deliveredAt: number | null;
      deliveryHash: string | null;
    }
  | {
      kind: "Disputed";
      disputedAt: number;
      raisedByBuyer: boolean;
      wasDelivered: boolean;
      evidenceRoot: string;
    };

export type Milestone = {
  amount: bigint;
  specHash: string;
  deadline: number;
  released: boolean;
};

export type BrokerConfig = {
  address: string;
  feeBps: number;
};

export type EscrowDatum = {
  dealId: string;
  buyer: Credential;
  buyerAddress: string;
  seller: Credential;
  sellerAddress: string;
  arbiter: Credential;
  broker: BrokerConfig | null;
  stablecoin: AssetClass;
  totalAmount: bigint;
  milestones: Milestone[];
  currentMilestone: number;
  inspectionPeriodMs: number;
  holdbackBps: number;
  holdbackDurationMs: number;
  requireMidnightKyc: boolean;
  termsHash: string;
  minAdaLovelace: bigint;
  protocolFeeBps: number;
  feeTreasury: string;
  midnightGate: Credential;
  disputeTimeoutMs: number;
  vestingScriptHash: string;
  status: EscrowStatus;
};

export type PayoutTag = {
  dealId: string;
  milestoneIdx: number;
  roleTag: PayoutRoleTag;
};

export type EscrowMintRedeemer =
  | { kind: "CreateDeal"; seedUtxo: SeedUtxo }
  | { kind: "BurnDeal"; dealId: string };

export type EscrowSpendRedeemer =
  | { kind: "FundEscrow" }
  | { kind: "CancelUnfunded" }
  | { kind: "MarkDelivered"; deliveryHash: string }
  | { kind: "ApproveMilestone" }
  | { kind: "ApproveFinal" }
  | { kind: "AutoRelease" }
  | { kind: "RaiseDispute"; evidenceRoot: string }
  | { kind: "ResolveDispute"; buyerBps: number; sellerBps: number; verdictHash: string }
  | { kind: "MutualOverride"; buyerBps: number; sellerBps: number }
  | { kind: "TimeoutRefund" }
  | { kind: "ArbiterTimeoutFallback" };

export type MidnightGateRedeemer = {
  dealId: string;
  actionCode: MidnightActionCode;
  termsHash: string;
  payloadHash: string;
  signatures: readonly AttestorSig[];
};

export type SmartWalletDeploymentRecord = {
  walletSettingsSeedUtxo: SeedUtxo;
  walletSettingsPolicyId: string;
  walletSettingsAddress: string;
  walletSeedUtxo: SeedUtxo;
  walletTokenName: string;
  walletPolicyId: string;
  walletAddress: string;
  admin: Credential;
  members: string[];
  threshold: number;
  lovelaceSpendingLimit?: number;
  spendingWindowMs?: number;
};

export type MidnightGateDeploymentRecord = {
  attestorPks: string[];
  threshold: number;
  networkId: CardanoNetworkId;
  escrowScriptHash: string;
  scriptHash: string;
  rewardAddress: string;
  registered: boolean;
  referenceScriptUtxo?: SeedUtxo;
};

export type MultisigArbiterDeploymentRecord = {
  members: string[];
  threshold: number;
  networkId: CardanoNetworkId;
  scriptHash: string;
  rewardAddress: string;
  registered: boolean;
  referenceScriptUtxo?: SeedUtxo;
};

export type EscrowDeployment = {
  network: "preprod" | "preview" | "mainnet" | "devnet";
  networkId: CardanoNetworkId;
  settings: {
    seedUtxo: SeedUtxo;
    authCredential: Credential;
    applyDelay: number;
    policyId: string;
    tokenName: string;
    address: string;
  };
  escrowVault: {
    scriptHash: string;
    policyId: string;
    address: string;
    referenceScriptUtxo?: SeedUtxo;
  };
  midnightGate: MidnightGateDeploymentRecord;
  multisigArbiter?: MultisigArbiterDeploymentRecord;
  vesting: {
    scriptHash: string;
    address: string;
  };
  /** Spendable key address receiving protocol fee payouts before SmartWallet treasury sweeps. */
  feeCollectorAddress: string;
  /** Spendable key address holding CIP-33 reference script UTxOs. */
  refScriptHolderAddress: string;
  treasuryWallet: SmartWalletDeploymentRecord;
  arbiterPanel?: SmartWalletDeploymentRecord;
  stablecoins: {
    officialUsdcx: AssetClass;
    testUsdcx: AssetClass;
  };
  txHashes: {
    treasurySettingsLaunch?: string;
    treasuryWalletMint?: string;
    protocolSettingsLaunch?: string;
    midnightGateRegister?: string;
    multisigArbiterRegister?: string;
    escrowRefScriptDeploy?: string;
    midnightGateRefScriptDeploy?: string;
    multisigArbiterRefScriptDeploy?: string;
    testStablecoinMint?: string;
  };
  deployedAtIso: string;
};

export type ParsedEscrowUtxo = {
  utxo: UTxO;
  datum: EscrowDatum;
  remainingStablecoin: bigint;
  lovelace: bigint;
  txHash: string;
  outputIndex: number;
};

export type MilestoneSplit = {
  protocolFee: bigint;
  brokerFee: bigint;
  sellerNet: bigint;
};

export type FinalSplit = {
  protocolFee: bigint;
  brokerFee: bigint;
  holdbackAmount: bigint;
  immediateSeller: bigint;
};

export type ResolutionSplit = {
  protocolFee: bigint;
  brokerFee: bigint;
  buyerShare: bigint;
  sellerNet: bigint;
};

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

export function getEscrowValidators(blueprint: Blueprint): EscrowValidators {
  return {
    escrowVault: findValidator(blueprint, "escrow_vault.mint"),
    midnightGate: findValidator(blueprint, "midnight_gate.withdraw"),
    multisigArbiter: findValidator(blueprint, "multisig_arbiter.withdraw"),
    testStablecoin: findValidator(blueprint, "test_stablecoin.mint"),
  };
}

export function getBundledValidators(): EscrowValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build on-chain first, then run off-chain build.",
    );
  }
  return getEscrowValidators(bundledBlueprint);
}

export function assetClassUnit(asset: AssetClass): string {
  return asset.policyId === "" ? "lovelace" : asset.policyId + asset.assetName;
}

export function normalizeHex(hex: string, byteLength: number, label: string): string {
  const clean = hex.trim().toLowerCase();
  const expectedLen = byteLength * 2;
  if (clean.length !== expectedLen || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error(`${label} must be ${byteLength} bytes (${expectedLen} hex chars), got ${hex.length}`);
  }
  return clean;
}

export function credentialFromAddress(bech32: string): Credential {
  const { pubKeyHash, scriptHash } = deserializeAddress(bech32);
  if (scriptHash) return { kind: "script", hash: scriptHash };
  if (pubKeyHash) return { kind: "key", hash: pubKeyHash };
  throw new Error(`Cannot decode payment credential from address ${bech32}`);
}

export function credentialsEqual(a: Credential, b: Credential): boolean {
  return a.kind === b.kind && a.hash.toLowerCase() === b.hash.toLowerCase();
}

/**
 * Compute the 32-byte deal ID matching Aiken's `crypto.blake2b_256(cbor.serialise(seed_utxo))`.
 * Plutus V3 `OutputReference` serializes as `Constr 0 [ByteArray(txHash), Int(outputIndex)]`.
 */
export function computeDealId(txHash: string, outputIndex: number): string {
  const cleanHash = normalizeHex(txHash, 32, "seedUtxo.txHash");
  if (!Number.isSafeInteger(outputIndex) || outputIndex < 0) {
    throw new Error(`seedUtxo.outputIndex must be a non-negative integer, got ${outputIndex}`);
  }
  return resolveDataHash(mConStr0([cleanHash, outputIndex]));
}

/**
 * Latest block timestamp in POSIX milliseconds across Yaci, Blockfrost, Demeter, and Koios.
 */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  if (typeof fetcher.fetchLatestBlock === "function") {
    const block = await fetcher.fetchLatestBlock();
    return Number(block.time) * 1000;
  }
  const block = await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
}

/**
 * Check whether a withdraw-0 script stake credential is registered on-chain across
 * Blockfrost/Demeter, Yaci Store, Koios, and mock fetchers.
 */
export async function isStakeCredentialRegistered(
  fetcher: IFetcher,
  rewardAddress: string,
): Promise<boolean> {
  if (typeof fetcher.get === "function") {
    try {
      const regs = await fetcher.get(`accounts/${rewardAddress}/registrations`);
      if (Array.isArray(regs)) {
        if (regs.length === 0) return false;
        const last = regs[regs.length - 1] as
          | { action?: string; type?: string }
          | undefined;
        if (typeof last?.action === "string") {
          return last.action.toLowerCase() === "registered";
        }
        if (typeof last?.type === "string") {
          const upper = last.type.toUpperCase();
          return !upper.includes("DEREG") && !upper.includes("UNREG");
        }
        return true;
      }
    } catch {
      // Endpoint absent or 404 (unregistered on Blockfrost/Demeter).
    }

    try {
      const regs = await fetcher.get("stake/registrations?count=100");
      if (Array.isArray(regs)) {
        type YaciStakeCert = { address?: string; slot?: number; cert_index?: number };
        const regMatches = (regs as YaciStakeCert[]).filter(
          (r) => r.address === rewardAddress,
        );
        if (regMatches.length === 0) return false;
        let deregs: YaciStakeCert[] = [];
        try {
          const rawDeregs = await fetcher.get("stake/deregistrations?count=100");
          if (Array.isArray(rawDeregs)) {
            deregs = (rawDeregs as YaciStakeCert[]).filter(
              (d) => d.address === rewardAddress,
            );
          }
        } catch {
          // Ignore if deregistrations endpoint is unavailable.
        }
        if (deregs.length === 0) return true;
        const orderKey = (c: YaciStakeCert) =>
          Number(c.slot ?? 0) * 1_000_000 + Number(c.cert_index ?? 0);
        return (
          Math.max(...regMatches.map(orderKey)) > Math.max(...deregs.map(orderKey))
        );
      }
    } catch {
      // Not a Yaci Store provider.
    }

    try {
      const data = (await fetcher.get(`accounts/${rewardAddress}`)) as
        | { active?: boolean; active_epoch?: number | null; status?: string }
        | undefined;
      if (data && typeof data === "object") {
        if (typeof data.active === "boolean") {
          return data.active || typeof data.active_epoch === "number";
        }
        if (typeof data.active_epoch === "number") return true;
        if (typeof data.status === "string") {
          return data.status.toLowerCase() === "registered";
        }
        return false;
      }
    } catch {
      // Fall through to native fetchAccountInfo (e.g. Koios POST account_info).
    }
  }

  try {
    const account = await fetcher.fetchAccountInfo(rewardAddress);
    return Boolean(account?.active);
  } catch {
    return false;
  }
}

export function calcProtocolFee(gross: bigint, bps: number): bigint {
  if (gross <= 0n || bps <= 0) return 0n;
  return (gross * BigInt(bps) + BPS_DENOMINATOR_BIGINT - 1n) / BPS_DENOMINATOR_BIGINT;
}

export function calcBrokerFee(gross: bigint, broker: BrokerConfig | null): bigint {
  if (broker === null || gross <= 0n || broker.feeBps <= 0) return 0n;
  return (
    (gross * BigInt(broker.feeBps) + BPS_DENOMINATOR_BIGINT - 1n) /
    BPS_DENOMINATOR_BIGINT
  );
}

export function calcCappedBrokerFee(
  gross: bigint,
  protocolFee: bigint,
  broker: BrokerConfig | null,
): bigint {
  const raw = calcBrokerFee(gross, broker);
  const remaining = gross > protocolFee ? gross - protocolFee : 0n;
  return raw < remaining ? raw : remaining;
}

export function calcHoldback(netSellerPreHoldback: bigint, holdbackBps: number): bigint {
  if (netSellerPreHoldback <= 0n || holdbackBps <= 0) return 0n;
  return (netSellerPreHoldback * BigInt(holdbackBps)) / BPS_DENOMINATOR_BIGINT;
}

export function calcMilestoneSplit(
  gross: bigint,
  protocolFeeBps: number,
  broker: BrokerConfig | null,
): MilestoneSplit {
  const protocolFee = calcProtocolFee(gross, protocolFeeBps);
  const brokerFee = calcCappedBrokerFee(gross, protocolFee, broker);
  const sellerNet = gross - protocolFee - brokerFee;
  return { protocolFee, brokerFee, sellerNet };
}

export function calcFinalSplit(
  gross: bigint,
  protocolFeeBps: number,
  broker: BrokerConfig | null,
  holdbackBps: number,
): FinalSplit {
  const protocolFee = calcProtocolFee(gross, protocolFeeBps);
  const brokerFee = calcCappedBrokerFee(gross, protocolFee, broker);
  const netSellerPreHoldback = gross - protocolFee - brokerFee;
  const holdbackAmount = calcHoldback(netSellerPreHoldback, holdbackBps);
  const immediateSeller = netSellerPreHoldback - holdbackAmount;
  return { protocolFee, brokerFee, holdbackAmount, immediateSeller };
}

export function calcDisputeSplit(
  remaining: bigint,
  protocolFeeBps: number,
  broker: BrokerConfig | null,
  buyerBps: number,
): ResolutionSplit {
  const protocolFee = calcProtocolFee(remaining, protocolFeeBps);
  const distributable = remaining - protocolFee;
  const buyerShare = (distributable * BigInt(buyerBps)) / BPS_DENOMINATOR_BIGINT;
  const sellerGross = distributable - buyerShare;
  const brokerFee = calcBrokerFee(sellerGross, broker);
  const sellerNet = sellerGross - brokerFee;
  return { protocolFee, brokerFee, buyerShare, sellerNet };
}

export function calcMutualSplit(
  remaining: bigint,
  protocolFeeBps: number,
  broker: BrokerConfig | null,
  buyerBps: number,
): ResolutionSplit {
  const buyerShare = (remaining * BigInt(buyerBps)) / BPS_DENOMINATOR_BIGINT;
  const sellerGross = remaining - buyerShare;
  const protocolFee = calcProtocolFee(sellerGross, protocolFeeBps);
  const brokerFee = calcCappedBrokerFee(sellerGross, protocolFee, broker);
  const sellerNet = sellerGross - protocolFee - brokerFee;
  return { protocolFee, brokerFee, buyerShare, sellerNet };
}

// ---------------------------------------------------------------------------
// Plutus Data encoders (Mesh Data representation)
// ---------------------------------------------------------------------------

export function boolToData(value: boolean): Data {
  return value ? mConStr1([]) : mConStr0([]);
}

export function outputReferenceToData(ref: SeedUtxo): Data {
  return mConStr0([ref.txHash, ref.outputIndex]);
}

export function assetClassToData(asset: AssetClass): Data {
  return mConStr0([asset.policyId, asset.assetName]);
}

export function escrowConfigToData(config: EscrowConfig): Data {
  return mConStr0([
    boolToData(config.paused),
    config.protocolFeeBps,
    addressToData(config.feeTreasury),
    config.allowedStablecoins.map(assetClassToData),
    credentialToData(config.midnightGate),
    config.minInspectionMs,
    config.disputeTimeoutMs,
    config.vestingScriptHash,
  ]);
}

export function protocolSettingsToData(settings: ProtocolSettings): Data {
  return mConStr0([escrowConfigToData(settings.config)]);
}

export function escrowStatusToData(status: EscrowStatus): Data {
  switch (status.kind) {
    case "AwaitingFunding":
      return mConStr0([]);
    case "Funded":
      return mConStr1([
        status.fundedAt,
        option(status.deliveredAt, (v) => v),
        option(status.deliveryHash, (v) => v),
      ]);
    case "Disputed":
      return mConStr2([
        status.disputedAt,
        boolToData(status.raisedByBuyer),
        boolToData(status.wasDelivered),
        status.evidenceRoot,
      ]);
    default: {
      const _exhaustive: never = status;
      throw new Error(`Unhandled EscrowStatus: ${String(_exhaustive)}`);
    }
  }
}

export function milestoneToData(milestone: Milestone): Data {
  return mConStr0([
    milestone.amount,
    milestone.specHash,
    milestone.deadline,
    boolToData(milestone.released),
  ]);
}

export function brokerConfigToData(broker: BrokerConfig): Data {
  return mConStr0([addressToData(broker.address), broker.feeBps]);
}

export function escrowDatumToData(datum: EscrowDatum): Data {
  return mConStr0([
    datum.dealId,
    credentialToData(datum.buyer),
    addressToData(datum.buyerAddress),
    credentialToData(datum.seller),
    addressToData(datum.sellerAddress),
    credentialToData(datum.arbiter),
    option(datum.broker, brokerConfigToData),
    assetClassToData(datum.stablecoin),
    datum.totalAmount,
    datum.milestones.map(milestoneToData),
    datum.currentMilestone,
    datum.inspectionPeriodMs,
    datum.holdbackBps,
    datum.holdbackDurationMs,
    boolToData(datum.requireMidnightKyc),
    datum.termsHash,
    datum.minAdaLovelace,
    datum.protocolFeeBps,
    addressToData(datum.feeTreasury),
    credentialToData(datum.midnightGate),
    datum.disputeTimeoutMs,
    datum.vestingScriptHash,
    escrowStatusToData(datum.status),
  ]);
}

export function payoutTagToData(tag: PayoutTag): Data {
  return mConStr0([tag.dealId, tag.milestoneIdx, tag.roleTag]);
}

export function escrowMintRedeemerToData(redeemer: EscrowMintRedeemer): Data {
  switch (redeemer.kind) {
    case "CreateDeal":
      return mConStr0([outputReferenceToData(redeemer.seedUtxo)]);
    case "BurnDeal":
      return mConStr1([redeemer.dealId]);
    default: {
      const _exhaustive: never = redeemer;
      throw new Error(`Unhandled EscrowMintRedeemer: ${String(_exhaustive)}`);
    }
  }
}

export function escrowSpendRedeemerToData(redeemer: EscrowSpendRedeemer): Data {
  switch (redeemer.kind) {
    case "FundEscrow":
      return mConStr0([]);
    case "CancelUnfunded":
      return mConStr1([]);
    case "MarkDelivered":
      return mConStr2([redeemer.deliveryHash]);
    case "ApproveMilestone":
      return mConStr(3, []);
    case "ApproveFinal":
      return mConStr(4, []);
    case "AutoRelease":
      return mConStr(5, []);
    case "RaiseDispute":
      return mConStr(6, [redeemer.evidenceRoot]);
    case "ResolveDispute":
      return mConStr(7, [redeemer.buyerBps, redeemer.sellerBps, redeemer.verdictHash]);
    case "MutualOverride":
      return mConStr(8, [redeemer.buyerBps, redeemer.sellerBps]);
    case "TimeoutRefund":
      return mConStr(9, []);
    case "ArbiterTimeoutFallback":
      return mConStr(10, []);
    default: {
      const _exhaustive: never = redeemer;
      throw new Error(`Unhandled EscrowSpendRedeemer: ${String(_exhaustive)}`);
    }
  }
}

export function attestorSigToData(sig: AttestorSig): Data {
  return mConStr0([sig.pkIndex, sig.signatureHex]);
}

export function midnightGateRedeemerToData(redeemer: MidnightGateRedeemer): Data {
  return mConStr0([
    redeemer.dealId,
    redeemer.actionCode,
    redeemer.termsHash,
    redeemer.payloadHash,
    redeemer.signatures.map(attestorSigToData),
  ]);
}

// ---------------------------------------------------------------------------
// Plutus Data decoders (from Mesh deserializeDatum JSON shape)
// ---------------------------------------------------------------------------

export type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
  list?: PlutusJson[];
  map?: Array<{ k: PlutusJson; v: PlutusJson }>;
};

export function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

export function expectConstr(
  value: PlutusJson | undefined,
  expectedIndex: number | null,
  expectedFieldCount: number | null,
  label: string,
): { index: number; fields: PlutusJson[] } {
  const index = constrIndex(value);
  if (index === null || !Array.isArray(value?.fields)) {
    throw new Error(`${label} is not a Plutus Constr`);
  }
  if (expectedIndex !== null && index !== expectedIndex) {
    throw new Error(`${label} expected Constr ${expectedIndex}, got Constr ${index}`);
  }
  if (expectedFieldCount !== null && value.fields.length !== expectedFieldCount) {
    throw new Error(
      `${label} expected ${expectedFieldCount} fields, got ${value.fields.length}`,
    );
  }
  return { index, fields: value.fields };
}

export function decodeBytes(value: PlutusJson | undefined, label: string): string {
  if (typeof value?.bytes !== "string") {
    throw new Error(`${label} is not a Plutus ByteArray`);
  }
  return value.bytes;
}

export function decodeBigInt(value: PlutusJson | undefined, label: string): bigint {
  const raw = value?.int;
  if (typeof raw === "bigint") return raw;
  if (typeof raw === "number" && Number.isInteger(raw)) return BigInt(raw);
  throw new Error(`${label} is not a Plutus Int`);
}

export function decodeNumber(value: PlutusJson | undefined, label: string): number {
  const big = decodeBigInt(value, label);
  const num = Number(big);
  if (!Number.isSafeInteger(num)) {
    throw new Error(`${label} exceeds safe JS integer range (${big.toString()})`);
  }
  return num;
}

export function decodeList(value: PlutusJson | undefined, label: string): PlutusJson[] {
  if (!Array.isArray(value?.list)) {
    throw new Error(`${label} is not a Plutus List`);
  }
  return value.list;
}

export function plutusJsonToData(value: PlutusJson | undefined, label = "Data"): Data {
  if (value === undefined) {
    throw new Error(`${label} is undefined`);
  }
  if (typeof value.bytes === "string") {
    return value.bytes;
  }
  if (typeof value.int === "bigint" || typeof value.int === "number") {
    return value.int;
  }
  if (Array.isArray(value.list)) {
    return value.list.map((item, idx) => plutusJsonToData(item, `${label}[${idx}]`));
  }
  if (Array.isArray(value.map)) {
    return new Map<Data, Data>(
      value.map.map((entry, idx) => [
        plutusJsonToData(entry.k, `${label}.map[${idx}].k`),
        plutusJsonToData(entry.v, `${label}.map[${idx}].v`),
      ]),
    );
  }
  const index = constrIndex(value);
  if (index !== null && Array.isArray(value.fields)) {
    return mConStr(
      index,
      value.fields.map((field, idx) => plutusJsonToData(field, `${label}.fields[${idx}]`)),
    );
  }
  throw new Error(`${label} is not a recognized PlutusJson variant`);
}

export function decodeBool(value: PlutusJson | undefined, label = "Bool"): boolean {
  const { index } = expectConstr(value, null, 0, label);
  if (index === 0) return false;
  if (index === 1) return true;
  throw new Error(`${label} expected Constr 0 or 1, got Constr ${index}`);
}

export function decodeOption<T>(
  value: PlutusJson | undefined,
  decodeInner: (inner: PlutusJson) => T,
  label = "Option",
): T | null {
  const index = constrIndex(value);
  if (index === 1 && Array.isArray(value?.fields) && value.fields.length === 0) {
    return null;
  }
  if (index === 0 && Array.isArray(value?.fields) && value.fields.length === 1) {
    return decodeInner(value.fields[0]!);
  }
  throw new Error(`${label} expected Option (Constr 0 [x] or Constr 1 [])`);
}

export function decodeCredential(
  value: PlutusJson | undefined,
  label = "Credential",
): Credential {
  const { index, fields } = expectConstr(value, null, 1, label);
  const hash = decodeBytes(fields[0], `${label}.hash`);
  if (index === 0) return { kind: "key", hash };
  if (index === 1) return { kind: "script", hash };
  throw new Error(`${label} expected Constr 0 (key) or Constr 1 (script), got ${index}`);
}

export function decodeAddress(
  value: PlutusJson | undefined,
  networkId: CardanoNetworkId,
  label = "Address",
): string {
  const { fields } = expectConstr(value, 0, 2, label);
  const payment = decodeCredential(fields[0], `${label}.payment`);
  const stake = decodeOption(
    fields[1],
    (stakeWrapper) => {
      const { fields: inlineFields } = expectConstr(
        stakeWrapper,
        0,
        1,
        `${label}.stake.Inline`,
      );
      return decodeCredential(inlineFields[0], `${label}.stake.credential`);
    },
    `${label}.stake`,
  );

  const addrObj =
    payment.kind === "script"
      ? scriptAddress(payment.hash, stake?.hash, stake?.kind === "script")
      : pubKeyAddress(payment.hash, stake?.hash, stake?.kind === "script");

  return serializeAddressObj(addrObj, networkId);
}

export function decodeOutputReference(
  value: PlutusJson | undefined,
  label = "OutputReference",
): SeedUtxo {
  const { fields } = expectConstr(value, 0, 2, label);
  return {
    txHash: decodeBytes(fields[0], `${label}.txHash`),
    outputIndex: decodeNumber(fields[1], `${label}.outputIndex`),
  };
}

export function decodeAssetClass(
  value: PlutusJson | undefined,
  label = "AssetClass",
): AssetClass {
  const { fields } = expectConstr(value, 0, 2, label);
  return {
    policyId: decodeBytes(fields[0], `${label}.policyId`),
    assetName: decodeBytes(fields[1], `${label}.assetName`),
  };
}

export function decodeEscrowConfigJson(
  value: PlutusJson | undefined,
  networkId: CardanoNetworkId,
): EscrowConfig {
  const { fields } = expectConstr(value, 0, 8, "EscrowConfig");
  return {
    paused: decodeBool(fields[0], "EscrowConfig.paused"),
    protocolFeeBps: decodeNumber(fields[1], "EscrowConfig.protocolFeeBps"),
    feeTreasury: decodeAddress(fields[2], networkId, "EscrowConfig.feeTreasury"),
    allowedStablecoins: decodeList(fields[3], "EscrowConfig.allowedStablecoins").map(
      (item, idx) => decodeAssetClass(item, `EscrowConfig.allowedStablecoins[${idx}]`),
    ),
    midnightGate: decodeCredential(fields[4], "EscrowConfig.midnightGate"),
    minInspectionMs: decodeNumber(fields[5], "EscrowConfig.minInspectionMs"),
    disputeTimeoutMs: decodeNumber(fields[6], "EscrowConfig.disputeTimeoutMs"),
    vestingScriptHash: decodeBytes(fields[7], "EscrowConfig.vestingScriptHash"),
  };
}

export function decodeProtocolSettingsJson(
  value: PlutusJson | undefined,
  networkId: CardanoNetworkId,
): ProtocolSettings {
  const { fields } = expectConstr(value, 0, 1, "ProtocolSettings");
  return {
    config: decodeEscrowConfigJson(fields[0], networkId),
  };
}

export function decodeProtocolSettings(
  datumCbor: string,
  networkId: CardanoNetworkId,
): ProtocolSettings {
  return decodeProtocolSettingsJson(deserializeDatum<PlutusJson>(datumCbor), networkId);
}

export function decodeEscrowStatus(
  value: PlutusJson | undefined,
  label = "EscrowStatus",
): EscrowStatus {
  const index = constrIndex(value);
  if (index === 0) {
    expectConstr(value, 0, 0, `${label}.AwaitingFunding`);
    return { kind: "AwaitingFunding" };
  }
  if (index === 1) {
    const { fields } = expectConstr(value, 1, 3, `${label}.Funded`);
    return {
      kind: "Funded",
      fundedAt: decodeNumber(fields[0], `${label}.Funded.fundedAt`),
      deliveredAt: decodeOption(
        fields[1],
        (v) => decodeNumber(v, `${label}.Funded.deliveredAt`),
        `${label}.Funded.deliveredAt`,
      ),
      deliveryHash: decodeOption(
        fields[2],
        (v) => decodeBytes(v, `${label}.Funded.deliveryHash`),
        `${label}.Funded.deliveryHash`,
      ),
    };
  }
  if (index === 2) {
    const { fields } = expectConstr(value, 2, 4, `${label}.Disputed`);
    return {
      kind: "Disputed",
      disputedAt: decodeNumber(fields[0], `${label}.Disputed.disputedAt`),
      raisedByBuyer: decodeBool(fields[1], `${label}.Disputed.raisedByBuyer`),
      wasDelivered: decodeBool(fields[2], `${label}.Disputed.wasDelivered`),
      evidenceRoot: decodeBytes(fields[3], `${label}.Disputed.evidenceRoot`),
    };
  }
  throw new Error(`${label} expected Constr 0, 1, or 2, got ${String(index)}`);
}

export function decodeMilestone(
  value: PlutusJson | undefined,
  label = "Milestone",
): Milestone {
  const { fields } = expectConstr(value, 0, 4, label);
  return {
    amount: decodeBigInt(fields[0], `${label}.amount`),
    specHash: decodeBytes(fields[1], `${label}.specHash`),
    deadline: decodeNumber(fields[2], `${label}.deadline`),
    released: decodeBool(fields[3], `${label}.released`),
  };
}

export function decodeBrokerConfig(
  value: PlutusJson | undefined,
  networkId: CardanoNetworkId,
  label = "BrokerConfig",
): BrokerConfig {
  const { fields } = expectConstr(value, 0, 2, label);
  return {
    address: decodeAddress(fields[0], networkId, `${label}.address`),
    feeBps: decodeNumber(fields[1], `${label}.feeBps`),
  };
}

export function decodeEscrowDatumJson(
  value: PlutusJson | undefined,
  networkId: CardanoNetworkId,
): EscrowDatum {
  const { fields } = expectConstr(value, 0, 23, "EscrowDatum");
  return {
    dealId: decodeBytes(fields[0], "EscrowDatum.dealId"),
    buyer: decodeCredential(fields[1], "EscrowDatum.buyer"),
    buyerAddress: decodeAddress(fields[2], networkId, "EscrowDatum.buyerAddress"),
    seller: decodeCredential(fields[3], "EscrowDatum.seller"),
    sellerAddress: decodeAddress(fields[4], networkId, "EscrowDatum.sellerAddress"),
    arbiter: decodeCredential(fields[5], "EscrowDatum.arbiter"),
    broker: decodeOption(
      fields[6],
      (v) => decodeBrokerConfig(v, networkId, "EscrowDatum.broker"),
      "EscrowDatum.broker",
    ),
    stablecoin: decodeAssetClass(fields[7], "EscrowDatum.stablecoin"),
    totalAmount: decodeBigInt(fields[8], "EscrowDatum.totalAmount"),
    milestones: decodeList(fields[9], "EscrowDatum.milestones").map((m, idx) =>
      decodeMilestone(m, `EscrowDatum.milestones[${idx}]`),
    ),
    currentMilestone: decodeNumber(fields[10], "EscrowDatum.currentMilestone"),
    inspectionPeriodMs: decodeNumber(fields[11], "EscrowDatum.inspectionPeriodMs"),
    holdbackBps: decodeNumber(fields[12], "EscrowDatum.holdbackBps"),
    holdbackDurationMs: decodeNumber(fields[13], "EscrowDatum.holdbackDurationMs"),
    requireMidnightKyc: decodeBool(fields[14], "EscrowDatum.requireMidnightKyc"),
    termsHash: decodeBytes(fields[15], "EscrowDatum.termsHash"),
    minAdaLovelace: decodeBigInt(fields[16], "EscrowDatum.minAdaLovelace"),
    protocolFeeBps: decodeNumber(fields[17], "EscrowDatum.protocolFeeBps"),
    feeTreasury: decodeAddress(fields[18], networkId, "EscrowDatum.feeTreasury"),
    midnightGate: decodeCredential(fields[19], "EscrowDatum.midnightGate"),
    disputeTimeoutMs: decodeNumber(fields[20], "EscrowDatum.disputeTimeoutMs"),
    vestingScriptHash: decodeBytes(fields[21], "EscrowDatum.vestingScriptHash"),
    status: decodeEscrowStatus(fields[22], "EscrowDatum.status"),
  };
}

export function decodeEscrowDatum(
  datumCbor: string,
  networkId: CardanoNetworkId,
): EscrowDatum {
  return decodeEscrowDatumJson(deserializeDatum<PlutusJson>(datumCbor), networkId);
}

export function decodePayoutTagJson(value: PlutusJson | undefined): PayoutTag {
  const { fields } = expectConstr(value, 0, 3, "PayoutTag");
  const roleTag = decodeNumber(fields[2], "PayoutTag.roleTag");
  if (
    roleTag !== ROLE_SELLER &&
    roleTag !== ROLE_BUYER &&
    roleTag !== ROLE_BROKER &&
    roleTag !== ROLE_TREASURY
  ) {
    throw new Error(`Invalid PayoutTag.roleTag: ${roleTag}`);
  }
  return {
    dealId: decodeBytes(fields[0], "PayoutTag.dealId"),
    milestoneIdx: decodeNumber(fields[1], "PayoutTag.milestoneIdx"),
    roleTag,
  };
}

export function decodePayoutTag(datumCbor: string): PayoutTag {
  return decodePayoutTagJson(deserializeDatum<PlutusJson>(datumCbor));
}

export function decodeEscrowMintRedeemer(cbor: string): EscrowMintRedeemer {
  const json = deserializeDatum<PlutusJson>(cbor);
  const index = constrIndex(json);
  if (index === 0) {
    const { fields } = expectConstr(json, 0, 1, "EscrowMintRedeemer.CreateDeal");
    return { kind: "CreateDeal", seedUtxo: decodeOutputReference(fields[0]) };
  }
  if (index === 1) {
    const { fields } = expectConstr(json, 1, 1, "EscrowMintRedeemer.BurnDeal");
    return { kind: "BurnDeal", dealId: decodeBytes(fields[0], "BurnDeal.dealId") };
  }
  throw new Error(`Invalid EscrowMintRedeemer Constr ${String(index)}`);
}

export function decodeEscrowSpendRedeemer(cbor: string): EscrowSpendRedeemer {
  const json = deserializeDatum<PlutusJson>(cbor);
  const index = constrIndex(json);
  switch (index) {
    case 0:
      expectConstr(json, 0, 0, "FundEscrow");
      return { kind: "FundEscrow" };
    case 1:
      expectConstr(json, 1, 0, "CancelUnfunded");
      return { kind: "CancelUnfunded" };
    case 2: {
      const { fields } = expectConstr(json, 2, 1, "MarkDelivered");
      return { kind: "MarkDelivered", deliveryHash: decodeBytes(fields[0], "deliveryHash") };
    }
    case 3:
      expectConstr(json, 3, 0, "ApproveMilestone");
      return { kind: "ApproveMilestone" };
    case 4:
      expectConstr(json, 4, 0, "ApproveFinal");
      return { kind: "ApproveFinal" };
    case 5:
      expectConstr(json, 5, 0, "AutoRelease");
      return { kind: "AutoRelease" };
    case 6: {
      const { fields } = expectConstr(json, 6, 1, "RaiseDispute");
      return { kind: "RaiseDispute", evidenceRoot: decodeBytes(fields[0], "evidenceRoot") };
    }
    case 7: {
      const { fields } = expectConstr(json, 7, 3, "ResolveDispute");
      return {
        kind: "ResolveDispute",
        buyerBps: decodeNumber(fields[0], "buyerBps"),
        sellerBps: decodeNumber(fields[1], "sellerBps"),
        verdictHash: decodeBytes(fields[2], "verdictHash"),
      };
    }
    case 8: {
      const { fields } = expectConstr(json, 8, 2, "MutualOverride");
      return {
        kind: "MutualOverride",
        buyerBps: decodeNumber(fields[0], "buyerBps"),
        sellerBps: decodeNumber(fields[1], "sellerBps"),
      };
    }
    case 9:
      expectConstr(json, 9, 0, "TimeoutRefund");
      return { kind: "TimeoutRefund" };
    case 10:
      expectConstr(json, 10, 0, "ArbiterTimeoutFallback");
      return { kind: "ArbiterTimeoutFallback" };
    default:
      throw new Error(`Invalid EscrowSpendRedeemer Constr ${String(index)}`);
  }
}

export function decodeMidnightGateRedeemer(cbor: string): MidnightGateRedeemer {
  const json = deserializeDatum<PlutusJson>(cbor);
  const { fields } = expectConstr(json, 0, 5, "MidnightGateRedeemer");
  const actionCode = decodeNumber(fields[1], "MidnightGateRedeemer.actionCode");
  if (
    actionCode !== ACTION_KYC_COMPLIANCE &&
    actionCode !== ACTION_DELIVERY_PROOF &&
    actionCode !== ACTION_DISPUTE_VERDICT
  ) {
    throw new Error(`Invalid MidnightGateRedeemer.actionCode: ${actionCode}`);
  }
  const signatures = decodeList(fields[4], "MidnightGateRedeemer.signatures").map(
    (item, idx) => {
      const { fields: sigFields } = expectConstr(
        item,
        0,
        2,
        `MidnightGateRedeemer.signatures[${idx}]`,
      );
      return {
        pkIndex: decodeNumber(sigFields[0], `signatures[${idx}].pkIndex`),
        signatureHex: decodeBytes(sigFields[1], `signatures[${idx}].signatureHex`),
      };
    },
  );
  return {
    dealId: decodeBytes(fields[0], "MidnightGateRedeemer.dealId"),
    actionCode,
    termsHash: decodeBytes(fields[2], "MidnightGateRedeemer.termsHash"),
    payloadHash: decodeBytes(fields[3], "MidnightGateRedeemer.payloadHash"),
    signatures,
  };
}
