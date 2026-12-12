import {
  assertCheckoutDatum,
  checkoutAttestation,
  parseKycCheckout,
  type EscrowDatum,
  type EscrowDeployment,
  type ParsedEscrowUtxo,
} from "3scrow-off-chain";
import type { UnifiedDeal } from "./domain.js";

const key = (dealId: string) => `3scrow.preprod.kyc.${dealId}`;

export function createCheckoutStore() {
  const memoryOnly = new Map<string, string>();

  function read(deployment: EscrowDeployment, datum: EscrowDatum) {
    if (!datum.requireMidnightKyc) return;
    try {
      const text = memoryOnly.get(datum.dealId) ?? localStorage.getItem(key(datum.dealId));
      if (!text) return;
      const checkout = parseKycCheckout(text, deployment);
      assertCheckoutDatum(checkout, datum);
      return checkout;
    } catch {
      return undefined;
    }
  }

  return {
    read,
    import(text: string, deployment: EscrowDeployment, deals: readonly UnifiedDeal[]) {
      const checkout = parseKycCheckout(text, deployment);
      const { dealId } = checkout.plan;
      const existing = deals.find(deal => deal.dealId === dealId);
      if (existing) assertCheckoutDatum(checkout, existing.datum);
      const saved = JSON.stringify(checkout);
      try {
        localStorage.setItem(key(dealId), saved);
        if (localStorage.getItem(key(dealId)) !== saved) throw new Error("Checkout was not saved.");
        memoryOnly.delete(dealId);
        return { checkout, persisted: true };
      } catch {
        memoryOnly.set(dealId, saved);
        return { checkout, persisted: false };
      }
    },
    reviewSpend(
      deployment: EscrowDeployment,
      selected: UnifiedDeal,
      current: ParsedEscrowUtxo | undefined,
      role: "buyer" | "seller",
      address: string,
    ) {
      if (selected.source !== "live" || !current || current.txHash !== selected.txHash ||
        current.outputIndex !== selected.outputIndex) {
        throw new Error("The Preprod deal changed. Sync and review it again.");
      }
      const checkout = read(deployment, current.datum);
      if (!checkout) throw new Error("Import the signed KYC checkout for this deal again.");
      assertCheckoutDatum(checkout, selected.datum);
      const expected = role === "buyer" ? checkout.plan.buyerAddress : checkout.plan.sellerAddress;
      if (address !== expected) throw new Error(`Reconnect the ${role} wallet for this KYC checkout.`);
      return { input: current, attestation: checkoutAttestation(checkout, role) };
    },
  };
}
