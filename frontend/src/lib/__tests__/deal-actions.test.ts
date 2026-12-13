import { describe, expect, it } from "vitest";
import { decodeEscrowDatum, type EscrowDatum } from "3scrow-off-chain";
import { getPreDeployDefaults, parseEscrowDeployment } from "../deployment.js";
import { getDemoParties } from "./sandbox.js";
import manifest from "../../../public/preprod.deployment.json";
import { canActAs, walletRole, dealTiming, nextDealStep } from "../deal-actions.js";
import type { BrowserWallet } from "@meshsdk/core";
import type { UnifiedDeal, WalletConnectionState } from "../domain.js";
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

describe("Wallet-scoped deals and payouts", () => {
  const deployment = parseEscrowDeployment(manifest)!;
  const state = { status: "loaded" as const, deployment, defaults: getPreDeployDefaults(), sourceUrl: "" };
  const { buyer, seller, broker, arbiter, treasury } = getDemoParties();
  const parties = {
    buyer: buyer.credential, seller: seller.credential, arbiter: arbiter.credential,
    broker: { address: broker.address, feeBps: 100 },
  };
  function wallet(credential: typeof buyer.credential): WalletConnectionState {
    return {
      status: "connected", address: "", credential, networkId: 0, walletId: "", walletName: "",
      balances: { lovelace: 0n, tUsdcx: 0n, usdcx: 0n }, wallet: {} as BrowserWallet,
    };
  }
  it("shows only named parties and grants no signing authority for commission", () => {
    for (const [role, party] of Object.entries({ buyer, seller, arbiter, broker })) {
      expect(walletRole(parties, wallet(party.credential), state)).toBe(role);
    }
    for (const role of ["buyer", "seller", "arbiter"] as const) {
      expect(canActAs({ datum: parties }, role, wallet(broker.credential), state)).toBe(false);
    }
    expect(walletRole(parties, wallet(treasury.credential), state)).toBeNull();
    expect(walletRole(parties, { status: "disconnected" }, state)).toBeNull();
  });
  it("recognizes the deployed arbitration panel only when the deal names it", () => {
    const panel = deployment.multisigArbiter!;
    const member = wallet({ kind: "key", hash: panel.members[0] });
    const named = { ...parties, arbiter: { kind: "script" as const, hash: panel.scriptHash } };
    expect(walletRole(named, member, state)).toBe("arbiter");
    expect(walletRole(parties, member, state)).toBeNull();
  });
});
