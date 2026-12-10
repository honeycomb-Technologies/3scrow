use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/math
use cardano/address.{Address, Credential, Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Datum, InlineDatum, Output}
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use threescrow/types.{
  AssetClass, BrokerConfig, PayoutTag, bps_denominator,
  holdback_recovery_buffer_ms,
}

pub type MilestoneSplit {
  protocol_fee: Int,
  broker_fee: Int,
  seller_net: Int,
}

pub type FinalSplit {
  protocol_fee: Int,
  broker_fee: Int,
  holdback_amount: Int,
  immediate_seller: Int,
}

pub type ResolutionSplit {
  protocol_fee: Int,
  broker_fee: Int,
  buyer_share: Int,
  seller_net: Int,
}

/// Ceiling protocol fee per spec/3scrow.md §3.1.
pub fn calc_protocol_fee(gross: Int, bps: Int) -> Int {
  if gross <= 0 || bps <= 0 {
    0
  } else {
    ( gross * bps + bps_denominator - 1 ) / bps_denominator
  }
}

/// Ceiling broker fee per spec/3scrow.md §3.1.
pub fn calc_broker_fee(gross: Int, broker: Option<BrokerConfig>) -> Int {
  when broker is {
    None -> 0
    Some(b) ->
      if gross <= 0 || b.fee_bps <= 0 {
        0
      } else {
        ( gross * b.fee_bps + bps_denominator - 1 ) / bps_denominator
      }
  }
}

/// Broker fee bounded by remaining `gross - protocol_fee` so `gross == 1` with
/// both ceiling fees cannot underflow `seller_net`. Identical to `calc_broker_fee`
/// for all `gross >= 2` under valid fee caps.
pub fn calc_capped_broker_fee(
  gross: Int,
  protocol_fee: Int,
  broker: Option<BrokerConfig>,
) -> Int {
  let raw = calc_broker_fee(gross, broker)
  math.min(raw, math.max(0, gross - protocol_fee))
}

/// Floor linear-vesting holdback per spec/3scrow.md §3.1.
pub fn calc_holdback(net_seller_pre_holdback: Int, holdback_bps: Int) -> Int {
  if net_seller_pre_holdback <= 0 || holdback_bps <= 0 {
    0
  } else {
    net_seller_pre_holdback * holdback_bps / bps_denominator
  }
}

/// Pure non-final milestone payout breakdown.
pub fn calc_milestone_split(
  gross: Int,
  protocol_fee_bps: Int,
  broker: Option<BrokerConfig>,
) -> MilestoneSplit {
  let protocol_fee = calc_protocol_fee(gross, protocol_fee_bps)
  let broker_fee = calc_capped_broker_fee(gross, protocol_fee, broker)
  let seller_net = gross - protocol_fee - broker_fee
  MilestoneSplit { protocol_fee, broker_fee, seller_net }
}

/// Pure final release payout breakdown including optional vesting holdback.
pub fn calc_final_split(
  gross: Int,
  protocol_fee_bps: Int,
  broker: Option<BrokerConfig>,
  holdback_bps: Int,
) -> FinalSplit {
  let protocol_fee = calc_protocol_fee(gross, protocol_fee_bps)
  let broker_fee = calc_capped_broker_fee(gross, protocol_fee, broker)
  let net_seller_pre_holdback = gross - protocol_fee - broker_fee
  let holdback_amount = calc_holdback(net_seller_pre_holdback, holdback_bps)
  let immediate_seller = net_seller_pre_holdback - holdback_amount
  FinalSplit { protocol_fee, broker_fee, holdback_amount, immediate_seller }
}

/// Pure dispute verdict payout breakdown: protocol fee on `remaining`, split
/// `distributable` by `(buyer_bps, seller_bps)`, broker fee on `seller_gross`.
pub fn calc_dispute_split(
  remaining: Int,
  protocol_fee_bps: Int,
  broker: Option<BrokerConfig>,
  buyer_bps: Int,
) -> ResolutionSplit {
  let protocol_fee = calc_protocol_fee(remaining, protocol_fee_bps)
  let distributable = remaining - protocol_fee
  let buyer_share = distributable * buyer_bps / bps_denominator
  let seller_gross = distributable - buyer_share
  let broker_fee = calc_broker_fee(seller_gross, broker)
  let seller_net = seller_gross - broker_fee
  ResolutionSplit { protocol_fee, broker_fee, buyer_share, seller_net }
}

/// Pure mutual override breakdown: 100% buyer refund incurs zero fees; fees
/// apply strictly to `seller_gross`.
pub fn calc_mutual_split(
  remaining: Int,
  protocol_fee_bps: Int,
  broker: Option<BrokerConfig>,
  buyer_bps: Int,
) -> ResolutionSplit {
  let buyer_share = remaining * buyer_bps / bps_denominator
  let seller_gross = remaining - buyer_share
  let protocol_fee = calc_protocol_fee(seller_gross, protocol_fee_bps)
  let broker_fee = calc_capped_broker_fee(seller_gross, protocol_fee, broker)
  let seller_net = seller_gross - protocol_fee - broker_fee
  ResolutionSplit { protocol_fee, broker_fee, buyer_share, seller_net }
}

