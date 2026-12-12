import { describe, expect, it } from "vitest";
import { decodeEscrowDatum, sealDisputeEvidence, type ParsedEscrowUtxo } from "3scrow-off-chain";
import { currentDisputeInput, reviewOpening } from "../dispute.js";
import { knownUtxos } from "./preprod-mutual.json";

const utxo = knownUtxos.find(u => u.output.plutusData)!;
const datum = decodeEscrowDatum(utxo.output.plutusData!, 0);
const status = { kind: "Funded" as const, fundedAt: 1000, deliveredAt: null, deliveryHash: null };
const current: ParsedEscrowUtxo = {
  ...utxo.input, utxo, datum: { ...datum, status }, remainingStablecoin: datum.totalAmount,
  lovelace: datum.minAdaLovelace,
};
const deal = {
  ...current, parsedUtxo: current, dealId: datum.dealId, source: "live" as const, privateVault: null,
};

describe("Dispute signing", () => {
  it("requires the same unspent deal and reviewed state", () => {
    expect(currentDisputeInput(deal, current, "Funded")).toBe(current);
    for (const input of [
      undefined, { ...current, outputIndex: current.outputIndex + 1 },
      { ...current, txHash: "88".repeat(32) },
      { ...current, datum: { ...current.datum, termsHash: "11".repeat(32) } },
      { ...current, remainingStablecoin: current.remainingStablecoin + 1n },
      { ...current, datum: { ...current.datum, status: { ...status, deliveredAt: 1001 } } },
    ]) expect(() => currentDisputeInput(deal, input, "Funded")).toThrow(/changed/);
    expect(() => currentDisputeInput(deal, current, "Disputed")).toThrow();
    expect(() => currentDisputeInput({ ...deal, source: "demo" }, current, "Funded")).toThrow();
  });

  it.each(["buyer", "seller"] as const)("binds the saved case to the %s wallet", async role => {
    const packet = await sealDisputeEvidence(current, role, {
      summary: "Check delivery", narrative: "The transfer is still pending.",
    });
    const other = role === "buyer" ? datum.seller : datum.buyer;
    await expect(reviewOpening(current, packet, datum[role])).resolves.toEqual({
      raisedBy: role, evidenceRoot: packet.evidenceRoot,
    });
    await expect(reviewOpening(current, packet, other)).rejects.toThrow(/wallet/);
    await expect(reviewOpening(current, { ...packet, evidenceRoot: "00".repeat(32) }, datum[role]))
      .rejects.toThrow(/changed/);
  });
});
