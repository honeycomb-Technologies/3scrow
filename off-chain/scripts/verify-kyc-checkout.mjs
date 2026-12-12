import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { core, resolveDataHash, resolvePaymentKeyHash } from "@meshsdk/core";
import {
  assertCheckoutDatum, calcFinalSplit, checkoutAttestation, decodeEscrowDatum, decodePayoutTag,
  escrowMintRedeemerToData, escrowSpendRedeemerToData, formatStablecoinUnits,
  midnightGateRedeemerToData, parseKycCheckout, ROLE_BUYER, ROLE_SELLER, ROLE_TREASURY,
  TERMINAL_MILESTONE_IDX,
} from "../dist/index.js";

const deployment = JSON.parse(readFileSync(new URL("../deployments/preprod.json", import.meta.url)));
const source = readFileSync(process.argv[2] ?? new URL("../deployments/vespr-kyc.json", import.meta.url), "utf8");
const archive = JSON.parse(source);
const archived = Object.hasOwn(archive, "checkout");
const checkout = parseKycCheckout(archived ? JSON.stringify(archive.checkout) : source, deployment);
const { plan } = checkout;
const { escrowVault, midnightGate } = deployment;
const beacon = plan.vaultPolicyId + plan.dealId;
const token = plan.stablecoinUnit;
const quantity = (output, unit) => output.value.assets?.get(unit) ?? 0n;

async function read(path) {
  const url = `https://3scrow.honeycomb-tech.workers.dev/api/preprod/api/v0/${path}`;
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (response.ok) return response.json();
    await response.body?.cancel();
    if (attempt >= 3 || (response.status < 500 && ![404, 429].includes(response.status))) {
      throw new Error(`Preprod returned HTTP ${response.status} for ${path}.`);
    }
    await delay(1000 * 2 ** attempt);
  }
}

function checkTransaction(cbor, hash, step, fee) {
  const tx = core.deserializeTx(cbor);
  const body = tx.body().toCore();
  assert.equal(tx.getId(), hash);
  assert.equal(tx.isValid(), true);
  assert.equal(body.fee, BigInt(fee));
  const mint = body.mint?.get(beacon) ?? 0n;
  assert.equal(mint, step === "create" ? 1n : step === "final" ? -1n : 0n);
  const signer = step === "deliver" ? "seller" : "buyer";
  const keyHash = resolvePaymentKeyHash(plan[signer + "Address"]);
  const signed = tx.witnessSet().vkeys()?.values().some(witness => {
    const key = core.Ed25519PublicKey.fromHex(witness.vkey());
    return key.hash().hex() === keyHash && key.verify(core.Ed25519Signature.fromHex(witness.signature()), hash);
  });
  assert.ok(signed, `Invalid or missing ${signer} signature for ${step}`);
  const outputs = body.outputs.map((o, index) => ({
    ...o, index, inline: tx.body().outputs()[index].datum()?.asInlineData()?.toCbor(),
  }));
  return { body, signer, outputs, witnesses: tx.witnessSet().redeemers().values() };
}

function checkPayouts(outputs) {
  const split = calcFinalSplit(BigInt(plan.amount), plan.protocolFeeBps, null, 0);
  const expected = new Map([
    [ROLE_SELLER, ["seller", plan.sellerAddress, split.immediateSeller]],
    [ROLE_BUYER, ["buyer", plan.buyerAddress, 0n]],
  ]);
  if (split.protocolFee > 0n) expected.set(ROLE_TREASURY, ["protocol", plan.feeTreasury, split.protocolFee]);
  const payouts = [];
  for (const o of outputs) {
    assert.equal(quantity(o, beacon), 0n);
    if (!o.inline) continue;
    const tag = decodePayoutTag(o.inline);
    assert.equal(tag.dealId, plan.dealId);
    assert.equal(tag.milestoneIdx, TERMINAL_MILESTONE_IDX);
    assert.ok(expected.has(tag.roleTag), "Duplicate or unexpected payout");
    const [role, address, amount] = expected.get(tag.roleTag);
    assert.equal(o.address, address);
    assert.equal(quantity(o, token), amount);
    const ada = o.value.coins;
    if (role === "buyer") assert.equal(ada, BigInt(plan.minAda));
    payouts.push({ role, tUSDCx: formatStablecoinUnits(amount), tADA: formatStablecoinUnits(ada), output: o.index });
    expected.delete(tag.roleTag);
  }
  assert.equal(expected.size, 0, "Missing payout");
  return payouts;
}

