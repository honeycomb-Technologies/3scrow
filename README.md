# 3scrow

[Open 3scrow on Cardano Preprod](https://3scrow.honeycomb-tech.workers.dev/) · [Business pitch (PDF)](docs/3scrow_business_pitch.pdf) · [View payment records](docs/preprod.md)

You’ve agreed on a price for a domain. The seller wants to see the money before handing it over. The buyer wants to see the domain in their account before paying the seller.

**3scrow holds the payment on Cardano while the domain changes hands.** The seller can see the funds in escrow. The buyer checks the transfer at their registrar and approves the payout. You can also split a larger job into milestones and pay as each one is delivered.

Built by **Honeycomb Technologies** (`BurgessTG`) for the AlwaysTrue Cardano DevX Hackathon.

## Try it without a wallet

Open the app and choose **Browse public vault**. Under **Public settlements**, open **Payment breakdown** to see who got paid. Use **Load older transactions** to look further back.

The app reads confirmed Cardano Preprod transactions. The balances are test assets with no cash value. Use fictional terms and sample files. Keep real domains and money out of the trial.

## Make a deal

1. **Agree on the terms.** Decide what counts as delivery, how long the buyer has to inspect it and who will handle a dispute. A broker is optional. They can earn a commission but cannot approve delivery or decide a dispute.
2. **Fund the deal.** Connect a funded Cardano Preprod wallet that supports CIP-30. The buyer selects **New deal**, enters the seller’s address and reviews the payouts. They sign once to create the deal and again to fund it. Keep tADA for the deposit, fees and collateral. Use **Test funds** to get tUSDCx.
3. **Deliver and check.** The seller checks the balance in **My deals** with the wallet named in the agreement. After the simulated transfer, they select **Mark delivered**. The buyer reviews the delivery and approves release. After the inspection window, the seller can request payment.

**If something goes wrong**, either party can open a dispute before payout. That freezes the remaining funds. The parties can agree on a split, use the designated arbiter or follow the timeout rules. [Set up arbitration before funding](docs/guide.md#open-or-settle-a-dispute).

**Optional identity checks** use sample credentials on a local Midnight network. Cardano checks signatures from two of three designated signers. [Signed checkouts](docs/guide.md#use-a-signed-test-kyc-checkout) demonstrate the process without verifying anyone’s real identity.

## Verified live Preprod transactions

In [one 1,000 tUSDCx release](https://preprod.cardanoscan.io/transaction/f1c3bc8d20d5fe125494277a513f17583bc11812d3ec2a0966203e91290aacfa), the seller received 780.80 immediately and another 195.20 was set to unlock over seven days. The broker earned 20.00. The 3scrow fee was 4.00 (0.40%).

[See the transaction history](docs/preprod.md) for the complete payout, two browser checkouts, refunds and disputes. The [pilot budget](docs/pilot-economics.md) and [editable calculator](docs/3scrow_pilot.xlsx) show what a paid service could cost.

## Run locally

Install Aiken 1.1.24, Compact 0.36.1, Node.js 22.13 or later, npm and just. Start the app from the repository root.

```bash
just frontend
```

Open the URL printed by Vite. The default Koios connection needs no API key. To use Demeter or Blockfrost, open **Provider settings** or copy [frontend/.env.example](frontend/.env.example) to `frontend/.env.local`. Use disposable credentials. Local builds can expose `VITE_*` values.

Run the full suite with Yaci DevKit installed.

```bash
just build && CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

[Setup and troubleshooting](docs/guide.md) · [Protocol specification](spec/3scrow.md) · [Midnight proof records](midnight/deployments/devnet.json)

## Cardano Preprod deployment

[Deployment manifest](off-chain/deployments/preprod.json) · [Frontend copy](frontend/public/preprod.deployment.json)

<details>
<summary>Deployed validators, addresses, policy IDs and reference scripts</summary>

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

</details>

## Open-source components and attribution

We started with the [cardano-init scaffold](https://github.com/honeycomb-Technologies/3scrow/commit/a49b609649a0d95ada985948000360f0c7c8809d) and built the escrow validators, Compact circuits, transaction builders, tests and frontend during the hackathon.

<details>
<summary>Libraries and tools</summary>

- `input-output-hk/cardano-init` (`v0.6.1`) for the initial monorepo scaffold and Yaci DevKit harness.
- `input-output-hk/contracts-library-aiken` (`v0.2.0`) and `@contracts-library/meshjs` (`v0.2.0`) for `authorization`, `withdraw_zero`, `settings`, `smart_wallet`, and `vesting` primitives.
- `aiken-lang/stdlib` (`v4.0.0`) and `aiken-lang/fuzz` (`v3.0.0`) for Aiken standard library and property-testing framework.
- `@meshsdk/core` (`2.0.1`), `@bloxbean/yaci-devkit` (`0.12.0`), `@midnight-ntwrk/compact-runtime` (`0.21.0`), `@noble/hashes`, `@noble/curves`, React, Vite, Tailwind CSS, Lucide Icons and Playwright Core.

</details>
