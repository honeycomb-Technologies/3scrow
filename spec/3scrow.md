# 3scrow Protocol Specification

**Version:** 0.2.0 (Hardened after Wave 3 Adversarial Security Audit)  
**Target Network:** Cardano Preprod (Conway Era, Plutus V3) + Midnight Preprod (Ledger 9, Compact 0.28)  
**Built With:** `cardano-init v0.6.1`, `ContractsLibrary v0.2.0` (`authorization`, `withdraw_zero`, `settings`, `smart_wallet`, `vesting`), Aiken `v1.1.24`, MeshJS `v2.0.1`, Midnight Compact `0.36.1`.

---

## 1. Overview

3scrow is a non-custodial, stablecoin-powered alternative to Escrow.com combining two layers:
1. **Cardano L1 Settlement Vault (`on-chain/`):** Locks Cardano Native Asset stablecoins (`USDCx`, `USDM`, `tUSDCx`) behind composable Aiken validators with per-milestone deadlines, inspection windows, atomic 3-way broker splits, M-of-N withdraw-0 arbitration panels (`contracts_library/smart_wallet/checks`), timelocked `Settings` governance, and optional atomic `Linear Vesting` indemnity holdbacks.
2. **Midnight Privacy and Compliance Layer (`midnight/`):** Keeps deal terms, NDAs, ZK-KYC Merkle credentials, and encrypted dispute evidence off public Cardano via Compact circuits and AES-256-GCM selective disclosure viewing keys. Only 32-byte commitments and domain-separated threshold attestations cross into Cardano through the pluggable `midnight_gate` withdraw-0 credential.

---

## 2. Canonical On-Chain Data Model

All Plutus Data constructor indices and field orders below are normative across `on-chain/`, `midnight/`, `off-chain/`, and `frontend/`.

### 2.1 Protocol Settings (`ContractsLibrary` `settings_typed`, CIP-31 Reference Input)

`settings_typed` enforces `SettingsDatum.current` has shape `Constr(0, [_])`. `ProtocolSettings` wraps `EscrowConfig` in a single field:

```aiken
/// Constr 0 [ByteArray, ByteArray]
pub type AssetClass {
  policy_id: PolicyId,
  asset_name: AssetName,
}

/// Constr 0 [Bool, Int, Address, List<AssetClass>, Credential, Int, Int, ScriptHash]
pub type EscrowConfig {
  paused: Bool,                           // 0: Pauses new deal creation only (in-flight deals remain unaffected)
  protocol_fee_bps: Int,                  // 1: 0..=200 (0%..=2%, default 40 = 0.40%)
  fee_treasury: Address,                  // 2: Spendable fee collector address (swept into SmartWallet Treasury)
  allowed_stablecoins: List<AssetClass>,  // 3: Allowlisted stablecoins (USDCx, USDM, tUSDCx)
  midnight_gate: Credential,              // 4: Pluggable Script/Key Credential for Midnight attestations
  min_inspection_ms: Int,                 // 5: Minimum buyer inspection window (ms)
  dispute_timeout_ms: Int,                // 6: Arbiter liveness safety timeout (ms)
  vesting_script_hash: ScriptHash,        // 7: ContractsLibrary linear_vesting script hash
}

/// Constr 0 [EscrowConfig]
pub type ProtocolSettings {
  config: EscrowConfig,
}
```

### 2.2 Escrow Vault Datum and Types (`validators/escrow_vault.ak`)

Validator parameters: `(settings_policy: PolicyId, settings_token_name: AssetName)`.  
Multivalidator exposing `mint` (one-shot State-Thread Beacon NFT) and `spend` (state machine).

To prevent retroactive governance tampering on active deals, `CreateDeal` snapshots `protocol_fee_bps`, `fee_treasury`, `midnight_gate`, `dispute_timeout_ms`, and `vesting_script_hash` from the live `ProtocolSettings` reference UTxO into `EscrowDatum`. All subsequent spend transitions enforce the snapshotted terms without reading mutable governance state.

