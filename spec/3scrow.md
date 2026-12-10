# 3scrow Protocol Specification

**Version:** 0.1.0 (Cardano DevX Hackathon — Dec 10–13, 2026)  
**Target Network:** Cardano Preprod (Conway Era, Plutus V3) + Midnight Preprod (Ledger 9, Compact 0.28)  
**Built With:** `cardano-init v0.6.1`, `ContractsLibrary v0.2.0` (`authorization`, `withdraw_zero`, `settings`, `smart_wallet`, `vesting`), Aiken `v1.1.24`, MeshJS `v2.0.1`, Midnight Compact `0.36.1`.

---

## 1. Overview & Motivation

3scrow is a non-custodial, stablecoin-powered alternative to Escrow.com combining:
1. **Cardano L1 Settlement Vault (`on-chain/`):** Locks Cardano Native Asset stablecoins (`USDCx`, `USDM`, `tUSDCx`) behind composable Aiken validators with multi-milestone releases, inspection windows, atomic 3-way broker splits, M-of-N `SmartWallet` arbitration panels, timelocked `Settings` governance, and optional atomic `Linear Vesting` indemnity holdbacks.
2. **Midnight Privacy & Compliance Layer (`midnight/`):** Solves why public blockchains fail real commercial escrow (M&A, domains, B2B contracts). Confidential deal terms/NDAs, ZK-KYC/OFAC compliance credentials, and private dispute evidence stay off public Cardano via Compact circuits & selective disclosure viewing keys; only 32-byte cryptographic commitments and domain-separated attestations cross into Cardano via a pluggable `withdraw-0` credential (`midnight_gate`).

---

## 2. Canonical On-Chain Data Model (Single Source of Truth)

All Plutus Data constructor indices and field orders below are normative across `on-chain/` (Aiken), `midnight/` (Compact/TS), `off-chain/` (MeshJS), and `frontend/`.

### 2.1 Protocol Settings (`ContractsLibrary` `settings_typed`, CIP-31 Reference Input)

`settings_typed` enforces `SettingsDatum.current` has shape `Constr(0, [_])` (exactly one field). Therefore `ProtocolSettings` wraps `EscrowConfig` in a single field:

```aiken
/// Constr 0 [ByteArray, ByteArray]
pub type AssetClass {
  policy_id: PolicyId,
  asset_name: AssetName,
}

/// Constr 0 [Bool, Int, Address, List<AssetClass>, Credential, Int, Int, ScriptHash]
pub type EscrowConfig {
  paused: Bool,                           // 0: Emergency pause for new deal creation
  protocol_fee_bps: Int,                  // 1: 0..=200 (0%..=2%, default 40 = 0.40%)
  fee_treasury: Address,                  // 2: Protocol fee destination (e.g., ContractsLibrary SmartWallet)
  allowed_stablecoins: List<AssetClass>,  // 3: Allowlisted stablecoins (USDCx, USDM, tUSDCx)
  midnight_gate: Credential,              // 4: Pluggable Script/Key Credential for Midnight attestations
  min_inspection_ms: Int,                 // 5: Minimum buyer inspection window (ms)
  dispute_timeout_ms: Int,                // 6: Arbiter liveness safety timeout (ms)
  vesting_script_hash: ScriptHash,        // 7: ContractsLibrary linear_vesting script hash
}

/// Constr 0 [EscrowConfig]  <-- required single-field shape for `settings_typed`
pub type ProtocolSettings {
  config: EscrowConfig,
}
```

### 2.2 Escrow Vault Datum & Types (`validators/escrow_vault.ak`)

Validator parameters: `(settings_policy: PolicyId, settings_token_name: AssetName)`.  
Multivalidator exposing `mint` (one-shot State-Thread Beacon NFT) and `spend` (state machine).

