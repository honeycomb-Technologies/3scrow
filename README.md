# 3scrow

3scrow holds stablecoin payments in a Cardano escrow vault. A buyer funds a deal, a seller delivers milestones, and either party can open a dispute. The vault pays the agreed recipients and can hold back part of the final payment. Midnight Compact circuits support private deal commitments and sample compliance checks.

**Test environments only.** The public app reads Cardano Preprod. Its balances are test tokens with no cash value. Anyone can inspect the vault without connecting a wallet. Use sample names, terms and files. A signed checkout uses sample credentials proved on a local Midnight devnet. It does not establish anyone's real identity.

## Team

- **Team:** Honeycomb Technologies (`BurgessTG`)
- **Repository:** https://github.com/honeycomb-Technologies/3scrow
- **Live Hosted App (Cardano Preprod):** https://3scrow.honeycomb-tech.workers.dev
- **Business Phase Pitch PDF:** [`docs/3scrow_business_pitch.pdf`](docs/3scrow_business_pitch.pdf)
- **Founder-run pilot:** [Budget, sources and test results](docs/pilot-economics.md) and [editable calculator](docs/3scrow_pilot.xlsx)
- **Event:** Cardano DevX Hackathon (10-15 December 2026)

## Inspect the vault or sign a deal

1. Open the [hosted app](https://3scrow.honeycomb-tech.workers.dev). Choose **Start a deal** to draft terms, or **Browse public vault** to inspect all open Preprod contracts without a wallet. **View vault** opens the script address on Cardanoscan.
2. Select **Connect wallet** with a funded CIP-30 wallet on Cardano Preprod. Preview uses the same network ID, so check the network in the wallet. Keep tADA for deposits, fees and collateral. **Test funds** can mint tUSDCx on Preprod.
3. **My deals** shows contracts matching the wallet's payment key, including commissions and arbiter assignments. A seller connects the wallet named by the buyer. To switch roles, disconnect, select the other account in the wallet and reconnect. **Public vault** always shows the whole vault in read-only mode.
4. As buyer, select **New deal**. Use different payment keys for the buyer, seller and arbiter. Enter the milestones and review the estimated payouts. Sign to create the deal, then fund it after confirmation. The seller marks delivery and the buyer approves release. The app pauses new signatures while a transaction is pending. Use **Sync** to check immediately.
5. For a mutual settlement, choose **Mutual split** and sign. The other party must select the same deal and split, paste the partially signed transaction and review the payouts and fee before co-signing. Use two distinct payment keys. The first signer supplies the wallet inputs and collateral.

**My settlements** lists confirmed payouts for this wallet's deals. **Public settlements** lists payouts for all participants. Both start with the latest eight vault transactions. Select **Load older transactions** to look further back and **Payment breakdown** to see how much each recipient received. Receipts show the original holdback. Current vesting balances reflect later claims. The [transaction archive](#verified-live-preprod-transactions) links to historical checkouts and their individual steps.

A broker can earn an agreed commission. That role cannot approve delivery or decide disputes. The buyer checks delivery. Once inspection expires, the seller can request release. A dispute pauses both routes.

The deployed arbiter uses one member and one signature. The Yaci integration test uses a two-member panel and requires both signatures. The hosted app supports ordinary two-wallet deals and signed test KYC checkouts.

### What Midnight verifies

The [two VESPR checkouts](#verified-live-preprod-transactions) used the same buyer and seller, first without KYC and then with both sample credentials proved on Midnight. VESPR signed the Cardano transactions in both runs. Switching to Lace does not change the KYC checks. A separate two-of-three attestor group authorizes sample KYC and arbiter verdicts. The [1,000 tUSDCx funding](https://preprod.cardanoscan.io/transaction/c5bf075805c2b0f6aedd405f442bfc94a3e4c3e8ad1ef56032af39aaf495bae7) and [final release](https://preprod.cardanoscan.io/transaction/f1c3bc8d20d5fe125494277a513f17583bc11812d3ec2a0966203e91290aacfa) both executed the deployed gate. Cardano verifies signatures. A separate local Midnight Ledger 9 run proves all five Compact circuits, including sample credential membership. These checks use test identities.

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

Use a new JSON destination. The issuer checks the unspent dispute, confirms a Compact verdict on the local ledger and signs the ruling. Keep the private `off-chain/.issuer/` directory for retries. Send only the exported ruling to the designated arbiter. The arbiter must still sign in the wallet. The [dispute specification](spec/3scrow.md#63-dispute-evidence-and-rulings) describes the checks.

## Architecture

These components implement the protocol.

| Package | Role | Key Technologies |
| --- | --- | --- |
| `on-chain/` | Composable Plutus V3 escrow vault, Midnight attestation gate, M-of-N withdraw-0 arbiter, and Preprod `tUSDCx` faucet. | Aiken `v1.1.24`, `contracts-library-aiken v0.2.0`, `aiken-lang/fuzz v3.0.0` |
| `midnight/` | Privacy and compliance engine: depth-4 Merkle ZK-KYC circuits, party-authenticated state commitments, and AES-256-GCM viewing-key envelopes. | Midnight Compact `0.36.1` (lang `0.28.0`), `@midnight-ntwrk/compact-runtime 0.21.0`, `@noble/hashes`, `@noble/curves` |
| `off-chain/` | Browser-safe MeshJS v2 SDK, `ContractsLibrary` wrappers (`settings`, `smart_wallet`, `vesting`, `authorization`), Preprod deployer, and Yaci DevKit E2E tests. | `@meshsdk/core 2.0.1`, `@contracts-library/meshjs 0.2.0`, Vitest |
| `frontend/` | Institutional Preprod dApp with CIP-30 wallet connect, runtime Demeter/Blockfrost/Koios key support, Dispute Room, Privacy Inspector, and `tUSDCx` faucet. | Vite 6, React, TypeScript, Tailwind CSS |
| `devnet/` | Local ephemeral Yaci DevKit integration harness generated by `cardano-init`. | `@bloxbean/yaci-devkit 0.12.0` |
| `spec/` | Normative v0.2.0 protocol specification and 10-threat security model (`spec/3scrow.md`). | Markdown |

### How 3scrow Composes ContractsLibrary (`v0.2.0`)

3scrow directly implements the pluggable `Credential` escrow architecture explored in `input-output-hk/contracts-library` Issue #6 while adhering strictly to `docs/ARCHITECTURE.md` §1.1 (no total input/output count assertions, no exact signatory equality):

1. **`contracts_library/authorization` (`is_authorized`):** Every role (`buyer`, `seller`, `arbiter`, `midnight_gate`) is a pluggable `Credential` (`VerificationKey` or withdraw-0 `Script`).
2. **`contracts_library/withdraw_zero` (`accept_registration`):** Governs Conway-era stake-credential registration on both `midnight_gate.ak` and `multisig_arbiter.ak`.
3. **`contracts_library/settings` (`settings_typed` + `get_settings_datum`):** Governs protocol pause state, fee rate, spendable fee collector, allowlisted stablecoins (`USDCx` + `tUSDCx`), `midnight_gate`, dispute timeout, and `vesting_script_hash` with a timelocked propose/apply flow. `CreateDeal` snapshots these fields into `EscrowDatum` so active deals remain immutable and immune to retroactive governance changes.
4. **`contracts_library/smart_wallet` (`checks.members_signed` + `ManagedSmartWallet`):** `multisig_arbiter.ak` delegates M-of-N withdraw-0 arbitration directly to `contracts_library/smart_wallet/checks.members_signed`, while `ManagedSmartWallet` operates the governed Protocol Fee Treasury receiving swept fees from the spendable collector address.
5. **`contracts_library/vesting` (`VestingDatum`, `lockParts`, `claimParts`, `cancelParts`):** Optional post-close indemnity holdbacks (0% to 50%) lock atomically into a `Linear Vesting` UTxO in the same `ApproveFinal` or `AutoRelease` transaction, guarded by instance-count anti-double-satisfaction checks.

### Security Hardening (`v0.2.0`)

- **Anti-double-satisfaction:** Unique `PayoutTag` inline datums on every immediate payout plus instance-count preservation (`matching_vesting_outputs >= k`) on batched `Linear Vesting` holdbacks.
- **Bounded validity windows:** 30-minute maximum finite transaction window (`max_tx_window_ms = 1_800_000`) on all timestamped transitions to prevent unbounded holdback locks or timeout deadlocks.
- **Per-milestone monotonic deadlines:** Each milestone carries its own deadline (`1..=10`), preventing milestone-0 inspection delays from breaking later milestones.
- **CIP-33 reference scripts:** `escrow_vault`, `midnight_gate`, and `multisig_arbiter` deploy as CIP-33 reference scripts at a spendable holder address so complex KYC and dispute transactions remain around 2 KB.
- **Fair arbiter-timeout fallback:** `Disputed` records `was_delivered`. If the arbiter is absent past `dispute_timeout_ms`, undelivered deals refund 100% to Buyer and delivered deals split 50/50 (callable by either party).
- **Midnight Compact circuit authentication:** `escrow_privacy.compact` verifies a depth-4 Merkle inclusion proof against `issuerRoot`, authenticates Buyer/Seller/Arbiter secrets against committed party hashes, and locks evidence after verdict submission.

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

Use **Provider settings** to supply a Preprod Demeter or Blockfrost key. For local development you can also copy [frontend/.env.example](frontend/.env.example) to `frontend/.env.local` and select a provider there.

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

Verified Midnight Ledger 9 standalone devnet proof log ([`midnight/deployments/devnet.json`](midnight/deployments/devnet.json)):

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

## Cardano Preprod deployment

Live deployment manifest: [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json) (mirrored to [`frontend/public/preprod.deployment.json`](frontend/public/preprod.deployment.json)).

### Deployed validators, policies, and addresses

| Component | Script hash / policy ID | Preprod address / reward address | CIP-33 reference script / proof tx |
| --- | --- | --- | --- |
| `escrow_vault` (parameterized) | `2c0e2e9a0018fa2d7f003e59e0b1eb9ea424d93d1da40d0738591bdf` | [`addr_test1wqkqut56qqv05ttlqql9nc93aw02gfxe85w6grg88pv3hhcm3epmj`](https://preprod.cardanoscan.io/address/addr_test1wqkqut56qqv05ttlqql9nc93aw02gfxe85w6grg88pv3hhcm3epmj) | Ref UTxO [`6e4d2799...ca6be5#0`](https://preprod.cardanoscan.io/transaction/6e4d27997dd1c9cc66f3a261cde6aaed75d66d6d6f967a701335477253ca6be5) |
| `midnight_gate` (2-of-3 Ed25519 withdraw-0) | `7c7986adeae1622b0507881bde5034c90268b0bf70a191e5831d2cd5` | [`stake_test17p78np4datsky2c9q7yphhjsxnysy69shac2ry09svwje4gzj9t7a`](https://preprod.cardanoscan.io/stakeKey/stake_test17p78np4datsky2c9q7yphhjsxnysy69shac2ry09svwje4gzj9t7a) | Registered [`6b3416e7...10a56`](https://preprod.cardanoscan.io/transaction/6b3416e7cd505ed425a79e618d99a4551e5fbf3b4de400ca1dae1bf763c10a56), Ref UTxO [`ff75918c...a277#0`](https://preprod.cardanoscan.io/transaction/ff75918cb5a5f24e5361c4029e7acb8f805a734ea3bd5e72ad87832fbaeca277) |
| `multisig_arbiter` (withdraw-0) | `084a0f0f91f2d9cadb7aaee174a6308c036ec04f4e3eed6f05433d6d` | [`stake_test17qyy5rc0j8ednjkm02hwza9xxzxqxmkqfa8ramt0q4pn6mg065qlf`](https://preprod.cardanoscan.io/stakeKey/stake_test17qyy5rc0j8ednjkm02hwza9xxzxqxmkqfa8ramt0q4pn6mg065qlf) | Registered [`02824cba...0e6c7`](https://preprod.cardanoscan.io/transaction/02824cba3eecfbcdb0cec278828aee79ea7297a91c1f96e046cb717e95a0e6c7), Ref UTxO [`b10c6d16...ed69#0`](https://preprod.cardanoscan.io/transaction/b10c6d169e60933ce30340d590d0b5a0ea076ae3b71f7424e622b7ae557ced69) |
| `ProtocolSettings` (`ContractsLibrary` `settings_typed`, 60s apply delay) | `8eaf590b790e560a769ec895f2aae6f558e2ee5e88ddb032ae42f50d` (token `73657474696e6773`) | [`addr_test1wz827kgt0y89vznknmyftu42um643chwt6ydmvpj4ep02rg9wn284`](https://preprod.cardanoscan.io/address/addr_test1wz827kgt0y89vznknmyftu42um643chwt6ydmvpj4ep02rg9wn284) | Launch [`881f95e6...879f56`](https://preprod.cardanoscan.io/transaction/881f95e6e40d15cf35d45bb46dfe49a31bc1aba34fc119740fe0c969c9879f56) |
| `Linear Vesting` holdback (`ContractsLibrary`) | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | [`addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq`](https://preprod.cardanoscan.io/address/addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq) | Holdback UTxO [`f1c3bc8d...acfa#4`](https://preprod.cardanoscan.io/transaction/f1c3bc8d20d5fe125494277a513f17583bc11812d3ec2a0966203e91290aacfa) |
| Fee Treasury settings (`ContractsLibrary` `SmartWallet`) | `85839de9d8974b9779bea24970650f58d7de0e69c074a17a2b95978a` (token `73657474696e6773`) | [`addr_test1wzzc880fmzt5h9meh63yjur9pavd0hswd8q8fgt69w2e0zsxr0p2z`](https://preprod.cardanoscan.io/address/addr_test1wzzc880fmzt5h9meh63yjur9pavd0hswd8q8fgt69w2e0zsxr0p2z) | Launch [`3eade670...6eba01#0`](https://preprod.cardanoscan.io/transaction/3eade670810363e476e061ae7a70497d11b95f3a7b3d662c97fa2ef4d36eba01) |
| Fee Treasury (`ContractsLibrary` `SmartWallet`) | `658140dabe0e4e3a0d7c8099d1283f8f8b00e8a8ff27571d7174db42` (token `337363726f772d7472656173757279`) | [`addr_test1wpjczsx6hc8yuwsd0jqfn5fg878ckq8g4rljw4caw96dkssl5cs77`](https://preprod.cardanoscan.io/address/addr_test1wpjczsx6hc8yuwsd0jqfn5fg878ckq8g4rljw4caw96dkssl5cs77) | Mint [`d3efc823...f4410`](https://preprod.cardanoscan.io/transaction/d3efc823ae0bd695fdfcbcf923a8ee3edde8b847491f084ee32c455903ef4410), Sweep [`87d97c65...4b3dbe`](https://preprod.cardanoscan.io/transaction/87d97c6556aaab587decd1b96f226b87c024250fc5ceb7a22c66ecbd0e4b3dbe) |
| Spendable Fee Collector | Key hash `c7bbc4b010ea315f765b5a761de0ba81f6db395c59b2c892e6132ee5` | [`addr_test1qrrmh39szr4rzhmktdd8v80qh2qldkeet3vm9jyjucfjaeg5wfxyt0tm8cltls9hluux8yt0y5uewveq80zdm7rhazjqynxl6z`](https://preprod.cardanoscan.io/address/addr_test1qrrmh39szr4rzhmktdd8v80qh2qldkeet3vm9jyjucfjaeg5wfxyt0tm8cltls9hluux8yt0y5uewveq80zdm7rhazjqynxl6z) | Collects `PayoutTag` fees before treasury sweep |
| CIP-33 Reference Script Holder | Key credential (HD account 1) | [`addr_test1qqljsnqcuuhj859h66yctrulhjqqwwn8apu3qkephwzyxs372wd26ufx9t7su26qxtjaum6jwmjmyfmw0zvx59hpc84qhm6z6t`](https://preprod.cardanoscan.io/address/addr_test1qqljsnqcuuhj859h66yctrulhjqqwwn8apu3qkephwzyxs372wd26ufx9t7su26qxtjaum6jwmjmyfmw0zvx59hpc84qhm6z6t) | Holds all 3 CIP-33 reference scripts |
| `test_stablecoin` (`tUSDCx`, 6 decimals) | [`8f8c28a5d79c3e71bc10584827486ffc6282dfa2e4791d73b27dcfb7`](https://preprod.cardanoscan.io/tokenPolicy/8f8c28a5d79c3e71bc10584827486ffc6282dfa2e4791d73b27dcfb7) (asset hex `745553444378`) | Allowlisted in `ProtocolSettings` | Faucet mint [`14a74cb4...18d1d`](https://preprod.cardanoscan.io/transaction/14a74cb4a8c33be0eed9a9ee58e7bdc851326b4c91d6d7c398688e3ad7c18d1d) |
| Official Preprod `USDCx` (Circle xReserve) | [`31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66`](https://preprod.cardanoscan.io/tokenPolicy/31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66) (asset hex `5553444378`) | Allowlisted in `ProtocolSettings` | Native Circle xReserve Preprod asset |

Unparameterized blueprint validator hashes (`blueprint/plutus.json`): `escrow_vault` `f37fa79d31ebdc0d1edbac2c284cb6c9df98cf3726725b72bd345877`, `midnight_gate` `dbdcedefd1da058a8b952f81c26ba2c220a7f5a7eda00abf610a49f2`, `multisig_arbiter` `f4703314146031df81f07d5f94281b0e111b59472dc8e477f37515c4`.

### Verified live Preprod transactions

**VESPR checkout with Midnight KYC, 11 December 2026 Pacific time.** Two VESPR wallets signed on the public website. Deal `14ff027db72a0bdd2657cc37ec80dbcd44512f3e4101490844cb6b0cce58aac4` locked 5 tUSDCx. Cardano checked the buyer's two attestor signatures at funding and again at release. The seller recorded delivery and the buyer approved it. The release burned the beacon and paid 4.98 tUSDCx to the seller and 0.02 tUSDCx to the protocol. Each token output also carried 2 tADA. A separate output returned the 5 tADA deposit. The buyer and fee collector shared an address with distinct payout tags. Network fees totaled 2.115539 tADA.

| Action | Wallet | Block | Fee in tADA |
| --- | --- | ---: | ---: |
| Create | Buyer | [5519380](https://preprod.cardanoscan.io/transaction/09a47905922f447a5977025455dc866f9af72b16289665013b88344d72763d3e) | 0.472983 |
| Fund with KYC | Buyer | [5519383](https://preprod.cardanoscan.io/transaction/3a31c88714a9f2fe8b4c5363f23d3cb5afbc1017c16f3960d10da56a86508542) | 0.593797 |
| Deliver | Seller | [5519401](https://preprod.cardanoscan.io/transaction/a3e3212ad7f1effc7e5f61bcadead50e1edd2a357567bff0ae2155ff098e1ed4) | 0.470243 |
| Release with KYC | Buyer | [5519403](https://preprod.cardanoscan.io/transaction/4a0c322498a3caa1b56e6e2c6ec702d0db493fa6f0c419724e184988291af7db) | 0.578516 |

The [archived receipt](off-chain/deployments/vespr-kyc.json) pairs the signed public checkout with the confirmed Cardano results. The plan's `seed` is a public transaction hash and output index, already spent at creation. The sample terms, proof references and signatures are public. The archive cannot create another deal.

After `just build`, run the read-only check below from the repository root. It needs no wallet or local secrets. It uses the hosted Preprod proxy to check each transaction's inclusion and script results. It reads the signed transaction bodies to check payment signatures, inputs, fees, the beacon mint and burn, both KYC withdrawals, delivery, and tagged payouts. It compares the result with the archive.

```bash
node off-chain/scripts/verify-kyc-checkout.mjs
```

The local Midnight Ledger 9 indexer recorded deployment at block 9628, the terms commitment at 9631, the buyer proof at 9635 and the seller proof at 9639. Both sample credentials passed. One test issuer controlled the signing keys. Cardano verified the signed attestation. The local proof history requires the original devnet database. With that database online, check the four contract snapshots with the following command.

```bash
node midnight/scripts/verify-checkout.mjs off-chain/deployments/vespr-kyc.json
```

**VESPR Preprod checkout, 11 December 2026 Pacific time.** Two VESPR wallets signed on the public website with KYC off. Deal `d8126b6026cd13eeb1f316badf093b062d95395145ac34792ec35618f9b1524c` locked 5 tUSDCx. The seller received 4.98 tUSDCx, the protocol received 0.02 tUSDCx and the buyer recovered the 5 tADA deposit. The protocol fee and buyer refund went to the same address under separate payout tags. The four transactions cost 1.865153 tADA in network fees.

| Action | Wallet | Block | Fee in tADA |
| --- | --- | ---: | ---: |
| Create | Buyer | [5519204](https://preprod.cardanoscan.io/transaction/925ecffebb0c9c919416e7ace7bddef0d4f79f51746317b87c8e6339a72002ba) | 0.474567 |
| Fund | Buyer | [5519212](https://preprod.cardanoscan.io/transaction/ef7084f74a01442416bdd7143e8c06dce9fd1225b7f333b4cebc15ac514a591a) | 0.469108 |
| Deliver | Seller | [5519219](https://preprod.cardanoscan.io/transaction/561afa0b386c20655a017df09c9c0b1afeb189fcffbf3758397e68c667e32c2e) | 0.470653 |
| Release | Buyer | [5519225](https://preprod.cardanoscan.io/transaction/277f9c8d836c5efa348d9a0a1c06ec56b037225e1be348feb65cf0deb1ba778a) | 0.450825 |

**Mesh browser adapter check, 11 December 2026 Pacific time.** Two project-controlled Mesh wallet accounts signed through a local CIP-30 adapter in Chromium. The buyer [created the deal](https://preprod.cardanoscan.io/transaction/bc3ae8b35b88d47eefe91ef2d86dcf4d3ef5aac97d4bd30793b283cf61ff592b) and [funded 25 tUSDCx](https://preprod.cardanoscan.io/transaction/bcf53b56c4ccf8866710d961ed4b17d6998b5b857f937aadc3f6a1515d6f17d1). The seller reviewed and co-signed the [50/50 settlement](https://preprod.cardanoscan.io/transaction/ee8862a79a3a6a0618916650f0beaba3701e3c1a698d75b889754112c1b8c10a). The confirmed outputs paid 12.50 to the buyer, 12.45 to the seller and 0.05 to the protocol. The buyer and fee collector used the same address with distinct payout tags. The transaction burned the deal beacon. The three transactions cost 1.402315 tADA in network fees.

1. **Completed full lifecycle (Deal 1, `1,000 tUSDCx`, 2% broker, 20% 7-day holdback, Midnight KYC):** Deal ID `c2a2e32b2f1a061dd3013796a5e1cdf15161669fe77f91dbde260a8796614152`.
   - Create deal: [`c7a52ad76a492d4c536a36492d0a08e45ffe916f94e861d49f084c643c909a0a`](https://preprod.cardanoscan.io/transaction/c7a52ad76a492d4c536a36492d0a08e45ffe916f94e861d49f084c643c909a0a)
   - Fund escrow (`midnight_gate` withdraw-0 KYC): [`c5bf075805c2b0f6aedd405f442bfc94a3e4c3e8ad1ef56032af39aaf495bae7`](https://preprod.cardanoscan.io/transaction/c5bf075805c2b0f6aedd405f442bfc94a3e4c3e8ad1ef56032af39aaf495bae7)
   - Mark delivered (seller commitment): [`a46c116971550301c01306aa1d6e2f991ffd5616c0c02e2654af54bb58c4b310`](https://preprod.cardanoscan.io/transaction/a46c116971550301c01306aa1d6e2f991ffd5616c0c02e2654af54bb58c4b310)
   - Approve final (atomic payout split + `195.20 tUSDCx` `Linear Vesting` holdback at `#4` + beacon NFT burn): [`f1c3bc8d20d5fe125494277a513f17583bc11812d3ec2a0966203e91290aacfa`](https://preprod.cardanoscan.io/transaction/f1c3bc8d20d5fe125494277a513f17583bc11812d3ec2a0966203e91290aacfa)
   - Seller `Linear Vesting` holdback `Claim` (accrued `tUSDCx` withdrawal): [`1f5651f1eb213c7a091fa522c9b8adca6804cc2af70d97962e0b129e33e6f395`](https://preprod.cardanoscan.io/transaction/1f5651f1eb213c7a091fa522c9b8adca6804cc2af70d97962e0b129e33e6f395)
   - Sweep `4.00 tUSDCx` protocol fee into `SmartWallet` treasury: [`87d97c6556aaab587decd1b96f226b87c024250fc5ceb7a22c66ecbd0e4b3dbe`](https://preprod.cardanoscan.io/transaction/87d97c6556aaab587decd1b96f226b87c024250fc5ceb7a22c66ecbd0e4b3dbe)
   - Governed `SmartWallet` treasury `Spend` (`1.00 tUSDCx` withdrawal): [`a41fd154fc918cf7b51cb0de72f8676f799712a5d527580026a868f225db0158`](https://preprod.cardanoscan.io/transaction/a41fd154fc918cf7b51cb0de72f8676f799712a5d527580026a868f225db0158)
2. **Unfunded cancellation proof (`CancelUnfunded` + beacon burn + buyer min-ADA return):** Deal ID `facf01374317a9225f54f13966d86ad9fa94b1ea1f05d14c0bb6ac68317dc6b7`.
   - Create draft: [`05306ffe6419a1fb45059032fe8369353bcc0b9e51834b7021d2b2b41b5b82c6`](https://preprod.cardanoscan.io/transaction/05306ffe6419a1fb45059032fe8369353bcc0b9e51834b7021d2b2b41b5b82c6)
   - Cancel unfunded: [`127591715dce1d0ca32bc34dd0019edb23539be81b3bc266cf80937989623539`](https://preprod.cardanoscan.io/transaction/127591715dce1d0ca32bc34dd0019edb23539be81b3bc266cf80937989623539)
3. **Two-milestone deal (funded on Preprod, `6,000 tUSDCx`, 2.5% broker, 20% holdback, Midnight KYC):** Deal ID `b9200b3a712bd8738ee490367f8343782d4c791b426854b8a1598e2680190574`.
   - Create deal: [`d3eb143b1e76f4c12bef2c07f45285faa43c8036267774fbf5b690a8f68354cf`](https://preprod.cardanoscan.io/transaction/d3eb143b1e76f4c12bef2c07f45285faa43c8036267774fbf5b690a8f68354cf)
   - Fund escrow (`midnight_gate` withdraw-0 KYC): [`5d7d3145e90910c6179e7e2a16c0b815dcbb280b0f7f502c34193e34b038e4d0`](https://preprod.cardanoscan.io/transaction/5d7d3145e90910c6179e7e2a16c0b815dcbb280b0f7f502c34193e34b038e4d0)
4. **Multi-milestone release + `AutoRelease` (Deal 3, `500 tUSDCx`, 1.5% broker, Midnight KYC):** Deal ID `1951726d98e117e29f9724aabe0f07d38d397f4505a6398e1049df6574b64dc5`.
   - Approve intermediate milestone M0 (`ApproveMilestone`): [`55aac3afc4c4bcc90853c22b5c25538bb1eafdf8db989086283b67e295945dfd`](https://preprod.cardanoscan.io/transaction/55aac3afc4c4bcc90853c22b5c25538bb1eafdf8db989086283b67e295945dfd)
   - Mark final milestone M1 delivered: [`6a5f20174bf36d1989825ab1c6ca2c27f1cd2e3b67e117eda27dda2fe5bb9cd1`](https://preprod.cardanoscan.io/transaction/6a5f20174bf36d1989825ab1c6ca2c27f1cd2e3b67e117eda27dda2fe5bb9cd1)
   - Seller `AutoRelease` after inspection window elapsed: [`6a7264238ad848f23d7eb92740333e58f7d58b4af579e019c188c0b5f2b5a73b`](https://preprod.cardanoscan.io/transaction/6a7264238ad848f23d7eb92740333e58f7d58b4af579e019c188c0b5f2b5a73b)
5. **Multisig dispute arbitration (`RaiseDispute` + `ResolveDispute` via `multisig_arbiter` withdraw-0 and `midnight_gate` verdict attestation, Deal 4, `400 tUSDCx`, 25% Buyer / 75% Seller):** Deal ID `a10cd67c8e947f9cea8a7e8664807390736ef100c0ed09e1529bfe4a60b6a1ec`.
   - Fund escrow: [`5db54cc6417eac5e166ee28f4e05fd65e5fdfdb89309547e36fa932c5b09b21b`](https://preprod.cardanoscan.io/transaction/5db54cc6417eac5e166ee28f4e05fd65e5fdfdb89309547e36fa932c5b09b21b)
   - Raise dispute (sealed Midnight evidence root): [`92975bcfa1caf114011a73912efe9aec8d3eb7db0e9195642a9f0ee89c5b5027`](https://preprod.cardanoscan.io/transaction/92975bcfa1caf114011a73912efe9aec8d3eb7db0e9195642a9f0ee89c5b5027)
   - Resolve dispute (`multisig_arbiter` + `midnight_gate` `actionCode=3`): [`e04a74a2c1323f59eb399beaa803a12aa053c3cc8e9c674e3f26c30c13471a9c`](https://preprod.cardanoscan.io/transaction/e04a74a2c1323f59eb399beaa803a12aa053c3cc8e9c674e3f26c30c13471a9c)
6. **Two-party bilateral co-signed split (`MutualOverride` via MeshJS `fromCbor` partial-CBOR handoff, Deal 5, `200 tUSDCx`, 50/50 split):** Deal ID `e697e62611ed2db80dd0e99dae94a521be4c511a240507d276a60613d1224fb1`.
   - Create deal: [`74b919d225756990a8ce3991e7dd66603616268b2d7484000e2341be37d7dc8f`](https://preprod.cardanoscan.io/transaction/74b919d225756990a8ce3991e7dd66603616268b2d7484000e2341be37d7dc8f)
   - Fund escrow: [`bf2dee3ba8a1bdf228e8d44ff203246f4098dbd72de2c8bebfd7372779904f65`](https://preprod.cardanoscan.io/transaction/bf2dee3ba8a1bdf228e8d44ff203246f4098dbd72de2c8bebfd7372779904f65)
   - Co-signed `MutualOverride`: [`d66c94479084b30ae2e2cf179cd4890037d0c6cd1ecc1223148d13715d9c5c9a`](https://preprod.cardanoscan.io/transaction/d66c94479084b30ae2e2cf179cd4890037d0c6cd1ecc1223148d13715d9c5c9a)
7. **Missed-deadline buyer refund (`TimeoutRefund`, Deal 6, `150 tUSDCx`, 100% buyer recovery):** Deal ID `14ea0ca3702f1a9b2367790e22ed6259d7910a226524fa1be5b1fce8aa194114`.
   - Fund escrow: [`dcab1273ce3460ae88a00383531b51a5a63f38e02edc7da6aa00c23920b46f31`](https://preprod.cardanoscan.io/transaction/dcab1273ce3460ae88a00383531b51a5a63f38e02edc7da6aa00c23920b46f31)
   - Timeout refund: [`89a23e449f94bec8e5670ab246e830c6dcfe98c144ebf01368e11de484bb6d59`](https://preprod.cardanoscan.io/transaction/89a23e449f94bec8e5670ab246e830c6dcfe98c144ebf01368e11de484bb6d59)

`ArbiterTimeoutFallback` uses a 7-day `disputeTimeoutMs` in live Preprod `ProtocolSettings` and is verified across the Aiken unit/fuzz suite and the ephemeral Yaci DevKit E2E suite. The live transaction list above does not include this transition.

## Open-Source Components and Attribution

Per Hackathon Rule 5, the following pre-existing open-source packages and tools are used as dependencies (all 3scrow validators, Compact circuits, off-chain builders, tests, and frontend are original hackathon code):

- `input-output-hk/cardano-init` (`v0.6.1`): initial monorepo scaffold and Yaci DevKit harness.
- `input-output-hk/contracts-library-aiken` (`v0.2.0`) and `@contracts-library/meshjs` (`v0.2.0`): `authorization`, `withdraw_zero`, `settings`, `smart_wallet`, and `vesting` primitives.
- `aiken-lang/stdlib` (`v4.0.0`) and `aiken-lang/fuzz` (`v3.0.0`): Aiken standard library and property-testing framework.
- `@meshsdk/core` (`2.0.1`), `@bloxbean/yaci-devkit` (`0.12.0`), `@midnight-ntwrk/compact-runtime` (`0.21.0`), `@noble/hashes`, `@noble/curves`, React, Vite, Tailwind CSS, Lucide Icons and Playwright Core.
