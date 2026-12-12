import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { getPreDeployDefaults } from "../lib/deployment.js";
import { buildDemoProtocolConfig, getDemoParties } from "../lib/sandbox.js";
import { CreateDealFlow, previewDeal } from "./CreateDealFlow.js";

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
        walletConnected
        onSubmitDeal={async () => ""}
      />,
    );
  }

  it("starts blank with no sample recipients or preselected options", () => {
    const form = render();
    for (const recipient of [parties.seller, parties.arbiter, parties.broker]) {
      expect(form).not.toContain(recipient.address);
    }
    expect(form).not.toContain('checked=""');
    expect(form).not.toContain("50,000.00");
    expect(form).toMatch(/type="submit"[^>]+disabled=""/);
  });

  it("only offers test KYC with matching attestors", () => {
    const unavailable = render();
    expect(unavailable).toMatch(/aria-describedby="kyc-help"[^>]*disabled/);
    expect(unavailable).toContain("Test KYC is unavailable");
    const ready = render(null, true);
    expect(ready).not.toMatch(/aria-describedby="kyc-help"[^>]*disabled/);
    expect(ready).toContain("Test attestors match Preprod");
  });

  it("indicates wallet processing during creation", () => {
    expect(render("create-deal")).toContain("Creating deal");
  });
});
