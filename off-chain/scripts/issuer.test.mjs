import { describe, it, expect } from "vitest";
import {
  computeCompactVerdictCommitment, deriveDeterministicAttestorKeyPairs, randomHex,
} from "3scrow-midnight";
import { localIssuer, assertVerdictReceipt, parseReview } from "./issuer.mjs";

const seed = randomHex(32);
const gate = { threshold: 2, attestorPks: deriveDeterministicAttestorKeyPairs(3, seed).map(k => k.publicKeyHex) };
const input = {
  dealId: randomHex(32), termsHash: randomHex(32), arbiterSecretHex: randomHex(32),
  buyerBps: 2500, sellerBps: 7500, verdictHash: randomHex(32), contractAddress: randomHex(32),
};
const { dealId, termsHash, arbiterSecretHex, buyerBps, sellerBps, verdictHash, contractAddress } = input;
const receipt = {
  dealId, termsHash, buyerBps, sellerBps, verdictHash, contractAddress, verdictTxId: "00" + randomHex(32),
  midnightCommitmentHex: computeCompactVerdictCommitment(dealId, buyerBps, sellerBps, verdictHash, arbiterSecretHex),
};

describe("Local ruling issuer", () => {
  it("derives only the private witness committed by this issuer for this checkout", () => {
    const issuer = localIssuer(gate, seed);
    expect(() => localIssuer(gate, randomHex(32))).toThrow();
    const key = issuer.arbiterSecret(dealId, termsHash);
    expect(key).toEqual(localIssuer(gate, seed).arbiterSecret(dealId, termsHash));
    expect(key).not.toEqual(issuer.arbiterSecret(randomHex(32), termsHash));
    expect(key).not.toEqual(issuer.arbiterSecret(dealId, randomHex(32)));
    expect(JSON.stringify(issuer)).toBe("{}");
  });

  it("requires explicit approval of the disputed output, proposed split and reason", () => {
    const review = {
      output: randomHex(32) + "#0", evidenceCode: randomHex(32),
      buyerBps: 2500, rationale: "The last file was not delivered.",
    };
    expect(parseReview(JSON.stringify(review))).toEqual(review);
    for (const bad of [
      { buyerBps: -1 }, { buyerBps: 0.25 }, { buyerBps: 10001 }, { buyerBps: "5000" },
      { output: "yesterday" }, { evidenceCode: "" }, { rationale: " " }, { extra: "ignore" },
    ]) expect(() => parseReview(JSON.stringify({ ...review, ...bad }))).toThrow();
    expect(() => parseReview("{}")).toThrow();
  });

  it("checks all public receipt fields before using the signing key", () => {
    expect(() => assertVerdictReceipt(input, receipt)).not.toThrow();
    for (const field of Object.keys(receipt)) {
      expect(() => assertVerdictReceipt(input, { ...receipt, [field]: randomHex(32) })).toThrow();
    }
    expect(() => assertVerdictReceipt({ ...input, arbiterSecretHex: randomHex(32) }, receipt)).toThrow();
    expect(() => assertVerdictReceipt(input, { ...receipt, secret: "extra" })).toThrow();
  });
});
