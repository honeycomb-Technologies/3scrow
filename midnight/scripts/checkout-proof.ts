import { writeFileSync } from "node:fs";
import { localProver, readPrivateInput, requireNewOutput } from "./verdict-proof.js";

const args = process.argv.slice(2);
const readArbiter = args[0] === "--arbiter-stdin";
if (readArbiter) args.shift();
const [dealId, termsDigestHex, outputPath] = args;
const digest = /^[0-9a-f]{64}$/;
if (
  args.length !== 3 || !dealId || !termsDigestHex ||
  !digest.test(dealId) || !digest.test(termsDigestHex) || !outputPath
) {
  console.error("Usage: node --import tsx scripts/checkout-proof.ts [--arbiter-stdin] <dealId> <termsDigestHex> <outputPath>");
  process.exit(2);
}
try {
  requireNewOutput(outputPath);
} catch {
  console.error("Choose a new path for the checkout proof.");
  process.exit(2);
}

let arbiterSecretHex: string | undefined;
if (readArbiter) {
  try {
    arbiterSecretHex = (await readPrivateInput(66)).replace(/\r?\n$/, "");
    if (!digest.test(arbiterSecretHex) || /^0+$/.test(arbiterSecretHex)) throw new Error();
  } catch {
    console.error("Supply one 32-byte lowercase hex arbiter witness on stdin.");
    process.exit(2);
  }
}

try {
  const { runDevnet } = await localProver();
  const proof = await runDevnet({ dealId, termsDigestHex, arbiterSecretHex });
  if (!proof || !("buyerTxId" in proof)) throw new Error("Missing checkout proof.");
  writeFileSync(outputPath, JSON.stringify(proof, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log("Verified the terms and both sample credentials on the local Midnight ledger.");
} catch {
  console.error("Checkout proof failed. Check the local Midnight stack, Halo2 keys and output path.");
  process.exit(1);
}
