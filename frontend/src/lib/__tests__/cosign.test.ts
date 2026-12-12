import { TxBuilder } from "@meshsdk/core";
import { decodeEscrowDatum } from "3scrow-off-chain";
import { describe, expect, it } from "vitest";
import { reviewMutualSplit } from "../cosign.js";
import { knownUtxos, partial } from "./preprod-mutual.json";

const utxo = knownUtxos.find(u => u.output.plutusData)!;
const datum = decodeEscrowDatum(utxo.output.plutusData!, 0);
const selected = { ...utxo.input, utxo, datum, remainingStablecoin: 200_000_000n, lovelace: 5_000_000n };
const policy = "2c0e2e9a0018fa2d7f003e59e0b1eb9ea424d93d1da40d0738591bdf";
const request = { dealId: datum.dealId, buyerBps: 5000, partialTxHex: partial };
const decode = () => new TxBuilder({ network: "preprod" }).fromCbor(partial, { knownUtxos });

describe("Preprod mutual settlement review", () => {
  it("reads the published 200 tUSDCx split with the seller witness removed", async () => {
    const tx = await decode();
    const review = reviewMutualSplit(tx, selected, selected, datum.seller, policy, request);
    expect(review.txHash).toBe("d66c94479084b30ae2e2cf179cd4890037d0c6cd1ecc1223148d13715d9c5c9a");
    expect(review.fee).toBe(458460n);
    expect(review.payouts.map(p => [p.role, p.amount])).toEqual([
      ["Seller", 99_600_000n], ["Protocol", 400_000n], ["Buyer", 100_000_000n],
    ]);
    expect(reviewMutualSplit(tx, selected, selected, datum.seller, policy, {
      ...request, reviewedHash: review.txHash,
    })).toEqual(review);
  });

  it("rejects invalid witnesses in the original CBOR", async () => {
    const witness = partial.indexOf("5840", partial.indexOf("a200"));
    expect(witness).toBeGreaterThan(0);
    const changed = partial.slice(0, witness + 4) + "00".repeat(64) + partial.slice(witness + 132);
    await expect(new TxBuilder({ network: "preprod" }).fromCbor(changed, { knownUtxos })).rejects.toThrow();
  });

  it("requires a current deal, the unspent output, the correct party and the reviewed hash", async () => {
    const tx = await decode();
    expect(() => reviewMutualSplit(tx, selected, undefined, datum.seller, policy, request)).toThrow(/changed/);
    expect(() => reviewMutualSplit(tx, selected, { ...selected, outputIndex: 1 }, datum.seller, policy, request)).toThrow(/changed/);
    expect(() => reviewMutualSplit(tx, selected, selected, datum.buyer, policy, request)).toThrow(/party/);
    expect(() => reviewMutualSplit(tx, selected, selected, datum.seller, policy, { ...request, reviewedHash: "ff".repeat(32) })).toThrow(/Transaction changed/);
    expect(() => reviewMutualSplit(tx, selected, selected, datum.seller, policy, { ...request, buyerBps: 2500 })).toThrow(/percentages/);
  });

  it.each([
    ["different escrow", "inputs"],
    ["cosigner collateral", "collateral"],
    ["diverted payout", "address"],
    ["duplicate recipient", "duplicate"],
    ["missing refund", "missing"],
    ["altered amount", "amount"],
    ["different beacon", "mint"],
    ["other contract action", "action"],
    ["withdrawal", "withdrawal"],
    ["wrong network", "network"],
  ])("blocks %s", async (_, mutation) => {
    const tx = await decode();
    const { inputs, collateral, outputs, prototype, redeemers } = tx;
    switch (mutation) {
      case "inputs": inputs[0] = { ...inputs[0], outputIndex: 1 }; break;
      case "collateral": collateral!.inputs[0] = { ...collateral!.inputs[0], address: datum.sellerAddress }; break;
      case "address": outputs[0] = { ...outputs[0], address: datum.buyerAddress }; break;
      case "duplicate": outputs.push(outputs[0]); break;
      case "missing": outputs.splice(2, 1); break;
      case "amount": outputs[0] = { ...outputs[0], value: { lovelace: 2_000_000n } }; break;
      case "mint": prototype.body.mint![policy][datum.dealId] = "1"; break;
      case "action": redeemers[0].data = "d87980"; break;
      case "withdrawal": prototype.body.withdrawals = {}; break;
      case "network": prototype.body.network_id = { type: "MAINNET" }; break;
      default: throw new Error("Unknown mutation");
    }
    expect(() => reviewMutualSplit(tx, selected, selected, datum.seller, policy, request)).toThrow();
  });
});