/// Strictly `{ADA >= min_ada, (beacon_policy, deal_id) == 1}` with zero dust.
pub fn has_strict_unfunded_assets(
  val: Assets,
  beacon_policy: PolicyId,
  deal_id: AssetName,
  min_ada: Int,
) -> Bool {
  and {
    assets.lovelace_of(val) >= min_ada,
    assets.has_nft_strict(val, beacon_policy, deal_id),
  }
}

/// Strictly `{ADA >= min_ada, (beacon_policy, deal_id) == 1, stablecoin >= min_stablecoin}`
/// with zero extraneous token dust.
pub fn has_strict_funded_assets(
  val: Assets,
  beacon_policy: PolicyId,
  deal_id: AssetName,
  stablecoin: AssetClass,
  min_stablecoin: Int,
  min_ada: Int,
) -> Bool {
  let no_dust = assets.reduce(
    val,
    True,
    fn(policy, name, _qty, acc) {
      acc && (
        policy == assets.ada_policy_id || policy == beacon_policy && name == deal_id || policy == stablecoin.policy_id && name == stablecoin.asset_name
      )
    },
  )
  and {
    min_stablecoin > 0,
    assets.lovelace_of(val) >= min_ada,
    assets.quantity_of(val, beacon_policy, deal_id) == 1,
    assets.quantity_of(val, stablecoin.policy_id, stablecoin.asset_name) >= min_stablecoin,
    no_dust,
  }
}

/// Strictly `{ADA >= min_ada, (beacon_policy, deal_id) == 1, stablecoin == exact_stablecoin}`
/// with zero extraneous token dust.
pub fn has_strict_funded_assets_exact(
  val: Assets,
  beacon_policy: PolicyId,
  deal_id: AssetName,
  stablecoin: AssetClass,
  exact_stablecoin: Int,
  min_ada: Int,
) -> Bool {
  and {
    has_strict_funded_assets(
      val,
      beacon_policy,
      deal_id,
      stablecoin,
      exact_stablecoin,
      min_ada,
    ),
    assets.quantity_of(val, stablecoin.policy_id, stablecoin.asset_name) == exact_stablecoin,
  }
}

/// Verify an output pays at least `min_stablecoin` and `min_lovelace` to
/// `recipient` carrying `InlineDatum(tag)` to prevent double satisfaction.
pub fn has_tagged_payout(
  outputs: List<Output>,
  recipient: Address,
  stablecoin: AssetClass,
  min_stablecoin: Int,
  min_lovelace: Int,
  tag: PayoutTag,
) -> Bool {
  let expected_datum: Datum = InlineDatum(tag)
  list.any(
    outputs,
    fn(output) {
      and {
        output.address == recipient,
        output.datum == expected_datum,
        assets.lovelace_of(output.value) >= min_lovelace,
        min_stablecoin <= 0 || assets.quantity_of(
          output.value,
          stablecoin.policy_id,
          stablecoin.asset_name,
        ) >= min_stablecoin,
      }
    },
  )
}

/// Verify an atomic holdback output locked at ContractsLibrary `linear_vesting`
/// (`Address(Script(vesting_script_hash), None)`) with exact `VestingDatum`
/// and clean asset set (`{ADA, stablecoin}`).
pub fn has_vesting_holdback_output(
  outputs: List<Output>,
  vesting_script_hash: ScriptHash,
  seller: Credential,
  buyer: Credential,
  stablecoin: AssetClass,
  holdback_amount: Int,
  start_time: Int,
  holdback_duration_ms: Int,
) -> Bool {
  let target_address = Address(Script(vesting_script_hash), None)
  let end_time = start_time + holdback_duration_ms
  let expected_datum: Datum = InlineDatum(
    VestingDatum {
      beneficiary: seller,
      locker: buyer,
      vesting: [
        VestedAsset {
          policy: stablecoin.policy_id,
          name: stablecoin.asset_name,
          total: holdback_amount,
        },
      ],
      start_time,
      end_time,
      recovery_time: end_time + holdback_recovery_buffer_ms,
    },
  )

  and {
    holdback_amount > 0,
    holdback_duration_ms > 0,
    list.any(
      outputs,
      fn(output) {
        let is_clean_vesting_value = assets.reduce(
          output.value,
          True,
          fn(policy, name, _qty, acc) {
            acc && (
              policy == assets.ada_policy_id || policy == stablecoin.policy_id && name == stablecoin.asset_name
            )
          },
        )
        and {
          output.address == target_address,
          output.datum == expected_datum,
          output.reference_script == None,
          assets.quantity_of(
            output.value,
            stablecoin.policy_id,
            stablecoin.asset_name,
          ) >= holdback_amount,
          is_clean_vesting_value,
        }
      },
    ),
  }
}
