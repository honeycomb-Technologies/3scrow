import {
  type BuiltTx,
  deserializeDatum,
  type IFetcher,
  type NetworkInput,
  output,
  type PartEntry,
  type PlutusScript,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  cancelParts,
  claimParts,
  lockParts,
  requiredRemainder,
  type ScriptAuthorizer,
  sortVestingBundle,
  type VestedAsset,
  vestedQuantity,
  type VestingDatum,
  vestingDatumToData,
  vestingScript,
  vestingScriptAddress,
} from "@contracts-library/meshjs";

import {
  type AssetClass,
  assetClassUnit,
  type CardanoNetworkId,
  type CardanoProvider,
  type Credential,
  credentialsEqual,
  decodeBigInt,
  decodeBytes,
  decodeCredential,
  decodeList,
  decodeNumber,
  expectConstr,
  HOLDBACK_RECOVERY_BUFFER_MS,
  type PlutusJson,
} from "./types.js";

export {
  cancelParts,
  claimParts,
  lockParts,
  requiredRemainder,
  sortVestingBundle,
  vestedQuantity,
  vestingDatumToData,
  vestingScript,
  vestingScriptAddress,
};
export type { VestedAsset, VestingDatum };

export const DEFAULT_HOLDBACK_MIN_ADA = 2_500_000n;

export type VestingScriptInfo = {
  script: PlutusScript;
  scriptHash: string;
  address: string;
};

export type ParsedVestingHoldback = {
  utxo: UTxO;
  datum: VestingDatum;
  txHash: string;
  outputIndex: number;
};

export function getVestingScriptInfo(
  networkId: CardanoNetworkId = 0,
): VestingScriptInfo {
  const script = vestingScript();
  return {
    script,
    scriptHash: resolveScriptHash(script.code, script.version),
    address: vestingScriptAddress(networkId),
  };
}

/**
 * Construct the exact ContractsLibrary `VestingDatum` expected by
 * `on-chain/lib/threescrow/value.ak` `has_vesting_holdback_output`.
 */
export function buildHoldbackDatum(params: {
  seller: Credential;
  buyer: Credential;
  stablecoin: AssetClass;
  holdbackAmount: bigint;
  startTime: number;
  holdbackDurationMs: number;
}): VestingDatum {
  if (params.holdbackAmount <= 0n) {
    throw new Error(`holdbackAmount must be > 0, got ${params.holdbackAmount}`);
  }
  if (!Number.isSafeInteger(params.holdbackDurationMs) || params.holdbackDurationMs <= 0) {
    throw new Error(`holdbackDurationMs must be > 0, got ${params.holdbackDurationMs}`);
  }
  const endTime = params.startTime + params.holdbackDurationMs;
  const recoveryTime = endTime + HOLDBACK_RECOVERY_BUFFER_MS;
  return {
    beneficiary: params.seller,
    locker: params.buyer,
    vesting: sortVestingBundle([
      {
        policyId: params.stablecoin.policyId,
        assetName: params.stablecoin.assetName,
        total: params.holdbackAmount,
      },
    ]),
    startTime: params.startTime,
    endTime,
    recoveryTime,
  };
}

/**
 * Produce the atomic holdback output parts at `Address(Script(vestingScriptHash), None)`
 * with strictly `{ lovelace, stablecoin }` and inline `VestingDatum`.
 */
export function buildHoldbackOutputParts(params: {
  vestingScriptHash: string;
  seller: Credential;
  buyer: Credential;
  stablecoin: AssetClass;
  holdbackAmount: bigint;
  startTime: number;
  holdbackDurationMs: number;
  networkId: CardanoNetworkId;
  minUtxoLovelace?: bigint;
}): { parts: PartEntry[]; datum: VestingDatum; targetAddress: string } {
  const datum = buildHoldbackDatum(params);
  const minLovelace = params.minUtxoLovelace ?? DEFAULT_HOLDBACK_MIN_ADA;
  const standardInfo = getVestingScriptInfo(params.networkId);

  if (params.vestingScriptHash.toLowerCase() === standardInfo.scriptHash.toLowerCase()) {
    const parts = lockParts({
      datum,
      networkId: params.networkId,
      minUtxoLovelace: minLovelace,
    });
    return { parts, datum, targetAddress: standardInfo.address };
  }

  const targetAddress = serializeAddressObj(
    scriptAddress(params.vestingScriptHash),
    params.networkId,
  );
  const parts: PartEntry[] = [
    output({
      address: targetAddress,
      value: {
        lovelace: minLovelace,
        [assetClassUnit(params.stablecoin)]: params.holdbackAmount,
      },
      datum: { type: "inline", data: vestingDatumToData(datum) },
    }),
  ];
  return { parts, datum, targetAddress };
}

