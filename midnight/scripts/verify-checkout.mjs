import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ContractState } from "@midnight-ntwrk/compact-runtime";
import { indexerPublicDataProvider } from "@midnightntwrk/midnight-js-indexer-public-data-provider";
import { SucceedEntirely } from "@midnightntwrk/midnight-js-types";
import { ledger } from "../build/escrow_privacy/contract/index.js";
import { bytesToHex, parseFixedHex } from "../dist/index.js";

if (process.argv.length !== 3) throw new Error("Specify a proof, checkout or archived receipt JSON file.");
const file = JSON.parse(readFileSync(process.argv[2], "utf8"));
const proof = file.checkout?.proof ?? file.proof ?? file;
assert.equal(proof.network, "undeployed");
const deal = parseFixedHex(proof.dealId, 32, "dealId");
const buyer = parseFixedHex(proof.buyerNullifier, 32, "buyerNullifier");
const seller = parseFixedHex(proof.sellerNullifier, 32, "sellerNullifier");
assert.notDeepEqual(buyer, seller);
const provider = indexerPublicDataProvider({
  queryURL: process.env.MIDNIGHT_INDEXER_HTTP_URL ?? "http://127.0.0.1:8088/api/v3/graphql",
  subscriptionURL: process.env.MIDNIGHT_INDEXER_WS_URL ?? "ws://127.0.0.1:8088/api/v3/graphql/ws",
});

try {
  const options = { maxWaitMs: 15_000 };
  const deploy = await provider.watchForDeployTxData(proof.contractAddress, options);
  let previous = -1;
  for (const [name, expectedMask] of [["deploy", 0], ["terms", 0], ["buyer", 1], ["seller", 3]]) {
    const id = proof[name + "TxId"];
    const tx = name === "deploy" ? deploy : await provider.watchForTxData(id, options);
    assert.ok(tx.identifiers.includes(id), `Unexpected Midnight transaction for ${name}`);
    assert.equal(tx.status, SucceedEntirely);
    assert.ok(tx.blockHeight > previous);
    previous = tx.blockHeight;
    const snapshot = await provider.queryContractState(proof.contractAddress, {
      type: "blockHash", blockHash: tx.blockHash,
    });
    assert.ok(snapshot, "Missing local Midnight contract state");
    const state = ledger(snapshot.contractState.deserialize({ v9: ContractState }).data);
    assert.equal(state.dealTerms.member(deal), name !== "deploy");
    if (name !== "deploy") assert.equal(bytesToHex(state.dealTerms.lookup(deal)), proof.termsHash);
    for (const [nullifier, bit] of [[buyer, 1], [seller, 2]]) {
      assert.equal(state.kycNullifiers.member(nullifier), Boolean(expectedMask & bit));
      if (expectedMask & bit) assert.equal(state.kycNullifiers.lookup(nullifier), true);
    }
    const mask = state.dealCompliance.member(deal) ? Number(state.dealCompliance.lookup(deal)) : 0;
    assert.equal(mask, expectedMask);
    console.log(name, "block", tx.blockHeight, tx.status, "compliance mask", mask);
  }
} finally {
  await provider.dispose();
}
