import { accessSync, constants, lstatSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import type { DealPartyCommitments } from "../build/escrow_privacy/contract/index.js";
import {
  assertValidBpsSplit, bytesToHex, computeCompactDealTermsCommitment, computePartyCommitment, hexToBytes,
} from "../src/crypto.js";

type TermsWitness = {
  termsDigestHex: string;
  termsSecretHex: string;
  buyerCommitHex: string;
  sellerCommitHex: string;
  arbiterCommitHex: string;
};
export type VerdictRequest = {
  dealId: string;
  termsHash: string;
  arbiterSecretHex: string;
  buyerBps: number;
  sellerBps: number;
  verdictHash: string;
} & ({ contractAddress: string } | { termsWitness: TermsWitness });

export async function readPrivateInput(limit: number): Promise<string> {
  if (process.stdin.isTTY) throw new Error("Use a private pipe for proof input.");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > limit) throw new Error("Proof input is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function requireNewOutput(path: string): void {
  if (!path || lstatSync(path, { throwIfNoEntry: false })) throw new Error("Choose a new proof path.");
  accessSync(dirname(path), constants.W_OK);
}

export async function localProver() {
  if ((process.env.MIDNIGHT_NETWORK_ID ?? "undeployed") !== "undeployed") {
    throw new Error("Proof requests require the local Midnight standalone network.");
  }
  return import("./deploy-devnet.js");
}

function digest(value: unknown): boolean {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
}

export function parseVerdictRequest(text: string): VerdictRequest {
  if (Buffer.byteLength(text) > 4096) throw new Error("Verdict request is too large.");
  const request: VerdictRequest = JSON.parse(text);
  const uniqueFieldsAndLiteralHex = JSON.stringify(request) === text.replace(/[ \n\r\t]/g, "");
  if (!request || typeof request !== "object" || Array.isArray(request) ||
      Object.keys(request).length !== 7 || !uniqueFieldsAndLiteralHex ||
      ![request.dealId, request.termsHash, request.arbiterSecretHex, request.verdictHash].every(digest)) {
    throw new Error("Invalid verdict request.");
  }
  assertValidBpsSplit(request.buyerBps, request.sellerBps);
  if ("contractAddress" in request) {
    if (!digest(request.contractAddress)) throw new Error("Invalid Midnight contract address.");
  } else {
    const w = request.termsWitness;
    if (!w || Object.keys(w).length !== 5 ||
        ![w.termsDigestHex, w.termsSecretHex, w.buyerCommitHex, w.sellerCommitHex, w.arbiterCommitHex].every(digest) ||
        computePartyCommitment(request.arbiterSecretHex) !== w.arbiterCommitHex ||
        computeCompactDealTermsCommitment(request.dealId, w.termsDigestHex, w.termsSecretHex) !== request.termsHash) {
      throw new Error("Original terms and arbiter witnesses are required.");
    }
  }
  return request;
}

type Entry<T> = { member(key: Uint8Array): boolean; lookup(key: Uint8Array): T };
type VerdictLedger = {
  dealTerms: Entry<Uint8Array>;
  dealParties: Entry<DealPartyCommitments>;
  disputeVerdicts: Entry<Uint8Array>;
};

export async function lastVerdictTransaction(indexerUrl: string, address: string) {
  const query = `query Verdict($address: HexEncoded!) {
    contractAction(address: $address) {
      ... on ContractCall { entryPoint }
      transaction {
        block { hash }
        ... on RegularTransaction { identifiers transactionResult { status } }
      }
    }
  }`;
  const response = await fetch(indexerUrl, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, variables: { address } }),
  });
  if (!response.ok) throw new Error("Could not verify the original verdict.");
  const { data, errors } = await response.json();
  const call = data?.contractAction;
  const tx = call?.transaction;
  const id = Array.isArray(tx?.identifiers) ? tx.identifiers.at(-1) : undefined;
  if (errors || call?.entryPoint !== "commitVerdict" || tx?.transactionResult?.status !== "SUCCESS" ||
      typeof id !== "string" || !/^00[a-f0-9]{64}$/.test(id) || !digest(tx?.block?.hash)) {
    throw new Error("The last confirmed call must be the verdict.");
  }
  return { id, blockHash: tx.block.hash as string };
}

export function assertVerdictLedger(request: VerdictRequest, ledger: VerdictLedger, expected?: string): void {
  const id = hexToBytes(request.dealId);
  if (!ledger.dealTerms.member(id) || !ledger.dealParties.member(id) ||
      bytesToHex(ledger.dealTerms.lookup(id)) !== request.termsHash) {
    throw new Error("Midnight terms do not match this deal.");
  }
  const parties = ledger.dealParties.lookup(id);
  if (bytesToHex(parties.arbiterCommit) !== computePartyCommitment(request.arbiterSecretHex) ||
      ("termsWitness" in request && (
        bytesToHex(parties.buyerCommit) !== request.termsWitness.buyerCommitHex ||
        bytesToHex(parties.sellerCommit) !== request.termsWitness.sellerCommitHex
      ))) {
    throw new Error("The committed parties do not match.");
  }
  const present = ledger.disputeVerdicts.member(id);
  if (expected === undefined ? present : !present || bytesToHex(ledger.disputeVerdicts.lookup(id)) !== expected) {
    throw new Error("Unexpected Midnight verdict state.");
  }
}

async function main() {
  const [outputPath, ...extra] = process.argv.slice(2);
  let request: VerdictRequest;
  try {
    if (!outputPath || extra.length) throw new Error();
    requireNewOutput(outputPath);
    request = parseVerdictRequest(await readPrivateInput(4096));
  } catch {
    console.error("Provide a new proof path and one valid private verdict request on stdin.");
    process.exit(2);
  }
  try {
    const { runDevnet } = await localProver();
    const proof = await runDevnet(request);
    if (!proof || !("verdictTxId" in proof)) throw new Error();
    writeFileSync(outputPath, JSON.stringify(proof, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log("Verified the ruling at the confirmed Midnight verdict block.");
  } catch {
    console.error("Verdict proof failed. Check the original witnesses, local ledger, proving keys and output path.");
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
