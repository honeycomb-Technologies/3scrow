import {
  BPS_DENOMINATOR,
  calcBrokerFee,
  calcDisputeSplit,
  calcFinalSplit,
  calcMilestoneSplit,
  calcMutualSplit,
  calcProtocolFee,
  formatStablecoinUnits,
  parseStablecoinUnits,
} from "3scrow-off-chain";

export {
  BPS_DENOMINATOR,
  calcBrokerFee,
  calcDisputeSplit,
  calcFinalSplit,
  calcMilestoneSplit,
  calcMutualSplit,
  calcProtocolFee,
  formatStablecoinUnits,
  parseStablecoinUnits,
};

// USD standard fees and minimums from https://www.escrow.com/fee-calculator
const usd = 1_000_000n;
const standardFees = [
  { through: 5_000n, bps: 260, minimum: 50n },
  { through: 50_000n, bps: 240, minimum: 130n },
  { through: 200_000n, bps: 190, minimum: 1_200n },
  { through: 500_000n, bps: 150, minimum: 3_800n },
  { through: 1_000_000n, bps: 120, minimum: 7_500n },
  { through: 3_000_000n, bps: 100, minimum: 12_000n },
  { through: 5_000_000n, bps: 95, minimum: 30_000n },
  { through: 10_000_000n, bps: 90, minimum: 47_500n },
];

export interface FeeComparison {
  readonly grossUnits: bigint;
  readonly threescrowFeeBps: number;
  readonly threescrowFeeUnits: bigint;
  readonly escrowComFeeBps: number;
  readonly escrowComFeeUnits: bigint;
  readonly savingsUnits: bigint;
  readonly savingsBps: number;
  readonly savingsPercentLabel: string;
}

export function compareEscrowComFees(
  grossUnits: bigint,
  protocolFeeBps = 40,
): FeeComparison | null {
  const tier = standardFees.find(row => grossUnits <= row.through * usd);
  if (!tier) return null;
  if (grossUnits <= 0n) {
    return {
      grossUnits: 0n,
      threescrowFeeBps: protocolFeeBps,
      threescrowFeeUnits: 0n,
      escrowComFeeBps: tier.bps,
      escrowComFeeUnits: 0n,
      savingsUnits: 0n,
      savingsBps: Math.max(0, tier.bps - protocolFeeBps),
      savingsPercentLabel: "0.0%",
    };
  }

  const escrowComFeeBps = tier.bps;
  const percentage = calcProtocolFee(grossUnits, escrowComFeeBps);
  const escrowComFeeUnits = percentage > tier.minimum * usd ? percentage : tier.minimum * usd;
  const threescrowFeeUnits = calcProtocolFee(grossUnits, protocolFeeBps);
  const savingsUnits =
    escrowComFeeUnits > threescrowFeeUnits
      ? escrowComFeeUnits - threescrowFeeUnits
      : 0n;
  const savingsBps = Math.max(0, escrowComFeeBps - protocolFeeBps);
  const savingsPct =
    escrowComFeeUnits > 0n
      ? Number((savingsUnits * 1000n) / escrowComFeeUnits) / 10
      : 0;

  return {
    grossUnits,
    threescrowFeeBps: protocolFeeBps,
    threescrowFeeUnits,
    escrowComFeeBps,
    escrowComFeeUnits,
    savingsUnits,
    savingsBps,
    savingsPercentLabel: `${savingsPct.toFixed(1)}%`,
  };
}

export function formatUsd(units: bigint, decimals = 6): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const raw = formatStablecoinUnits(abs, decimals);
  const [whole, frac = "00"] = raw.split(".");
  const wholeFormatted = BigInt(whole).toLocaleString("en-US");
  const cents = frac.slice(0, 2).padEnd(2, "0");
  return `${negative ? "-" : ""}$${wholeFormatted}.${cents}`;
}

export function formatTokenAmount(
  units: bigint,
  symbol: string,
  decimals = 6,
): string {
  const raw = formatStablecoinUnits(units < 0n ? -units : units, decimals);
  const [whole, frac = "00"] = raw.split(".");
  const wholeFormatted = BigInt(whole).toLocaleString("en-US");
  const fraction = frac.replace(/0+$/, "").padEnd(2, "0");
  return `${units < 0n ? "-" : ""}${wholeFormatted}.${fraction} ${symbol}`;
}

export function formatAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const frac = ((lovelace % 1_000_000n) * 100n) / 1_000_000n;
  return `${BigInt(whole).toLocaleString("en-US")}.${frac.toString().padStart(2, "0")} tADA`;
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

export function formatDuration(ms: number): string {
  if (ms <= 0) return "0m";
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hr${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

export function formatRelativeCountdown(targetMs: number, nowMs = Date.now()): string {
  const delta = targetMs - nowMs;
  if (delta <= 0) return "Elapsed";
  const totalSec = Math.floor(delta / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h remaining`;
  if (hours > 0) return `${hours}h ${mins}m remaining`;
  return `${Math.max(1, mins)}m remaining`;
}

export function shortenHex(value: string, head = 8, tail = 6): string {
  if (value.length <= head + tail + 3) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

export function cardanoscanTxUrl(txHash: string): string {
  return `https://preprod.cardanoscan.io/transaction/${txHash}`;
}

export function cardanoscanAddressUrl(address: string): string {
  return `https://preprod.cardanoscan.io/address/${address}`;
}

export function cardanoscanPolicyUrl(policyId: string): string {
  return `https://preprod.cardanoscan.io/tokenPolicy/${policyId}`;
}