```aiken
/// Constr 0 [] | Constr 1 [Int, Option<Int>, Option<ByteArray>] | Constr 2 [Int, Bool, Bool, ByteArray]
pub type EscrowStatus {
  AwaitingFunding
  Funded {
    funded_at: Int,
    delivered_at: Option<Int>,
    delivery_hash: Option<ByteArray>,
  }
  Disputed {
    disputed_at: Int,
    raised_by_buyer: Bool,
    was_delivered: Bool,
    evidence_root: ByteArray,
  }
}

/// Constr 0 [Int, ByteArray, Int, Bool]
pub type Milestone {
  amount: Int,           // 0: Stablecoin base units (6 decimals, > 0)
  spec_hash: ByteArray,  // 1: 32-byte Midnight commitment to private milestone spec
  deadline: Int,         // 2: Per-milestone POSIX ms delivery deadline (monotonic across milestones)
  released: Bool,        // 3: Released state
}

/// Constr 0 [Address, Int]
pub type BrokerConfig {
  address: Address,      // Payout destination for broker
  fee_bps: Int,          // 1..=2000 (0.01%..=20.00%)
}

/// Constr 0 [23 fields, exact order]
pub type EscrowDatum {
  deal_id: ByteArray,               // 0: 32-byte State-Thread NFT AssetName = blake2b_256(cbor(seed_utxo))
  buyer: Credential,                // 1: Pluggable Credential (Key or withdraw-0 Script)
  buyer_address: Address,           // 2: Spendable payout/refund destination for Buyer
  seller: Credential,               // 3: Pluggable Credential (Key or withdraw-0 Script)
  seller_address: Address,          // 4: Spendable payout destination for Seller
  arbiter: Credential,              // 5: Pluggable Credential (Key, multisig_arbiter withdraw-0 Script, or DAO)
  broker: Option<BrokerConfig>,     // 6: Optional atomic 3-way broker commission
  stablecoin: AssetClass,           // 7: Allowlisted stablecoin from Settings
  total_amount: Int,                // 8: Exact sum of milestone amounts (> 0)
  milestones: List<Milestone>,      // 9: 1..=10 milestones with monotonic deadlines
  current_milestone: Int,           // 10: 0-based index of active milestone
  inspection_period_ms: Int,        // 11: >= config.min_inspection_ms
  holdback_bps: Int,                // 12: 0..=5000 (% of final payout locked in ContractsLibrary Linear Vesting)
  holdback_duration_ms: Int,        // 13: > 0 when holdback_bps > 0
  require_midnight_kyc: Bool,       // 14: Enforces Midnight ZK-KYC gate on Fund, Approve, and AutoRelease
  terms_hash: ByteArray,            // 15: 32-byte Midnight commitment of NDA and deal terms
  min_ada_lovelace: Int,            // 16: Min-ADA deposit returned to buyer_address on terminal close
  protocol_fee_bps: Int,            // 17: Snapshotted from Settings at CreateDeal (0..=200)
  fee_treasury: Address,            // 18: Snapshotted spendable fee collector address
  midnight_gate: Credential,        // 19: Snapshotted Midnight gate credential
  dispute_timeout_ms: Int,          // 20: Snapshotted arbiter timeout window (> 0)
  vesting_script_hash: ScriptHash,  // 21: Snapshotted ContractsLibrary linear_vesting script hash
  status: EscrowStatus,             // 22: Current deal phase
}

/// Inline datum attached to payout outputs to defeat double satisfaction.
/// Constr 0 [ByteArray, Int, Int]
pub type PayoutTag {
  deal_id: ByteArray,    // 32-byte deal ID
  milestone_idx: Int,    // 0..N-2 for non-final milestone payout; -1 for terminal close
  role_tag: Int,         // 0=Seller, 1=Buyer, 2=Broker, 3=Treasury
}
```

### 2.3 Redeemers

```aiken
pub type EscrowMintRedeemer {
  CreateDeal { seed_utxo: OutputReference }  // Constr 0 [OutputReference]
  BurnDeal { deal_id: ByteArray }            // Constr 1 [ByteArray]
}

pub type EscrowSpendRedeemer {
  FundEscrow                                                                  // Constr 0 []
  CancelUnfunded                                                              // Constr 1 []
  MarkDelivered { delivery_hash: ByteArray }                                  // Constr 2 [ByteArray]
  ApproveMilestone                                                            // Constr 3 []
  ApproveFinal                                                                // Constr 4 []
  AutoRelease                                                                 // Constr 5 []
  RaiseDispute { evidence_root: ByteArray }                                   // Constr 6 [ByteArray]
  ResolveDispute { buyer_bps: Int, seller_bps: Int, verdict_hash: ByteArray } // Constr 7 [Int, Int, ByteArray]
  MutualOverride { buyer_bps: Int, seller_bps: Int }                          // Constr 8 [Int, Int]
  TimeoutRefund                                                               // Constr 9 []
  ArbiterTimeoutFallback                                                      // Constr 10 []
}
```

