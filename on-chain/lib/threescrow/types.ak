use aiken/crypto.{ScriptHash}
use cardano/address.{Address, Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference}

pub const role_seller: Int = 0

pub const role_buyer: Int = 1

pub const role_broker: Int = 2

pub const role_treasury: Int = 3

pub const terminal_milestone_idx: Int = -1

pub const action_kyc_compliance: Int = 1

pub const action_delivery_proof: Int = 2

pub const action_dispute_verdict: Int = 3

pub const bps_denominator: Int = 10_000

pub const max_protocol_fee_bps: Int = 200

pub const max_broker_fee_bps: Int = 2_000

pub const max_total_fee_bps: Int = 2_500

pub const max_holdback_bps: Int = 5_000

pub const min_escrow_ada: Int = 2_000_000

pub const max_milestones: Int = 10

pub const max_tx_window_ms: Int = 1_800_000

pub const holdback_recovery_buffer_ms: Int = 2_592_000_000

pub const midnight_domain_prefix: ByteArray =
  #"337363726f772d6d69646e696768742d7631"

/// Constr 0 [ByteArray, ByteArray]
pub type AssetClass {
  policy_id: PolicyId,
  asset_name: AssetName,
}

/// Constr 0 [Bool, Int, Address, List<AssetClass>, Credential, Int, Int, ScriptHash]
pub type EscrowConfig {
  paused: Bool,
  protocol_fee_bps: Int,
  fee_treasury: Address,
  allowed_stablecoins: List<AssetClass>,
  midnight_gate: Credential,
  min_inspection_ms: Int,
  dispute_timeout_ms: Int,
  vesting_script_hash: ScriptHash,
}

/// Constr 0 [EscrowConfig] (single-field shape required by ContractsLibrary `settings_typed`).
pub type ProtocolSettings {
  config: EscrowConfig,
}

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
  amount: Int,
  spec_hash: ByteArray,
  deadline: Int,
  released: Bool,
}

/// Constr 0 [Address, Int]
pub type BrokerConfig {
  address: Address,
  fee_bps: Int,
}

/// Constr 0 [23 fields, exact spec/3scrow.md order]
pub type EscrowDatum {
  deal_id: ByteArray,
  buyer: Credential,
  buyer_address: Address,
  seller: Credential,
  seller_address: Address,
  arbiter: Credential,
  broker: Option<BrokerConfig>,
  stablecoin: AssetClass,
  total_amount: Int,
  milestones: List<Milestone>,
  current_milestone: Int,
  inspection_period_ms: Int,
  holdback_bps: Int,
  holdback_duration_ms: Int,
  require_midnight_kyc: Bool,
  terms_hash: ByteArray,
  min_ada_lovelace: Int,
  protocol_fee_bps: Int,
  fee_treasury: Address,
  midnight_gate: Credential,
  dispute_timeout_ms: Int,
  vesting_script_hash: ScriptHash,
  status: EscrowStatus,
}

/// Constr 0 [ByteArray, Int, Int]
pub type PayoutTag {
  deal_id: ByteArray,
  milestone_idx: Int,
  role_tag: Int,
}

pub type EscrowMintRedeemer {
  CreateDeal { seed_utxo: OutputReference }
  BurnDeal { deal_id: ByteArray }
}

pub type EscrowSpendRedeemer {
  FundEscrow
  CancelUnfunded
  MarkDelivered { delivery_hash: ByteArray }
  ApproveMilestone
  ApproveFinal
  AutoRelease
  RaiseDispute { evidence_root: ByteArray }
  ResolveDispute { buyer_bps: Int, seller_bps: Int, verdict_hash: ByteArray }
  MutualOverride { buyer_bps: Int, seller_bps: Int }
  TimeoutRefund
  ArbiterTimeoutFallback
}

/// Constr 0 [Int, ByteArray]
pub type AttestorSig {
  pk_index: Int,
  signature: ByteArray,
}

/// Constr 0 [ByteArray, Int, ByteArray, ByteArray, List<AttestorSig>]
pub type MidnightGateRedeemer {
  deal_id: ByteArray,
  action_code: Int,
  terms_hash: ByteArray,
  payload_hash: ByteArray,
  signatures: List<AttestorSig>,
}
