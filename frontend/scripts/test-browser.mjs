import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Address, toTxUnspentOutput, toValue } from "@meshsdk/core-cst";
import { decodeEscrowDatum } from "3scrow-off-chain";
import { chromium } from "playwright-core";
import { preview } from "vite";

const publicUrl = "https://3scrow.honeycomb-tech.workers.dev/";
const { vesting, escrowVault, refScriptHolderAddress } = JSON.parse(readFileSync(new URL("../public/preprod.deployment.json", import.meta.url)));
const checkout = {
  Fund: "ef7084f74a01442416bdd7143e8c06dce9fd1225b7f333b4cebc15ac514a591a",
  Release: "277f9c8d836c5efa348d9a0a1c06ec56b037225e1be348feb65cf0deb1ba778a",
};
const kycRelease = "4a0c322498a3caa1b56e6e2c6ec702d0db493fa6f0c419724e184988291af7db";

const releaseData = await fetch(publicUrl + "api/preprod/api/v0/txs/" + kycRelease + "/utxos");
assert.ok(releaseData.ok);
const spent = (await releaseData.json()).inputs.find(input => input.address === escrowVault.address && !input.reference);
const plan = decodeEscrowDatum(spent.inline_datum, 0);
assert.equal(plan.requireMidnightKyc, true);