export function decodeVestingDatum(datumCbor: string): VestingDatum {
  const json = deserializeDatum<PlutusJson>(datumCbor);
  const { fields } = expectConstr(json, 0, 6, "VestingDatum");
  const beneficiary = decodeCredential(fields[0], "VestingDatum.beneficiary");
  const locker = decodeCredential(fields[1], "VestingDatum.locker");
  const vesting = decodeList(fields[2], "VestingDatum.vesting").map((item, idx) => {
    const { fields: assetFields } = expectConstr(
      item,
      0,
      3,
      `VestingDatum.vesting[${idx}]`,
    );
    return {
      policyId: decodeBytes(assetFields[0], `vesting[${idx}].policyId`),
      assetName: decodeBytes(assetFields[1], `vesting[${idx}].assetName`),
      total: decodeBigInt(assetFields[2], `vesting[${idx}].total`),
    };
  });
  return {
    beneficiary,
    locker,
    vesting,
    startTime: decodeNumber(fields[3], "VestingDatum.startTime"),
    endTime: decodeNumber(fields[4], "VestingDatum.endTime"),
    recoveryTime: decodeNumber(fields[5], "VestingDatum.recoveryTime"),
  };
}

export async function listVestingHoldbacks(
  fetcher: IFetcher,
  networkId: CardanoNetworkId,
  filter?: { beneficiary?: Credential; locker?: Credential },
): Promise<ParsedVestingHoldback[]> {
  const utxos = await fetcher.fetchAddressUTxOs(vestingScriptAddress(networkId));
  const results: ParsedVestingHoldback[] = [];
  for (const utxo of utxos) {
    if (!utxo.output.plutusData) continue;
    try {
      const datum = decodeVestingDatum(utxo.output.plutusData);
      if (
        filter?.beneficiary &&
        !credentialsEqual(datum.beneficiary, filter.beneficiary)
      ) {
        continue;
      }
      if (filter?.locker && !credentialsEqual(datum.locker, filter.locker)) {
        continue;
      }
      results.push({
        utxo,
        datum,
        txHash: utxo.input.txHash,
        outputIndex: utxo.input.outputIndex,
      });
    } catch {
      // Ignore unrelated UTxOs at the shared vesting script address.
    }
  }
  return results;
}

export async function claimVestingHoldback(params: {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
  vestingUtxo: UTxO;
  datum: VestingDatum;
  validFrom: number;
  authorizer?: ScriptAuthorizer;
  minUtxoLovelace?: bigint;
}): Promise<BuiltTx> {
  const builder = new TxBuilder({ network: params.network, provider: params.provider });
  const parts = claimParts({
    vestingUtxo: params.vestingUtxo,
    datum: params.datum,
    validFrom: params.validFrom,
    authorizer: params.authorizer,
    minUtxoLovelace: params.minUtxoLovelace ?? DEFAULT_HOLDBACK_MIN_ADA,
  });
  return builder.build(parts, { payer: params.wallet });
}

export async function cancelVestingHoldback(params: {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
  vestingUtxo: UTxO;
  datum: VestingDatum;
  validFrom: number;
  authorizer?: ScriptAuthorizer;
}): Promise<BuiltTx> {
  const builder = new TxBuilder({ network: params.network, provider: params.provider });
  const parts = cancelParts({
    vestingUtxo: params.vestingUtxo,
    datum: params.datum,
    validFrom: params.validFrom,
    authorizer: params.authorizer,
  });
  return builder.build(parts, { payer: params.wallet });
}
