import {
  applyParamsToScript,
  type BuiltTx,
  type IFetcher,
  type NetworkInput,
  type PartEntry,
  type PlutusScript,
  resolveScriptHash,
  serializeRewardAddress,
  TxBuilder,
  type TxWallet,
  type UTxO,
} from "@meshsdk/core";
import {
  authorizationParts,
  registerWithdrawalScript,
  type ScriptAuthorizer,
} from "@contracts-library/meshjs";
import type { MidnightAttestation, MidnightGateRedeemerData } from "3scrow-midnight";

import {
  type Blueprint,
  type CardanoNetworkId,
  type CardanoProvider,
  type Credential,
  getBundledValidators,
  getEscrowValidators,
  isStakeCredentialRegistered,
  LANGUAGE_VERSION,
  midnightGateRedeemerToData,
  normalizeHex,
} from "./types.js";

export type MidnightGateParams = {
  attestorPks: readonly string[];
  threshold: number;
  networkId: CardanoNetworkId;
  escrowScriptHash: string;
};

export type MidnightGateInfo = {
  script: PlutusScript;
  scriptHash: string;
  credential: Credential;
  rewardAddress: string;
  params: MidnightGateParams;
};

/**
 * Derive parameterized `midnight_gate` Plutus V3 script CBOR, hash, credential, and reward address.
 * Parameters match `on-chain/validators/midnight_gate.ak`:
 * `(attestor_pks, threshold, network_id, escrow_script_hash)`.
 */
export function deriveMidnightGate(
  params: MidnightGateParams,
  blueprint?: Blueprint,
): MidnightGateInfo {
  if (params.attestorPks.length === 0) {
    throw new Error("midnight_gate requires at least one Ed25519 attestor public key");
  }
  const normalizedPks = params.attestorPks.map((pk, idx) =>
    normalizeHex(pk, 32, `attestorPks[${idx}]`),
  );
  const seenPks = new Set<string>();
  for (let i = 0; i < normalizedPks.length; i++) {
    const pk = normalizedPks[i]!;
    if (seenPks.has(pk)) {
      throw new Error(`Duplicate Ed25519 attestor public key at attestorPks[${i}]`);
    }
    seenPks.add(pk);
  }
  if (
    !Number.isInteger(params.threshold) ||
    params.threshold < 1 ||
    params.threshold > normalizedPks.length
  ) {
    throw new Error(
      `midnight_gate threshold must be in 1..=${normalizedPks.length}, got ${params.threshold}`,
    );
  }
  if (params.networkId !== 0 && params.networkId !== 1) {
    throw new Error(`midnight_gate networkId must be 0 or 1, got ${String(params.networkId)}`);
  }
  const escrowHash = normalizeHex(params.escrowScriptHash, 28, "escrowScriptHash");

  const compiled = blueprint
    ? getEscrowValidators(blueprint).midnightGate
    : getBundledValidators().midnightGate;

  const code = applyParamsToScript(
    compiled,
    [normalizedPks, params.threshold, params.networkId, escrowHash],
    "Mesh",
  );
  const script: PlutusScript = { code, version: LANGUAGE_VERSION };
  const scriptHash = resolveScriptHash(script.code, script.version);
  const rewardAddress = serializeRewardAddress(scriptHash, true, params.networkId);

  return {
    script,
    scriptHash,
    credential: { kind: "script", hash: scriptHash },
    rewardAddress,
    params: {
      attestorPks: normalizedPks,
      threshold: params.threshold,
      networkId: params.networkId,
      escrowScriptHash: escrowHash,
    },
  };
}

/**
 * Check whether the `midnight_gate` stake credential is registered on-chain.
 * Withdraw-0 invocations require prior registration via a Conway `RegisterCredential` cert.
 */
export async function isMidnightGateRegistered(
  fetcher: IFetcher,
  rewardAddress: string,
): Promise<boolean> {
  return isStakeCredentialRegistered(fetcher, rewardAddress);
}

export function registerMidnightGateParts(gateScript: PlutusScript): PartEntry[] {
  return [registerWithdrawalScript(gateScript)];
}

/**
 * Build the Conway registration transaction (`RegisterCredential` with script witness)
 * invoking `midnight_gate.publish`.
 */
export async function registerMidnightGate(params: {
  provider: CardanoProvider;
  wallet: TxWallet;
  network: NetworkInput;
  gateScript: PlutusScript;
}): Promise<BuiltTx> {
  const builder = new TxBuilder({ network: params.network, provider: params.provider });
  return builder.build(registerMidnightGateParts(params.gateScript), {
    payer: params.wallet,
  });
}

/**
 * Build a ContractsLibrary `ScriptAuthorizer` for `midnight_gate` withdraw-0 execution.
 * Uses CIP-33 `referenceUtxo` when provided to keep transactions well under Cardano's 16 KB limit.
 */
export function buildMidnightGateAuthorizer(
  gateScript: PlutusScript,
  attestation: MidnightAttestation | MidnightGateRedeemerData,
  referenceUtxo?: UTxO,
): ScriptAuthorizer {
  if (attestation.signatures.length === 0) {
    throw new Error("Midnight attestation must carry at least one attestor signature");
  }
  const seenIndices = new Set<number>();
  const signatures = attestation.signatures.map((sig, idx) => {
    if (!Number.isInteger(sig.pkIndex) || sig.pkIndex < 0) {
      throw new Error(`attestation.signatures[${idx}].pkIndex must be a non-negative integer`);
    }
    if (seenIndices.has(sig.pkIndex)) {
      throw new Error(`Duplicate attestor pkIndex ${sig.pkIndex} in Midnight attestation`);
    }
    seenIndices.add(sig.pkIndex);
    return {
      pkIndex: sig.pkIndex,
      signatureHex: normalizeHex(sig.signatureHex, 64, `attestation.signatures[${idx}]`),
    };
  });
  const redeemer = midnightGateRedeemerToData({
    dealId: normalizeHex(attestation.dealId, 32, "attestation.dealId"),
    actionCode: attestation.actionCode,
    termsHash: normalizeHex(attestation.termsHash, 32, "attestation.termsHash"),
    payloadHash: normalizeHex(attestation.payloadHash, 32, "attestation.payloadHash"),
    signatures,
  });
  const scriptHash = resolveScriptHash(gateScript.code, gateScript.version);

  if (referenceUtxo) {
    return {
      reference: referenceUtxo,
      scriptHash,
      version: gateScript.version,
      redeemer,
    };
  }
  return {
    scriptCbor: gateScript.code,
    scriptHash,
    version: gateScript.version,
    redeemer,
  };
}

export function midnightGateAuthorizationParts(
  gateCredential: Credential,
  gateScript: PlutusScript,
  attestation: MidnightAttestation | MidnightGateRedeemerData,
  referenceUtxo?: UTxO,
): PartEntry[] {
  return authorizationParts(
    gateCredential,
    buildMidnightGateAuthorizer(gateScript, attestation, referenceUtxo),
  );
}