### 2.4 Midnight Gate Withdraw-0 Validator (`validators/midnight_gate.ak`)

Validator parameters: `(attestor_pks: List<ByteArray>, threshold: Int, network_id: Int, escrow_script_hash: ScriptHash)`.
- `publish`: delegates to `contracts_library/withdraw_zero.accept_registration(certificate)`.
- `withdraw`:
  1. Verifies `threshold` distinct Ed25519 **public keys** (deduplicated by key bytes, not just index) in `attestor_pks` validly signed `message`.
  2. Finds the spent `escrow_script_hash` input carrying beacon NFT `deal_id` and matching `terms_hash`, and rejects any second KYC-gated or Disputed escrow input in the same transaction.
  3. Inspects `Spend(matched_input.output_reference)` in `tx.redeemers` to bind the exact action code:
     - `FundEscrow`, `ApproveMilestone`, `ApproveFinal`, `AutoRelease` -> requires `action_code == 1` (`KYC_COMPLIANCE`).
     - `MarkDelivered { delivery_hash }` -> requires `action_code == 2` (`DELIVERY_PROOF`) and `redeemer.payload_hash == delivery_hash`.
     - `ResolveDispute { buyer_bps, seller_bps, verdict_hash }` -> requires `action_code == 3` (`DISPUTE_VERDICT`) and `redeemer.payload_hash == blake2b_256(deal_id ++ be4(buyer_bps) ++ be4(seller_bps) ++ verdict_hash)`.

```aiken
/// Constr 0 [Int, ByteArray]
pub type AttestorSig {
  pk_index: Int,
  signature: ByteArray,
}

/// Constr 0 [ByteArray, Int, ByteArray, ByteArray, List<AttestorSig>]
pub type MidnightGateRedeemer {
  deal_id: ByteArray,
  action_code: Int,            // 1=KYC, 2=Delivery, 3=Verdict
  terms_hash: ByteArray,
  payload_hash: ByteArray,
  signatures: List<AttestorSig>,
}
```

Canonical signed message (32-byte Blake2b-256 hash):
```
domain_prefix = #"337363726f772d6d69646e696768742d7631"   // UTF-8 "3scrow-midnight-v1"
message = blake2b_256(
  domain_prefix
  ++ big_endian_1byte(network_id)   // 0=testnet/preprod/devnet, 1=mainnet
  ++ deal_id                        // 32 bytes
  ++ big_endian_1byte(action_code)  // 1 | 2 | 3
  ++ terms_hash                     // 32 bytes
  ++ payload_hash                   // 32 bytes
)
```

### 2.5 Multisig Arbiter Withdraw-0 Validator (`validators/multisig_arbiter.ak`)

Validator parameters: `(members: List<VerificationKeyHash>, threshold: Int)`.
- `publish`: delegates to `contracts_library/withdraw_zero.accept_registration(certificate)`.
- `withdraw`: delegates directly to `contracts_library/smart_wallet/checks.members_signed(members, threshold, tx.extra_signatories)`.
- Serves as an M-of-N `Script` credential for `datum.arbiter` (or corporate `buyer` / `seller`) while keeping payout destinations at spendable addresses so no UTxO is ever trapped in a single-UTxO `SmartWallet` script address.

---

## 3. State Machine, Validity Windows, and Value Conservation

### 3.1 Bounded Validity Windows (`max_tx_window_ms = 1_800_000`)
Every transition that anchors a timestamp (`FundEscrow`, `MarkDelivered`, `RaiseDispute`, and holdback-bearing `ApproveFinal` / `AutoRelease`) enforces `time.bounded_upper_bound(tx.validity_range, 1_800_000)`: both `lower_bound` and `upper_bound` must be `Finite`, the interval must be non-empty, and `upper - lower <= 1_800_000` (30 minutes). This prevents 100-year holdback locks and arbiter-timeout deadlocks.