const result = { id: plan.dealId, termsHash: checkout.proof.termsHash };
let { txHash, outputIndex } = plan.seed;
const seedTx = core.deserializeTx((await read(`txs/${txHash}/cbor`)).cbor);
assert.equal(seedTx.getId(), txHash);
assert.equal(seedTx.body().outputs()[outputIndex]?.toCore().address, plan.buyerAddress);
const history = await read(`assets/${beacon}/transactions?order=asc`);
assert.ok(Array.isArray(history) && history.length <= 4, "Unexpected beacon history");
for (const [index, step] of ["create", "fund", "deliver", "final"].entries()) {
  const hash = history[index]?.tx_hash;
  if (!hash) {
    if (archived || process.argv[3] !== "--progress") throw new Error(`Waiting for ${step} on Preprod.`);
    result.waitingFor = step;
    break;
  }
  assert.match(hash, /^[a-f0-9]{64}$/);
  const path = `txs/${hash}`;
  const info = await read(path);
  assert.equal(info.hash, hash);
  assert.equal(info.block_height, history[index].block_height);
  assert.ok(info.block && info.valid_contract === true);
  const [redeemers, { cbor }] = await Promise.all([read(path + "/redeemers"), read(path + "/cbor")]);
  const { body, signer, outputs, witnesses } = checkTransaction(cbor, hash, step, info.fees);
  assert.ok(body.inputs.some(i => i.txId === txHash && i.index === outputIndex), "Missing previous input");
  function requireRedeemer(purpose, script, data) {
    const matches = redeemers.filter(r => r.purpose === purpose && r.script_hash === script);
    assert.equal(matches.length, 1, `Missing or duplicate ${purpose} redeemer`);
    const type = purpose === "reward" ? "withdrawal" : purpose;
    const witness = witnesses.find(w => w.toCore().purpose === type && Number(w.index()) === matches[0].tx_index);
    assert.equal(witness?.data().hash(), resolveDataHash(data), `Incorrect ${purpose} redeemer`);
    assert.equal(matches[0].redeemer_data_hash, witness.data().hash());
  }
  const record = { hash, block: info.block_height, signer, fee: formatStablecoinUnits(BigInt(info.fees)) };
  if (step === "fund" || step === "final") {
    assert.ok(body.withdrawals?.some(w => w.stakeAddress === midnightGate.rewardAddress && w.quantity === 0n));
    const attestation = checkoutAttestation(checkout, "buyer");
    requireRedeemer("reward", midnightGate.scriptHash, midnightGateRedeemerToData(attestation));
    record.gate = midnightGate.scriptHash;
  }
  if (step === "final") {
    requireRedeemer("spend", plan.vaultPolicyId, escrowSpendRedeemerToData({ kind: "ApproveFinal" }));
    requireRedeemer("mint", plan.vaultPolicyId, escrowMintRedeemerToData({ kind: "BurnDeal", dealId: plan.dealId }));
    record.payouts = checkPayouts(outputs);
  } else {
    const continuing = outputs.filter(o => o.address === escrowVault.address && quantity(o, beacon) === 1n);
    assert.equal(continuing.length, 1, "Missing or ambiguous checkout output");
    const [out] = continuing;
    const datum = decodeEscrowDatum(out.inline, 0);
    assertCheckoutDatum(checkout, datum);
    assert.equal(quantity(out, token), step === "create" ? 0n : BigInt(plan.amount));
    assert.equal(out.value.coins, BigInt(plan.minAda));
    assert.equal(datum.status.kind, step === "create" ? "AwaitingFunding" : "Funded");
    if (step === "create") {
      requireRedeemer("mint", plan.vaultPolicyId, escrowMintRedeemerToData({ kind: "CreateDeal", seedUtxo: plan.seed }));
    } else {
      assert.equal(Boolean(datum.status.deliveredAt), step === "deliver");
      const action = step === "fund" ? { kind: "FundEscrow" } :
        { kind: "MarkDelivered", deliveryHash: datum.status.deliveryHash };
      requireRedeemer("spend", plan.vaultPolicyId, escrowSpendRedeemerToData(action));
    }
    outputIndex = out.index;
    record.index = outputIndex;
  }
  result[step] = record;
  txHash = hash;
}
if (archived) assert.deepEqual(result, archive.cardano, "Preprod history differs from the archived receipt");
console.log(JSON.stringify(result, null, 2));