async function readAccount(address) {
  const response = await fetch(publicUrl + "api/preprod/api/v0/addresses/" + address + "/utxos");
  assert.ok(response.ok);
  const outputs = await response.json();
  assert.ok(outputs.length, "Preprod account needs a publicly verifiable output");
  const balances = new Map();
  const utxos = outputs.map(output => {
    for (const { unit, quantity } of output.amount) balances.set(unit, (balances.get(unit) ?? 0n) + BigInt(quantity));
    return toTxUnspentOutput({
      input: { txHash: output.tx_hash, outputIndex: output.output_index },
      output: { address, amount: output.amount },
    }).toCbor();
  });
  return {
    address: Address.fromBech32(address).toBytes(), utxos,
    collateral: utxos.filter((_, i) => outputs[i].amount.length === 1 &&
      outputs[i].amount[0].quantity === "5000000").slice(-1),
    balance: toValue([...balances].map(([unit, amount]) => ({ unit, quantity: String(amount) }))).toCbor(),
  };
}
const buyer = await readAccount(plan.buyerAddress);
const seller = await readAccount(plan.sellerAddress);
const published = process.argv.includes("--published");
const server = published ? null : await preview({
  mode: "hosted",
  preview: { host: "127.0.0.1", port: 0, open: false },
});
const origin = server?.resolvedUrls.local[0] ?? publicUrl;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
  for (const width of [1366, 375]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(35000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let offline = false;
    let vestingOffline = false;
    let awaitingBlock = false;
    let missingReceipt = false;
    let queries = 0;
    const koiosReads = new Set(["address_info", "address_txs", "block_info", "tx_info", "tx_cbor"]);
    await page.route("**/*", async route => {
      const request = route.request();
      const koiosRead = request.method() === "POST" && request.url().startsWith(origin + "api/koios/") &&
        koiosReads.has(new URL(request.url()).pathname.slice("/api/koios/".length));
      if (!request.url().startsWith(origin) || (request.method() !== "GET" && !koiosRead)) {
        errors.push("Unexpected browser request");
        return route.abort();
      }
      if (!request.url().startsWith(origin + "api/")) return route.continue();
      if ((awaitingBlock && request.url().endsWith("/txs/" + checkout.Fund)) ||
          (missingReceipt && request.url().endsWith("/txs/" + kycRelease + "/utxos"))) {
        return route.fulfill({ status: 404, json: { error: "Not indexed yet" } });
      }
      if (offline || (vestingOffline && request.url().includes(vesting.address))) {
        return route.fulfill({ status: 403, json: { error: "Unavailable" } });
      }
      queries++;
      if (published) return route.continue();
      const url = publicUrl + request.url().slice(origin.length);
      const response = koiosRead
        ? await page.request.post(url, { data: request.postDataJSON(), maxRedirects: 0 })
        : await page.request.get(url);
      return route.fulfill({ response });
    });
    await page.addInitScript(({ buyer, seller }) => {
      const account = (name, data) => ({
        name, icon: "", apiVersion: "1.0.0",
        enable: async () => ({
          getNetworkId: async () => 0, getChangeAddress: async () => data.address,
          getBalance: async () => data.balance, getUtxos: async () => data.utxos,
          getUsedAddresses: async () => [data.address], getCollateral: async () => data.collateral,
          signTx: async unsigned => {
            if (!/^[0-9a-f]{300,}$/i.test(unsigned)) throw new Error("Invalid unsigned transaction");
            throw { code: 2, info: "Declined at wallet review" };
          },
        }),
      });
      window.cardano = {
        buyer: account("Buyer account", buyer),
        seller: account("Seller account", seller),
        wrongnetwork: {
          name: "Mainnet wallet", icon: "", apiVersion: "1.0.0",
          enable: async () => ({ getNetworkId: async () => 1 }),
        },
        declined: {
          name: "Declined wallet", icon: "", apiVersion: "1.0.0",
          enable: async () => { throw { code: -3, info: "Consent declined" }; },
        },
        changed: {
          name: "Changed wallet", icon: "", apiVersion: "1.0.0",
          enable: async () => ({ getNetworkId: async () => { throw { code: -4, info: "AccountChange" }; } }),
        },
      };
    }, { buyer, seller });
    const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
    const nav = name => page.getByRole("navigation").getByRole("button", { name }).click();
    const visible = text => page.getByText(text, { exact: true }).first().waitFor();
    const changeProvider = async reset => {
      await button("Provider settings").first().click();
      const dialog = page.getByRole("dialog");
      if (!reset) await dialog.getByRole("button", { name: /^koios$/i }).click();
      await dialog.getByRole("button", { name: reset ? "Reset settings" : "Save", exact: true }).click();
    };
    const layout = async name => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, name);
      assert.doesNotMatch(await page.locator("body").innerText(), /sandbox|ApexCloud|CloudCore|Industrial Sensor/i);
      assert.deepEqual(errors, []);
    };
    try {
      await page.goto(origin);
      const kycTitle = "Deal #" + plan.dealId.slice(0, 8);
      const checkoutTitle = "Deal #d8126b60";
      const article = name => page.getByRole("article", { name, exact: true });
      const older = button("Load older transactions");
      const findReceipt = async name => {
        for (let attempt = 0; attempt < 10; attempt++) {
          await page.getByText("Checking Preprod payments…").waitFor({ state: "hidden" });
          if (await article(name).isVisible() || !await older.isVisible()) break;
          await older.click();
        }
        await article(name).waitFor();
        return article(name);
      };
      await visible("Start a deal");
      assert.equal(await page.getByRole("article").count(), 0);
      assert.equal(await page.getByRole("table").count(), 0);
      await layout("welcome");
      await button("Browse public vault").click();
      await visible("Public settlements");
      for (const [title, hash] of [[checkoutTitle, checkout.Release], [kycTitle, kycRelease]]) {
        const receipt = await findReceipt(title);
        for (const amount of ["5.00 tUSDCx", "Seller 4.98", "Protocol 0.02", "Deposit returned 5.00 tADA"]) {
          await receipt.getByText(amount, { exact: true }).waitFor();
        }
        assert.equal(await receipt.getByRole("link").getAttribute("href"),
          "https://preprod.cardanoscan.io/transaction/" + hash);
        assert.equal(await receipt.getByText("Midnight KYC").count(), title === kycTitle ? 1 : 0);
      }
      assert.doesNotMatch(await page.locator("main").innerText(), /featured|vespr|sample deal/i);
      assert.equal(await button("Claim").count(), 0);
      const release = await findReceipt("Deal #c2a2e32b");
      await release.getByText("Payment breakdown").click();
      for (const text of ["976.00 tUSDCx", "Seller vesting over 7 days", "1 hr inspection window · Midnight KYC",
        "Vesting 195.20", "Seller 780.80", "Broker 20.00", "Protocol 4.00"]) {
        await release.getByText(text, { exact: true }).waitFor();
      }
      await release.getByText("Payment breakdown").click();
      const dispute = await findReceipt("Deal #a10cd67c");
      for (const amount of ["Dispute settlement", "400.00 tUSDCx", "Buyer 99.60", "Seller 292.824", "Broker 5.976", "Protocol 1.60"]) {
        await dispute.getByText(amount, { exact: true }).waitFor();
      }
      assert.ok(queries > 0);
      console.log("API requests through historical settlement checks at", width, "px =", queries);
      assert.match(await page.getByRole("link", { name: "View vault" }).getAttribute("href"),
        /^https:\/\/preprod\.cardanoscan\.io\/address\/addr_test1/);
      await layout("dashboard");
      if (process.env.SCREENSHOT_DIR) {
        await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/preprod-" + width + ".png", fullPage: true });
      }
      if (width === 1366) {
        const koiosHistory = page.waitForResponse(r => r.url().startsWith(origin + "api/koios/address_txs") && r.ok());
        await changeProvider(false);
        await visible("Loading Preprod deals…");
        assert.equal(await page.getByRole("heading", { name: "Public vault" }).count(), 0);
        assert.equal(await page.getByRole("article", { name: kycTitle }).count(), 0);
        await koiosHistory;
        await visible(kycTitle);
        await findReceipt("Deal #c2a2e32b");
        await changeProvider(true);
        await visible("Loading Preprod deals…");
        await visible(kycTitle);
      }
      const row = button(/Deal #[0-9a-f]+/).first();
      if (await row.count()) {
        await row.click();
        await layout("details");
        assert.equal(await button("Mark delivered").count(), 0);
        assert.equal(await button("Privacy view").count(), 0);
      }
      await nav("New deal");
      for (const label of ["Deal title", "Seller address", "Arbiter address"]) {
        assert.equal(await page.getByLabel(label).inputValue(), "");
      }
      await visible("Connect buyer wallet");
      assert.equal(await page.getByRole("checkbox", { name: /Midnight/ }).count(), 0);
      await page.getByText(/For Midnight KYC, import/).waitFor();
      const importCheckout = async buffer => {
        const chooser = page.waitForEvent("filechooser");
        await button("Import KYC checkout").click();
        await (await chooser).setFiles({ name: "checkout.json", mimeType: "application/json", buffer });
      };
      await page.getByLabel("Deal title").fill("Unsaved transfer");
      await importCheckout(Buffer.alloc(16 * 1024 + 1));
      await page.getByRole("alert").filter({ hasText: "16 KiB" }).waitFor();
      await importCheckout(Buffer.from("{invalid-checkout-data"));
      await page.getByRole("alert").filter({ hasText: "Could not verify this checkout" }).waitFor();
      assert.doesNotMatch(await page.locator("body").innerText(), /invalid-checkout-data/);
      assert.equal(await page.getByLabel("Deal title").inputValue(), "Unsaved transfer");
      assert.equal(await button("Create deal on Preprod").count(), 0);
      await page.getByLabel("Amount (tUSDCx)").fill("1000");
      await visible("996.00");
      if (width === 1366) {
        offline = true;
        await changeProvider(false);
        await page.getByText(/Could not load Preprod balances/).waitFor();
        assert.equal(await page.getByLabel("Deal title").isVisible(), false);
        offline = false;
        await changeProvider(true);
        await page.getByLabel("Deal title").waitFor();
        assert.equal(await page.getByLabel("Deal title").inputValue(), "Unsaved transfer");
      }
      await layout("create");
      await nav("Privacy");
      await layout("privacy");
      await visible("Connect your wallet");
      console.log("Checking account changes at", width);
      for (const role of ["Buyer", "Seller"]) {
        await button("Connect your wallet").click();
        await button(role + " account").click();
        await button("Disconnect wallet").waitFor();
        await nav("My deals");
        await visible("My settlements");
        const mine = await findReceipt(kycTitle);
        await mine.getByText(role.toLowerCase(), { exact: true }).waitFor();
        if (role === "Seller") {
          assert.equal(await button("Deal #b9200b3a").count(), 0);
          assert.equal(await page.getByRole("heading", { name: "Vesting holdbacks" }).count(), 0);
        }
        if (role === "Buyer") {
          await nav("New deal");
          const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
          await fill("Deal title", "Domain transfer");
          await fill("Seller address", plan.sellerAddress);
          await fill("Arbiter address", plan.sellerAddress);
          await page.getByPlaceholder("What will be delivered?").fill("Ownership transfer");
          await fill("Amount (tUSDCx)", "5");
          await fill("Deliverables", "Transfer domain");
          await fill("Acceptance criteria", "Buyer confirms domain control");
          await fill("Governing law", "Washington");
          await button("Create deal on Preprod").click();
          await page.getByText(/Use different payment keys/).waitFor();
          await fill("Arbiter address", refScriptHolderAddress);
          await button("Create deal on Preprod").click();
          await page.getByText("Create deal failed", { exact: true }).waitFor();
          assert.match(await page.locator("body").innerText(), /Declined at wallet review/);
          assert.equal(await page.getByLabel("Deal title").inputValue(), "Domain transfer");
          assert.ok(await button("Create deal on Preprod").isEnabled());
          await button("Dismiss").click();
        }
        await layout(role);
        await button("Disconnect wallet").click();
        await visible("Start a deal");
        assert.equal(await page.getByRole("article").count(), 0);
        await nav("Privacy");
      }
      console.log("Checked buyer and seller views at", width);
      await nav("Disputes");
      await layout("disputes");
      await button("Provider settings").first().click();
      await page.getByRole("dialog").waitFor();
      await page.getByText(/For test KYC, import a signed checkout/).waitFor();
      await page.keyboard.press("Escape");
      await button("Connect wallet").click();
      await button(/Mainnet wallet/i).click();
      await visible("Switch your wallet to Cardano Preprod before connecting.");
      await button("Dismiss").click();
      await button("Connect wallet").click();
      await button(/Declined wallet/i).click();
      await visible("Wallet connection failed");
      await visible("Wallet connection refused. Allow access and reconnect.");
      await layout("wallet refusal");
      await button("Dismiss").click();
      await button("Connect wallet").click();
      await button(/Changed wallet/i).click();
      await visible("Wallet account or network changed. Select your Preprod account and reconnect.");
      await layout("changed wallet");
      if (width === 1366) {
        missingReceipt = true;
        await page.reload();
        await nav("Public vault");
        await page.getByText(/Some settlement data is unavailable/).waitFor();
        await visible(checkoutTitle);
        assert.equal(await page.getByRole("article", { name: kycTitle }).count(), 0);
        missingReceipt = false;
        await button("Sync").click();
        await visible(kycTitle);
        awaitingBlock = true;
        await page.evaluate(hash => {
          localStorage.setItem("3scrow.preprod.pendingTx", JSON.stringify({ hash, submittedAtMs: Date.now() }));
        }, checkout.Fund);
        await page.reload();
        await nav("Public vault");
        await visible("Public settlements");
        const pending = page.getByText(/Waiting for Preprod confirmation/);
        await pending.waitFor();
        assert.equal(await button("Stop waiting").count(), 0);
        awaitingBlock = false;
        await button("Sync").click();
        await visible("Transaction confirmed on Preprod");
        await pending.waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => localStorage.getItem("3scrow.preprod.pendingTx")), null);
        vestingOffline = true;
        await button("Sync").click();
        await page.getByRole("alert").waitFor({ timeout: 15000 });
        assert.equal(await page.getByRole("heading", { name: "Public vault" }).count(), 0);
        vestingOffline = false;
        await button("Retry").click();
        await visible("Public settlements");
      }
      offline = true;
      await page.reload();
      await page.getByRole("alert").waitFor();
      assert.equal(await page.getByRole("heading", { name: "Public vault" }).count(), 0);
      await layout("provider unavailable");
      console.log("Verified Preprod dashboard, receipts, navigation, network and wallet errors at", width);
    } catch (error) {
      console.error(errors, (await page.locator("body").innerText()).slice(0, 1200));
      throw error;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server?.close();
}
