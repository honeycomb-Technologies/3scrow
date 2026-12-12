import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import {
  buildMidnightGateMessageHex, createThresholdAttestationSignatures, deriveDeterministicAttestorKeyPairs,
} from "3scrow-midnight";
import {
  assertCheckoutPlan, assertCheckoutProof, assertCheckoutSettings, assetClassUnit, checkoutAttestation,
  checkoutDigest, checkoutTermsDigest, computeDealId, credentialFromAddress, decodeProtocolSettingsUtxo,
  DEFAULT_ESCROW_MIN_ADA, parseKycCheckout, parseStablecoinUnits,
} from "../dist/index.js";

const deployment = JSON.parse(readFileSync(new URL("../deployments/preprod.json", import.meta.url)));

async function outputs(address) {
  const url = `https://3scrow.honeycomb-tech.workers.dev/api/preprod/api/v0/addresses/${address}/utxos?count=100`;
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Preprod read failed (HTTP ${response.status}).`);
  return (await response.json()).filter(output => output.address === address);
}

async function prepare(buyerAddress, sellerAddress, amount) {
  for (const address of [buyerAddress, sellerAddress]) {
    if (!/^addr_test1[a-z0-9]+$/.test(address) || credentialFromAddress(address).kind !== "key") {
      throw new Error("Provide two public Preprod payment addresses.");
    }
  }
  const { settings, escrowVault, midnightGate, multisigArbiter, stablecoins } = deployment;
  const [buyer, records] = await Promise.all([outputs(buyerAddress), outputs(settings.address)]);
  const record = records.find(o => o.amount.some(a =>
    a.unit === settings.policyId + settings.tokenName && a.quantity === "1"));
  if (!record?.inline_datum) throw new Error("Preprod settings are unavailable.");
  const { state: { current } } = decodeProtocolSettingsUtxo(record.inline_datum, 0);
  const input = buyer.find(o => !o.reference_script_hash && !o.data_hash && !o.inline_datum &&
    o.amount.length === 1 && o.amount[0].unit === "lovelace" &&
    BigInt(o.amount[0].quantity) >= DEFAULT_ESCROW_MIN_ADA + 1_000_000n);
  if (!input) throw new Error("The buyer needs an available tADA-only input of at least 6 tADA.");
  const seed = { txHash: input.tx_hash, outputIndex: input.output_index };
  const plan = {
    network: "preprod", seed, dealId: computeDealId(seed.txHash, seed.outputIndex),
    buyerAddress, sellerAddress, arbiterHash: multisigArbiter.scriptHash,
    vaultPolicyId: escrowVault.policyId, gateHash: midnightGate.scriptHash,
    stablecoinUnit: assetClassUnit(stablecoins.testUsdcx),
    amount: parseStablecoinUnits(amount).toString(), minAda: DEFAULT_ESCROW_MIN_ADA.toString(),
    deadline: Date.now() + 7 * 86_400_000, inspectionPeriodMs: Math.max(48 * 3_600_000, current.minInspectionMs),
    protocolFeeBps: current.protocolFeeBps, feeTreasury: current.feeTreasury,
    disputeTimeoutMs: current.disputeTimeoutMs, vestingScriptHash: current.vestingScriptHash,
    title: "Midnight KYC checkout",
    deliverables: "Record a test delivery on Cardano Preprod.",
    acceptanceCriteria: "The buyer confirms the seller’s delivery and approves release.",
  };
  assertCheckoutPlan(plan, deployment);
  assertCheckoutSettings({ plan }, current);
  return plan;
}

function prove(plan) {
  const output = join(mkdtempSync(join(tmpdir(), "3scrow-kyc-")), "proof.json");
  execFileSync("just", ["-f", "midnight/Justfile", "checkout-proof", plan.dealId, checkoutTermsDigest(plan), output], {
    cwd: new URL("../../", import.meta.url), timeout: 600_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const proof = JSON.parse(readFileSync(output));
  assertCheckoutProof(plan, proof);
  return proof;
}

function issue(plan, proof) {
  const { attestorPks, threshold } = deployment.midnightGate;
  const seed = parseEnv(readFileSync(new URL("../.env.local", import.meta.url), "utf8")).MIDNIGHT_ATTESTOR_SEED?.trim();
  if (!seed) throw new Error("Local test attestors are missing.");
  const keys = deriveDeterministicAttestorKeyPairs(attestorPks.length, seed);
  if (!keys.every((key, i) => key.publicKeyHex === attestorPks[i])) {
    throw new Error("The local test attestors do not match Preprod.");
  }
  const sign = hash => createThresholdAttestationSignatures(hash, keys, threshold);
  const signatures = { checkout: sign(checkoutDigest(plan, proof)), buyer: [], seller: [] };
  const checkout = { plan, proof, signatures };
  for (const role of ["buyer", "seller"]) {
    signatures[role] = sign(buildMidnightGateMessageHex({ ...checkoutAttestation(checkout, role), networkId: 0 }));
  }
  return parseKycCheckout(JSON.stringify(checkout), deployment);
}

const [buyer, seller, amount, path] = process.argv.slice(2);
if (process.argv.length !== 6 || !path?.endsWith(".json") || existsSync(path)) {
  console.error("Usage: node off-chain/scripts/issue-kyc-checkout.mjs <buyer> <seller> <tUSDCx> <new-file.json>");
  process.exit(1);
}
const plan = await prepare(buyer, seller, amount);
console.log(`Checking sample credentials for Preprod deal ${plan.dealId}`);
const checkout = issue(plan, prove(plan));
writeFileSync(path, JSON.stringify(checkout, null, 2) + "\n", { mode: 0o600, flag: "wx" });
console.log("Verified signed checkout saved. No Cardano transaction was submitted.");
