import { describe, expect, it } from "vitest";
import { decodeEscrowDatum, type EscrowDatum } from "3scrow-off-chain";
import { dealTiming, nextDealStep } from "../deal-actions.js";
import type { UnifiedDeal } from "../domain.js";
import { knownUtxos } from "./preprod-mutual.json";

const utxo = knownUtxos.find(u => u.output.plutusData)!;
const datum = decodeEscrowDatum(utxo.output.plutusData!, 0);
const deadline = datum.milestones[datum.currentMilestone].deadline;
const funded = { kind: "Funded" as const, fundedAt: deadline - 5000, deliveredAt: null, deliveryHash: null };
const delivery = { ...funded, deliveredAt: deadline - 1000, deliveryHash: "ab".repeat(32) };

function step(status: EscrowDatum["status"], now = deadline - 1) {
  const deal: UnifiedDeal = {
    ...utxo.input, datum: { ...datum, status }, dealId: datum.dealId, remainingStablecoin: datum.totalAmount,
    lovelace: datum.minAdaLovelace, source: "live", privateVault: null,
  };
  return nextDealStep(deal, dealTiming(deal, now));
}

describe("Wallet guidance for the next action", () => {
  it("follows the buyer, seller and buyer through checkout", () => {
    expect(step({ kind: "AwaitingFunding" }).party).toBe("buyer");
    expect(step(funded).party).toBe("seller");
    expect(step(delivery).party).toBe("buyer");
  });

  it("changes the guidance at the delivery and inspection cutoffs", () => {
    expect(step({ kind: "AwaitingFunding" }, deadline)).toEqual({ label: "Cancel expired deal" });
    expect(step(funded, deadline)).toEqual({ party: "buyer", label: "Refund available" });
    const end = delivery.deliveredAt + datum.inspectionPeriodMs;
    expect(step(delivery, end - 1).party).toBe("buyer");
    expect(step(delivery, end)).toEqual({ party: "seller", label: "Seller can release" });
  });

  it("does not request a party switch for arbitration or fallback", () => {
    const dispute = {
      kind: "Disputed" as const, disputedAt: deadline, raisedByBuyer: true, wasDelivered: true,
      evidenceRoot: "ef".repeat(32),
    };
    expect(step(dispute, deadline)).toEqual({ label: "Arbiter to review" });
    expect(step(dispute, deadline + datum.disputeTimeoutMs)).toEqual({ label: "Fallback available" });
  });
});
