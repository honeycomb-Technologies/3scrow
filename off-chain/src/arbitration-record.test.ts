import { describe, expect, it } from "vitest";
import {
  checkSignature, MeshWallet, pubKeyAddress, scriptAddress, serializeAddressObj,
} from "@meshsdk/core";
import {
  blake2b256Hex, bytesToHex, canonicalJson, computeCompactDealTermsCommitment,
  computePartyCommitment, hexToBytes, randomHex, utf8ToBytes,
} from "3scrow-midnight";
import {
  arbitrationRecordMessage, MAX_ARBITRATION_RECORD_BYTES, openArbitrationRecord,
  sealArbitrationRecord, verifyArbitrationSignature, type ArbitrationWitness,
} from "./arbitration-record.js";
import { credentialFromAddress, type EscrowStatus, type ParsedEscrowUtxo } from "./types.js";

const arbiterSecretHex = randomHex(32);
const witness: ArbitrationWitness = {
  arbiterSecretHex,
  termsWitness: {
    termsDigestHex: randomHex(32), termsSecretHex: randomHex(32),
    buyerCommitHex: computePartyCommitment(randomHex(32)),
    sellerCommitHex: computePartyCommitment(randomHex(32)),
    arbiterCommitHex: computePartyCommitment(arbiterSecretHex),
  },
};
const dealId = randomHex(32);
const { termsDigestHex, termsSecretHex } = witness.termsWitness;
const termsHash = computeCompactDealTermsCommitment(dealId, termsDigestHex, termsSecretHex);
const vault = randomHex(28);
const buyerAddress = serializeAddressObj(pubKeyAddress(randomHex(28)), 0);
const sellerAddress = serializeAddressObj(pubKeyAddress(randomHex(28)), 0);
const arbiter = { kind: "script" as const, hash: randomHex(28) };
const gate = { kind: "script" as const, hash: randomHex(28) };
const disputed: EscrowStatus = {
  kind: "Disputed", disputedAt: 10, evidenceRoot: randomHex(32), raisedByBuyer: false, wasDelivered: true,
};
const funded: EscrowStatus = { kind: "Funded", fundedAt: 1, deliveredAt: null, deliveryHash: null };

function deal(status: EscrowStatus = disputed, buyer = buyerAddress): ParsedEscrowUtxo {
  const ref = { txHash: randomHex(32), outputIndex: 1 };
  return {
    ...ref, remainingStablecoin: 5_000_000n, lovelace: 5_000_000n,
    utxo: { input: ref, output: { address: serializeAddressObj(scriptAddress(vault), 0),
      amount: [{ unit: vault + dealId, quantity: "1" }] } },
    datum: {
      dealId, termsHash, buyerAddress: buyer, sellerAddress, buyer: credentialFromAddress(buyer),
      seller: credentialFromAddress(sellerAddress), arbiter: { ...arbiter }, broker: null,
      stablecoin: { policyId: randomHex(28), assetName: "01" }, totalAmount: 5_000_000n,
      milestones: [{ amount: 5_000_000n, deadline: 100, released: false, specHash: randomHex(32) }],
      currentMilestone: 0, holdbackBps: 0, holdbackDurationMs: 0, inspectionPeriodMs: 120_000,
      disputeTimeoutMs: 600_000, protocolFeeBps: 40, feeTreasury: buyer,
      requireMidnightKyc: false, minAdaLovelace: 5_000_000n, vestingScriptHash: randomHex(28),
      midnightGate: { ...gate }, status: { ...status },
    },
  };
}