```aiken
/// Constr 0 [] | Constr 1 [Int, Option<Int>, Option<ByteArray>] | Constr 2 [Int, Bool, ByteArray]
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
    evidence_root: ByteArray,
  }
}

/// Constr 0 [Int, ByteArray, Bool]
pub type Milestone {
  amount: Int,           // Stablecoin base units (6 decimals, > 0)
  spec_hash: ByteArray,  // 32-byte Midnight commitment to private milestone spec
  released: Bool,
}

/// Constr 0 [Address, Int]
pub type BrokerConfig {
  address: Address,      // Payout destination for broker
  fee_bps: Int,          // 1..=2000 (0.01%..=20.00%)
}

/// Constr 0 [19 fields, exact order below]
pub type EscrowDatum {
  deal_id: ByteArray,               // 0: 32-byte State-Thread NFT AssetName = blake2b_256(cbor(seed_utxo))
  buyer: Credential,                // 1: Pluggable Credential (Key or SmartWallet)
  buyer_address: Address,           // 2: Destination for refunds/splits/min-ADA return
  seller: Credential,               // 3: Pluggable Credential (Key or SmartWallet)
  seller_address: Address,          // 4: Destination for milestone/final payouts
  arbiter: Credential,              // 5: Pluggable Credential (Key, SmartWallet M-of-N, or DAO)
  broker: Option<BrokerConfig>,     // 6: Optional atomic 3-way broker commission
  stablecoin: AssetClass,           // 7: Allowlisted stablecoin from Settings
  total_amount: Int,                // 8: Exact sum of milestone amounts (> 0)
  milestones: List<Milestone>,      // 9: 1..=10 milestones
  current_milestone: Int,           // 10: 0-based index of active milestone
  delivery_deadline: Int,           // 11: POSIX ms deadline for seller delivery
  inspection_period_ms: Int,        // 12: >= config.min_inspection_ms
  holdback_bps: Int,                // 13: 0..=5000 (% of final payout locked in ContractsLibrary Linear Vesting)
  holdback_duration_ms: Int,        // 14: > 0 when holdback_bps > 0
  require_midnight_kyc: Bool,       // 15: Requires Midnight ZK-KYC attestation on Fund & Release
  terms_hash: ByteArray,            // 16: 32-byte Midnight persistentHash of NDA & deal terms
  min_ada_lovelace: Int,            // 17: Min-ADA locked on create/fund; returned to buyer_address on close
  status: EscrowStatus,             // 18: Current deal phase
}

/// Inline datum attached to payout outputs to defeat double satisfaction.
/// Constr 0 [ByteArray, Int, Int]
pub type PayoutTag {
  deal_id: ByteArray,    // 32-byte deal ID
  milestone_idx: Int,    // 0..N-1 for milestone payout; -1 for terminal/refund/dispute
  role_tag: Int,         // 0=Seller, 1=Buyer, 2=Broker, 3=Treasury
}
```

### 2.3 Redeemers

```aiken
/// Minting policy redeemer for escrow_vault
pub type EscrowMintRedeemer {
  CreateDeal { seed_utxo: OutputReference }  // Constr 0 [OutputReference]
  BurnDeal { deal_id: ByteArray }            // Constr 1 [ByteArray]
}

/// Spending validator redeemer for escrow_vault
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
- `publish`: delegates directly to `contracts_library/withdraw_zero.accept_registration(certificate)`.
- `withdraw`: validates `MidnightGateRedeemer` and verifies that:
  1. At least `threshold` distinct Ed25519 public keys in `attestor_pks` validly signed `message` (`crypto.verify_ed25519_signature`).
  2. An input from `escrow_script_hash` in `tx.inputs` carries an inline `EscrowDatum` whose `deal_id` and `terms_hash` match the redeemer (preventing cross-deal credential reuse per `contracts_library/authorization.ak` security caution).
  3. Action codes: `1 = KYC_COMPLIANCE`, `2 = DELIVERY_PROOF`, `3 = DISPUTE_VERDICT`.

```aiken
/// Constr 0 [Int, ByteArray]
pub type AttestorSig {
  pk_index: Int,        // Index into attestor_pks parameter
  signature: ByteArray, // 64-byte Ed25519 signature
}

