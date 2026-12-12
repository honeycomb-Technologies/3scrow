import { BrowserWallet } from "@meshsdk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkWallet,
  createActionGate,
  initialActionState,
  observeTransaction,
  pendingKey,
  stillUnspent,
  walletError,
} from "../wallet-actions.js";

const hash = "a".repeat(64);
const input = { txHash: "b".repeat(64), outputIndex: 1 };
const success = { title: "Funded", detail: "private deal title" };
const pending = { hash, submittedAtMs: Date.now() };
const wallet = { getNetworkId: async () => 0, getChangeAddress: async () => "seller" };

function start() {
  return createActionGate(initialActionState(), () => {});
}

describe("Preprod transaction lifecycle", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("blocks double clicks synchronously and stays locked after submission and reload", async () => {
    const gate = start();
    expect(gate.begin("fund")).toBe(true);
    expect(gate.begin("fund")).toBe(false);
    expect(gate.begin("release")).toBe(false);
    const spent = { ...input, privateVault: "secret" };
    await gate.submit({ txHash: hash, submit: async () => {} }, success, spent);
    gate.finish();
    expect(gate.begin("fund")).toBe(false);
    expect(JSON.parse(localStorage.getItem(pendingKey)!)).toEqual({
      hash, submittedAtMs: expect.any(Number), spent: input,
    });
    const reloaded = start();
    expect(reloaded.pending?.hash).toBe(hash);
    expect(reloaded.begin("fund")).toBe(false);
    expect(reloaded.clear(input.txHash)).toBe(false);
    expect(reloaded.begin("fund")).toBe(false);
    expect(reloaded.clear(hash)).toBe(true);
    expect(reloaded.begin("deliver")).toBe(true);
    expect(start().pending).toBeNull();
  });

  it("keeps an uncertain submission pending, but allows retry after definite rejection", async () => {
    const gate = start();
    const send = (code: string) => gate.submit({
      txHash: hash,
      submit: async () => { throw { code }; },
    }, success);
    expect(gate.begin("create")).toBe(true);
    await expect(send("REJECTED")).rejects.toMatchObject({ code: "REJECTED" });
    gate.finish();
    expect(gate.begin("create")).toBe(true);
    await send("SUBMIT_FAILED");
    gate.finish();
    expect(start().pending?.hash).toBe(hash);
    expect(gate.begin("create")).toBe(false);
  });

  it("allows another action after a signature refusal or a partial signature", () => {
    const gate = start();
    expect(gate.begin("mutual")).toBe(true);
    gate.finish();
    expect(gate.begin("cosign")).toBe(true);
    expect(gate.pending).toBeNull();
  });

  it("rejects malformed saved state and keeps working without storage", async () => {
    localStorage.setItem(pendingKey, JSON.stringify({ ...pending, hash: "../invalid" }));
    expect(start().pending).toBeNull();
    vi.stubGlobal("localStorage", null);
    const gate = start();
    expect(gate.begin("fund")).toBe(true);
    await gate.submit({ txHash: hash, submit: async () => {} }, success);
    gate.finish();
    expect(gate.begin("fund")).toBe(false);
    expect(gate.clear(hash)).toBe(true);
  });

  it("requires a matching transaction in a block with known script validity", async () => {
    const observe = (result: { hash: string; block: string; validContract?: boolean }) =>
      observeTransaction({ fetchTxInfo: async () => result }, pending);
    expect(await observeTransaction({ fetchTxInfo: async () => { throw new Error("404"); } }, pending)).toBe("pending");
    expect(await observe({ hash, block: "block" })).toBe("pending");
    expect(await observe({ hash, block: "", validContract: true })).toBe("pending");
    expect(await observe({ hash: input.txHash, block: "block", validContract: true })).toBe("pending");
    expect(await observe({ hash, block: "block", validContract: false })).toBe("failed");
    expect(await observe({ hash, block: "block", validContract: true })).toBe("confirmed");
  });

  it("distinguishes stale vault listings from the next escrow output", () => {
    const recording = { ...pending, spent: input };
    expect(stillUnspent(recording, [input])).toBe(true);
    expect(stillUnspent(recording, [{ ...input, outputIndex: 2 }])).toBe(false);
    expect(stillUnspent(recording, [{ ...input, txHash: hash }])).toBe(false);
    expect(stillUnspent(recording, [])).toBe(false);
  });
});

describe("wallet changes and refusals", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [{ code: -3, info: "Request rejected" }, /refused/i],
    [{ code: -4, info: "AccountChange" }, /account or network changed/i],
    [new Error("No access"), /allow access/i],
  ] as const)("turns Mesh enable failures into recovery instructions", async (reason, pattern) => {
    vi.stubGlobal("window", { cardano: { test: { enable: async () => { throw reason; } } } });
    await expect(BrowserWallet.enable("test").catch(walletError)).resolves.toEqual({
      message: expect.stringMatching(pattern), disconnect: true,
    });
  });

  it("requires the same account and network before signing", async () => {
    await expect(checkWallet(wallet, "seller")).resolves.toBeUndefined();
    await expect(checkWallet(wallet, "buyer")).rejects.toThrow(/reconnect/i);
    await expect(checkWallet({ ...wallet, getNetworkId: async () => 1 }, "seller")).rejects.toThrow(/reconnect/i);
  });

  it("displays CIP-30 info and releases stale accounts including Mesh-wrapped errors", () => {
    expect(walletError({ code: 2, info: "User declined signing" }))
      .toEqual({ message: "User declined signing", disconnect: false });
    expect(walletError(new Error("wallet error", { cause: { code: -4, info: "AccountChange" } })))
      .toEqual({ message: expect.stringMatching(/reconnect/i), disconnect: true });
    expect(walletError({ code: -3 }).disconnect).toBe(true);
    expect(walletError({}).message).not.toContain("[object Object]");
  });
});
