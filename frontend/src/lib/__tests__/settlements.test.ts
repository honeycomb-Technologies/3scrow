import { serializeData } from "@meshsdk/core";
import {
  assetClassUnit, decodeEscrowDatum, escrowDatumToData, payoutTagToData, ROLE_BUYER, ROLE_SELLER,
  ROLE_TREASURY, type PayoutRoleTag,
} from "3scrow-off-chain";
import { describe, expect, it, vi } from "vitest";
import { getPreDeployDefaults } from "../deployment.js";
import { createSettlementReader, featured } from "../settlements.js";
import { knownUtxos } from "./preprod-mutual.json";

const defaults = getPreDeployDefaults();
const { output } = knownUtxos.find(u => u.output.plutusData)!;
const deal = decodeEscrowDatum(output.plutusData!, 0);
const vault = { address: output.address, policyId: "2c0e2e9a0018fa2d7f003e59e0b1eb9ea424d93d1da40d0738591bdf" };
const mutualHash = "d66c94479084b30ae2e2cf179cd4890037d0c6cd1ecc1223148d13715d9c5c9a";

function payout(roleTag: PayoutRoleTag, address: string, quantity: string) {
  return {
    address,
    amount: [{ unit: assetClassUnit(deal.stablecoin), quantity }, { unit: "lovelace", quantity: "5000000" }],
    inline_datum: serializeData(payoutTagToData({ dealId: deal.dealId, milestoneIdx: -1, roleTag }), "Mesh"),
  };
}

function fixture(hash = mutualHash) {
  const tx = { hash, block: "block", valid_contract: true };
  const input = { ...output, inline_datum: output.plutusData, reference: false, collateral: false };
  const outputs = [
    payout(ROLE_BUYER, deal.buyerAddress, "100000000"),
    payout(ROLE_SELLER, deal.sellerAddress, "99600000"),
    payout(ROLE_TREASURY, deal.feeTreasury, "400000"),
    { address: deal.buyerAddress, amount: [{ unit: defaults.testUsdcx.unit, quantity: "9000000000" }], inline_datum: "" },
  ];
  const history = [{ tx_hash: hash }, { tx_hash: hash }];
  const get = vi.fn(async (path: string) => {
    if (path.startsWith("addresses/")) return history;
    if (path === "txs/" + hash) return tx;
    if (path === "txs/" + hash + "/utxos") return { hash, inputs: [input], outputs };
    throw new Error("Unavailable");
  });
  const read = createSettlementReader({ get }, vault, defaults);
  return { tx, input, outputs, history, get, sync: () => read(new AbortController().signal) };
}

describe("Confirmed Preprod settlements", () => {
  it("refuses to label a different spent escrow as the featured dispute", async () => {
    const [hash] = [...featured].find(([, item]) => item.dispute)!;
    const { sync } = fixture(hash);
    expect((await sync()).receipts).toEqual([]);
  });

  it("rejects a featured KYC release with an unrelated deal, missing gate or different terms", async () => {
    const [release, entry] = [...featured].find(([, item]) => item.checkout?.midnightTermsHash)!;
    const { dealId, midnightTermsHash } = entry.checkout!;
    const { input, outputs, sync } = fixture(release);
    expect((await sync()).receipts).toEqual([]);
    input.amount = input.amount.map(a => ({ ...a, unit: a.unit.replace(deal.dealId, dealId) }));
    for (const o of outputs) o.inline_datum = o.inline_datum.replace(deal.dealId, dealId);
    for (const [requireMidnightKyc, termsHash] of [[false, midnightTermsHash!], [true, "ab".repeat(32)]] as const) {
      input.inline_datum = serializeData(escrowDatumToData({ ...deal, dealId, requireMidnightKyc, termsHash }), "Mesh");
      const result = await sync();
      expect(result.receipts).toEqual([]);
      expect(result.incomplete).toBe(true);
    }
  });

  it("discovers an unlisted settlement once on sync and excludes change", async () => {
    const hash = mutualHash;
    const { history, sync, get } = fixture();
    history.length = 0;
    expect((await sync()).receipts).toEqual([]);
    history.push({ tx_hash: hash }, { tx_hash: hash });
    const { receipts, incomplete } = await sync();
    expect(incomplete).toBe(true);
    expect(receipts).toEqual([{
      hash, dealId: deal.dealId, total: 200000000n, symbol: "tUSDCx", deposit: 5000000n,
      inspectionPeriodMs: deal.inspectionPeriodMs, holdbackDurationMs: deal.holdbackDurationMs,
      requireMidnightKyc: deal.requireMidnightKyc,
      payments: [
        { role: "Buyer", amount: 100000000n },
        { role: "Seller", amount: 99600000n },
        { role: "Protocol", amount: 400000n },
      ],
    }]);
    expect((await sync()).receipts).toEqual(receipts);
    expect(get.mock.calls.filter(([path]) => path === "txs/" + hash)).toHaveLength(1);
    for (const pinned of featured.keys()) expect(get).toHaveBeenCalledWith("txs/" + pinned + "/utxos");
  });

  it.each([
    "unconfirmed", "invalid", "reference", "collateral", "wrong vault", "wrong beacon",
    "continuing beacon", "foreign tag", "intermediate tag", "wrong payee", "missing fee",
  ])("rejects a transaction with %s", async mutation => {
    const { tx, input, outputs, sync } = fixture();
    switch (mutation) {
      case "unconfirmed": tx.block = ""; break;
      case "invalid": tx.valid_contract = false; break;
      case "reference": input.reference = true; break;
      case "collateral": input.collateral = true; break;
      case "wrong vault": input.address = deal.buyerAddress; break;
      case "wrong beacon": input.amount = input.amount.filter(a => !a.unit.startsWith(vault.policyId)); break;
      case "continuing beacon": outputs.push({ ...input, inline_datum: input.inline_datum! }); break;
      case "foreign tag": outputs[1].inline_datum = outputs[1].inline_datum.replace(deal.dealId, "ab".repeat(32)); break;
      case "intermediate tag": outputs[1].inline_datum = serializeData(payoutTagToData({
        dealId: deal.dealId, roleTag: ROLE_SELLER, milestoneIdx: 0,
      }), "Mesh"); break;
      case "wrong payee": outputs[1].address = deal.buyerAddress; break;
      case "missing fee": outputs.splice(2, 1); break;
    }
    expect((await sync()).receipts).toEqual([]);
  });
});
