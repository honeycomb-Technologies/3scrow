import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

const folder = mkdtempSync(join(tmpdir(), "3scrow-proof-test-"));
const output = join(folder, "proof.json");
const deal = "ab".repeat(32);
const terms = "cd".repeat(32);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function runCli(script: "checkout-proof" | "verdict-proof", args: string[], input = "") {
  const fixture = join(folder, "sample.in");
  const log = join(folder, "sample.log");
  writeFileSync(fixture, input, { mode: 0o600 });
  const stdin = openSync(fixture, "r");
  const stdout = openSync(log, "w", 0o600);
  try {
    const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/" + script + ".ts", ...args], {
      cwd: new URL("../", import.meta.url),
      env: { PATH: process.env.PATH, MIDNIGHT_NETWORK_ID: "preprod" },
      stdio: [stdin, stdout, stdout],
      timeout: 4_000,
    });
    if (result.error) throw result.error;
    return { status: result.status, message: readFileSync(log, "utf8") };
  } finally {
    closeSync(stdin);
    closeSync(stdout);
  }
}

it("rejects invalid identifiers and extra input before starting the prover", () => {
  for (const args of [[deal.toUpperCase(), terms], [deal, terms.slice(2)], [deal, terms, "extra"]]) {
    expect(runCli("checkout-proof", [...args, output]).status).toBe(2);
    expect(existsSync(output)).toBe(false);
  }
});

it("preserves an existing proof and refuses to reuse its path", () => {
  const existing = join(folder, "previous.json");
  writeFileSync(existing, "previous receipt");
  expect(runCli("checkout-proof", [deal, terms, existing]).status).toBe(2);
  expect(readFileSync(existing, "utf8")).toBe("previous receipt");
});

it("reads an explicit arbiter witness only from stdin and never reports its value", () => {
  const secret = "ad".repeat(32);
  for (const input of ["", secret.slice(2), secret.toUpperCase(), secret + "\nextra", secret.repeat(100)]) {
    const result = runCli("checkout-proof", ["--arbiter-stdin", deal, terms, output], input);
    expect(result.status).toBe(2);
    expect(result.message).toContain("stdin");
    if (input) expect(result.message).not.toContain(input);
    expect(existsSync(output)).toBe(false);
  }
}, 20_000);

it("refuses public networks after reading a valid witness and preserves the no-stdin checkout", () => {
  const sample = "ad".repeat(32);
  const args = [deal, terms, output];
  expect(runCli("checkout-proof", args).status).toBe(1);
  const result = runCli("checkout-proof", ["--arbiter-stdin", ...args], sample + "\n");
  expect(result.status).toBe(1);
  expect(result.message).not.toContain(sample);
  expect(existsSync(output)).toBe(false);
});

it("requires verdict stdin, refuses a used path or a public network, and keeps errors private", () => {
  const previous = join(folder, "verdict.json");
  const sample = "ad".repeat(32);
  const request = JSON.stringify({
    dealId: deal, termsHash: terms, contractAddress: "de".repeat(32), arbiterSecretHex: sample,
    buyerBps: 2500, sellerBps: 7500, verdictHash: "ef".repeat(32),
  });
  writeFileSync(previous, "unchanged");
  expect(runCli("verdict-proof", [output], "{").status).toBe(2);
  expect(runCli("verdict-proof", [output, "extra"], request).status).toBe(2);
  expect(runCli("verdict-proof", [previous], request).status).toBe(2);
  const result = runCli("verdict-proof", [output], request);
  expect(result.status).toBe(1);
  expect(result.message).not.toContain(sample);
  expect(existsSync(output)).toBe(false);
  expect(readFileSync(previous, "utf8")).toBe("unchanged");
}, 20_000);
