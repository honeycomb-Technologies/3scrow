import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  type BuiltTx,
  customNetwork,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  YaciProvider,
} from "@meshsdk/core";

import { EscrowContract } from "./escrow.js";
import { deriveMidnightGate } from "./midnight-gate.js";
import { ProtocolSettingsClient, type SettingsDeployment } from "./settings.js";
import {
  type CardanoNetworkId,
  chainTime,
  type EscrowDeployment,
} from "./types.js";

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;
export type KoiosNetwork = "preprod" | "preview" | "api";

const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

export type ChainProvider = BlockfrostProvider | KoiosProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "demeter"; url: string; network: Network }
  | { kind: "blockfrost"; projectId: string; url?: string }
  | { kind: "koios"; network: KoiosNetwork; apiKey?: string };

export type EscrowEnv = {
  network: Network;
  networkId: CardanoNetworkId;
  provider: ProviderConfig;
  mnemonic: string[];
  attestorSeed: string;
};

export type EnvResult =
  | { ok: true; env: EscrowEnv }
  | { ok: false; missing: string[] };

function toKoiosNetwork(network: Network, override?: string): KoiosNetwork {
  const clean = override?.trim().toLowerCase();
  if (clean === "preprod" || clean === "preview" || clean === "api") return clean;
  if (clean === "mainnet") return "api";
  return network === "mainnet" ? "api" : network;
}

/**
 * Load off-chain configuration from dotenv files and `process.env`.
 * Provider precedence: `INDEXER_URL` (local Yaci DevKit) > `DEMETER_API_KEY` >
 * `BLOCKFROST_PROJECT_ID` > `KOIOS_API_KEY` / `KOIOS_NETWORK`.
 * Default network is `preprod`.
 */
export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK?.trim() || "preprod") as Network;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
  const demeterApiKey = (process.env.DEMETER_API_KEY ?? "").trim();
  const blockfrostProjectId = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  const koiosApiKey = (process.env.KOIOS_API_KEY ?? "").trim();
  const koiosNetworkOverride = (process.env.KOIOS_NETWORK ?? "").trim();
  const attestorSeed =
    (process.env.MIDNIGHT_ATTESTOR_SEED ?? "").trim() || "3scrow-preprod-attestors-v1";

  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) {
    missing.push("CARDANO_NETWORK (one of preprod|preview|mainnet)");
  }

  const validNetwork: Network = network in NETWORK_IDS ? network : "preprod";
  let provider: ProviderConfig | null = null;

  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else if (demeterApiKey) {
    provider = {
      kind: "demeter",
      url: demeterUrl(validNetwork, demeterApiKey),
      network: validNetwork,
    };
  } else if (blockfrostProjectId) {
    provider = { kind: "blockfrost", projectId: blockfrostProjectId };
  } else if (koiosApiKey || koiosNetworkOverride) {
    provider = {
      kind: "koios",
      network: toKoiosNetwork(validNetwork, koiosNetworkOverride),
      apiKey: koiosApiKey || undefined,
    };
  } else {
    missing.push(
      "INDEXER_URL, DEMETER_API_KEY, BLOCKFROST_PROJECT_ID, or KOIOS_API_KEY/KOIOS_NETWORK",
    );
  }

  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0 || provider === null) return { ok: false, missing };

  return {
    ok: true,
    env: {
      network: validNetwork,
      networkId: NETWORK_IDS[validNetwork],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
      attestorSeed,
    },
  };
}

export function createProvider(config: ProviderConfig): ChainProvider {
  switch (config.kind) {
    case "yaci":
      return config.adminUrl
        ? new YaciProvider(config.url, config.adminUrl)
        : new YaciProvider(config.url);
    case "demeter":
      return new BlockfrostProvider(config.url);
    case "blockfrost":
      return new BlockfrostProvider(config.url ?? config.projectId);
    case "koios":
      return config.apiKey
        ? new KoiosProvider(config.network, config.apiKey)
        : new KoiosProvider(config.network);
    default: {
      const _exhaustive: never = config;
      throw new Error(`Unsupported provider kind: ${String(_exhaustive)}`);
    }
  }
}

export async function resolveNetwork(
  env: Pick<EscrowEnv, "network" | "provider">,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) {
      slotLengthMs = Number(genesis.slot_length) * 1000;
    }
    if (Number(genesis?.epoch_length) > 0) {
      epochLength = Number(genesis.epoch_length);
    }
    if (Number.isSafeInteger(genesis?.network_magic)) {
      magic = genesis.network_magic;
    }
  } catch {
    // Yaci Store may omit /genesis; keep 1 s slots default.
  }

  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("Devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

export const DEFAULT_DEPLOYMENT_PATH = "deployments/preprod.json";

export function loadEscrowDeployment(
  path = DEFAULT_DEPLOYMENT_PATH,
): EscrowDeployment | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf-8")) as EscrowDeployment;
}

/** Write deployment JSON atomically via temp file + rename. */
export function saveEscrowDeployment(
  deployment: EscrowDeployment,
  path = DEFAULT_DEPLOYMENT_PATH,
): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(deployment, null, 2)}\n`);
  renameSync(tmpPath, path);
}

/**
 * Create a mnemonic-backed MeshWallet sharing one provider instance so
 * submit clears the wallet's 10-second UTxO cache automatically.
 */
export async function createWalletFromEnv(env: EscrowEnv): Promise<{
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  return { wallet, provider };
}

export async function createEscrowClientFromEnv(options: {
  env: EscrowEnv;
  deployment: EscrowDeployment;
  settingsTtlMs?: number;
}): Promise<{
  escrow: EscrowContract;
  settings: ProtocolSettingsClient;
  wallet: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
}> {
  const { env, deployment } = options;
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);

  const settingsDeployment: SettingsDeployment = {
    seedUtxo: deployment.settings.seedUtxo,
    authCredential: deployment.settings.authCredential,
    applyDelay: deployment.settings.applyDelay,
  };
  const settings = new ProtocolSettingsClient({
    provider,
    wallet,
    network,
    deployment: settingsDeployment,
    ttlMs: options.settingsTtlMs,
  });

  const gateInfo = deriveMidnightGate({
    attestorPks: deployment.midnightGate.attestorPks,
    threshold: deployment.midnightGate.threshold,
    networkId: deployment.midnightGate.networkId,
    escrowScriptHash: deployment.midnightGate.escrowScriptHash,
  });

  const escrow = new EscrowContract({
    provider,
    network,
    wallet,
    settings: settings.ref,
    midnightGateScript: gateInfo.script,
    escrowReferenceScript: deployment.escrowVault.referenceScriptUtxo,
    midnightGateReferenceScript: deployment.midnightGate.referenceScriptUtxo,
  });

  return { escrow, settings, wallet, provider, network };
}

export async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitForTx(
  provider: ChainProvider,
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const outputs = await provider.fetchUTxOs(txHash);
      if (
        outputs.length > 0 &&
        (address === undefined ||
          (await provider.fetchAddressUTxOs(address)).some(
            (u) => u.input.txHash === txHash,
          ))
      ) {
        return;
      }
    } catch {
      // Transaction is not indexed yet.
    }
    await wait(2000);
  }
  throw new Error(`tx ${txHash} was not confirmed within ${timeoutMs}ms`);
}

export async function waitUntil(
  provider: ChainProvider,
  time: number,
  timeoutMs = 600_000,
): Promise<void> {
  const ms = time - Date.now();
  if (ms > 0) await wait(ms);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < time) {
    if (Date.now() > deadline) {
      throw new Error("Chain time did not advance past target timestamp");
    }
    await wait(2000);
  }
}

export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
