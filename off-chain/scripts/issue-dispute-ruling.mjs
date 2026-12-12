import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { buildMidnightGateMessageHex, computeVerdictCommitment } from "3scrow-midnight";
import {
  ACTION_DISPUTE_VERDICT, MAX_DISPUTE_FILE_BYTES, assertCheckoutDatum, assetClassUnit, decodeEscrowDatum,
  disputeVerdictHash, encodeDisputeRuling, openArbitrationRecord, openDisputeEvidence, parseKycCheckout,
  verifyArbitrationSignature, verifyDisputeRuling,
} from "../dist/index.js";
import {
  assertVerdictReceipt, deployment, localIssuer, outputs, parseReview, proveLocally,
} from "./issuer.mjs";

const save = (file, text) => writeFileSync(file, text, { flag: "wx", mode: 0o600 });

function read(path, max = 16384) {
  const info = statSync(path);
  if (!info.isFile() || !info.size || info.size > max) throw new Error("Choose a valid case file.");
  return readFileSync(path, "utf8");
}

async function currentCase(dealId, output) {
  const { address, policyId } = deployment.escrowVault;
  const unit = policyId + dealId;
  const rows = await outputs(address, unit);
  const candidates = rows.filter(o => o.inline_datum && o.amount.some(a => a.unit === unit && a.quantity === "1"));
  const [row] = candidates;
  if (candidates.length !== 1 || row.tx_hash + "#" + row.output_index !== output) {
    throw new Error("The reviewed Preprod deal is no longer current.");
  }
  const datum = decodeEscrowDatum(row.inline_datum, 0);
  if (datum.dealId !== dealId || datum.status.kind !== "Disputed") throw new Error("No open dispute.");
  const input = { txHash: row.tx_hash, outputIndex: row.output_index };
  const utxo = { input, output: { address, amount: row.amount, plutusData: row.inline_datum } };
  const quantity = unit => BigInt(row.amount.find(a => a.unit === unit)?.quantity ?? "0");
  return {
    ...input, utxo, datum, lovelace: quantity("lovelace"),
    remainingStablecoin: quantity(assetClassUnit(datum.stablecoin)),
  };
}

async function originalWitness(input, record, review, issuer) {
  if (input.datum.requireMidnightKyc) {
    if (review.recordCode) throw new Error("Use the original signed checkout.");
    const checkout = parseKycCheckout(record, deployment);
    assertCheckoutDatum(checkout, input.datum);
    const { dealId, termsDigestHex, contractAddress } = checkout.proof;
    return { contractAddress, arbiterSecretHex: issuer.arbiterSecret(dealId, termsDigestHex) };
  }
  const { fileText, signature } = JSON.parse(record);
  await verifyArbitrationSignature(input, fileText, signature);
  return openArbitrationRecord(input, fileText, review.recordCode);
}

async function issue(dealId, evidencePath, recordPath, dest) {
  if (!/^[0-9a-f]{64}$/.test(dealId) || !dest?.endsWith(".json") || existsSync(dest) || process.stdin.isTTY) {
    throw new Error("Check the deal ID, new output path and private review input.");
  }
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    text += chunk;
    if (text.length > 16384) throw new Error("Private review is too large.");
  }
  const review = parseReview(text);
  const input = await currentCase(dealId, review.output);
  await openDisputeEvidence(input, read(evidencePath, MAX_DISPUTE_FILE_BYTES), review.evidenceCode);
  const issuer = localIssuer(deployment.midnightGate);
  const witness = await originalWitness(input, read(recordPath), review, issuer);
  const { termsHash } = input.datum;
  const { buyerBps } = review;
  const sellerBps = 10000 - buyerBps;
  const digest = issuer.rationaleDigest(dealId, review.rationale.trim());
  const verdictHash = disputeVerdictHash(input, deployment, buyerBps, sellerBps, digest);
  const request = { dealId, termsHash, buyerBps, sellerBps, verdictHash, ...witness };
  const directory = new URL("../.issuer/", import.meta.url);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const decision = new URL(dealId + ".decision", directory);
  const stored = new URL(dealId + ".json", directory);
  if (!existsSync(decision)) save(decision, verdictHash);
  if (read(decision) !== verdictHash) throw new Error("A different ruling has already been approved.");

  if (!existsSync(stored)) {
    const proof = proveLocally("verdict-proof", [], JSON.stringify(request));
    assertVerdictReceipt(request, proof);
    const current = await currentCase(dealId, review.output);
    if (disputeVerdictHash(current, deployment, buyerBps, sellerBps, digest) !== verdictHash) {
      throw new Error("The case changed before attestation.");
    }
    const message = {
      dealId, termsHash, networkId: 0, actionCode: ACTION_DISPUTE_VERDICT,
      payloadHash: computeVerdictCommitment(dealId, buyerBps, sellerBps, verdictHash),
    };
    const messageHashHex = buildMidnightGateMessageHex(message);
    const attestation = {
      ...message, messageHashHex, signatures: issuer.sign(messageHashHex),
      midnightCommitmentHex: proof.midnightCommitmentHex, verdictTxId: proof.verdictTxId,
      mode: "live", proofStatus: "live-proof-server", circuitName: "commitVerdict",
      issuedAtIso: new Date().toISOString(),
    };
    save(stored, encodeDisputeRuling(current, deployment, buyerBps, sellerBps, digest, attestation));
  }
  const file = read(stored);
  if (verifyDisputeRuling(input, deployment, file).verdictHash !== verdictHash) {
    throw new Error("The saved decision differs from this review.");
  }
  save(dest, file);
  console.log("Verified ruling saved. The designated arbiter must review and sign the Cardano payout.");
}

if (process.argv.length !== 6) {
  console.error("Usage: node off-chain/scripts/issue-dispute-ruling.mjs <dealId> <evidence.json> <checkout-or-record.json> <new-ruling.json> < private-review.json");
  process.exitCode = 2;
} else {
  try {
    await issue(...process.argv.slice(2));
  } catch {
    console.error("No ruling exported. Check the unspent dispute, original records, private review and local Midnight ledger.");
    process.exitCode = 1;
  }
}