### 3.2 Fee, Split, and Holdback Math
- Protocol fee (ceiling when `protocol_fee_bps > 0`): `(gross * bps + 9999) / 10000`
- Broker fee (ceiling when `broker == Some(b)`): `min((gross * b.fee_bps + 9999) / 10000, max(0, gross - protocol_fee))`
- `MutualOverride` and `ArbiterTimeoutFallback` split the remaining balance first. The protocol and any broker charge on the seller's gross share.
- `ResolveDispute` deducts the protocol fee from the remaining balance first. The buyer receives the floor of the distributable amount times `buyer_bps / 10000`. The seller receives the remainder less any commission on that remainder.
- Holdback (on `ApproveFinal` or final `AutoRelease` when `holdback_bps > 0`): `holdback_amount = (net_seller_pre_holdback * holdback_bps) / 10000`
- **Vesting holdback instance-count defense:** Count `k` escrow inputs in `tx.inputs` at `own_input.output.address` carrying a beacon NFT under `own_policy` whose spend redeemer (`ApproveFinal` or final `AutoRelease`) produces the identical `VestingDatum`, and assert at least `k` matching clean outputs land at `Address(Script(datum.vesting_script_hash), None)`.
- **Fair arbiter timeout fallback:** When `ArbiterTimeoutFallback` runs after `disputed_at + datum.dispute_timeout_ms`:
  - If `was_delivered == False`: 100% of remaining stablecoins refund to Buyer (0 fees) plus `min_ada_lovelace`.
  - If `was_delivered == True`: 50/50 split (`buyer_bps = 5000, seller_bps = 5000`, protocol/broker fees applied to seller share) plus `min_ada_lovelace` to Buyer.

### 3.3 Composability Rules (`ContractsLibrary` `docs/ARCHITECTURE.md` §1.1)
Validators never assert total `tx.inputs` length, total `tx.outputs` length, or exact `tx.extra_signatories` equality. `CreateDeal` requires `escrow_out.address.stake_credential == None` so off-chain indexers discover all deals deterministically at the enterprise script address.

---

## 4. Hardened Security Threat Model

1. **Double Satisfaction (Immediate + Vesting Holdback):** Immediate payouts carry unique `PayoutTag` inline datums. Vesting holdbacks enforce instance-count preservation (`matching_vesting_outputs >= k`).
2. **State-Thread Spoofing:** One-shot mint policy derives `deal_id = blake2b_256(cbor(seed_utxo))`, locks at enterprise address (`stake_credential == None`), and burns `-1` on every terminal close.
3. **Min-ADA Lovelace Theft:** `min_ada_lovelace` returns to `buyer_address` on every terminal close.
4. **Validity Interval Manipulation:** Strict finite bounds plus 30-minute maximum window (`bounded_upper_bound`) prevent unbounded upper-bound locks and inverted-interval bypasses.
5. **Milestone Value Leakage and Deadline Traps:** Continuing outputs preserve remaining stablecoin and immutable fields; per-milestone monotonic deadlines prevent milestone-0 approval delays from bricking milestone 1+.
6. **Governance Rug-Pull on Active Deals:** `CreateDeal` snapshots `protocol_fee_bps`, `fee_treasury`, `midnight_gate`, `dispute_timeout_ms`, and `vesting_script_hash` into `EscrowDatum`.
7. **UTxO Token Dust DoS:** Continuing escrow outputs permit strictly `{ADA, NFT}` (unfunded) or `{ADA, NFT, deal stablecoin}` (funded).
8. **Absent or Colluding Arbiter:** `MutualOverride` always supersedes an absent arbiter; `ArbiterTimeoutFallback` uses `was_delivered` for 100% refund vs 50/50 split.
9. **Midnight Attestation Replay and Key Duplication:** Domain-separated Blake2b-256 preimage, public-key-byte deduplication, spend-redeemer action binding, KYC enforcement on `AutoRelease`, and single-gated-deal isolation.
10. **Compact Circuit Forgery and Front-Running:** `escrow_privacy.compact` authenticates party/arbiter commitments, enforces a depth-4 Merkle inclusion proof against `issuerRoot` in `proveCompliance`, rejects duplicate role compliance, and locks evidence after verdict commitment.

## 5. Preprod deployment checks

The Preprod bootstrapper accepts Cardano Preprod or a local Yaci devnet with network ID 0. Before submitting transactions, it checks the saved deployment network and re-derives the vault, Midnight gate and arbiter script hashes. A saved hash mismatch or an unspent CIP-33 reference carrying the wrong or missing script hash stops deployment. Spent references can be replaced. Launching fresh Settings requires new vault and gate references because their parameters change.

## 6. Browser data and privacy limits

The website reads current Preprod settings, escrow outputs with a matching beacon and unspent vesting outputs linked to the vault. A provider failure must display an unavailable state. The dashboard separates test assets by policy and distinguishes current balances from historical settlement payouts. The public vault is read-only. Personal views match the connected payment credential against the buyer, seller, broker and arbiter, including members of a matching deployed panel. Broker status alone grants no signing rights. Vesting uses the beneficiary and locker credentials. Custom checkouts in the browser require distinct buyer, seller and arbiter payment keys.

