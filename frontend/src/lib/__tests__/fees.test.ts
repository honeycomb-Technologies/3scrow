import { describe, expect, it } from "vitest";

import {
  calcDisputeSplit,
  calcFinalSplit,
  cardanoscanTxUrl,
  compareEscrowComFees,
  formatAda,
  formatBps,
  formatUsd,
  formatTokenAmount,
} from "../fees.js";

describe("Fee savings comparison and exact bigint settlement math", () => {
  it.each([
    [100, 260, 50],
    [5_000, 260, 130],
    [5_001, 240, 130],
    [10_000, 240, 240],
    [50_000, 240, 1_200],
    [50_001, 190, 1_200],
    [100_000, 190, 1_900],
    [200_001, 150, 3_800],
    [500_001, 120, 7_500],
    [1_000_001, 100, 12_000],
    [3_000_001, 95, 30_000],
    [5_000_001, 90, 47_500],
    [10_000_000, 90, 90_000],
  ])("uses the USD standard rate and minimum at $%i", (amount, rate, fee) => {
    const gross = BigInt(amount) * 1_000_000n;
    const comparison = compareEscrowComFees(gross, 40)!;
    expect(comparison.escrowComFeeBps).toBe(rate);
    expect(comparison.escrowComFeeUnits).toBe(BigInt(fee) * 1_000_000n);
    expect(comparison.savingsUnits).toBe(comparison.escrowComFeeUnits - gross / 250n);
  });

  it("omits estimates in the custom quote range", () => {
    expect(compareEscrowComFees(10_000_000_010_000n)).toBeNull();
  });

  it("shows a single base unit without rounding it to zero", () => {
    expect(formatTokenAmount(1n, "USDCx")).toBe("0.000001 USDCx");
  });

  it("handles zero principal safely without division errors", () => {
    const comparison = compareEscrowComFees(0n, 40)!;
    expect(comparison.threescrowFeeUnits).toBe(0n);
    expect(comparison.escrowComFeeUnits).toBe(0n);
    expect(comparison.savingsUnits).toBe(0n);
    expect(comparison.savingsPercentLabel).toBe("0.0%");
  });

  it("conserves every base unit across protocol fee, broker fee, holdback, and payouts", () => {
    const gross = 85_123_456_789n;
    const broker = { address: "addr_test1dummy", feeBps: 150 };

    const finalSplit = calcFinalSplit(gross, 40, broker, 1500);
    expect(
      finalSplit.protocolFee +
        finalSplit.brokerFee +
        finalSplit.holdbackAmount +
        finalSplit.immediateSeller,
    ).toBe(gross);

    const disputeSplit = calcDisputeSplit(gross, 40, broker, 3500);
    expect(
      disputeSplit.protocolFee +
        disputeSplit.brokerFee +
        disputeSplit.buyerShare +
        disputeSplit.sellerNet,
    ).toBe(gross);
  });

  it("formats USD, tADA, BPS, and Preprod Cardanoscan URLs deterministically", () => {
    expect(formatUsd(85_000_000_000n)).toBe("$85,000.00");
    expect(formatAda(485_500_000n)).toBe("485.50 tADA");
    expect(formatBps(40)).toBe("0.40%");
    expect(cardanoscanTxUrl("abc123")).toBe(
      "https://preprod.cardanoscan.io/transaction/abc123",
    );
  });
});
