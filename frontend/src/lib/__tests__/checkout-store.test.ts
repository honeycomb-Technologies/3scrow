import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assetClassUnit, decodeEscrowDatum, hashMilestoneSpec, type EscrowDeployment,
} from "3scrow-off-chain";
import { createCheckoutStore } from "../checkout-store.js";
import { parseEscrowDeployment } from "../deployment.js";
import { knownUtxos } from "./preprod-mutual.json";

const manifestPath = resolve(import.meta.dirname, "../../../public/preprod.deployment.json");
const deployment = parseEscrowDeployment(JSON.parse(readFileSync(manifestPath, "utf8")))!;
const utxo = knownUtxos.find(u => u.output.plutusData)!;
const datum = decodeEscrowDatum(utxo.output.plutusData!, 0);
const spec = { title: "Test", deliverables: "File", acceptanceCriteria: "Opens" };
datum.requireMidnightKyc = true;
datum.milestones[0].specHash = hashMilestoneSpec(spec);
const current = { ...utxo.input, utxo, datum, remainingStablecoin: datum.totalAmount, lovelace: datum.minAdaLovelace };
const deal = { ...current, dealId: datum.dealId, privateVault: null, source: "live" as const };
const text = JSON.stringify({
  plan: {
    ...spec, dealId: datum.dealId, buyerAddress: datum.buyerAddress, sellerAddress: datum.sellerAddress,
    arbiterHash: datum.arbiter.hash, stablecoinUnit: assetClassUnit(datum.stablecoin),
    amount: datum.totalAmount.toString(), minAda: datum.minAdaLovelace.toString(),
    deadline: datum.milestones[0].deadline, inspectionPeriodMs: datum.inspectionPeriodMs,
    protocolFeeBps: datum.protocolFeeBps, feeTreasury: datum.feeTreasury,
    gateHash: datum.midnightGate.hash, disputeTimeoutMs: datum.disputeTimeoutMs,
    vestingScriptHash: datum.vestingScriptHash,
  },
  proof: {
    dealId: deal.dealId, termsHash: datum.termsHash, buyerNullifier: "b".repeat(64),
    sellerNullifier: "a".repeat(64),
  },
  signatures: { buyer: [], seller: [] },
});

vi.mock("3scrow-off-chain", async (importOriginal) => ({
  ...await importOriginal<typeof import("3scrow-off-chain")>(),
  parseKycCheckout(raw: string, manifest: EscrowDeployment) {
    if (raw !== text || manifest.network !== "preprod") throw new Error("Invalid checkout signature.");
    return JSON.parse(raw);
  },
}));

describe("Signed checkout storage", () => {
  let values: Map<string, string>;
  beforeEach(() => {
    values = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("restores a matching checkout after reload and selects the attestation for each role", () => {
    const { persisted, checkout } = createCheckoutStore().import(text, deployment, []);
    expect(persisted).toBe(true);
    expect([...values.values()]).toEqual([text]);
    const store = createCheckoutStore();
    expect(store.read(deployment, datum)).toEqual(checkout);
    expect(store.read({ ...deployment, network: "preview" }, datum)).toBeUndefined();
    expect(store.read(deployment, { ...datum, requireMidnightKyc: false })).toBeUndefined();
    expect(store.reviewSpend(deployment, deal, current, "buyer", datum.buyerAddress).attestation)
      .toMatchObject({ payloadHash: "b".repeat(64), dealId: deal.dealId });
    expect(store.reviewSpend(deployment, deal, current, "seller", datum.sellerAddress).attestation)
      .toMatchObject({ payloadHash: "a".repeat(64), dealId: deal.dealId });
  });

  it("rejects changed terms or signatures before storing or authorizing", () => {
    const store = createCheckoutStore();
    const changed = { ...datum, totalAmount: 1n };
    expect(() => store.import(text, deployment, [{ ...deal, datum: changed }])).toThrow();
    expect(() => store.import("{}", deployment, [])).toThrow();
    expect(values.size).toBe(0);
    store.import(text, deployment, [deal]);
    const review = () => store.reviewSpend(deployment, deal, current, "buyer", datum.buyerAddress);
    expect(() => store.reviewSpend(deployment, deal, { ...current, datum: changed }, "buyer", datum.buyerAddress))
      .toThrow();
    expect(store.read(deployment, changed)).toBeUndefined();
    for (const key of values.keys()) values.set(key, "{}");
    expect(store.read(deployment, datum)).toBeUndefined();
    expect(review).toThrow();
  });

  it("requires the right wallet and the same unspent output", () => {
    const store = createCheckoutStore();
    store.import(text, deployment, []);
    expect(() => store.reviewSpend(deployment, deal, current, "buyer", datum.sellerAddress)).toThrow();
    expect(() => store.reviewSpend(deployment, deal, current, "seller", datum.buyerAddress)).toThrow();
    expect(() => store.reviewSpend(deployment, { ...deal, source: "demo" }, current, "buyer", datum.buyerAddress))
      .toThrow();
    for (const stale of [undefined, { ...current, outputIndex: current.outputIndex + 1 }]) {
      expect(() => store.reviewSpend(deployment, deal, stale, "buyer", datum.buyerAddress)).toThrow();
    }
  });

  it.each([null, { getItem: () => null, setItem: () => {} }])("reports lost writes and retains the file until reload", storage => {
    vi.stubGlobal("localStorage", storage);
    const store = createCheckoutStore();
    const { persisted, checkout } = store.import(text, deployment, [deal]);
    expect(persisted).toBe(false);
    expect(store.read(deployment, datum)).toEqual(checkout);
    expect(createCheckoutStore().read(deployment, datum)).toBeUndefined();
  });
});