The settlement list reads the newest eight vault transactions and can load earlier pages. Only provider history supplies transaction IDs. The app verifies a confirmed spend of the vault output, disappearance of its deal beacon, matching terminal payout tags and recipients, and any matching vesting output. Payouts must reconcile to the locked asset amount. Wallet change is excluded. The spent datum identifies the parties and whether the deal required KYC. A missing transaction cannot be replaced with a saved payout amount.

The website serializes signing requests. A submitted transaction stays pending across refreshes when browser storage is available. Confirmation requires a matching block transaction with successful execution and a refreshed vault without the spent output. On a long delay, users can inspect the transaction before clearing it manually. A wallet account or network change requires reconnection. During checkout the dashboard identifies the next role and shows the end of its address if a different wallet is needed. The standard website approval flow waits for a recorded delivery. The validator also permits a buyer to authorize earlier release.

A custom deal can require sample KYC only when the configured test attestors match the deployed gate and current settings. Its gated actions require the original local deal witness. The hosted build excludes the private attestor configuration. It can instead import a signed single-deal checkout as defined below. Wallet selection does not change the trusted attestors.

The Preprod app supports the deployed USDCx and tUSDCx policies. USDM is outside the current Preprod allowlist. In local witness mode the browser checks sample Merkle credentials and generates test attestations locally. Cardano verifies attestor signatures. It does not verify Halo2 proofs directly. The Midnight Ledger 9 devnet runs the proof server. A health check establishes connectivity alone.

The browser generates fresh private material for each custom Preprod deal. The public vault omits browser-local titles, checkouts and evidence. Personal views use the connected role’s key and verify the private terms against the on-chain commitment before displaying them. The local vault still stores all viewing keys together. Sharing a browser profile does not isolate independent users. Before a fresh private action, the browser reconstructs the commitment and compares it with the deal datum. Missing witnesses or failed checks must not result in a fabricated attestation or evidence root. A seller can submit a Cardano delivery digest without a local vault.

The browser hashes the bytes of a selected file with SHA-256. It includes the file metadata and digest in the encrypted evidence, without uploading the file. The dispute transaction commits the initial evidence root. Later evidence stays local. A milestone spec hash covers the normalized title, deliverables and acceptance criteria used in the private terms.

### 6.1 Signed sample KYC checkout

The issuer selects an unspent buyer input and derives the deal ID using the existing beacon rule. The plan fixes Preprod, the two payment addresses, the input, vault and gate, deployed arbiter, tUSDCx amount, one milestone, deposit, inspection period and snapshotted settings. Version 1 has no broker or holdback. Amounts use decimal strings in base units and times use integer milliseconds.

The issuer computes Blake2b-256 of canonical JSON `{domain: "3scrow-preprod-kyc-terms-v1", plan}`. A local Midnight Ledger 9 instance commits this digest using a fresh secret. Both sample parties prove active, unsanctioned membership under one test issuer root. Before signing, the issuer requires successful deployment, commitment and both proof transactions. The confirmed state at the seller proof block must have the expected commitment, both distinct nullifiers and a compliance mask of 3.

Two of the three configured test keys sign each party's existing action-1 gate message, using that party's nullifier for the payload. The same threshold separately signs Blake2b-256 of canonical JSON `{domain: "3scrow-preprod-kyc-checkout-v1", plan, proof}`. Canonical JSON recursively sorts object keys and uses UTF-8 without whitespace between tokens. The second signature set binds the public plan and proof record to the commitment without disclosing its private opening. The proof record contains only transaction IDs, public ledger identifiers, digests and nullifiers. The sample issuer controls all test attestors.

Import accepts a signed JSON file of at most 16 KiB and verifies the deployed gate, both parties' authorizations and the checkout signatures. The buyer must control the named input at creation. The built datum must match the signed terms and retain the KYC flag. Gated spending checks the current beacon output, the signed terms, the signer and the stored file again. A stale or changed checkout cannot authorize a signature. The buyer uses its KYC attestation at funding and approval. The seller uses its attestation for automatic release after inspection. Delivery records a Cardano digest. This import supplies no private dispute witness. Either party can create encrypted opening evidence with a separate recovery code. Users can restore the public checkout by importing it again.

