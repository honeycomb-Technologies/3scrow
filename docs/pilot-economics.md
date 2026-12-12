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

The proof server, node and indexer run locally today. Keeping them there removes the $24 rental line. We have no invoices or measurements for local power and hardware. Workers Paid starts at $5 per account. If the trial needs a 4 vCPU, 8 GiB Droplet at $48, the budget rises to $48.30 with Workers Free.

**Traffic measured on 12 December.** The [browser test](../frontend/scripts/test-browser.mjs) counted 26 API requests to load all four settlements at both desktop and mobile widths. One visible refresh made 12 more. The app refreshes every 90 seconds while visible. These reads exclude signing, submission and confirmation polling.

Allow two ten-minute visits per party per deal. Two parties across 30 deals give 120 visits. Six refreshes each imply `120 × (26 + 6 × 12) = 11,760` reads at the measured rates. The other 88,240 requests allow for wallet actions, public traffic and retries. History, caching and open deals affect usage. The founder checks requests and CPU daily and pauses new sessions at the budget or provider limits. There is no automatic spending cap.

## What we measured on Midnight

We ran the [checkout proof command](../midnight/scripts/checkout-proof.ts) with synthetic inputs against the existing [local stack](../midnight/docker-compose.yml). Each completed run deployed a contract, committed terms, proved both credentials and checked the resulting ledger state. No VESPR signatures or Cardano funds were needed for these additional runs.

| Attempt | Elapsed | Prover CPU time | Peak prover RSS | Peak combined RSS |
| --- | ---: | ---: | ---: | ---: |
| 1 | 93.94 s | 55.34 s | 1,506 MiB | 2,867 MiB |
| 2 | Interrupted when the indexer restarted | | | |
| 3 | 91.09 s | 54.98 s | 1,551 MiB | 2,856 MiB |
| 4 | Interrupted when the indexer restarted | | | |
| 5 | 95.03 s | 54.40 s | 1,581 MiB | 2,941 MiB |

The test host had a Ryzen 7 3700X and 32 GiB RAM. We sampled resident memory (RSS) every 100 ms and summed the prover, node, indexer and Node.js checkout process at each sample. This can count shared pages twice and excludes OS and container overhead. Proof server 9.0.2 was already warm. **Median time was 93.94 seconds** including ledger waits, across three completions. The cause of the two indexer restarts remains unconfirmed.

**Before inviting brokers**, test the proposed VPS. Require ten consecutive synthetic checkouts without manual recovery. Measure queue time, memory and restarts. The local tests establish no VPS throughput guarantee.

**Privacy boundary.** The [Midnight proving guide](https://docs.midnight.network/guides/local-proving) explains which private inputs a prover receives, including secrets used in some wallet proofs. Keep the test stack isolated on loopback with disposable test inputs. Keep VESPR recovery material, issuer signing keys and real identity information off the VPS. A production service needs local proving or a separately reviewed trust model.

## What a paid deal could earn

[Escrow.com reported a $4,750 median](https://www.escrow.com/news/articles/ai_domain_sales_hit_record_37_7m_as_ai_boom_reshapes_the_market) for domains without active content in Q2 2026. We use that price to test the fee, with a stablecoin worth $1. Actual customer prices are unknown.

The [protocol](../spec/3scrow.md) charges 0.40% on the gross amount awarded to the seller before fees. A $4,750 full release earns $19. The seller receives $4,731 before any separate broker commission. A full buyer refund earns no protocol fee. A split can earn a fee on the seller's share. The comparison below counts no revenue from any exceptions.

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
2. **Days 8 to 24.** Each broker rehearses eight approvals, one refund and one dispute with fictional terms and test tokens. Use an ordinary deal for a dispute requiring private evidence. The signed test KYC file has no viewing keys. Verify every payout and deposit against the transaction. Record support minutes, proof retries and failures. Stop on a mismatch.
3. **Days 25 to 30.** Show each broker the 0.40% fee at their own deal size. Repeat on Preprod only if at least two want another trial at that price, all 24 ordinary sales close, all six exceptions reconcile, no payout errors occur and support stays within ten hours. Otherwise address the specific failure and retest.

Before accepting real funds, obtain quotes for legal and compliance operations, independent audits, production proving and DUST, key custody, dispute resolution, monitoring, engineering, sales and taxes. Include up-front work and ongoing expenses separately. If recurring costs exceed the remaining $126.40 at this volume, the price or target market must change. A positive remainder alone cannot justify a launch.
