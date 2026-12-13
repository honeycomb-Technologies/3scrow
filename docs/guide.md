# Using and running 3scrow

[Project overview](../README.md) · [Preprod transactions](preprod.md) · [Protocol specification](../spec/3scrow.md)

Use sample information and Preprod wallets only. Run commands from the repository root.

- [Sign a deal](#inspect-the-vault-or-sign-a-deal), [use a signed checkout](#use-a-signed-test-kyc-checkout) or [open a dispute](#open-or-settle-a-dispute)
- [Issue a checkout](#issue-a-signed-checkout-locally) or [prepare a ruling](#issue-a-dispute-ruling-locally)
- [Build and test](#quick-start), [run the frontend](#run-the-frontend) or [deploy to Preprod](#deploy-to-cardano-preprod)
- [Explore the architecture](#architecture)

## Inspect the vault or sign a deal

1. Open the [hosted app](https://3scrow.honeycomb-tech.workers.dev). Choose **Start a deal** to draft terms, or **Browse public vault** to inspect all open Preprod contracts without a wallet. **View vault** opens the script address on Cardanoscan.
2. Select **Connect wallet** with a funded CIP-30 wallet on Cardano Preprod. Preview uses the same network ID, so check the network in the wallet. Keep tADA for deposits, fees and collateral. **Test funds** can mint tUSDCx on Preprod.
3. **My deals** shows contracts matching the wallet's payment key, including commissions and arbiter assignments. A seller connects the wallet named by the buyer. To switch roles, disconnect, select the other account in the wallet and reconnect. **Public vault** always shows the whole vault in read-only mode.
4. As buyer, select **New deal**. Use different payment keys for the buyer, seller and arbiter. Enter the milestones and review the estimated payouts. Sign to create the deal, then fund it after confirmation. The seller marks delivery and the buyer approves release. The app pauses new signatures while a transaction is pending. Use **Sync** to check immediately.
5. For a mutual settlement, choose **Mutual split** and sign. The other party must select the same deal and split, paste the partially signed transaction and review the payouts and fee before co-signing. Use two distinct payment keys. The first signer supplies the wallet inputs and collateral.

**My settlements** lists confirmed payouts for this wallet's deals. **Public settlements** lists payouts for all participants. Both start with the latest eight vault transactions. Select **Load older transactions** to look further back and **Payment breakdown** to see how much each recipient received. Receipts show the original holdback. Current vesting balances reflect later claims. The [transaction archive](preprod.md) links to historical checkouts and their individual steps.

A broker can earn an agreed commission. That role cannot approve delivery or decide disputes. The buyer checks delivery. Once inspection expires, the seller can request release. A dispute pauses both routes.

The deployed arbiter uses one member and one signature. The Yaci integration test uses a two-member panel and requires both signatures. The hosted app supports ordinary two-wallet deals and signed test KYC checkouts.

### What Midnight verifies

For a deal that requires identity checks, the issuer proves that both sample credentials belong to an approved list on a local Midnight network. Two of three attestors sign the result. Cardano checks those signatures when the buyer funds the deal and again at release. Changing Cardano wallets does not change the credential checks.

The [two browser checkouts](preprod.md) used the same wallets, first without KYC and then with sample credentials. The [1,000 tUSDCx funding](https://preprod.cardanoscan.io/transaction/c5bf075805c2b0f6aedd405f442bfc94a3e4c3e8ad1ef56032af39aaf495bae7) and [final release](https://preprod.cardanoscan.io/transaction/f1c3bc8d20d5fe125494277a513f17583bc11812d3ec2a0966203e91290aacfa) also used the deployed signature check. A separate local Midnight Ledger 9 run covers all five Compact circuits.

The public build excludes the matching signing material. The issuer runs both sample credential checks locally and signs a checkout for one specific deal. The website checks those signatures against the deployed public keys. No wallet recovery phrase, private credential or attestor key belongs in the checkout file.

### Use a signed test KYC checkout

1. Connect the buyer's Preprod wallet. Select **New deal**, then **Import KYC checkout** and choose the signed JSON from the issuer. The browser checks the file locally.
2. Review the fixed addresses, tUSDCx amount, delivery deadline and fees. KYC stays checked. Select **Create deal on Preprod** to review the refundable 5 tADA deposit and network fee in the wallet.
3. After confirmation, open the deal and select **Fund with KYC**. Switch to the seller to **Mark delivered**. Switch back to the buyer to **Approve final release**. Each step needs a separate wallet signature.
4. Keep the JSON until settlement. To restore access on another browser, import the same file again. If the buyer spends the selected input before creating the deal, request a fresh checkout.

After release, open **My deals** and scroll to **My settlements**. **Privacy** shows the open deals. The signed file contains public test terms and proof references. Either party can open a dispute from their own browser. The website encrypts the statement separately from the checkout.

### Open or settle a dispute

1. Connect the buyer or seller wallet. Open a funded deal and select **Dispute**, before or after the seller marks delivery.
2. Describe the issue. A reference file adds its name, type and fingerprint. Keep the original file.
3. Select **Prepare evidence**. Download the encrypted file and save the recovery code separately. Reopen the file with its code and check the statement before you sign.
4. Select **Open dispute on Preprod** and confirm in the wallet. Once Cardano confirms the dispute, the remaining funds freeze. Share the file and code with the arbiter through separate private channels. Anyone with both can read the statement.

The buyer and seller can co-sign a mutual split in **My deals**. For arbitration, the designated arbiter imports a signed ruling, checks the recipients and signs the payout. If neither path settles the case, either party can sign after the dispute timeout. Preprod currently allows seven days. Before recorded delivery the buyer gets the full balance. After delivery the contract splits the balance equally and deducts fees from the seller's share.

**Before funding**, arrange access to the records needed for arbitration. On an ordinary browser deal, the buyer can save a signed arbitration record in the original browser. This needs wallet message signing and moves no tokens. Save the download and its separate code. For a new signed KYC checkout, retain the original checkout JSON and the issuer's local Midnight ledger. Old checkouts without the original arbiter witness cannot use this issuer for a ruling. Either party can still freeze funds, and the mutual split and timeout remain available.

### Issue a signed checkout locally

The issuer needs the test attestors for this deployment in the private local file described under [Deploy to Cardano Preprod](#deploy-to-cardano-preprod). The checkout command uses only their signing material. It does not require the Cardano mnemonic or a provider key. Use distinct public Preprod addresses. The buyer needs a spare tADA-only input of at least 6 tADA. Both parties need fees and collateral.

Run from the repository root with Node 22.13 or newer. The last argument must be a new JSON path outside the public assets directory. Run the full Halo2 build after a normal build or test run, which skips key generation.

```bash
just build
just -f midnight/Justfile build-zk
just -f midnight/Justfile devnet-up
node off-chain/scripts/issue-kyc-checkout.mjs "$BUYER_ADDRESS" "$SELLER_ADDRESS" 5 /tmp/checkout.json
```

The command reads public Preprod UTxOs, deploys a local Midnight contract and checks its confirmed state after both Halo2 proofs. It issues a single tUSDCx milestone with a seven-day delivery deadline, at least 48 hours for inspection, no broker and no holdback. The local issuer controls both test signatures. Production would need independent custody and a trusted credential issuer. Cardano funds move only after wallet approval.

### Issue a dispute ruling locally

Use the same local issuer and Midnight services as for checkout. Review the encrypted statement and supporting files with the arbiter. Open **Case details for the issuer** to copy the full deal ID and disputed output. Keep the review and recovery codes outside the repository.

Create a private JSON object with these fields. Pass the file on standard input. The first approved split and rationale are final for that deal.

| Field | Value |
|---|---|
| `output` | Exact disputed transaction hash followed by `#` and its output index |
| `buyerBps` | Integer from 0 to 10000. For 25% of the balance after the protocol fee, enter 2500. |
| `rationale` | Private reason for the ruling |
| `evidenceCode` | Recovery code for the encrypted statement |
| `recordCode` | Ordinary deals only. Recovery code for the buyer's signed arbitration record. Omit for signed KYC checkouts. |

```bash
node off-chain/scripts/issue-dispute-ruling.mjs "$DEAL_ID" "$EVIDENCE_FILE" "$CHECKOUT_OR_RECORD" "$NEW_RULING" < "$PRIVATE_REVIEW"
```

Use a new JSON destination. The issuer checks the unspent dispute, confirms a Compact verdict on the local ledger and signs the ruling. Keep the private `off-chain/.issuer/` directory for retries. Send only the exported ruling to the designated arbiter. The arbiter must still sign in the wallet. The [dispute specification](../spec/3scrow.md#63-dispute-evidence-and-rulings) describes the checks.

## Quick Start

### Prerequisites

- `aiken` `v1.1.24`, `just`, `node` >= 22, `npm`
- `@bloxbean/yaci-devkit` `0.12.0` (for local ephemeral devnet E2E tests)
- Midnight `compact` `0.36.1` (for rebuilding `midnight/contracts/escrow_privacy.compact`)

### Build and Test Everything

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

The required-devnet flag makes missing Yaci support a failure. Without that flag the devnet tests can skip. The standalone SDK run skips the integration file until the devnet starts. The last phase runs that file against the ephemeral node.

- Aiken runs 1,014 checks including 900 randomized cases.
- Midnight checks all five Compact circuits, cryptographic vectors, selective disclosure, checkout inputs and verdict recovery.
- MeshJS checks deployment networks, checkout signatures, reference scripts, encrypted statements, arbitration records and verdict authorizations.
- Frontend tests cover settlement discovery, pending confirmations, wallet switches, providers, the Worker proxy, fees, forms, local privacy, deployment parsing, vesting and co-signing.
- Yaci executes Settings launch, a treasury sweep, arbitration, sample KYC, milestone payouts, vesting, cancellation, mutual settlement and both arbiter timeout outcomes.

### Run the frontend

From the repository root, run `just frontend` and open the loopback URL printed by Vite. With no configured provider, the app reads public Koios through `/api/koios/`. Vite and the hosted Worker forward those requests to Koios Preprod without browser credentials. A user-supplied Koios token selects a direct connection, which Koios may block in browsers. Leave the token blank to use the proxy.

Use **Provider settings** to supply a Preprod Demeter or Blockfrost key. For local development you can also copy [frontend/.env.example](../frontend/.env.example) to `frontend/.env.local` and select a provider there.

Use disposable test credentials. Vite embeds local `VITE_*` values in ordinary builds. The app saves provider overrides and private deal records in browser storage. The interface selects the connected role’s viewing key, but all keys for a custom deal share a browser profile. Use separate browser profiles on shared devices. Use the browser that created the deal for private actions. Clearing its storage loses those keys. Older records can lack the witness needed to verify the original terms. A KYC-gated Preprod deal requires matching test attestors.

After building the hosted frontend, run `npm --prefix frontend run test:browser` to check desktop and phone layouts against read-only Preprod data through the public Worker. Append `-- --published` to test the published site. Set `CHROMIUM_PATH` if Chromium is outside `/usr/bin/chromium`.

The browser suite uses read-only wallet adapters backed by public Preprod outputs from both sides of the archived checkout. It verifies personal and public history, the older 1,000 tUSDCx release, missing data, delayed confirmation, KYC availability and wallet errors. It switches between Demeter and public Koios, checks that old balances disappear and recovers an unsaved deal after a simulated outage. It never signs or submits.

### Build the hosted frontend

Run `npm --prefix frontend run build:hosted` after `just build`. It writes `frontend/dist-cf`, the directory used by `frontend/wrangler.jsonc`. This build ignores local environment files and routes Preprod requests through the Worker's `/api/preprod` endpoint. The Worker reads its own `DEMETER_API_KEY` secret. [Cloudflare tracing](https://developers.cloudflare.com/workers/observability/traces/) stays off because the upstream hostname contains that key. Building the assets does not publish them.

To reproduce the published assets, run `just -f midnight/Justfile build-zk` between `just build` and the hosted build. The full Compact build includes public verification key hashes in the generated JavaScript. The fast build leaves that table empty. The issuer generates proofs separately in both cases.

### Optional: Local Midnight Standalone Devnet (Halo2 ZK Proofs)

`just build`, `just test`, and `just frontend` run without Docker. To compile full Halo2 ZKIR prover/verifier keys and execute all five Compact circuits against a local Midnight standalone devnet (`midnight-node:2.1.101` `CFG_PRESET=dev`, `indexer-standalone:4.4.101`, and `proof-server:9.0.2` bound to `127.0.0.1`):

```bash
just -f midnight/Justfile build-zk
just -f midnight/Justfile devnet-up
just -f midnight/Justfile deploy-devnet
```

`devnet-up` waits for the indexer to catch up and the prover to respond. The [indexer](https://docs.midnight.network/nodes/run-an-indexer) uses two node connections. Both point to `ws://midnight-node:9944` on the Compose network. An older configuration left the stake pool client trying to reach its own container and the indexer restarted roughly every 4½ minutes. Run `just -f midnight/Justfile devnet-up` with Docker access to apply the fix to an existing stack. Keep the named volumes to preserve proof history.

Verified Midnight Ledger 9 standalone devnet proof log ([`midnight/deployments/devnet.json`](../midnight/deployments/devnet.json)):

- Contract address: `ea873f28486c055e56a82b7afb2e9b873a5ede9fdcaee3cd974a8425330d451e`
- Deploy tx: `002e988e486965328fb17fc3b6f89b0ba2c43f93d0fea76fd2d5fdf73fa51dacd2`
- `commitDealTerms`: `005debcb5b101c18ccd2f515327d4413b4785ecbc00e31dbb87ea1614359e3ed45`
- `proveCompliance` (depth-4 Merkle Halo2 ZK): `00ab2ab16b0e78e5dade09da0aef8c4f1e42be7a2a62cdf771dd500b5034db4ee3`
- `commitDelivery`: `00d5709f5a16f0611d6dafddee993bce08c768f690d6ec0f0c2d48c44d418eb227`
- `submitDisputeEvidence`: `00418c18a84299ae979ab1c9b1d79165decf182eca0ca6c1b11afd59d80f807a63`
- `commitVerdict`: `00810534d4a3b8d1d3beba6d32ee1c75d1052d7aef7163097de6c0c0bbd7a3f74c`

### Deploy to Cardano Preprod

1. Copy `off-chain/.env.example` to `off-chain/.env.local` and set `DEMETER_API_KEY` (or `BLOCKFROST_PROJECT_ID` / `KOIOS_API_KEY`), `MNEMONIC` (funded Preprod wallet), and `MIDNIGHT_ATTESTOR_SEED`.
2. Run the idempotent Preprod bootstrapper (automatically syncs `off-chain/deployments/preprod.json` to `frontend/public/preprod.deployment.json`):

```bash
just deploy-preprod
```

## Architecture

| Directory | What it does |
| --- | --- |
| `on-chain/` | Aiken validators enforce payouts, check signatures and govern disputes. |
| `midnight/` | Compact circuits commit to terms, check sample credentials and record evidence and verdicts. |
| `off-chain/` | MeshJS builds Cardano transactions and deploys the contracts. |
| `frontend/` | React and Vite provide the wallet, vault, deal and dispute screens. |
| `devnet/` | Yaci DevKit runs a local Cardano network for integration tests. |
| `spec/` | The [protocol specification](../spec/3scrow.md) defines the rules and security assumptions. |

### How 3scrow uses ContractsLibrary v0.2.0

- `authorization` checks a key or script credential for each role. The validators allow extra inputs, outputs and signatures.
- `withdraw_zero` handles stake registration for the Midnight gate and arbiter.
- `settings` manages the pause flag, fee, collector, allowed assets, gate, dispute timeout and vesting script. Each new deal records the terms that apply to it.
- `smart_wallet` checks the required number of arbiter signatures and governs the fee treasury.
- `vesting` lets the parties hold back up to 50% of the seller’s final payout. The same transaction pays the immediate share and locks the remainder.

### What the validators check

- Each immediate payment carries a unique `PayoutTag`. The vault counts matching vesting outputs so one output cannot satisfy two obligations.
- Transactions that depend on time have a finite validity window of at most 30 minutes. Each of the one to ten milestones has its own deadline.
- The vault, gate and arbiter use CIP-33 reference scripts to keep transaction sizes down.
- A dispute records whether the seller marked delivery. The timeout payout depends on that flag.
- The Compact contract checks membership in a depth-four Merkle tree, authenticates the parties against their stored hashes and locks evidence after the verdict.