The completed VESPR example archives the signed checkout alongside the confirmed Cardano transactions. The archive is a receipt and cannot be imported as a checkout. The Cardano verifier checks the buyer input, spend sequence, wallet signatures, mint and burn, gate withdrawals, redeemer data and terminal payouts against Preprod. The Midnight verifier checks the original local contract snapshots at deployment, terms commitment, buyer proof and seller proof. Their compliance masks must be 0, 0, 1 and 3, with the matching nullifiers present from each proof onward. Public Cardano history alone cannot reproduce the local Midnight ledger.

### 6.2 Local Midnight verification

The checkout proof and signed receipt both refer to the same four ledger transitions. The local verifier reads the confirmed state after deployment, terms, buyer compliance and seller compliance. The expected compliance masks are 0, 0, 1 and 3.

The separate five-circuit devnet run proves buyer compliance, delivery, dispute evidence and a verdict after committing the terms. Before saving the deployment record, it requires successful transactions and reads back the verdict block. The terms, buyer nullifier, compliance mask of 1, delivery commitment, evidence root and verdict must match the expected values for the test inputs.

### 6.3 Dispute evidence and rulings

**Opening a dispute.** Either participant can sign `RaiseDispute` on a funded output, including after recorded delivery. Neither a KYC credential nor a new gate authorization is required. The hosted browser encrypts a statement with AES-256-GCM. A fresh recovery code and the participant credential bind the viewing key to the deal, terms, funded output and role. The file uses the domain `3scrow-preprod-dispute-evidence-v1` and at most 64 KiB of canonical UTF-8 JSON. It can include a filename, type and SHA-256 digest. The attachment stays off-chain.

The participant reopens the saved file before signing. The browser checks the current unspent output, role, statement and wallet again. Cardano records the opening role and the Blake2b-256 hash of the exact encrypted file. A reader with the file and code must match this hash and role to the disputed output. Later local statements do not change it. The hosted opening does not invoke the separate Compact evidence circuit.

**Authority for a ruling.** The deployed gate requires the existing two-of-three action-3 attestation. The transaction also needs the deal's arbiter authorization. The issuer follows one of two paths.

- New signed KYC checkouts use the original local Midnight contract. At checkout, the issuer derives the arbiter witness by HMAC-SHA256 over a domain, deal ID and terms digest using its private issuer seed. The proof commits the corresponding party hash. The issuer must reproduce that witness against the same contract. An earlier contract with an unavailable random witness cannot be replaced.
- Ordinary browser deals have no original Midnight ledger contract. The buyer signs a message over an encrypted record with the payment key. The record binds the deployment, credentials, gate and terms. The issuer verifies the signature, decrypts it with its separate code, checks the original terms and arbiter commitments, and reproduces them on a fresh local contract. This record does not authorize a Cardano spend.

The private review fixes the current disputed output, buyer basis points and reason. The issuer commits to the reason with a separate keyed digest. The verdict hash covers the domain `3scrow-dispute-ruling-v1`, network, vault policy, gate, deal ID, terms, disputed output, evidence root, both shares and reason digest. The issuer reserves this hash locally, proves `commitVerdict`, reads back the confirmed state and rechecks the unspent case before signing. An identical retry may recover the original confirmed KYC verdict. A conflicting hash cannot replace it. The exported ruling includes the shares, reason digest and gate authorization. It excludes evidence, codes, private inputs and the reason itself.

The browser checks the signed ruling against the selected output and shows the split, fees and net payout. It checks the current state and arbiter wallet again before signing. A local browser with matching attestors and a private vault can use a verified Compact runtime result. The hosted build has no issuer signing keys. Mutual settlement and the timeout remain independent of both evidence recovery and the issuer.

## 7. Browser co-signing on Preprod

The browser accepts imported partial transactions only for a bilateral `MutualOverride` between two distinct payment keys. The first party signs and supplies all wallet inputs and collateral from its payment key. The second party selects the same deal and split and reviews the exact recipient addresses, token amounts, ADA amounts, network fee and transaction ID.

Before review and again before signing, the browser resolves transaction inputs through the configured provider and fetches the current deal by its beacon. It checks the selected output, both signers, the sole missing authorization, collateral, split redeemer, beacon burn and tagged terminal payouts. Any change must return to the first signer. The second wallet must authorize only the split. A different transaction ID, stale deal, changed wallet, unrelated action or inconsistent payment stops submission. The wallet remains responsible for independent transaction confirmation.
