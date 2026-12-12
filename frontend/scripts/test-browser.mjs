import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";

const publicUrl = "https://3scrow.honeycomb-tech.workers.dev/";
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
    let queries = 0;
    await page.route("**/*", async route => {
      const request = route.request();
      if (request.url().startsWith("https://fonts.googleapis.com/")) return route.abort();
      if (request.method() !== "GET" || !request.url().startsWith(origin)) {
        errors.push("Unexpected browser request");
        return route.abort();
      }
      if (!request.url().startsWith(origin + "api/")) return route.continue();
      if (offline) return route.fulfill({ status: 403, json: { error: "Unavailable" } });
      queries++;
      if (published) return route.continue();
      const response = await page.request.get(publicUrl + request.url().slice(origin.length));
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
          enable: async () => { throw new Error("Consent declined"); },
        },
      };
    });
    const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
    const nav = name => page.getByRole("navigation").getByRole("button", { name }).click();
    const visible = text => page.getByText(text, { exact: true }).first().waitFor();
    const layout = async name => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, name);
      assert.doesNotMatch(await page.locator("body").innerText(), /sandbox|ApexCloud|CloudCore|Industrial Sensor/i);
      assert.deepEqual(errors, []);
    };
    try {
      await page.goto(origin);
      await visible("Escrow overview");
      await visible("25.00 tUSDCx");
      await visible("1,000.00 tUSDCx");
      await visible("Seller 12.45");
      await visible("Vesting 195.20");
      assert.ok(queries > 0);
      assert.match(await page.getByRole("link", { name: "View vault" }).getAttribute("href"),
        /^https:\/\/preprod\.cardanoscan\.io\/address\/addr_test1/);
      await layout("dashboard");
      if (process.env.SCREENSHOT_DIR) {
        await page.screenshot({ path: process.env.SCREENSHOT_DIR + "/preprod-" + width + ".png", fullPage: true });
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
      await layout("create");
      await nav("Privacy");
      await layout("privacy");
      await nav("Disputes");
      await layout("disputes");
      await button("Provider settings").first().click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await button("Connect wallet").click();
      await button(/Mainnet wallet/i).click();
      await visible("Switch your wallet to Cardano Preprod before connecting.");
      await button("Dismiss").click();
      await button("Connect wallet").click();
      await button(/Declined wallet/i).click();
      await visible("Wallet connection failed");
      await layout("wallet refusal");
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