/// Constr 0 [ByteArray, Int, ByteArray, ByteArray, List<AttestorSig>]
pub type MidnightGateRedeemer {
  deal_id: ByteArray,          // 32-byte Escrow deal_id
  action_code: Int,            // 1=KYC, 2=Delivery, 3=Verdict
  terms_hash: ByteArray,       // 32-byte deal terms commitment
  payload_hash: ByteArray,     // 32-byte compliance_nullifier | delivery_hash | verdict_commitment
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

For `action_code == 3` (`DISPUTE_VERDICT`), `payload_hash` MUST equal:
```
verdict_commitment = blake2b_256(
  deal_id
  ++ big_endian_4bytes(buyer_bps)
  ++ big_endian_4bytes(seller_bps)
  ++ verdict_hash                   // 32 bytes
)
```

---

## 3. State Machine & Value Conservation Rules

### 3.1 Fee & Split Math (Exact Integer Arithmetic)
- Protocol fee (ceiling when `protocol_fee_bps > 0`):  
  `protocol_fee = if bps == 0 { 0 } else { (gross * bps + 9999) / 10000 }`
- Broker fee (when `broker == Some(b)`):  
  `broker_fee = (gross * b.fee_bps + 9999) / 10000`
- Holdback (only on final release `ApproveFinal` or `AutoRelease` when `holdback_bps > 0`):  
  `holdback_amount = (net_seller_pre_holdback * holdback_bps) / 10000`  
  `immediate_seller = net_seller_pre_holdback - holdback_amount`
- On holdback lock, output at `Address(Script(config.vesting_script_hash), None)` MUST carry inline `VestingDatum` from `contracts_library/vesting/types` with:
  - `beneficiary == datum.seller`
  - `locker == datum.buyer`
  - `vesting == [VestedAsset { policy_id: datum.stablecoin.policy_id, asset_name: datum.stablecoin.asset_name, total: holdback_amount }]`
  - `start_time == tx_upper_bound`, `end_time == start_time + datum.holdback_duration_ms`, `recovery_time == end_time + 2_592_000_000` (30 days recovery buffer).

### 3.2 Composability Rules (`ContractsLibrary` `docs/ARCHITECTURE.md` §1.1)
Validators **NEVER** assert total `list.length(tx.inputs)`, total `list.length(tx.outputs)`, exact `tx.extra_signatories` equality, or absence of unrelated UTxOs. All payouts use `PayoutTag` inline datums to guarantee anti-double-satisfaction while allowing multi-escrow & vesting composition inside a single transaction.

---

## 4. Security & Adversarial Threat Model (10 Mitigated Threats)

1. **Double Satisfaction:** Every payout output (Seller, Buyer, Broker, Treasury) carries `InlineDatum(PayoutTag { deal_id, milestone_idx, role_tag })` bound to the unique State-Thread NFT `deal_id`.
2. **State-Thread Spoofing:** One-shot mint policy derives `deal_id = blake2b_256(cbor(seed_utxo))`, verifies `seed_utxo` is spent, validates initial datum invariants, and burns `-1` on every terminal close.
3. **Min-ADA Lovelace Theft:** `min_ada_lovelace` is persisted on create/fund and returned to `buyer_address` on terminal close (or kept >= `min_ada_lovelace` on continuing outputs).
4. **Validity Interval Inversion:** Strict helpers reject `NegativeInfinity` on `must_be_after` checks and reject `PositiveInfinity` on `must_be_before` checks.
5. **Milestone Value Leakage:** Continuing escrow UTxO must preserve `remaining_stablecoin >= old_stablecoin - milestone.amount`, identical immutable fields, and the State-Thread NFT.
6. **UTxO Token Dust DoS:** Continuing escrow UTxO may hold **strictly** `{ADA, State-Thread NFT}` (unfunded) or `{ADA, State-Thread NFT, deal stablecoin}` (funded) — zero extraneous tokens allowed.
7. **Absent/Malicious Arbiter:** `MutualOverride` (Buyer + Seller) works even in `Disputed` state; `ArbiterTimeoutFallback` allows safe buyer refund after `disputed_at + config.dispute_timeout_ms`.
8. **Fee Evasion / Excess Fee:** Fee parameters read from NFT-authenticated `Settings` reference input; protocol fee capped `<= 200` bps; `protocol_fee_bps + broker_fee_bps <= 2500`.
9. **Midnight Attestation Replay:** Domain-separated over `(prefix, network_id, deal_id, action_code, terms_hash, payload_hash)` + cross-checked against spent escrow input datum + terminal NFT burn.
10. **Inspection Griefing:** `MarkDelivered` anchors `delivered_at` to finite `tx.validity_range` upper bound; `AutoRelease` requires `lower_bound >= delivered_at + inspection_period_ms` while Buyer can still `RaiseDispute` anytime before expiry.
