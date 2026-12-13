# A 30-day domain escrow pilot

**We would budget $24.30 for one month of hosting.** The founder runs the trial with test tokens and sample credentials. Preprod earns **$0 in cash**. The budget uses US dollar list prices checked on 12 December 2026 UTC. It assumes no payroll or paid identity checks.

The [editable calculator](3scrow_pilot.xlsx) separates the test budget from a possible paid service. Change prices and volumes on **Inputs**. Keep a private copy of **Pilot log** for the 30 exercises. Record test IDs only.

## What we would rent

| Service | One month of planned use | USD |
| --- | --- | ---: |
| [DigitalOcean Basic Droplet](https://www.digitalocean.com/pricing/droplets) | One 2 vCPU, 4 GiB, 80 GiB server for sample proofs, processing one checkout at a time | $24.00 |
| [Demeter Flexible](https://demeter.run/pricing) | One Cardano Preprod Blockfrost port. 100,000 requests at $0.30 per 100,000, with no monthly minimum | $0.30 |
| [Cloudflare Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) | Existing workers.dev address, up to 100,000 dynamic requests per day and 10 ms CPU per invocation. [Static files are free](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/). | $0.00 |
| **Total** | **Before tax, optional backups and overages** | **$24.30** |

**What the server does.** Today the founder runs all Midnight services locally. The rental would run only the prover for synthetic checkouts. The node, indexer and checkout issuer stay on the founder's machine. The issuer would access the prover through a private tunnel bound to loopback. The default hosted app reads Cardano through Cloudflare and Demeter. It only needs the signed checkout file.

**A cheaper trial.** Keeping proofs local leaves $0.30 of budgeted service charges. For scheduled sessions, 30 total rental hours at [$0.03571 per hour](https://www.digitalocean.com/pricing/droplets) would cost $1.07 for compute, or **$1.37 with Demeter**. Count setup and parameter downloads in those hours. [Billing continues until the Droplet is destroyed](https://docs.digitalocean.com/products/droplets/details/pricing/), even when powered off. Only the disposable prover can be recreated between sessions. The local ledger and proof history must persist.

Use the $24.30 full-month estimate to allow unscheduled sessions. In the calculator, change **Inputs C9** to $0 for local proving or $1.07 for the scheduled trial. If the trial needs a 4 vCPU, 8 GiB Droplet at $48, the monthly total rises to $48.30. Workers Paid would add at least $5 per account. Local power, hardware and setup time remain unpriced.

**Traffic measured on 12 December.** The earlier dashboard at [9e9cca3](https://github.com/honeycomb-Technologies/3scrow/blob/9e9cca3e9eb025fcea1c5d84d065b39b396cd003/frontend/scripts/test-browser.mjs) used 28 API requests to load five featured settlements at both desktop and mobile widths. Two visible refreshes made 12 more each, for 52 requests in total. The app refreshes every 90 seconds while visible. These reads exclude signing, submission and confirmation polling.

The current [browser test](../frontend/scripts/test-browser.mjs) also measures a longer history search. Loading the public vault and paging back to the 1,000 tUSDCx release took 68 API requests at each width on 12 December. A visitor who repeats that search on every visit would add 4,800 reads across 120 visits compared with the earlier 28-request baseline.

Allow two ten-minute visits per party per deal. Two parties across 30 deals give 120 visits. Six refreshes each imply `120 × (28 + 6 × 12) = 12,000` reads at the measured rates. The other 88,000 requests allow for wallet actions, public traffic and retries. History, caching and open deals affect usage. Demeter Flexible also limits this port to 20 requests per second. The founder monitors peak traffic, daily requests and Worker CPU and pauses new sessions at the budget or provider limits. There is no automatic spending cap.

## What we measured on Midnight

**Ten consecutive local checkouts passed after the indexer fix.** For each synthetic deal on Ledger 9, the [checkout command](../midnight/scripts/checkout-proof.ts) deployed a contract, committed the terms and proved both credentials. We separately [read back](../midnight/scripts/verify-checkout.mjs) all 40 confirmed ledger states. The node, prover and corrected indexer stayed up throughout. These trials used no Cardano funds or VESPR signatures.

Elapsed time ranged from **88.48 to 96.85 seconds** with a median of **89.64 seconds**. The prover averaged 56.11 CPU seconds per checkout. Its highest resident memory was **1.65 GiB**. Peak combined memory was **3.45 GiB** across the four processes.

| Run | Elapsed | Prover CPU time | Peak prover RSS | Peak combined RSS | Local block at completion |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 96.85 s | 55.47 s | 1,580.7 MiB | 3,164.0 MiB | 10545 |
| 2 | 94.01 s | 54.21 s | 1,605.8 MiB | 3,162.1 MiB | 10561 |
| 3 | 89.48 s | 54.94 s | 1,644.7 MiB | 3,221.4 MiB | 10576 |
| 4 | 88.60 s | 55.51 s | 1,670.1 MiB | 3,278.4 MiB | 10591 |
| 5 | 88.48 s | 56.24 s | 1,641.4 MiB | 3,388.6 MiB | 10606 |
| 6 | 89.88 s | 56.41 s | 1,687.9 MiB | 3,467.3 MiB | 10621 |
| 7 | 88.53 s | 58.50 s | 1,687.1 MiB | 3,497.7 MiB | 10636 |
| 8 | 89.87 s | 58.94 s | 1,689.6 MiB | 3,455.7 MiB | 10651 |
| 9 | 88.59 s | 55.26 s | 1,689.3 MiB | 3,432.1 MiB | 10666 |
| 10 | 89.79 s | 55.66 s | 1,689.4 MiB | 3,534.0 MiB | 10681 |

**How we measured.** The test host had a Ryzen 7 3700X and 32 GiB RAM. We timed one checkout at a time with proof server 9.0.2 already warm. Elapsed time includes ledger waits and the checkout's final state check. It excludes the separate readback. Every 100 ms we summed the resident memory (RSS) of the prover, node, corrected indexer and Node.js checkout. This can count shared pages twice and excludes OS and container overhead. The proposed rental would run the prover alone.

**What failed first.** Indexer restarts interrupted two of the first five attempts. The three completions took 93.94, 91.09 and 95.03 seconds. The [original configuration](https://github.com/honeycomb-Technologies/3scrow/blob/3c30c1f85d502e420299c00f392125dd9fbff85e/midnight/docker-compose.yml) left one client pointing to the indexer container itself. We tested two copies of the pinned 4.4.101 binary with fresh databases on the same node. With the second connection unavailable the process exited after 271 seconds. With both connections pointed at the node it stayed ready. The [updated configuration](../midnight/docker-compose.yml) sets both addresses. The ten runs above used the corrected copy on a separate loopback port.

**Before inviting brokers**, repeat the ten checkouts with the prover on the proposed VPS and disposable inputs. Require ten consecutive successes without manual recovery. Record queue time, peak memory, elapsed time, traffic and the bill. If the server fails, measure the cause before changing plans. VPS performance remains untested.

**Privacy boundary.** The [Midnight proving guide](https://docs.midnight.network/guides/local-proving) explains that a remote prover can read private inputs, including secrets used in some wallet proofs. A tunnel protects traffic in transit only. Use disposable devnet inputs. Keep VESPR recovery material, issuer signing keys and real identity information off the VPS. A production service needs local proving or a separately reviewed trust model.

### Repeat the local reliability check

Follow the [local Midnight setup](../README.md#optional-local-midnight-standalone-devnet-halo2-zk-proofs) through `devnet-up`. Run the following in Bash at the repository root with OpenSSL installed. Each iteration uses a new test deal and digest. The second command reads back four ledger states. A failure stops the run. The local proof files contain no Cardano signatures.

```bash
(
  set -e
  out="$(mktemp -d)"
  echo "Local proof records in $out"
  for i in {1..10}; do
    time just -f midnight/Justfile checkout-proof \
      "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" "$out/$i.json"
    node midnight/scripts/verify-checkout.mjs "$out/$i.json"
  done
)
```

## What a paid deal could earn

[Escrow.com reported a $4,750 median](https://www.escrow.com/news/articles/ai_domain_sales_hit_record_37_7m_as_ai_boom_reshapes_the_market) for domains without active content in Q2 2026. We use that price to test the fee, with a stablecoin worth $1. Actual customer prices are unknown.

On a full release, the [protocol](../spec/3scrow.md) charges 0.40% of the payment. A $4,750 release earns $19. The seller receives $4,731 before any separate broker commission.

For a mutual split or an arbiter timeout, the protocol charges only on the seller's share. A full refund under either path earns no fee. For an arbiter ruling, the protocol takes its fee from the remaining balance before the split. In the [400 tUSDCx ruling](https://preprod.cardanoscan.io/transaction/e04a74a2c1323f59eb399beaa803a12aa053c3cc8e9c674e3f26c30c13471a9c), the 1.60 fee left 398.40. The buyer's 25% share was 99.60. We count no revenue from refunds or disputes in the budget.

[Escrow.com Standard](https://www.escrow.com/fee-calculator) lists 2.6% with a $50 minimum for USD transactions up to $5,000. That is $123.50 at the benchmark. The $104.50 difference compares base fees only. The services and protections differ. Payment processing, network charges, conversion, brokerage and dispute costs can change the total.

Both [VESPR tests](../README.md#verified-live-preprod-transactions) paid 4.98 tUSDCx to the seller and 0.02 tUSDCx to the protocol. The buyer recovered 5 tADA. Wallets paid 2.115539 tADA in network fees with sample KYC and 1.865153 tADA without it. The buyer and fee collector shared an address with distinct payout tags.

## Can the fee cover costs?

Assume 24 full releases, three refunds and three disputes. We chose this mix to exercise all three paths. Customer demand and actual dispute rates are unknown.

| Item | Calculation | USD |
| --- | --- | ---: |
| Gross seller awards on full releases | 24 × $4,750 | $114,000.00 |
| **Protocol fee income** | **24 × $19** | **$456.00** |
| Infrastructure | Use the pilot configuration until there are production quotes | $24.30 |
| Identity check benchmark | 30 openings × 2 parties × [$1.50 for a completed document and selfie check](https://stripe.com/identity?locale=en-US) | $90.00 |
| Founder support time | 10 hours × [$21.53 per hour, US customer service median, May 2025](https://www.bls.gov/ooh/office-and-administrative-support/customer-service-representatives.htm) | $215.30 |
| **Priced costs including time** | **$24.30 + $90 + $215.30** | **$329.60** |
| **Remaining for all other costs** | **$456.00 less $329.60** | **$126.40** |

Stripe Identity is a price reference only, before promotions. We have no integration or provider approval. A document check covers only one part of compliance. The wage values unpaid support at 20 minutes per opening, including exceptions. Record engineering and sales time separately.

Two $19 releases cover the three hosting lines. With all 30 openings, 60 checks and 10 hours fixed, **18 full releases** cover the priced costs. At 24 full releases the minimum average deal is **$3,433.34**, rounded up to cents. The $126.40 remaining is about **$5.27 per full release** before other expenses.

| Change one assumption | Remaining before other costs |
| --- | ---: |
| 15 full releases | −$44.60 |
| 20 hours of support | −$88.90 |
| $1,000 per full release | −$233.60 |

## How we decide whether to continue

1. **Days 1 to 7.** Run the reliability check. Approach independent domain brokers whose clients already use stablecoins. Show the confirmed checkout, ask about recent deal sizes and invite three brokers to test. Count refusals and record what prevented adoption.
2. **Days 8 to 24.** Each broker rehearses eight approvals, one refund and one dispute with fictional terms and test tokens. Try private evidence on both ordinary deals and signed KYC checkouts. Before funding, confirm the issuer has the arbitration record or the original Midnight contract. Verify every payout and deposit against the transaction. Record support minutes, proof retries and failures. Stop on a mismatch.
3. **Days 25 to 30.** Show each broker the 0.40% fee at their own deal size. Repeat on Preprod only if at least two want another trial at that price, all 24 ordinary sales close, all six exceptions reconcile, no payout errors occur and support stays within ten hours. Otherwise address the specific failure and retest.

Before accepting real funds, obtain quotes for legal and compliance operations, independent audits, production proving and DUST, key custody, dispute resolution, monitoring, engineering, sales and taxes. Include up-front work and ongoing expenses separately. If recurring costs exceed the remaining $126.40 at this volume, the price or target market must change. A positive remainder alone cannot justify a launch.
