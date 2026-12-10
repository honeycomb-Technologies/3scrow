import {
  blake2b256Hex,
  deriveDeterministicAttestorKeyPairs,
  deriveViewingKeyFromSecret,
  type KycCredential,
  MidnightPrivacyEngine,
  type PartyRole,
  type PartyViewingKey,
  utf8ToBytes,
} from "3scrow-midnight";

import type { DealPrivateVault } from "./domain.js";
import type { MidnightRuntimeConfig } from "./provider.js";

export const MIDNIGHT_VAULT_STORAGE_KEY = "3scrow:midnight-vault:v1";
export const DEMO_KYC_ISSUER_ROOT_HEX = blake2b256Hex(
  utf8ToBytes("3scrow-accredited-kyc-ofac-issuer-root-v1"),
);

export function createPrivacyEngine(config: MidnightRuntimeConfig): MidnightPrivacyEngine {
  const attestors = deriveDeterministicAttestorKeyPairs(3, config.attestorSeed);
  return new MidnightPrivacyEngine({
    mode: config.mode,
    networkId: 0,
    attestors,
    threshold: 2,
    allowFallbackToLocalSim: true,
    preprodConfig: {
      blockfrostProjectId: config.blockfrostProjectId || undefined,
      proofServerUrl: config.proofServerUrl,
    },
  });
}

export function deriveDealViewingKeys(
  dealIdHex: string,
  masterSeed = "3scrow-demo-vault-seed-v1",
): {
  readonly record: Readonly<Record<PartyRole, string>>;
  readonly list: readonly PartyViewingKey[];
} {
  const roles: readonly PartyRole[] = ["buyer", "seller", "arbiter", "broker"];
  const buyer = deriveViewingKeyFromSecret(`${masterSeed}:buyer`, "buyer", dealIdHex);
  const seller = deriveViewingKeyFromSecret(`${masterSeed}:seller`, "seller", dealIdHex);
  const arbiter = deriveViewingKeyFromSecret(`${masterSeed}:arbiter`, "arbiter", dealIdHex);
  const broker = deriveViewingKeyFromSecret(`${masterSeed}:broker`, "broker", dealIdHex);

  const record: Record<PartyRole, string> = {
    buyer,
    seller,
    arbiter,
    broker,
  };

  return {
    record,
    list: roles.map((role) => ({ role, viewingKeyHex: record[role] })),
  };
}

export function createDemoKycCredential(
  role: "buyer" | "seller",
  subjectLabel: string,
): KycCredential {
  return {
    subjectSecretHex: blake2b256Hex(utf8ToBytes(`3scrow-kyc-subject:${role}:${subjectLabel}`)),
    issuerRootHex: DEMO_KYC_ISSUER_ROOT_HEX,
    isActive: true,
    isSanctioned: false,
    jurisdictionCode: role === "buyer" ? 840 : 276,
    subjectLabel,
    issuedAtIso: "2026-11-01T00:00:00.000Z",
    expiresAtIso: "2027-11-01T00:00:00.000Z",
  };
}

export function hashMilestoneSpec(spec: {
  readonly title: string;
  readonly deliverables: string;
  readonly acceptanceCriteria: string;
}): string {
  return blake2b256Hex(
    utf8ToBytes(
      JSON.stringify({
        title: spec.title.trim(),
        deliverables: spec.deliverables.trim(),
        acceptanceCriteria: spec.acceptanceCriteria.trim(),
      }),
    ),
  );
}

export function loadStoredPrivateVaults(): Record<string, DealPrivateVault> {
  try {
    const raw = globalThis.localStorage?.getItem(MIDNIGHT_VAULT_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, DealPrivateVault>;
  } catch {
    return {};
  }
}

export function saveStoredPrivateVaults(vaults: Record<string, DealPrivateVault>): void {
  try {
    globalThis.localStorage?.setItem(MIDNIGHT_VAULT_STORAGE_KEY, JSON.stringify(vaults));
  } catch {
    // Storage quota or private browsing mode may reject persistence; memory state remains active.
  }
}
