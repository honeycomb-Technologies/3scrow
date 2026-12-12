import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { preview } from "vite";

const publicUrl = "https://3scrow.honeycomb-tech.workers.dev/";
const { vesting } = JSON.parse(readFileSync(new URL("../public/preprod.deployment.json", import.meta.url)));
const checkout = {
  Create: "925ecffebb0c9c919416e7ace7bddef0d4f79f51746317b87c8e6339a72002ba",
  Fund: "ef7084f74a01442416bdd7143e8c06dce9fd1225b7f333b4cebc15ac514a591a",
  Deliver: "561afa0b386c20655a017df09c9c0b1afeb189fcffbf3758397e68c667e32c2e",
  Release: "277f9c8d836c5efa348d9a0a1c06ec56b037225e1be348feb65cf0deb1ba778a",
};
const kycCheckout = {
  Create: "09a47905922f447a5977025455dc866f9af72b16289665013b88344d72763d3e",
  Fund: "3a31c88714a9f2fe8b4c5363f23d3cb5afbc1017c16f3960d10da56a86508542",
  Deliver: "a3e3212ad7f1effc7e5f61bcadead50e1edd2a357567bff0ae2155ff098e1ed4",
  Release: "4a0c322498a3caa1b56e6e2c6ec702d0db493fa6f0c419724e184988291af7db",
};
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
          (missingReceipt && request.url().endsWith("/txs/" + kycCheckout.Release + "/utxos"))) {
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
    await page.addInitScript(() => {
      window.cardano = {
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
    });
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
      await visible("Escrow overview");
      const kycTitle = "VESPR checkout with Midnight KYC";
      for (const [title, steps] of [["VESPR Preprod checkout", checkout], [kycTitle, kycCheckout]]) {
        const receipt = page.getByRole("article", { name: title, exact: true });
        await receipt.waitFor();
        for (const amount of ["5.00 tUSDCx", "Seller 4.98", "Protocol 0.02", "Deposit returned 5.00 tADA"]) {
          await receipt.getByText(amount, { exact: true }).waitFor();
        }
        for (const [name, hash] of Object.entries(steps)) {
          assert.equal(await receipt.getByRole("link", { name, exact: true }).getAttribute("href"),
            "https://preprod.cardanoscan.io/transaction/" + hash);
        }
        const proof = receipt.getByRole("link", { name: "Signed KYC record" });
        if (title === kycTitle) {
          await receipt.getByText(/local Midnight devnet verified both sample credentials/).waitFor();
          assert.equal(await proof.getAttribute("href"),
            "https://github.com/honeycomb-Technologies/3scrow/blob/main/off-chain/deployments/vespr-kyc.json");
        } else assert.equal(await proof.count(), 0);
      }
      await visible("25.00 tUSDCx");
      await visible("1,000.00 tUSDCx");
      await visible("Seller 12.45");
      await visible("Vesting 195.20");
      const release = page.getByRole("article", { name: "Final release with vesting" });
      await release.getByText("Payment breakdown").click();
      await release.getByText("976.00 tUSDCx", { exact: true }).waitFor();
      await release.getByText("Seller vesting over 7 days", { exact: true }).waitFor();
      await release.getByText("1 hr inspection window · Midnight KYC", { exact: true }).waitFor();
      assert.equal(await release.getByRole("link", { name: "Signed KYC record" }).count(), 0);
      await release.getByText("Payment breakdown").click();
      const dispute = page.getByRole("article", { name: "Dispute settlement" });
      for (const amount of ["400.00 tUSDCx", "Buyer 99.60", "Seller 292.824", "Broker 5.976", "Protocol 1.60"]) {
        await dispute.getByText(amount, { exact: true }).waitFor();
      }
      assert.match(await dispute.getByRole("link", { name: "Dispute opened" }).getAttribute("href"), /92975bcfa1/);
      assert.ok(queries > 0);
      console.log("Initial dashboard API requests at", width, "px =", queries);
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
        assert.equal(await page.getByText("Escrow overview").count(), 0);
        assert.equal(await page.getByRole("article", { name: kycTitle }).count(), 0);
        await koiosHistory;
        await visible(kycTitle);
        await visible("Vesting 195.20");
        await changeProvider(true);
        await visible("Loading Preprod deals…");
        await visible(kycTitle);
      }
      const row = button(/Deal #[0-9a-f]+/).first();
      if (await row.count()) {
        await row.click();
        await layout("details");
      }
      await nav("New deal");
      for (const label of ["Deal title", "Seller address", "Arbiter address"]) {
        assert.equal(await page.getByLabel(label).inputValue(), "");
      }
      assert.ok(await button(/Create deal on Preprod/).isDisabled());
      assert.ok(await page.getByRole("checkbox", { name: /Midnight/ }).isDisabled());
      await page.getByText(/Use Import KYC checkout/).waitFor();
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
      assert.ok(await button("Create deal on Preprod").isDisabled());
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
      await button("View completed deals").click();
      await visible("Preprod settlements");
      await visible(kycTitle);
      assert.equal(await page.evaluate(() => document.activeElement.id), "settlements");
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
        await page.getByText(/Some settlement data is unavailable/).waitFor();
        await visible("VESPR Preprod checkout");
        assert.equal(await page.getByRole("article", { name: kycTitle }).count(), 0);
        missingReceipt = false;
        await button("Sync").click();
        await visible(kycTitle);
        awaitingBlock = true;
        await page.evaluate(hash => {
          localStorage.setItem("3scrow.preprod.pendingTx", JSON.stringify({ hash, submittedAtMs: Date.now() }));
        }, checkout.Fund);
        await page.reload();
        await visible("Escrow overview");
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
        assert.equal(await page.getByText("Escrow overview").count(), 0);
        vestingOffline = false;
        await button("Retry").click();
        await visible("Escrow overview");
      }
      offline = true;
      await page.reload();
      await page.getByRole("alert").waitFor();
      assert.equal(await page.getByText("Escrow overview").count(), 0);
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
