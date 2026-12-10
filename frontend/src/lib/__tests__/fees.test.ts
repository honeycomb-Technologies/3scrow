import { describe, expect, it } from "vitest";

import {
  calcDisputeSplit,
  calcFinalSplit,
  cardanoscanTxUrl,
  compareEscrowComFees,
  formatAda,
  formatBps,
  formatUsd,
} from "../fees.js";

describe("Fee savings comparison and exact bigint settlement math", () => {
  it("computes Escrow.com 2.60% vs 3scrow 0.40% savings for deals up to $25,000", () => {
    const gross = 10_000_000_000n; // $10,000.00 (6 decimals)
    const comparison = compareEscrowComFees(gross, 40);

    expect(comparison.escrowComFeeBps).toBe(260);
    expect(comparison.escrowComFeeUnits).toBe(260_000_000n);
    expect(comparison.threescrowFeeUnits).toBe(40_000_000n);
    expect(comparison.savingsUnits).toBe(220_000_000n);
    expect(comparison.savingsPercentLabel).toBe("84.6%");
  });

  it("switches Escrow.com benchmark tier to 2.40% above $25,000", () => {
    const gross = 100_000_000_000n; // $100,000.00
    const comparison = compareEscrowComFees(gross, 40);

    expect(comparison.escrowComFeeBps).toBe(240);
    expect(comparison.escrowComFeeUnits).toBe(2_400_000_000n);
    expect(comparison.threescrowFeeUnits).toBe(400_000_000n);
    expect(comparison.savingsUnits).toBe(2_000_000_000n);
    expect(comparison.savingsPercentLabel).toBe("83.3%");
  });

  it("handles zero principal safely without division errors", () => {
    const comparison = compareEscrowComFees(0n, 40);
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
