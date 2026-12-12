import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

import {
  BLOCKFROST_PREPROD_URL,
  clearRuntimeSettings,
  hardenBrowserProvider,
  KOIOS_PREPROD_URL,
  type KeyValueStorage,
  loadRuntimeSettings,
  loadRuntimeSettingsFromEnv,
  resolveCardanoEndpoint,
  resolveDemeterUrl,
  saveRuntimeSettings,
} from "../provider.js";

function createMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("Cardano & Midnight runtime provider configuration", () => {
  it("resolves raw Demeter API keys to the Blockfrost-compatible Preprod URL", () => {
    expect(resolveDemeterUrl("dmtr_blockfrost1abc123")).toBe(
      "https://dmtr_blockfrost1abc123.cardano-preprod.blockfrost-m1.demeter.run/api/v0",
    );
  });

  it("normalizes full Demeter HTTPS URLs with or without /api/v0 suffix", () => {
    expect(
      resolveDemeterUrl("https://dmtr_key.cardano-preprod.blockfrost-m1.demeter.run/"),
    ).toBe("https://dmtr_key.cardano-preprod.blockfrost-m1.demeter.run/api/v0");
    expect(
      resolveDemeterUrl("https://dmtr_key.cardano-preprod.blockfrost-m1.demeter.run/api/v0/"),
    ).toBe("https://dmtr_key.cardano-preprod.blockfrost-m1.demeter.run/api/v0");
  });

  it("normalizes relative hosted proxy paths without masking them as secrets", () => {
    expect(resolveDemeterUrl("/api/preprod")).toBe("/api/preprod/api/v0");
    expect(resolveDemeterUrl("/api/preprod/api/v0/")).toBe("/api/preprod/api/v0");
    const proxyEndpoint = resolveCardanoEndpoint({ kind: "demeter", apiKey: "/api/preprod/api/v0" });
    expect(proxyEndpoint.configured).toBe(true);
    expect(proxyEndpoint.requiresKey).toBe(false);
    expect(proxyEndpoint.maskedKey).toBeNull();
  });

  it("throws when Demeter key is blank", () => {
    expect(() => resolveDemeterUrl("   ")).toThrow();
  });

  it("reports configured state and masked keys for Demeter, Blockfrost, and Koios", () => {
    const unconfiguredDemeter = resolveCardanoEndpoint({ kind: "demeter", apiKey: "" });
    expect(unconfiguredDemeter.configured).toBe(false);
    expect(unconfiguredDemeter.requiresKey).toBe(true);

    const configuredBlockfrost = resolveCardanoEndpoint({
      kind: "blockfrost",
      projectId: "preprodAbCdEfGhIjKlMnOpQrStUvWxYz",
    });
    expect(configuredBlockfrost.configured).toBe(true);
    expect(configuredBlockfrost.url).toBe(BLOCKFROST_PREPROD_URL);
    expect(configuredBlockfrost.maskedKey).toBe("prepro…WxYz");

    const publicKoios = resolveCardanoEndpoint({ kind: "koios" });
    expect(publicKoios.configured).toBe(true);
    expect(publicKoios.requiresKey).toBe(false);
    expect(publicKoios.url).toBe(KOIOS_PREPROD_URL);
    expect(publicKoios.maskedKey).toBeNull();
  });

  it("loads provider defaults from env with explicit provider selection and fallback precedence", () => {
    const emptyEnv = loadRuntimeSettingsFromEnv({});
    expect(emptyEnv.cardano).toEqual({ kind: "koios" });
    expect(emptyEnv.midnight.mode).toBe("local-sim");
    expect(emptyEnv.midnight.proofServerUrl).toBe("http://localhost:6300");

    const demeterAuto = loadRuntimeSettingsFromEnv({
      VITE_DEMETER_API_KEY: "dmtr_test_key",
      VITE_BLOCKFROST_PROJECT_ID: "preprod_ignored",
    });
    expect(demeterAuto.cardano).toEqual({ kind: "demeter", apiKey: "dmtr_test_key" });

    const explicitBlockfrost = loadRuntimeSettingsFromEnv({
      VITE_CARDANO_PROVIDER: "blockfrost",
      VITE_DEMETER_API_KEY: "dmtr_ignored",
      VITE_BLOCKFROST_PROJECT_ID: "preprod_selected",
      VITE_MIDNIGHT_MODE: "live",
      VITE_MIDNIGHT_PROOF_SERVER_URL: "http://127.0.0.1:6300",
    });
    expect(explicitBlockfrost.cardano).toEqual({
      kind: "blockfrost",
      projectId: "preprod_selected",
    });
    expect(explicitBlockfrost.midnight.mode).toBe("live");
    expect(explicitBlockfrost.midnight.proofServerUrl).toBe("http://127.0.0.1:6300");
  });

  it("persists runtime UI overrides and recovers cleanly from corrupt storage", () => {
    const storage = createMemoryStorage();
    const env = { VITE_CARDANO_PROVIDER: "koios" };

    const initial = loadRuntimeSettings(env, storage);
    expect(initial.hasCustomOverride).toBe(false);
    expect(initial.settings.cardano.kind).toBe("koios");

    saveRuntimeSettings(
      {
        cardano: { kind: "demeter", apiKey: "dmtr_override_key" },
        midnight: {
          mode: "live",
          blockfrostProjectId: "midnight_bf_id",
          proofServerUrl: "http://localhost:6300",
          attestorSeed: "custom-seed",
        },
      },
      storage,
    );

    expect(storage.getItem("3scrow:runtime-settings:v1")).not.toContain("custom-seed");
    const loaded = loadRuntimeSettings({ ...env, VITE_MIDNIGHT_ATTESTOR_SEED: "local-only" }, storage);
    expect(loaded.settings.midnight.attestorSeed).toBe("local-only");
    expect(loaded.hasCustomOverride).toBe(true);
    expect(loaded.settings.cardano).toEqual({
      kind: "demeter",
      apiKey: "dmtr_override_key",
    });
    expect(loaded.settings.midnight.mode).toBe("live");

    storage.setItem("3scrow:runtime-settings:v1", "{not-valid-json");
    const recovered = loadRuntimeSettings(env, storage);
    expect(recovered.hasCustomOverride).toBe(false);
    expect(recovered.settings.cardano.kind).toBe("koios");

    clearRuntimeSettings(storage);
    expect(loadRuntimeSettings(env, storage).hasCustomOverride).toBe(false);
  });

  it("never resubmits a signed transaction after an ambiguous provider error", async () => {
    let attempts = 0;
    const provider = hardenBrowserProvider({
      async submitTx() {
        attempts++;
        throw new Error("Failed to fetch");
      },
    }, { minIntervalMs: 0, retryDelaysMs: [0] });
    await expect(provider.submitTx()).rejects.toThrow("Failed to fetch");
    expect(attempts).toBe(1);
  });

  it("recovers from a silently failed address page and rejects a false zero", async () => {
    const provider = new BlockfrostProvider("https://example.invalid/api/v0");
    const output = { input: { txHash: "a".repeat(64), outputIndex: 0 }, output: { address: "vault", amount: [] } };
    const list = vi.spyOn(provider, "fetchAddressUTxOs").mockResolvedValue([]);
    const get = vi.spyOn(provider, "get").mockResolvedValue([{}]);
    hardenBrowserProvider(provider, { minIntervalMs: 0 });
    list.mockResolvedValueOnce([]).mockResolvedValueOnce([output]);
    await expect(provider.fetchAddressUTxOs("vault")).resolves.toEqual([output]);
    await expect(provider.fetchAddressUTxOs("vault")).rejects.toThrow(/inconsistent/);
    get.mockRejectedValueOnce(new Error("offline"));
    await expect(provider.fetchAddressUTxOs("vault")).rejects.toThrow(/verify/);
    get.mockResolvedValueOnce([]);
    await expect(provider.fetchAddressUTxOs("vault")).resolves.toEqual([]);
  });

  it("confirms an empty Koios address independently of asset-specific reads", async () => {
    const provider = new KoiosProvider("preprod");
    vi.spyOn(provider, "fetchAddressUTxOs").mockResolvedValue([]);
    const post = vi.spyOn(provider, "post").mockResolvedValue([{ utxo_set: [] }]);
    hardenBrowserProvider(provider, { minIntervalMs: 0 });
    await expect(provider.fetchAddressUTxOs("vault", "asset")).resolves.toEqual([]);
    expect(post).not.toHaveBeenCalled();
    await expect(provider.fetchAddressUTxOs("vault")).resolves.toEqual([]);
    expect(post).toHaveBeenCalledWith("address_info", { _addresses: ["vault"] });
    post.mockResolvedValueOnce([{ utxo_set: [{}] }]);
    await expect(provider.fetchAddressUTxOs("vault")).rejects.toThrow(/inconsistent/);
  });

  it("retries transient HTTP 429 provider responses and caches protocol parameters", async () => {
    let utxoAttempts = 0;
    let paramCalls = 0;
    const fakeProvider = {
      async fetchAddressUTxOs() {
        utxoAttempts += 1;
        if (utxoAttempts < 3) {
          throw new Error("Request failed with status: 429 Too Many Requests");
        }
        return ["ok"];
      },
      async fetchProtocolParameters() {
        paramCalls += 1;
        return { minFeeA: 44 };
      },
    };

    const hardened = hardenBrowserProvider(fakeProvider, {
      minIntervalMs: 0,
      retryDelaysMs: [1, 1],
    });

    const utxos = await hardened.fetchAddressUTxOs();
    expect(utxos).toEqual(["ok"]);
    expect(utxoAttempts).toBe(3);

    const p1 = await hardened.fetchProtocolParameters();
    const p2 = await hardened.fetchProtocolParameters();
    expect(p1).toEqual({ minFeeA: 44 });
    expect(p2).toEqual({ minFeeA: 44 });
    expect(paramCalls).toBe(1);
  });
});
