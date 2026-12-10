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
  /** Explicit Midnight attestor seed from `MIDNIGHT_ATTESTOR_SEED` (never silently defaulted). */
  attestorSeed?: string;
  feeCollectorAddress?: string;
  refScriptHolderAddress?: string;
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
  const attestorSeed = (process.env.MIDNIGHT_ATTESTOR_SEED ?? "").trim() || undefined;
  const feeCollectorAddress = (process.env.FEE_COLLECTOR_ADDRESS ?? "").trim() || undefined;
  const refScriptHolderAddress =
    (process.env.REF_SCRIPT_HOLDER_ADDRESS ?? "").trim() || undefined;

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
      ...(attestorSeed ? { attestorSeed } : {}),
      ...(feeCollectorAddress ? { feeCollectorAddress } : {}),
      ...(refScriptHolderAddress ? { refScriptHolderAddress } : {}),
    },
  };
}

const PUBLIC_PROVIDER_MIN_INTERVAL_MS = 450;
const PROTOCOL_PARAMS_CACHE_TTL_MS = 300_000;
const RETRY_DELAYS_MS = [1_500, 3_000, 6_000, 10_000, 15_000] as const;

function isTransientProviderError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? `${error.message} ${JSON.stringify(error)}`
      : typeof error === "string"
        ? error
        : JSON.stringify(error);
  return /status["']?\s*[:=]\s*(429|502|503|504)\b|\b(429|too many requests|rate limit|ECONNRESET|ETIMEDOUT)\b/i.test(
    msg,
  );
}

/**
 * Pace outbound calls and retry transient HTTP 429/5xx responses on public
 * providers (especially Demeter free tier), while caching epoch protocol
 * parameters to eliminate redundant bursts during multi-tx deployments.
 */
function hardenPublicProvider<T extends BlockfrostProvider | KoiosProvider>(provider: T): T {
  let queue: Promise<void> = Promise.resolve();
  let lastRequestAt = 0;
  let cachedParams: { value: unknown; expiresAt: number } | null = null;

  const schedule = <R>(fn: () => Promise<R>): Promise<R> => {
    const run = async (): Promise<R> => {
      const elapsed = Date.now() - lastRequestAt;
      if (elapsed < PUBLIC_PROVIDER_MIN_INTERVAL_MS) {
        await wait(PUBLIC_PROVIDER_MIN_INTERVAL_MS - elapsed);
      }
      lastRequestAt = Date.now();
      return fn();
    };
    const next = queue.then(run, run);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const withRetry = async <R>(fn: () => Promise<R>): Promise<R> => {
    let lastError: unknown;
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        return await schedule(fn);
      } catch (error) {
        lastError = error;
        if (!isTransientProviderError(error) || attempt === RETRY_DELAYS_MS.length) {
          throw error;
        }
        await wait(RETRY_DELAYS_MS[attempt]!);
      }
    }
    throw lastError;
  };

  const methods = [
    "get",
    "post",
    "fetchAddressUTxOs",
    "fetchUTxOs",
    "fetchAccountInfo",
    "fetchTxInfo",
    "fetchBlockInfo",
    "fetchAssetAddresses",
    "fetchAssetMetadata",
    "submitTx",
  ] as const;

  const record = provider as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of methods) {
    const orig = record[name];
    if (typeof orig === "function") {
      record[name] = (...args: unknown[]) => withRetry(() => orig.apply(provider, args));
    }
  }

  const origFetchParams = record.fetchProtocolParameters;
  if (typeof origFetchParams === "function") {
    record.fetchProtocolParameters = async (...args: unknown[]) => {
      if (args.length === 0 && cachedParams !== null && Date.now() < cachedParams.expiresAt) {
        return cachedParams.value;
      }
      const value = await withRetry(() => origFetchParams.apply(provider, args));
      if (args.length === 0) {
        cachedParams = { value, expiresAt: Date.now() + PROTOCOL_PARAMS_CACHE_TTL_MS };
      }
      return value;
    };
  }

  return provider;
}

