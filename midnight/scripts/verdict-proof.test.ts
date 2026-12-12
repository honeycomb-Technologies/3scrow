import { expect, it, vi } from "vitest";
import {
  computeCompactDealTermsCommitment, computeCompactVerdictCommitment, computePartyCommitment, hexToBytes,
} from "../src/crypto.js";
import { assertVerdictLedger, lastVerdictTransaction, parseVerdictRequest } from "./verdict-proof.js";

const dealId = "ab".repeat(32);
const arbiterSecretHex = "cd".repeat(32);
const termsWitness = {
  termsDigestHex: "de".repeat(32), termsSecretHex: "ef".repeat(32),
  buyerCommitHex: computePartyCommitment("12".repeat(32)),
  sellerCommitHex: computePartyCommitment("23".repeat(32)),
  arbiterCommitHex: computePartyCommitment(arbiterSecretHex),
};
const termsHash = computeCompactDealTermsCommitment(dealId, termsWitness.termsDigestHex, termsWitness.termsSecretHex);
const base = { dealId, termsHash, arbiterSecretHex, buyerBps: 2500, sellerBps: 7500, verdictHash: "34".repeat(32) };
const existing = { ...base, contractAddress: "45".repeat(32) };
const creator = { ...base, termsWitness };
const digest = computeCompactVerdictCommitment(dealId, 2500, 7500, base.verdictHash, arbiterSecretHex);
const parse = (request: unknown) => parseVerdictRequest(JSON.stringify(request, null, 2));

it("allows exactly one contract source and verifies creator witnesses before any deployment", () => {
  expect(parse(existing)).toEqual(existing);
  expect(parse(creator)).toEqual(creator);
  const invalid = [
    base, null, [], { ...existing, termsWitness }, { ...existing, extra: true },
    { ...existing, contractAddress: "00".repeat(32) }, { ...existing, arbiterSecretHex: undefined },
    { ...existing, dealId: dealId.toUpperCase() }, { ...existing, arbiterSecretHex: true },
    { ...existing, buyerBps: 12 }, { ...existing, buyerBps: -1, sellerBps: 10001 },
    { ...existing, buyerBps: 0.5, sellerBps: 9999.5 }, { ...existing, verdictHash: "abc" },
    { ...creator, termsHash: base.verdictHash }, { ...creator, arbiterSecretHex: base.verdictHash },
    { ...creator, termsWitness: { ...termsWitness, buyerCommitHex: undefined } },
    { ...creator, termsWitness: { ...termsWitness, sellerCommitHex: "00".repeat(32) } },
  ];
  for (const request of invalid) expect(() => parse(request)).toThrow();
  expect(() => parseVerdictRequest(JSON.stringify(existing).replace("{", '{"buyerBps":123,'))).toThrow();
  expect(() => parseVerdictRequest(" ".repeat(4096) + JSON.stringify(existing))).toThrow();
});

it("checks the original terms, three commitments and single-use verdict at ledger readback", () => {
  const request = parse(creator);
  const entry = <T>(value?: T) => ({
    member: () => value !== undefined,
    lookup: () => { if (!value) throw new Error("missing"); return value; },
  });
  const parties = {
    buyerCommit: hexToBytes(termsWitness.buyerCommitHex), sellerCommit: hexToBytes(termsWitness.sellerCommitHex),
    arbiterCommit: hexToBytes(termsWitness.arbiterCommitHex),
  };
  const ledger = {
    dealTerms: entry(hexToBytes(termsHash)), dealParties: entry(parties), disputeVerdicts: entry<Uint8Array>(),
  };
  const final = { ...ledger, disputeVerdicts: entry(hexToBytes(digest)) };
  expect(() => assertVerdictLedger(request, ledger)).not.toThrow();
  expect(() => assertVerdictLedger(request, final, digest)).not.toThrow();
  expect(() => assertVerdictLedger(request, final)).toThrow();
  expect(() => assertVerdictLedger(request, final, dealId)).toThrow();
  expect(() => assertVerdictLedger(request, ledger, digest)).toThrow();
  expect(() => assertVerdictLedger(request, { ...ledger, dealTerms: entry(hexToBytes(dealId)) })).toThrow();
  expect(() => assertVerdictLedger(parse(existing), {
    ...ledger, dealParties: entry({ ...parties, arbiterCommit: parties.buyerCommit }),
  })).toThrow();
  expect(() => assertVerdictLedger(request, {
    ...ledger, dealParties: entry({ ...parties, sellerCommit: parties.buyerCommit }),
  })).toThrow();
});

it("recovers only successful commitVerdict transactions after an interrupted export", async () => {
  const id = "00" + dealId;
  const block = { hash: termsHash };
  const transaction = { identifiers: [id], block, transactionResult: { status: "SUCCESS" } };
  const original = { entryPoint: "commitVerdict", transaction };
  const read = (contractAction: unknown) => {
    vi.stubGlobal("fetch", async () => Response.json({ data: { contractAction } }));
    return lastVerdictTransaction("http://127.0.0.1:8088/api/v3/graphql", existing.contractAddress);
  };
  try {
    await expect(read(original)).resolves.toEqual({ id, blockHash: block.hash });
    for (const changed of [
      null, { ...original, entryPoint: "commitDealTerms" },
      { ...original, transaction: { ...transaction, identifiers: [] } },
      { ...original, transaction: { ...transaction, block: {} } },
      { ...original, transaction: { ...transaction, transactionResult: { status: "FAILURE" } } },
    ]) await expect(read(changed)).rejects.toThrow();
  } finally {
    vi.unstubAllGlobals();
  }
});
