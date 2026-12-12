import { renderToStaticMarkup } from "react-dom/server";
import { decodeEscrowDatum, type EscrowDatum } from "3scrow-off-chain";
import { describe, expect, it } from "vitest";
import { knownUtxos } from "../lib/__tests__/preprod-mutual.json";
import { PortableEvidence } from "./PortableEvidence.js";

const utxo = knownUtxos.find(u => u.output.plutusData)!;
const datum = decodeEscrowDatum(utxo.output.plutusData!, 0);
const funded = { kind: "Funded" as const, fundedAt: 1, deliveredAt: null, deliveryHash: null };
const disputed = {
  kind: "Disputed" as const, disputedAt: 2, raisedByBuyer: true, wasDelivered: false,
  evidenceRoot: "ef".repeat(32),
};

function render(status: EscrowDatum["status"], role: "buyer" | "seller" | "arbiter" | null, kyc = false) {
  const input = {
    ...utxo.input, utxo, datum: { ...datum, status, requireMidnightKyc: kyc },
    remainingStablecoin: datum.totalAmount, lovelace: datum.minAdaLovelace,
  };
  return renderToStaticMarkup(
    <PortableEvidence input={input} party={role === "arbiter" ? null : role}
      isArbiter={role === "arbiter"} busy={false} onOpen={async () => {}} />,
  );
}

describe("Portable dispute evidence", () => {
  it.each(["buyer", "seller"] as const)("lets the %s start or resume a statement before signing", role => {
    for (const kyc of [false, true]) {
      for (const deliveredAt of [null, 2]) {
        const html = render({ ...funded, deliveredAt, deliveryHash: deliveredAt ? "cd".repeat(32) : null }, role, kyc);
        expect(html).toContain("Prepare evidence");
        expect(html).toContain("Use saved evidence");
        expect(html).not.toContain("Open dispute on Preprod");
      }
    }
  });

  it.each(["buyer", "seller", "arbiter"] as const)("lets the %s verify an existing dispute only", role => {
    const html = render(disputed, role, true);
    expect(html).toContain("Encrypted evidence file");
    expect(html).toContain("Recovery code");
    expect(html).toContain("Verify evidence");
    expect(html).not.toContain("Prepare evidence");
    expect(html).not.toContain("Open dispute on Preprod");
  });

  it("keeps evidence controls unavailable to observers, unfunded deals and arbiters before a dispute", () => {
    for (const html of [
      render(funded, null), render(disputed, null), render(funded, "arbiter"),
      render({ kind: "AwaitingFunding" }, "buyer"),
    ]) expect(html).not.toMatch(/<input|<textarea|<button/);
  });
});
