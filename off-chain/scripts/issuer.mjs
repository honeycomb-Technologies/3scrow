import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import {
  computeCompactVerdictCommitment, createThresholdAttestationSignatures, deriveDeterministicAttestorKeyPairs,
} from "3scrow-midnight";

export const deployment = JSON.parse(readFileSync(new URL("../deployments/preprod.json", import.meta.url)));

export function localIssuer(gate, seed = parseEnv(
  readFileSync(new URL("../.env.local", import.meta.url), "utf8"),
).MIDNIGHT_ATTESTOR_SEED?.trim()) {
  if (!seed) throw new Error("Local Preprod attestors are missing.");
  const { attestorPks, threshold } = gate;
  const keys = deriveDeterministicAttestorKeyPairs(attestorPks.length, seed);
  if (threshold !== 2 || keys.length !== 3 || !keys.every((key, i) => key.publicKeyHex === attestorPks[i])) {
    throw new Error("The local attestors do not match Preprod.");
  }
  return {
    sign: hash => createThresholdAttestationSignatures(hash, keys, threshold),
    arbiterSecret: (dealId, termsDigest) => createHmac("sha256", seed)
      .update("3scrow:preprod:checkout-arbiter:v1:" + dealId + ":" + termsDigest).digest("hex"),
    rationaleDigest: (dealId, reason) => createHmac("sha256", seed)
      .update("3scrow:preprod:rationale:v1:" + dealId + ":" + reason).digest("hex"),
  };
}

export function proveLocally(recipe, args, input) {
  const output = join(mkdtempSync(join(tmpdir(), "3scrow-proof-")), "proof.json");
  execFileSync("just", ["-f", "midnight/Justfile", recipe, ...args, output], {
    cwd: new URL("../../", import.meta.url), timeout: 600_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    stdio: ["pipe", "inherit", "inherit"], input,
  });
  return JSON.parse(readFileSync(output));
}

export async function outputs(address, unit) {
  const url = new URL("https://3scrow.honeycomb-tech.workers.dev/api/preprod/api/v0/addresses/" +
    address + "/utxos" + (unit ? "/" + unit : ""));
  url.searchParams.set("count", "100");
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error("Could not read Preprod outputs (HTTP " + response.status + ").");
  return (await response.json()).filter(output => output.address === address);
}

export function parseReview(text) {
  const review = JSON.parse(text);
  const code = /^[a-f0-9]{64}$/;
  if (!review || Object.keys(review).length !== (Object.hasOwn(review, "recordCode") ? 5 : 4) ||
      typeof review.output !== "string" || !/^[a-f0-9]{64}#(0|[1-9][0-9]{0,9})$/.test(review.output) ||
      !Number.isInteger(review.buyerBps) || review.buyerBps < 0 || review.buyerBps > 10000 ||
      typeof review.rationale !== "string" || !review.rationale.trim() || review.rationale.length > 4096 ||
      typeof review.evidenceCode !== "string" || !code.test(review.evidenceCode) ||
      ("recordCode" in review && (typeof review.recordCode !== "string" || !code.test(review.recordCode)))) {
    throw new Error("Check the reviewed output, evidence code, buyer share and ruling rationale.");
  }
  return review;
}

export function assertVerdictReceipt(request, receipt) {
  const { dealId, buyerBps, sellerBps, verdictHash, arbiterSecretHex } = request;
  const expected = computeCompactVerdictCommitment(dealId, buyerBps, sellerBps, verdictHash, arbiterSecretHex);
  if (Object.keys(receipt).length !== 8 || !/^[a-f0-9]{64}$/.test(receipt.contractAddress) ||
      (request.contractAddress && receipt.contractAddress !== request.contractAddress) ||
      receipt.dealId !== dealId || receipt.termsHash !== request.termsHash ||
      receipt.verdictHash !== verdictHash || receipt.buyerBps !== buyerBps || receipt.sellerBps !== sellerBps ||
      !/^00[a-f0-9]{64}$/.test(receipt.verdictTxId) || receipt.midnightCommitmentHex !== expected) {
    throw new Error("The verified Midnight verdict does not match the approved ruling.");
  }
}
