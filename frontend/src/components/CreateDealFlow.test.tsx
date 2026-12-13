import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import type { KycCheckout } from "3scrow-off-chain";
import { describe, expect, it } from "vitest";
import { getPreDeployDefaults } from "../lib/deployment.js";
import { buildDemoProtocolConfig, getDemoParties } from "../lib/__tests__/sandbox.js";
import { CreateDealFlow, participantError, previewDeal } from "./CreateDealFlow.js";
import { KycCheckoutReview } from "./KycCheckoutReview.js";

const terms = {
  enableBroker: true,
  brokerAddress: "",
  brokerFeeBps: 125,
  enableHoldback: true,
  holdbackBps: 1500,
  milestones: [7, 14].map((deadlineDays) => ({
    title: "Delivery",
    deliverables: "A domain",
    acceptanceCriteria: "Confirm transfer",
    deadlineDays,
    amountUsd: "1.000001",
  })),
};

describe("Deal payout preview", () => {
  it("rounds fees on each release and holds back only the final net payment", () => {
    expect(previewDeal(terms, 40)).toMatchObject({
      total: 2_000_002n,
      protocolFee: 8_002n,
      brokerFee: 25_002n,
      holdbackAmount: 147_524n,
      seller: 1_819_474n,
    });
  });

  it.each(["", "0", "-1", "0.0000001", "1,000"])(
    "rejects a second payment of %j even with a positive first payment",
    (amountUsd) => {
      const milestones = [terms.milestones[0], { ...terms.milestones[1], amountUsd }];
      expect(previewDeal({ ...terms, milestones }, 40)).toHaveProperty(
        "error",
        expect.stringMatching(/milestone 2/i),
      );
    },
  );

  it("reports invalid fee inputs without crashing the form", () => {
    expect(previewDeal({ ...terms, brokerFeeBps: 1.5 }, 40)).toHaveProperty("error");
    expect(previewDeal({ ...terms, holdbackBps: 5001 }, 40)).toHaveProperty("error");
  });

  it("accepts equal deadlines but rejects a deadline earlier than the preceding milestone", () => {
    const first = terms.milestones[0];
    expect(previewDeal({ ...terms, milestones: [first, first] }, 40)).toHaveProperty("total");
    expect(
      previewDeal({ ...terms, milestones: [...terms.milestones].reverse() }, 40),
    ).toHaveProperty("error");
  });
});

describe("New deal form", () => {
  const parties = getDemoParties();
  const protocolConfig = buildDemoProtocolConfig(getPreDeployDefaults(), parties);

  function render(busyAction: string | null = null, kycAvailable = false) {
    return renderToStaticMarkup(
      <CreateDealFlow
        protocolConfig={protocolConfig}
        busyAction={busyAction}
        kycAvailable={kycAvailable}
        activeAddress={parties.buyer.address}
        deals={[]}
        onImportCheckout={() => { throw new Error(); }}
        onCreateCheckout={async () => ""}
        onConnect={() => {}}
        onOpenDeals={() => {}}
        onSubmitDeal={async () => ""}
      />,
    );
  }

  it("rejects self-dealing and an arbiter controlled by either party", () => {
    const buyer = parties.buyer.address;
    const seller = parties.seller.address;
    expect(participantError(buyer, seller, parties.arbiter.address)).toBeNull();
    expect(participantError(buyer, buyer, parties.arbiter.address)).toMatch(/different/);
    expect(participantError(buyer, seller, seller)).toMatch(/different/);
    expect(participantError(buyer, seller, buyer)).toMatch(/different/);
  });

  it("starts blank with no sample recipients or preselected options", () => {
    const form = render();
    for (const recipient of [parties.seller, parties.arbiter, parties.broker]) {
      expect(form).not.toContain(recipient.address);
    }
    expect(form).not.toContain('checked=""');
    expect(form).not.toContain("50,000.00");
    expect(form).toMatch(/type="submit"[^>]+disabled=""/);
  });

  it("offers signed checkouts even when custom deals lack local attestors", () => {
    const unavailable = render();
    expect(unavailable).not.toContain("kyc-help");
    expect(unavailable).toContain("Import KYC checkout");
    expect(unavailable).toContain("Never select a private key");
    const ready = render(null, true);
    expect(ready).not.toMatch(/aria-describedby="kyc-help"[^>]*disabled/);
    expect(ready).toContain("Test attestors match Preprod");
  });

  it("indicates wallet processing during creation", () => {
    expect(render("create-deal")).toContain("Creating deal");
  });
});

