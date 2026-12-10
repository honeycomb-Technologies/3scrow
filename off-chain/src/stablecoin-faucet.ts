import {
  applyCborEncoding,
  type BuiltTx,
  mConStr0,
  mint,
  type NetworkInput,
  output,
  type PlutusScript,
  resolveScriptHash,
  TxBuilder,
  type TxWallet,
} from "@meshsdk/core";

import {
  type AssetClass,
  assetClassUnit,
  type Blueprint,
  type CardanoProvider,
  getBundledValidators,
  getEscrowValidators,
  LANGUAGE_VERSION,
} from "./types.js";

export type StablecoinDescriptor = AssetClass & {
  symbol: string;
  name: string;
  decimals: number;
  network: "preprod" | "mainnet" | "testnet";
  unit: string;
};

/** Official Circle xReserve USDCx on Cardano Preprod. */
export const OFFICIAL_PREPROD_USDCX: StablecoinDescriptor = {
  symbol: "USDCx",
  name: "USDCx (Preprod)",
  policyId: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66",
  assetName: "5553444378",
  decimals: 6,
  network: "preprod",
  unit: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf665553444378",
};

/** Official Circle xReserve USDCx on Cardano Mainnet. */
export const OFFICIAL_MAINNET_USDCX: StablecoinDescriptor = {
  symbol: "USDCx",
  name: "USDCx (Mainnet)",
  policyId: "1f3aec8bfe7ea4fe14c5f121e2a92e301afe414147860d557cac7e34",
  assetName: "5553444378",
  decimals: 6,
  network: "mainnet",
  unit: "1f3aec8bfe7ea4fe14c5f121e2a92e301afe414147860d557cac7e345553444378",
};

/** Official Moneta USDM (CIP-68) on Cardano Mainnet. */
export const OFFICIAL_MAINNET_USDM: StablecoinDescriptor = {
  symbol: "USDM",
  name: "Moneta USDM (Mainnet)",
  policyId: "c48cbb3d5e57ed56e276bc45f99ab39abe94e6cd7ac39fb402da47ad",
  assetName: "0014df105553444d",
  decimals: 6,
  network: "mainnet",
  unit: "c48cbb3d5e57ed56e276bc45f99ab39abe94e6cd7ac39fb402da47ad0014df105553444d",
};

/** Hex-encoded "tUSDCx" matching `on-chain/validators/test_stablecoin.ak`. */
export const TEST_STABLECOIN_ASSET_NAME = "745553444378" as const;

/** Per-transaction mint cap enforced by `test_stablecoin.ak` (1,000,000 tUSDCx, 6 decimals). */
export const MAX_FAUCET_MINT_UNITS = 1_000_000_000_000n;

export type TestStablecoinInfo = {
  script: PlutusScript;
  descriptor: StablecoinDescriptor;
};

/**
 * Derive the unparameterized `test_stablecoin` faucet Plutus V3 script and descriptor.
 * Uses `applyCborEncoding` because unparameterized blueprint code is single-CBOR-encoded.
 */
export function getTestStablecoinInfo(blueprint?: Blueprint): TestStablecoinInfo {
  const rawCode = blueprint
    ? getEscrowValidators(blueprint).testStablecoin
    : getBundledValidators().testStablecoin;
  const script: PlutusScript = {
    code: applyCborEncoding(rawCode),
    version: LANGUAGE_VERSION,
  };
  const policyId = resolveScriptHash(script.code, script.version);
  const descriptor: StablecoinDescriptor = {
    symbol: "tUSDCx",
    name: "3scrow Test USDCx Faucet",
    policyId,
    assetName: TEST_STABLECOIN_ASSET_NAME,
    decimals: 6,
    network: "testnet",
    unit: assetClassUnit({ policyId, assetName: TEST_STABLECOIN_ASSET_NAME }),
  };
  return { script, descriptor };
}

export function formatStablecoinUnits(amount: bigint, decimals = 6): string {
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const factor = 10n ** BigInt(decimals);
  const whole = abs / factor;
  const frac = (abs % factor).toString().padStart(decimals, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${frac}`;
}

export function parseStablecoinUnits(decimalAmount: string, decimals = 6): bigint {
  const trimmed = decimalAmount.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid stablecoin decimal amount: "${decimalAmount}"`);
  }
  const [wholePart, fracPart = ""] = trimmed.split(".");
  if (fracPart.length > decimals) {
    throw new Error(
      `Amount "${decimalAmount}" exceeds ${decimals} decimal places`,
    );
  }
  const paddedFrac = fracPart.padEnd(decimals, "0");
  return BigInt(wholePart! + paddedFrac);
}

/**
 * Mint `amount` base units (6 decimals) of `tUSDCx` to `recipientAddress` (default payer).
 */
export async function mintTestStablecoin(params: {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
  amount: bigint;
  recipientAddress?: string;
  recipientLovelace?: bigint;
  blueprint?: Blueprint;
}): Promise<{ built: BuiltTx; descriptor: StablecoinDescriptor }> {
  if (params.amount <= 0n || params.amount > MAX_FAUCET_MINT_UNITS) {
    throw new Error(
      `tUSDCx faucet mint must be in 1..=${MAX_FAUCET_MINT_UNITS}, got ${params.amount}`,
    );
  }
  const { script, descriptor } = getTestStablecoinInfo(params.blueprint);
  const builder = new TxBuilder({ network: params.network, provider: params.provider });
  const parts = [
    mint.plutus({
      script,
      redeemer: { data: mConStr0([]) },
      assets: { [TEST_STABLECOIN_ASSET_NAME]: params.amount },
    }),
    ...(params.recipientAddress
      ? [
          output({
            address: params.recipientAddress,
            value: {
              lovelace: params.recipientLovelace ?? 2_000_000n,
              [descriptor.unit]: params.amount,
            },
          }),
        ]
      : []),
  ];
  const built = await builder.build(parts, { payer: params.wallet });
  return { built, descriptor };
}

/** Burn `amount` base units (positive bigint) of `tUSDCx` from the payer wallet. */
export async function burnTestStablecoin(params: {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
  amount: bigint;
  blueprint?: Blueprint;
}): Promise<{ built: BuiltTx; descriptor: StablecoinDescriptor }> {
  if (params.amount <= 0n) {
    throw new Error(`tUSDCx burn amount must be > 0, got ${params.amount}`);
  }
  const { script, descriptor } = getTestStablecoinInfo(params.blueprint);
  const builder = new TxBuilder({ network: params.network, provider: params.provider });
  const built = await builder.build(
    [
      mint.plutus({
        script,
        redeemer: { data: mConStr0([]) },
        assets: { [TEST_STABLECOIN_ASSET_NAME]: -params.amount },
      }),
    ],
    { payer: params.wallet },
  );
  return { built, descriptor };
}