describe("encrypted arbitration records", () => {
  it("recovers the same deal after its output changes and never exports the code or witness in plaintext", async () => {
    for (const status of [{ kind: "AwaitingFunding" } as const, funded, disputed]) {
      const { fileText, code } = await sealArbitrationRecord(deal(status), witness);
      expect(fileText).toBe(canonicalJson(JSON.parse(fileText)));
      expect(code).toMatch(/^[a-f0-9]{64}$/);
      for (const secret of [code, arbiterSecretHex, ...Object.values(witness.termsWitness)]) {
        expect(fileText).not.toContain(secret);
      }
      expect(await openArbitrationRecord(deal(), fileText, code)).toEqual(witness);
    }
  });

  it("requires a fresh case code and authenticates the encrypted record, party and network", async () => {
    const a = await sealArbitrationRecord(deal(), witness);
    const b = await sealArbitrationRecord(deal(), witness);
    expect(a.code).not.toEqual(b.code);
    expect(a.fileText).not.toEqual(b.fileText);
    await expect(openArbitrationRecord(deal(), b.fileText, a.code)).rejects.toThrow();
    const file = JSON.parse(a.fileText);
    const other = deal();
    other.datum.arbiter.hash = randomHex(28);
    file.header.arbiter = other.datum.arbiter;
    await expect(openArbitrationRecord(other, canonicalJson(file), a.code)).rejects.toThrow();
    for (const tampered of [
      "", "null", "[]", "{", a.fileText + " ".repeat(MAX_ARBITRATION_RECORD_BYTES),
      a.fileText.replace(/^{/, '{"header":{},'), a.fileText.replace("preprod", "preview"),
      canonicalJson({ ...JSON.parse(a.fileText), extra: true }),
      canonicalJson({ ...JSON.parse(a.fileText), ivHex: "00".repeat(12) }),
      canonicalJson({ ...JSON.parse(a.fileText), ciphertextHex: "00".repeat(96) }),
    ]) {
      await expect(openArbitrationRecord(deal(), tampered, a.code)).rejects.toThrow();
    }
  });

  it("requires a matching non-KYC output and distinct parties", async () => {
    const { fileText, code } = await sealArbitrationRecord(deal(), witness);
    const changes: ((entry: ParsedEscrowUtxo) => void)[] = [
      entry => { entry.datum.requireMidnightKyc = true; },
      entry => { entry.datum.buyer = entry.datum.seller; entry.datum.buyerAddress = sellerAddress; },
      entry => { entry.datum.arbiter = entry.datum.buyer; },
      entry => { entry.datum.termsHash = randomHex(32); },
      entry => { entry.datum.dealId = randomHex(32); },
      entry => { entry.utxo.output.amount = []; },
      entry => { entry.utxo.input.outputIndex = 2; },
      entry => { entry.utxo.output.address = serializeAddressObj(scriptAddress(vault), 1); },
    ];
    for (const change of changes) {
      const entry = deal();
      change(entry);
      await expect(sealArbitrationRecord(entry, witness)).rejects.toThrow();
      await expect(openArbitrationRecord(entry, fileText, code)).rejects.toThrow();
    }
    await expect(openArbitrationRecord(deal(funded), fileText, code)).rejects.toThrow();
  });

  it("rejects extra secrets, duplicate roles and unmatched commitments before encryption", async () => {
    const t = witness.termsWitness;
    const changed = (change: object) => ({ ...witness, termsWitness: { ...t, ...change } });
    for (const invalid of [
      { ...witness, viewingKeys: {} }, { ...witness, arbiterSecretHex: randomHex(32) },
      changed({ buyerSecretHex: randomHex(32) }), changed({ termsSaltHex: randomHex(32) }),
      changed({ termsSecretHex: randomHex(32) }), changed({ termsDigestHex: randomHex(32) }),
      changed({ buyerCommitHex: t.sellerCommitHex }), changed({ sellerCommitHex: t.arbiterCommitHex }),
      changed({ arbiterCommitHex: randomHex(32) }), changed({ buyerCommitHex: "00".repeat(32) }),
    ]) {
      await expect(sealArbitrationRecord(deal(), invalid)).rejects.toThrow();
    }
  });

  it("checks decrypted fields and commitments independently of AES authentication", async () => {
    const { fileText, code } = await sealArbitrationRecord(deal(), witness);
    const { header } = JSON.parse(fileText);
    const key = await crypto.subtle.importKey("raw", new Uint8Array(hexToBytes(code)), "AES-GCM", false, ["encrypt"]);
    for (const invalid of [
      canonicalJson({ ...witness, arbiterSecretHex: randomHex(32) }),
      canonicalJson({ ...witness, termsWitness: { ...witness.termsWitness, sellerSecretHex: randomHex(32) } }),
      canonicalJson(witness).replace(/^{/, '{"arbiterSecretHex":"",'),
    ]) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({
        name: "AES-GCM", iv, additionalData: new TextEncoder().encode(canonicalJson(header)),
      }, key, new TextEncoder().encode(invalid));
      const edited = canonicalJson({ header, ivHex: bytesToHex(iv), ciphertextHex: bytesToHex(new Uint8Array(encrypted)) });
      await expect(openArbitrationRecord(deal(), edited, code)).rejects.toThrow();
    }
  });

  it("authenticates a buyer payment signature and rejects a valid signature from the same wallet's stake key", async () => {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
    await wallet.init();
    const base = await wallet.getChangeAddress();
    const input = deal(funded, base);
    const current = deal(disputed, base);
    const { fileText, code } = await sealArbitrationRecord(input, witness);
    const message = arbitrationRecordMessage(input, fileText);
    expect(message).toContain("Preprod");
    expect(message).toContain(dealId);
    expect(message).toContain(blake2b256Hex(utf8ToBytes(fileText)));
    expect(message).not.toContain(code);
    const payment = await wallet.signData(message, base);
    const stake = await wallet.signData(message, wallet.getAddresses().rewardAddressBech32!);
    expect(await checkSignature(message, stake, base)).toBe(true);
    await expect(verifyArbitrationSignature(current, fileText, payment)).resolves.toBeUndefined();
    await expect(verifyArbitrationSignature(current, fileText, stake)).rejects.toThrow();
    const second = await sealArbitrationRecord(input, witness);
    await expect(verifyArbitrationSignature(current, second.fileText, payment)).rejects.toThrow();
    await expect(verifyArbitrationSignature(current, fileText, { key: "", signature: "" })).rejects.toThrow();
  });
});
