import {
  BlockfrostProvider,
  KoiosProvider,
} from "@meshsdk/core";
import type { CardanoProvider } from "3scrow-off-chain";
import {
  DEFAULT_MIDNIGHT_PREPROD_ENDPOINTS,
  type MidnightMode,
} from "3scrow-midnight";

export type CardanoProviderKind = "demeter" | "blockfrost" | "koios";

export type CardanoProviderConfig =
  | { readonly kind: "demeter"; readonly apiKey: string }
  | { readonly kind: "blockfrost"; readonly projectId: string }
  | { readonly kind: "koios"; readonly apiKey?: string };

export interface MidnightRuntimeConfig {
  readonly mode: MidnightMode;
  readonly blockfrostProjectId: string;
  readonly proofServerUrl: string;
  readonly attestorSeed: string;
}

export interface RuntimeSettings {
  readonly cardano: CardanoProviderConfig;
  readonly midnight: MidnightRuntimeConfig;
}

export interface ProviderEnvInput {
  readonly VITE_CARDANO_PROVIDER?: string;
  readonly VITE_DEMETER_API_KEY?: string;
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_KOIOS_API_KEY?: string;
  readonly VITE_MIDNIGHT_MODE?: string;
  readonly VITE_MIDNIGHT_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_MIDNIGHT_PROOF_SERVER_URL?: string;
  readonly VITE_MIDNIGHT_ATTESTOR_SEED?: string;
}

export interface ResolvedProviderEndpoint {
  readonly kind: CardanoProviderKind;
  readonly label: string;
  readonly url: string;
  readonly configured: boolean;
  readonly requiresKey: boolean;
  readonly maskedKey: string | null;
}

export const RUNTIME_SETTINGS_STORAGE_KEY = "3scrow:runtime-settings:v1";
export const DEFAULT_ATTESTOR_SEED = "3scrow-preprod-attestors-v1";
export const KOIOS_PREPROD_URL = "https://preprod.koios.rest/api/v1";
export const BLOCKFROST_PREPROD_URL = "https://cardano-preprod.blockfrost.io/api/v0";

export function maskSecret(secret: string): string {
  const clean = secret.trim();
  if (clean.length <= 10) return clean.length > 0 ? "••••••••" : "";
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

/**
 * Resolve either a raw Demeter API key (`dmtr_blockfrost1...`) or a full Demeter HTTPS URL
 * into a Blockfrost-compatible Cardano Preprod base URL.
 */
export function resolveDemeterUrl(apiKeyOrUrl: string): string {
  const clean = apiKeyOrUrl.trim();
  if (clean.length === 0) {
    throw new Error("Demeter API key or endpoint URL is required");
  }
  if (/^https?:\/\//i.test(clean)) {
    const trimmed = clean.replace(/\/+$/, "");
    return trimmed.endsWith("/api/v0") ? trimmed : `${trimmed}/api/v0`;
  }
  return `https://${clean}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`;
}

export function resolveCardanoEndpoint(
  config: CardanoProviderConfig,
): ResolvedProviderEndpoint {
  switch (config.kind) {
    case "demeter": {
      const key = config.apiKey.trim();
      if (key.length === 0) {
        return {
          kind: "demeter",
          label: "Demeter Preprod",
          url: "https://<api-key>.cardano-preprod.blockfrost-m1.demeter.run/api/v0",
          configured: false,
          requiresKey: true,
          maskedKey: null,
        };
      }
      return {
        kind: "demeter",
        label: "Demeter Preprod",
        url: resolveDemeterUrl(key),
        configured: true,
        requiresKey: true,
        maskedKey: maskSecret(key),
      };
    }
    case "blockfrost": {
      const projectId = config.projectId.trim();
      if (projectId.length === 0) {
        return {
          kind: "blockfrost",
          label: "Blockfrost Preprod",
          url: BLOCKFROST_PREPROD_URL,
          configured: false,
          requiresKey: true,
          maskedKey: null,
        };
      }
      const url = /^https?:\/\//i.test(projectId)
        ? projectId.replace(/\/+$/, "")
        : BLOCKFROST_PREPROD_URL;
      return {
        kind: "blockfrost",
        label: "Blockfrost Preprod",
        url,
        configured: true,
        requiresKey: true,
        maskedKey: maskSecret(projectId),
      };
    }
    case "koios": {
      const key = config.apiKey?.trim() ?? "";
      return {
        kind: "koios",
        label: key.length > 0 ? "Koios Preprod (Auth)" : "Koios Preprod (Public)",
        url: KOIOS_PREPROD_URL,
        configured: true,
        requiresKey: false,
        maskedKey: key.length > 0 ? maskSecret(key) : null,
      };
    }
    default: {
      const _exhaustive: never = config;
      throw new Error(`Unsupported Cardano provider kind: ${String(_exhaustive)}`);
    }
  }
}

export function createCardanoProvider(config: CardanoProviderConfig): CardanoProvider {
  switch (config.kind) {
    case "demeter":
      return new BlockfrostProvider(resolveDemeterUrl(config.apiKey));
    case "blockfrost": {
      const value = config.projectId.trim();
      if (value.length === 0) {
        throw new Error("Blockfrost Preprod project ID is required");
      }
      return new BlockfrostProvider(value);
    }
    case "koios": {
      const key = config.apiKey?.trim();
      return key && key.length > 0
        ? new KoiosProvider("preprod", key)
        : new KoiosProvider("preprod");
    }
    default: {
      const _exhaustive: never = config;
      throw new Error(`Unsupported Cardano provider kind: ${String(_exhaustive)}`);
    }
  }
}

function parseProviderKind(value: string | undefined): CardanoProviderKind | null {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "demeter" || normalized === "blockfrost" || normalized === "koios") {
    return normalized;
  }
  return null;
}

