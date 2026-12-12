import { existsSync, writeFileSync } from "node:fs";

const [dealId, termsDigestHex, outputPath] = process.argv.slice(2);
const digest = /^[0-9a-f]{64}$/;
if (
  process.argv.length !== 5 || !dealId || !termsDigestHex ||
  !digest.test(dealId) || !digest.test(termsDigestHex) || !outputPath
) {
  console.error("Usage: node --import tsx scripts/checkout-proof.ts <dealId> <termsDigestHex> <outputPath>");
  process.exit(2);
}
if (existsSync(outputPath)) {
  console.error("Choose a new path for the checkout proof.");
  process.exit(2);
}

try {
  const { runDevnet } = await import("./deploy-devnet.js");
  const proof = await runDevnet({ dealId, termsDigestHex });
  if (!proof) throw new Error("Missing checkout proof.");
  writeFileSync(outputPath, JSON.stringify(proof, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  console.log("Verified the terms and both sample credentials on the local Midnight ledger.");
} catch {
  console.error("Checkout proof failed. Check the local Midnight stack, Halo2 keys and output path.");
  process.exit(1);
}
