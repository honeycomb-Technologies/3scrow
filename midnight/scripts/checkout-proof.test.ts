import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

const folder = mkdtempSync(join(tmpdir(), "3scrow-proof-test-"));
const output = join(folder, "proof.json");
const deal = "ab".repeat(32);
const terms = "cd".repeat(32);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function run(...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/checkout-proof.ts", ...args], {
    cwd: new URL("../", import.meta.url),
    env: { PATH: process.env.PATH, MIDNIGHT_NETWORK_ID: "preprod" },
    stdio: "ignore",
    timeout: 4_000,
  });
}

it("rejects invalid identifiers and extra input before starting the prover", () => {
  for (const args of [[deal.toUpperCase(), terms], [deal, terms.slice(2)], [deal, terms, "extra"]]) {
    expect(run(...args, output).status).toBe(2);
    expect(existsSync(output)).toBe(false);
  }
});

it("preserves an existing proof and refuses to reuse its path", () => {
  const existing = join(folder, "previous.json");
  writeFileSync(existing, "previous receipt");
  expect(run(deal, terms, existing).status).toBe(2);
  expect(readFileSync(existing, "utf8")).toBe("previous receipt");
});
