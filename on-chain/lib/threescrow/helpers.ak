use aiken/cbor
use aiken/crypto
use aiken/interval
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use threescrow/types.{
  AssetClass, AwaitingFunding, BrokerConfig, EscrowConfig, EscrowDatum,
  EscrowStatus, Milestone, PayoutTag, ProtocolSettings,
}
use threescrow/value

pub const test_settings_policy: PolicyId =
  #"11111111111111111111111111111111111111111111111111111111"

pub const test_settings_token_name: AssetName = #"73657474696e6773"

pub const test_escrow_policy: PolicyId =
  #"22222222222222222222222222222222222222222222222222222222"

pub const test_stablecoin_policy: PolicyId =
  #"33333333333333333333333333333333333333333333333333333333"

pub const test_stablecoin_name: AssetName = #"745553444378"

pub const test_dust_policy: PolicyId =
  #"99999999999999999999999999999999999999999999999999999999"

pub const test_dust_name: AssetName = #"64757374"

pub const test_vesting_hash: ByteArray =
  #"44444444444444444444444444444444444444444444444444444444"

pub const test_midnight_gate_hash: ByteArray =
  #"55555555555555555555555555555555555555555555555555555555"

pub const test_buyer_vkh: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const test_seller_vkh: ByteArray =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const test_arbiter_vkh: ByteArray =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const test_arbiter_script_hash: ByteArray =
  #"c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1"

pub const test_arbiter_member_0: ByteArray =
  #"c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0"

pub const test_arbiter_member_1: ByteArray =
  #"c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2c2"

pub const test_arbiter_member_2: ByteArray =
  #"c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3"

pub const test_outsider_vkh: ByteArray =
  #"ffffffffffffffffffffffffffffffffffffffffffffffffffffffff"

pub const test_buyer_wallet_hash: ByteArray =
  #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

pub const test_broker_vkh: ByteArray =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

pub const test_treasury_vkh: ByteArray =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

pub const test_terms_hash: ByteArray =
  #"0101010101010101010101010101010101010101010101010101010101010101"

pub const test_spec_hash_0: ByteArray =
  #"0202020202020202020202020202020202020202020202020202020202020202"

pub const test_spec_hash_1: ByteArray =
  #"0303030303030303030303030303030303030303030303030303030303030303"

pub const test_delivery_hash: ByteArray =
  #"0404040404040404040404040404040404040404040404040404040404040404"

pub const test_evidence_root: ByteArray =
  #"0505050505050505050505050505050505050505050505050505050505050505"

pub const test_verdict_hash: ByteArray =
  #"0606060606060606060606060606060606060606060606060606060606060606"

pub const test_milestone_0_deadline: Int = 2_000_000_000

pub const test_milestone_1_deadline: Int = 3_000_000_000

pub const test_stablecoin: AssetClass =
  AssetClass {
    policy_id: test_stablecoin_policy,
    asset_name: test_stablecoin_name,
  }

pub const test_buyer_cred: Credential = VerificationKey(test_buyer_vkh)

pub const test_seller_cred: Credential = VerificationKey(test_seller_vkh)

pub const test_arbiter_cred: Credential = VerificationKey(test_arbiter_vkh)

pub const test_midnight_gate_cred: Credential = Script(test_midnight_gate_hash)

pub const test_buyer_addr: Address = Address(test_buyer_cred, None)

pub const test_seller_addr: Address = Address(test_seller_cred, None)

pub const test_broker_addr: Address =
  Address(VerificationKey(test_broker_vkh), None)

pub const test_treasury_addr: Address =
  Address(VerificationKey(test_treasury_vkh), None)

pub const test_escrow_addr: Address = Address(Script(test_escrow_policy), None)

pub fn mock_out_ref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"1010101010101010101010101010101010101010101010101010101010101010",
    output_index: index,
  }
}

pub fn derived_deal_id(seed_utxo: OutputReference) -> ByteArray {
  crypto.blake2b_256(cbor.serialise(seed_utxo))
}

