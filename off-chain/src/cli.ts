import { deployPreprod, formatDeploymentMarkdown } from "./deploy-preprod.js";
import {
  createEscrowClientFromEnv,
  createWalletFromEnv,
  DEFAULT_DEPLOYMENT_PATH,
  type EscrowEnv,
  loadEnv,
  loadEscrowDeployment,
  resolveNetwork,
  signAndSubmit,
  waitForTx,
  waitUntil,
} from "./node.js";
import {
  formatStablecoinUnits,
  getTestStablecoinInfo,
  mintTestStablecoin,
  parseStablecoinUnits,
} from "./stablecoin-faucet.js";
import { getBundledValidators, hasBundledBlueprint } from "./types.js";

function requireEnv(): EscrowEnv {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Run `just -f ../on-chain/Justfile build` first.",
    );
  }
  const result = loadEnv();
  if (!result.ok) {
    throw new Error(
      `Missing required configuration: ${result.missing.join(", ")}. See .env.example.`,
    );
  }
  return result.env;
}

async function printStatus(): Promise<void> {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build on-chain first.");
    return;
  }

  const validators = getBundledValidators();
  const tusdcx = getTestStablecoinInfo();
  console.log("Bundled 3scrow Plutus V3 validators:");
  console.log(`  escrow_vault:     ${validators.escrowVault.length} hex chars`);
  console.log(`  midnight_gate:    ${validators.midnightGate.length} hex chars`);
  console.log(`  multisig_arbiter: ${validators.multisigArbiter.length} hex chars`);
  console.log(
    `  test_stablecoin:  ${validators.testStablecoin.length} hex chars (policy ${tusdcx.descriptor.policyId})`,
  );
  console.log("");

  const env = loadEnv();
  if (!env.ok) {
    console.log("Environment incomplete (see .env.example):");
    for (const item of env.missing) console.log(`  - ${item}`);
    return;
  }

  console.log(`Target network: ${env.env.network} (provider: ${env.env.provider.kind})`);
  const deployment = loadEscrowDeployment();
  if (deployment === null) {
    console.log(`No deployment file at ${DEFAULT_DEPLOYMENT_PATH}.`);
    console.log("Run `just deploy-preprod` to bootstrap 3scrow.");
    return;
  }

  console.log("");
  console.log(formatDeploymentMarkdown(deployment));
  console.log("");

  const { escrow, settings } = await createEscrowClientFromEnv({
    env: env.env,
    deployment,
  });
  const state = await settings.read();
  const deals = await escrow.listDeals();
  console.log(`Protocol paused: ${state.current.paused}`);
  console.log(`Protocol fee:    ${state.current.protocolFeeBps} bps`);
  console.log(`Active deals:    ${deals.length}`);
}

async function listDealsCmd(): Promise<void> {
  const env = requireEnv();
  const deployment = loadEscrowDeployment();
  if (deployment === null) {
    throw new Error(`Deployment file ${DEFAULT_DEPLOYMENT_PATH} not found.`);
  }
  const { escrow } = await createEscrowClientFromEnv({ env, deployment });
  const deals = await escrow.listDeals();
  if (deals.length === 0) {
    console.log("No active escrow deals on-chain.");
    return;
  }
  for (const deal of deals) {
    console.log(
      `${deal.datum.dealId} | ${deal.datum.status.kind} | remaining=${formatStablecoinUnits(deal.remainingStablecoin)} | milestone=${deal.datum.currentMilestone + 1}/${deal.datum.milestones.length}`,
    );
  }
}

async function faucetCmd(decimalAmount: string): Promise<void> {
  const env = requireEnv();
  const amount = parseStablecoinUnits(decimalAmount, 6);
  const { wallet, provider } = await createWalletFromEnv(env);
  const network = await resolveNetwork(env, provider);
  const { built, descriptor } = await mintTestStablecoin({
    provider,
    wallet,
    network,
    amount,
  });
  const txHash = await signAndSubmit(built);
  await waitForTx(provider, txHash, await wallet.getChangeAddress());
  console.log(
    `Minted ${formatStablecoinUnits(amount)} ${descriptor.symbol} (tx ${txHash}).`,
  );
}

async function setPausedCmd(paused: boolean): Promise<void> {
  const env = requireEnv();
  const deployment = loadEscrowDeployment();
  if (deployment === null) {
    throw new Error(`Deployment file ${DEFAULT_DEPLOYMENT_PATH} not found.`);
  }
  const { settings, provider, wallet } = await createEscrowClientFromEnv({
    env,
    deployment,
  });
  const address = await wallet.getChangeAddress();
  const state = await settings.read();
  if (state.current.paused === paused && state.pending === null) {
    console.log(`Protocol is already paused=${paused}.`);
    return;
  }

  let applyAfter: number;
  if (state.pending?.config.paused === paused) {
    applyAfter = state.pending.applyAfter;
  } else {
    const proposal = await settings.proposePaused(paused);
    const txHash = await signAndSubmit(proposal.built);
    console.log(`Proposed paused=${paused} (tx ${txHash}).`);
    await waitForTx(provider, txHash, address);
    applyAfter = proposal.applyAfter;
  }

  console.log(`Waiting until ${new Date(applyAfter).toISOString()} to apply...`);
  await waitUntil(provider, applyAfter);
  const applyTx = await signAndSubmit(await settings.apply());
  await waitForTx(provider, applyTx, address);
  console.log(`Applied paused=${paused} (tx ${applyTx}).`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      await printStatus();
      break;
    case "deploy-preprod": {
      const deployment = await deployPreprod();
      console.log("\n3scrow deployment complete.\n");
      console.log(formatDeploymentMarkdown(deployment));
      break;
    }
    case "list-deals":
      await listDealsCmd();
      break;
    case "faucet":
      await faucetCmd(args[0] ?? "10000");
      break;
    case "pause":
      await setPausedCmd(true);
      break;
    case "unpause":
      await setPausedCmd(false);
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | deploy-preprod | list-deals | faucet [amount] | pause | unpause`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