describe("Signed KYC checkout review", () => {
  const parties = getDemoParties();
  const defaults = getPreDeployDefaults();
  const config = buildDemoProtocolConfig(defaults, parties);
  const dealId = "0f".repeat(32);
  const checkout: KycCheckout = {
    plan: {
      network: "preprod", dealId, seed: { txHash: "01".repeat(32), outputIndex: 0 },
      title: "Test transfer", deliverables: "A domain", acceptanceCriteria: "Confirm transfer",
      buyerAddress: parties.buyer.address, sellerAddress: parties.seller.address,
      arbiterHash: parties.arbiter.credential.hash, gateHash: config.midnightGate.hash,
      vaultPolicyId: "02".repeat(28), stablecoinUnit: defaults.testUsdcx.unit,
      amount: "5000000", minAda: "5000000", deadline: Date.now() + 86_400_000,
      inspectionPeriodMs: 172_800_000, protocolFeeBps: 40, feeTreasury: config.feeTreasury,
      disputeTimeoutMs: config.disputeTimeoutMs, vestingScriptHash: config.vestingScriptHash,
    },
    proof: {
      network: "undeployed", dealId, contractAddress: "03".repeat(32),
      deployTxId: "00" + "04".repeat(32), termsTxId: "00" + "05".repeat(32),
      buyerTxId: "00" + "06".repeat(32), sellerTxId: "00" + "07".repeat(32),
      termsDigestHex: "08".repeat(32), termsHash: "09".repeat(32), issuerRootHex: "0a".repeat(32),
      buyerNullifier: "0b".repeat(32), sellerNullifier: "0c".repeat(32),
    },
    signatures: { checkout: [], buyer: [], seller: [] },
  };

  function render(overrides: Partial<ComponentProps<typeof KycCheckoutReview>> = {}) {
    return renderToStaticMarkup(
      <KycCheckoutReview checkout={checkout} protocolConfig={config} busyAction={null}
        activeAddress={parties.buyer.address} existing={false} onBack={() => {}}
        onOpenDeals={() => {}} onCreate={async () => ""} {...overrides} />,
    );
  }

  it("shows fixed terms, both proof records, deposit and the exact split before signing", () => {
    const html = render();
    for (const value of [
      parties.buyer.address, parties.seller.address, checkout.proof.buyerTxId, checkout.proof.sellerTxId,
      "4.98 tUSDCx", "0.02 tUSDCx", "5.00 tADA", "48 hours", "Confirm transfer",
    ]) expect(html).toContain(value);
    expect(html).toMatch(/type="checkbox"[^>]*disabled=""[^>]*checked=""/);
    expect(html).toContain("Create deal on Preprod");
    expect(html).not.toMatch(/<button[^>]+disabled=""/);
  });

  it("blocks a disconnected or wrong buyer, changed settings, expiry and pending transactions", () => {
    for (const props of [
      { activeAddress: "" },
      { activeAddress: parties.seller.address },
      { protocolConfig: { ...config, protocolFeeBps: 50 } },
      { protocolConfig: { ...config, paused: true } },
      { checkout: { ...checkout, plan: { ...checkout.plan, deadline: 1 } } },
      { busyAction: "confirming" },
    ]) expect(render(props)).toMatch(/<button[^>]+disabled=""[^>]*>Create deal on Preprod/);
  });

  it("opens the existing deal even after settings change and never offers to recreate it", () => {
    const html = render({ existing: true, protocolConfig: { ...config, paused: true } });
    expect(html).toContain("Open deals");
    expect(html).not.toContain("Create deal on Preprod");
  });
});
