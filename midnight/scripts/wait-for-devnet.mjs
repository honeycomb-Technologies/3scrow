import { setTimeout as delay } from "node:timers/promises";

const services = {
  indexer: "http://127.0.0.1:8088/ready",
  prover: "http://127.0.0.1:6300/version",
};

async function ready(url) {
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(3000) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

console.log("Waiting for the Midnight indexer to sync and the prover to start…");
const deadline = Date.now() + 10 * 60_000;
for (;;) {
  const pending = [];
  for (const [name, url] of Object.entries(services)) {
    if (!await ready(url)) pending.push(name);
  }
  if (!pending.length) break;
  if (Date.now() >= deadline) {
    console.error("Midnight services still unavailable after ten minutes", pending.join(", "));
    process.exit(1);
  }
  await delay(2000);
}
console.log("Local Midnight services are ready.");