function parseMidnightMode(value: string | undefined): MidnightMode {
  return value?.trim().toLowerCase() === "live" ? "live" : "local-sim";
}

export function loadRuntimeSettingsFromEnv(env: ProviderEnvInput): RuntimeSettings {
  const demeterKey = env.VITE_DEMETER_API_KEY?.trim() ?? "";
  const blockfrostId = env.VITE_BLOCKFROST_PROJECT_ID?.trim() ?? "";
  const koiosKey = env.VITE_KOIOS_API_KEY?.trim() ?? "";
  const explicitKind = parseProviderKind(env.VITE_CARDANO_PROVIDER);

  let cardano: CardanoProviderConfig;
  if (explicitKind === "demeter") {
    cardano = { kind: "demeter", apiKey: demeterKey };
  } else if (explicitKind === "blockfrost") {
    cardano = { kind: "blockfrost", projectId: blockfrostId };
  } else if (explicitKind === "koios") {
    cardano = koiosKey.length > 0 ? { kind: "koios", apiKey: koiosKey } : { kind: "koios" };
  } else if (demeterKey.length > 0) {
    cardano = { kind: "demeter", apiKey: demeterKey };
  } else if (blockfrostId.length > 0) {
    cardano = { kind: "blockfrost", projectId: blockfrostId };
  } else {
    cardano = koiosKey.length > 0 ? { kind: "koios", apiKey: koiosKey } : { kind: "koios" };
  }

  return {
    cardano,
    midnight: {
      mode: parseMidnightMode(env.VITE_MIDNIGHT_MODE),
      blockfrostProjectId: env.VITE_MIDNIGHT_BLOCKFROST_PROJECT_ID?.trim() ?? "",
      proofServerUrl:
        env.VITE_MIDNIGHT_PROOF_SERVER_URL?.trim() ||
        DEFAULT_MIDNIGHT_PREPROD_ENDPOINTS.proofServerUrl,
      attestorSeed: env.VITE_MIDNIGHT_ATTESTOR_SEED?.trim() || DEFAULT_ATTESTOR_SEED,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseRuntimeSettings(raw: unknown): RuntimeSettings | null {
  if (!isRecord(raw) || !isRecord(raw.cardano) || !isRecord(raw.midnight)) {
    return null;
  }

  const cardanoKind = parseProviderKind(
    typeof raw.cardano.kind === "string" ? raw.cardano.kind : undefined,
  );
  if (cardanoKind === null) return null;

  let cardano: CardanoProviderConfig;
  if (cardanoKind === "demeter") {
    cardano = {
      kind: "demeter",
      apiKey: typeof raw.cardano.apiKey === "string" ? raw.cardano.apiKey : "",
    };
  } else if (cardanoKind === "blockfrost") {
    cardano = {
      kind: "blockfrost",
      projectId: typeof raw.cardano.projectId === "string" ? raw.cardano.projectId : "",
    };
  } else {
    const apiKey = typeof raw.cardano.apiKey === "string" ? raw.cardano.apiKey.trim() : "";
    cardano = apiKey.length > 0 ? { kind: "koios", apiKey } : { kind: "koios" };
  }

  const midnightMode = parseMidnightMode(
    typeof raw.midnight.mode === "string" ? raw.midnight.mode : undefined,
  );
  const blockfrostProjectId =
    typeof raw.midnight.blockfrostProjectId === "string"
      ? raw.midnight.blockfrostProjectId.trim()
      : "";
  const proofServerUrl =
    typeof raw.midnight.proofServerUrl === "string" &&
    raw.midnight.proofServerUrl.trim().length > 0
      ? raw.midnight.proofServerUrl.trim()
      : DEFAULT_MIDNIGHT_PREPROD_ENDPOINTS.proofServerUrl;
  const attestorSeed =
    typeof raw.midnight.attestorSeed === "string" &&
    raw.midnight.attestorSeed.trim().length > 0
      ? raw.midnight.attestorSeed.trim()
      : DEFAULT_ATTESTOR_SEED;

  return {
    cardano,
    midnight: {
      mode: midnightMode,
      blockfrostProjectId,
      proofServerUrl,
      attestorSeed,
    },
  };
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getBrowserStorage(override?: KeyValueStorage | null): KeyValueStorage | null {
  if (override !== undefined) return override;
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function loadRuntimeSettings(
  env: ProviderEnvInput,
  storage?: KeyValueStorage | null,
): { settings: RuntimeSettings; hasCustomOverride: boolean } {
  const fromEnv = loadRuntimeSettingsFromEnv(env);
  const store = getBrowserStorage(storage);
  if (!store) return { settings: fromEnv, hasCustomOverride: false };

  try {
    const raw = store.getItem(RUNTIME_SETTINGS_STORAGE_KEY);
    if (!raw) return { settings: fromEnv, hasCustomOverride: false };
    const parsed = parseRuntimeSettings(JSON.parse(raw));
    if (parsed === null) return { settings: fromEnv, hasCustomOverride: false };
    return { settings: parsed, hasCustomOverride: true };
  } catch {
    return { settings: fromEnv, hasCustomOverride: false };
  }
}

export function saveRuntimeSettings(
  settings: RuntimeSettings,
  storage?: KeyValueStorage | null,
): void {
  const store = getBrowserStorage(storage);
  if (!store) return;
  store.setItem(RUNTIME_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

export function clearRuntimeSettings(storage?: KeyValueStorage | null): void {
  const store = getBrowserStorage(storage);
  if (!store) return;
  store.removeItem(RUNTIME_SETTINGS_STORAGE_KEY);
}