export function createProvider(config: ProviderConfig): ChainProvider {
  switch (config.kind) {
    case "yaci":
      return config.adminUrl
        ? new YaciProvider(config.url, config.adminUrl)
        : new YaciProvider(config.url);
    case "demeter":
      return hardenPublicProvider(new BlockfrostProvider(config.url));
    case "blockfrost":
      return hardenPublicProvider(new BlockfrostProvider(config.url ?? config.projectId));
    case "koios":
      return hardenPublicProvider(
        config.apiKey
          ? new KoiosProvider(config.network, config.apiKey)
          : new KoiosProvider(config.network),
      );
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
export async function createWalletFromEnv(
  env: EscrowEnv,
  accountIndex = 0,
  existingProvider?: ChainProvider,
): Promise<{
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const provider = existingProvider ?? createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    accountIndex,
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

type YaciTxUtxosResponse = {
  inputs?: Array<{ tx_hash?: string; output_index?: number }>;
};

async function findYaciIndexedTxByInputs(
  provider: YaciProvider,
  spentInputs: readonly { txHash: string; outputIndex: number }[],
  watchAddresses: readonly string[],
  ignoredHashes: Set<string>,
): Promise<string | undefined> {
  if (spentInputs.length === 0 || watchAddresses.length === 0) return undefined;
  const expectedKeys = new Set(
    spentInputs.map((i) => `${i.txHash.toLowerCase()}#${i.outputIndex}`),
  );
  const candidates = new Set<string>();
  for (const addr of watchAddresses) {
    try {
      const utxos = await provider.fetchAddressUTxOs(addr);
      for (const u of utxos) {
        const hash = u.input.txHash.toLowerCase();
        if (!ignoredHashes.has(hash)) candidates.add(hash);
      }
    } catch {
      // Address UTxOs may not be indexed yet.
    }
  }
  for (const candidateHash of candidates) {
    try {
      const raw = (await provider.get(
        `txs/${candidateHash}/utxos`,
      )) as YaciTxUtxosResponse;
      if (!Array.isArray(raw?.inputs)) continue;
      const spentKeys = new Set(
        raw.inputs.map(
          (i) => `${String(i.tx_hash ?? "").toLowerCase()}#${Number(i.output_index)}`,
        ),
      );
      let allMatch = true;
      for (const key of expectedKeys) {
        if (!spentKeys.has(key)) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) return candidateHash;
      ignoredHashes.add(candidateHash);
    } catch {
      // Transaction may not be indexed yet.
    }
  }
  return undefined;
}

/**
 * Wait until a submitted transaction is confirmed and indexed.
 *
 * Passing the `BuiltTx` enables exact spent-input resolution on Yaci DevKit,
 * where Yano can re-serialize multi-entry CBOR maps (`withdrawals`, multi-asset)
 * when forging a block and shift the indexed transaction hash.
 *
 * Returns the indexed on-chain transaction hash.
 */
export async function waitForTx(
  provider: ChainProvider,
  txOrBuilt: string | BuiltTx,
  address?: string,
  timeoutMs = 180_000,
): Promise<string> {
  const txHash = (
    typeof txOrBuilt === "string" ? txOrBuilt : txOrBuilt.txHash
  ).toLowerCase();
  const spentInputs = typeof txOrBuilt === "string" ? undefined : txOrBuilt.inputs;
  const watchAddresses =
    typeof txOrBuilt === "string"
      ? address !== undefined
        ? [address]
        : []
      : [
          ...new Set([
            ...(address !== undefined ? [address] : []),
            ...txOrBuilt.outputs.map((o) => o.address),
          ]),
        ];
  const ignoredHashes = new Set<string>();
  const deadline = Date.now() + timeoutMs;
  let lastState = "no response yet";
  while (Date.now() < deadline) {
    try {
      const outputs = await provider.fetchUTxOs(txHash);
      if (outputs.length > 0) {
        if (address === undefined) return txHash;
        const addrUtxos = await provider.fetchAddressUTxOs(address);
        if (addrUtxos.some((u) => u.input.txHash.toLowerCase() === txHash)) {
          return txHash;
        }
        lastState = `tx has ${outputs.length} outputs, but ${addrUtxos.length} UTxOs at ${address} did not include ${txHash}`;
      } else {
        lastState = "fetchUTxOs returned 0 outputs";
      }
    } catch (error) {
      lastState = error instanceof Error ? error.message : String(error);
      if (provider instanceof YaciProvider && spentInputs && spentInputs.length > 0) {
        const indexedHash = await findYaciIndexedTxByInputs(
          provider,
          spentInputs,
          watchAddresses,
          ignoredHashes,
        );
        if (indexedHash !== undefined) {
          const outputs = await provider.fetchUTxOs(indexedHash);
          if (outputs.length > 0) {
            if (address === undefined) return indexedHash;
            const addrUtxos = await provider.fetchAddressUTxOs(address);
            if (addrUtxos.some((u) => u.input.txHash.toLowerCase() === indexedHash)) {
              return indexedHash;
            }
          }
        }
      }
    }
    await wait(provider instanceof YaciProvider ? 2_000 : 5_000);
  }
  throw new Error(
    `tx ${txHash} was not confirmed within ${timeoutMs}ms (last state: ${lastState})`,
  );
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
    await wait(provider instanceof YaciProvider ? 2_000 : 5_000);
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
