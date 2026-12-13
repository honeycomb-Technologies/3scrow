# Verified live Preprod transactions

[Project overview](../README.md) · [Deployed contracts](../README.md#cardano-preprod-deployment) · [Setup guide](guide.md)

These records cover separate deals. All amounts are in Preprod assets with no cash value. Run the verification commands from the repository root.

## Browser checkouts

**VESPR checkout with Midnight KYC, 11 December 2026 Pacific time.** Two VESPR wallets signed on the public website. Deal `14ff027db72a0bdd2657cc37ec80dbcd44512f3e4101490844cb6b0cce58aac4` locked 5 tUSDCx. Cardano checked the buyer's two attestor signatures at funding and again at release. The seller recorded delivery and the buyer approved it. The release burned the beacon and paid 4.98 tUSDCx to the seller and 0.02 tUSDCx to the protocol. Each token output also carried 2 tADA. A separate output returned the 5 tADA deposit. The buyer and fee collector shared an address with distinct payout tags. Network fees totaled 2.115539 tADA.

| Action | Wallet | Block | Fee in tADA |
| --- | --- | ---: | ---: |
| Create | Buyer | [5519380](https://preprod.cardanoscan.io/transaction/09a47905922f447a5977025455dc866f9af72b16289665013b88344d72763d3e) | 0.472983 |
| Fund with KYC | Buyer | [5519383](https://preprod.cardanoscan.io/transaction/3a31c88714a9f2fe8b4c5363f23d3cb5afbc1017c16f3960d10da56a86508542) | 0.593797 |
| Deliver | Seller | [5519401](https://preprod.cardanoscan.io/transaction/a3e3212ad7f1effc7e5f61bcadead50e1edd2a357567bff0ae2155ff098e1ed4) | 0.470243 |
| Release with KYC | Buyer | [5519403](https://preprod.cardanoscan.io/transaction/4a0c322498a3caa1b56e6e2c6ec702d0db493fa6f0c419724e184988291af7db) | 0.578516 |

The [archived receipt](../off-chain/deployments/vespr-kyc.json) pairs the signed public checkout with the confirmed Cardano results. The plan's `seed` is a public transaction hash and output index, already spent at creation. The sample terms, proof references and signatures are public. The archive cannot create another deal.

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

## Contract transactions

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