pub fn mock_wallet_input(out_ref: OutputReference, addr: Address) -> Input {
  Input {
    output_reference: out_ref,
    output: Output {
      address: addr,
      value: assets.from_lovelace(10_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

pub fn default_config() -> EscrowConfig {
  EscrowConfig {
    paused: False,
    protocol_fee_bps: 40,
    fee_treasury: test_treasury_addr,
    allowed_stablecoins: [test_stablecoin],
    midnight_gate: test_midnight_gate_cred,
    min_inspection_ms: 86_400_000,
    dispute_timeout_ms: 604_800_000,
    vesting_script_hash: test_vesting_hash,
  }
}

pub fn mock_settings_ref(config: EscrowConfig) -> Input {
  let current: Data = ProtocolSettings { config }
  Input {
    output_reference: mock_out_ref(99),
    output: Output {
      address: address.from_script(test_settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(test_settings_policy, test_settings_token_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

pub fn default_broker() -> BrokerConfig {
  BrokerConfig { address: test_broker_addr, fee_bps: 250 }
}

pub fn default_datum(seed_utxo: OutputReference) -> EscrowDatum {
  let cfg = default_config()
  EscrowDatum {
    deal_id: derived_deal_id(seed_utxo),
    buyer: test_buyer_cred,
    buyer_address: test_buyer_addr,
    seller: test_seller_cred,
    seller_address: test_seller_addr,
    arbiter: test_arbiter_cred,
    broker: Some(default_broker()),
    stablecoin: test_stablecoin,
    total_amount: 100_000_000,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: False,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 0,
    inspection_period_ms: 86_400_000,
    holdback_bps: 1_000,
    holdback_duration_ms: 604_800_000,
    require_midnight_kyc: False,
    terms_hash: test_terms_hash,
    min_ada_lovelace: 2_000_000,
    protocol_fee_bps: cfg.protocol_fee_bps,
    fee_treasury: cfg.fee_treasury,
    midnight_gate: cfg.midnight_gate,
    dispute_timeout_ms: cfg.dispute_timeout_ms,
    vesting_script_hash: cfg.vesting_script_hash,
    status: AwaitingFunding,
  }
}

pub fn unfunded_value(deal_id: ByteArray, lovelace: Int) -> Assets {
  assets.from_lovelace(lovelace)
    |> assets.add(test_escrow_policy, deal_id, 1)
}

pub fn funded_value(
  deal_id: ByteArray,
  lovelace: Int,
  stablecoin_qty: Int,
) -> Assets {
  unfunded_value(deal_id, lovelace)
    |> assets.add(test_stablecoin_policy, test_stablecoin_name, stablecoin_qty)
}

pub fn escrow_output(datum: EscrowDatum, val: Assets) -> Output {
  Output {
    address: test_escrow_addr,
    value: val,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

pub fn escrow_input(
  out_ref: OutputReference,
  datum: EscrowDatum,
  val: Assets,
) -> Input {
  Input { output_reference: out_ref, output: escrow_output(datum, val) }
}

pub fn tagged_payout_output(
  recipient: Address,
  lovelace: Int,
  stablecoin_qty: Int,
  tag: PayoutTag,
) -> Output {
  let val = if stablecoin_qty > 0 {
    assets.from_lovelace(lovelace)
      |> assets.add(
          test_stablecoin_policy,
          test_stablecoin_name,
          stablecoin_qty,
        )
  } else {
    assets.from_lovelace(lovelace)
  }
  Output {
    address: recipient,
    value: val,
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

pub fn vesting_holdback_output(
  datum: EscrowDatum,
  holdback_amount: Int,
  start_time: Int,
) -> Output {
  let v_datum = value.expected_vesting_datum(
    datum.seller,
    datum.buyer,
    datum.stablecoin,
    holdback_amount,
    start_time,
    datum.holdback_duration_ms,
  )
  Output {
    address: Address(Script(datum.vesting_script_hash), None),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(
          datum.stablecoin.policy_id,
          datum.stablecoin.asset_name,
          holdback_amount,
        ),
    datum: InlineDatum(v_datum),
    reference_script: None,
  }
}

pub fn base_tx(config: EscrowConfig) -> Transaction {
  Transaction {
    ..placeholder,
    reference_inputs: [mock_settings_ref(config)],
    validity_range: interval.between(1_000_000_000, 1_000_060_000),
  }
}

pub fn spend_tx() -> Transaction {
  Transaction {
    ..placeholder,
    validity_range: interval.between(1_000_000_000, 1_000_060_000),
  }
}

pub fn with_status(datum: EscrowDatum, status: EscrowStatus) -> EscrowDatum {
  EscrowDatum { ..datum, status }
}
