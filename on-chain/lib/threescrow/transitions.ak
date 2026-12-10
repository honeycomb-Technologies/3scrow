use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto
use aiken/primitive/bytearray
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use contracts_library/authorization.{is_authorized}
use threescrow/settings
use threescrow/time
use threescrow/types.{
  AwaitingFunding, BrokerConfig, Disputed, EscrowConfig, EscrowDatum, Funded,
  Milestone, PayoutTag, bps_denominator, max_broker_fee_bps, max_holdback_bps,
  max_milestones, max_total_fee_bps, min_escrow_ada, role_broker, role_buyer,
  role_seller, role_treasury, terminal_milestone_idx,
}
use threescrow/value

fn validate_initial_milestones(
  milestones: List<Milestone>,
  expected_total: Int,
) -> Bool {
  let (count, sum, all_valid) = list.foldl(
    milestones,
    (0, 0, True),
    fn(m, acc) {
      let (c, s, ok) = acc
      let valid_m = and {
        m.amount > 0,
        bytearray.length(m.spec_hash) == 32,
        !m.released,
      }
      (c + 1, s + m.amount, ok && valid_m)
    },
  )
  and {
    all_valid,
    count >= 1,
    count <= max_milestones,
    expected_total > 0,
    sum == expected_total,
  }
}

fn is_valid_broker(broker: Option<BrokerConfig>, protocol_fee_bps: Int) -> Bool {
  when broker is {
    None -> True
    Some(b) -> and {
        b.fee_bps >= 1,
        b.fee_bps <= max_broker_fee_bps,
        protocol_fee_bps + b.fee_bps <= max_total_fee_bps,
      }
  }
}

fn is_valid_holdback(holdback_bps: Int, holdback_duration_ms: Int) -> Bool {
  and {
    holdback_bps >= 0,
    holdback_bps <= max_holdback_bps,
    if holdback_bps > 0 {
      holdback_duration_ms > 0
    } else {
      holdback_duration_ms >= 0
    },
  }
}

fn release_milestone_at(
  milestones: List<Milestone>,
  idx: Int,
) -> Option<(Milestone, List<Milestone>)> {
  when milestones is {
    [] -> None
    [head, ..tail] ->
      if idx == 0 {
        if !head.released && head.amount > 0 {
          Some((head, [Milestone { ..head, released: True }, ..tail]))
        } else {
          None
        }
      } else {
        when release_milestone_at(tail, idx - 1) is {
          None -> None
          Some((found, updated_tail)) -> Some((found, [head, ..updated_tail]))
        }
      }
  }
}

/// Locate the unique continuing escrow UTxO carrying `(own_policy, deal_id) == 1`
/// at `own_input.output.address` with an inline `EscrowDatum` and no reference script.
fn expect_continuing_output(
  outputs: List<Output>,
  own_policy: PolicyId,
  own_input: Input,
  deal_id: ByteArray,
) -> (Output, EscrowDatum) {
  expect [cont_output] = list.filter(
    outputs,
    fn(output) {
      output.address == own_input.output.address && assets.quantity_of(
        output.value,
        own_policy,
        deal_id,
      ) == 1
    },
  )
  expect cont_output.reference_script == None
  expect InlineDatum(raw_datum) = cont_output.datum
  expect next_datum: EscrowDatum = raw_datum
  (cont_output, next_datum)
}

fn check_optional_payouts(
  tx: Transaction,
  datum: EscrowDatum,
  config: EscrowConfig,
  milestone_idx: Int,
  seller_amount: Int,
  broker_amount: Int,
  treasury_amount: Int,
) -> Bool {
  let seller_ok = seller_amount <= 0 || value.has_tagged_payout(
    tx.outputs,
    datum.seller_address,
    datum.stablecoin,
    seller_amount,
    0,
    PayoutTag { deal_id: datum.deal_id, milestone_idx, role_tag: role_seller },
  )
  let broker_ok = broker_amount <= 0 || when datum.broker is {
    None -> False
    Some(b) ->
      value.has_tagged_payout(
        tx.outputs,
        b.address,
        datum.stablecoin,
        broker_amount,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx,
          role_tag: role_broker,
        },
      )
  }
  let treasury_ok = treasury_amount <= 0 || value.has_tagged_payout(
    tx.outputs,
    config.fee_treasury,
    datum.stablecoin,
    treasury_amount,
    0,
    PayoutTag { deal_id: datum.deal_id, milestone_idx, role_tag: role_treasury },
  )
  and {
    seller_ok,
    broker_ok,
    treasury_ok,
  }
}

/// Shared non-final milestone settlement used by `ApproveMilestone` and non-final `AutoRelease`.
fn settle_non_final_milestone(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
  funded_at: Int,
) -> Bool {
  let n = list.length(datum.milestones)
  expect datum.current_milestone >= 0 && datum.current_milestone < n - 1
  expect Some((m, updated_milestones)) = release_milestone_at(
    datum.milestones,
    datum.current_milestone,
  )

  let split = value.calc_milestone_split(
    m.amount,
    config.protocol_fee_bps,
    datum.broker,
  )
  let payouts_ok = check_optional_payouts(
    tx,
    datum,
    config,
    datum.current_milestone,
    split.seller_net,
    split.broker_fee,
    split.protocol_fee,
  )

  let (cont_output, next_datum) = expect_continuing_output(
    tx.outputs,
    own_policy,
    own_input,
    datum.deal_id,
  )
  let expected_datum = EscrowDatum {
    ..datum,
    milestones: updated_milestones,
    current_milestone: datum.current_milestone + 1,
    status: Funded { funded_at, delivered_at: None, delivery_hash: None },
  }
  let old_stable = assets.quantity_of(
    own_input.output.value,
    datum.stablecoin.policy_id,
    datum.stablecoin.asset_name,
  )
  let remaining_required = old_stable - m.amount

  and {
    payouts_ok,
    next_datum == expected_datum,
    value.has_strict_funded_assets(
      cont_output.value,
      own_policy,
      datum.deal_id,
      datum.stablecoin,
      remaining_required,
      datum.min_ada_lovelace,
    ),
  }
}

/// Shared terminal final-milestone settlement used by `ApproveFinal` and final `AutoRelease`.
fn settle_final_release(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
) -> Bool {
  let n = list.length(datum.milestones)
  expect datum.current_milestone == n - 1
  expect Some((m, _)) = release_milestone_at(
    datum.milestones,
    datum.current_milestone,
  )

  let remaining = assets.quantity_of(
    own_input.output.value,
    datum.stablecoin.policy_id,
    datum.stablecoin.asset_name,
  )
  expect remaining >= m.amount && remaining > 0
  expect assets.quantity_of(tx.mint, own_policy, datum.deal_id) == -1

  let split = value.calc_final_split(
    remaining,
    config.protocol_fee_bps,
    datum.broker,
    datum.holdback_bps,
  )
  let payouts_ok = check_optional_payouts(
    tx,
    datum,
    config,
    terminal_milestone_idx,
    split.immediate_seller,
    split.broker_fee,
    split.protocol_fee,
  )
  let buyer_min_ada_ok = value.has_tagged_payout(
    tx.outputs,
    datum.buyer_address,
    datum.stablecoin,
    0,
    datum.min_ada_lovelace,
    PayoutTag {
      deal_id: datum.deal_id,
      milestone_idx: terminal_milestone_idx,
      role_tag: role_buyer,
    },
  )
  let holdback_ok = if split.holdback_amount > 0 {
    expect Some(upper) = time.finite_upper_bound(tx.validity_range)
    value.has_vesting_holdback_output(
      tx.outputs,
      config.vesting_script_hash,
      datum.seller,
      datum.buyer,
      datum.stablecoin,
      split.holdback_amount,
      upper,
      datum.holdback_duration_ms,
    )
  } else {
    True
  }

  and {
    payouts_ok,
    buyer_min_ada_ok,
    holdback_ok,
  }
}

/// Validate `CreateDeal` mint: one-shot beacon NFT creation + full initial datum invariants.
pub fn validate_create_deal(
  tx: Transaction,
  policy_id: PolicyId,
  config: EscrowConfig,
  seed_utxo: OutputReference,
) -> Bool {
  let seed_spent = list.any(
    tx.inputs,
    fn(input) { input.output_reference == seed_utxo },
  )
  let deal_id = crypto.blake2b_256(cbor.serialise(seed_utxo))

  expect [Pair(minted_name, 1)] = tx.mint
    |> assets.tokens(policy_id)
    |> dict.to_pairs()

  expect [escrow_out] = list.filter(
    tx.outputs,
    fn(output) {
      output.address.payment_credential == Script(policy_id) && assets.quantity_of(
        output.value,
        policy_id,
        deal_id,
      ) == 1
    },
  )
  expect escrow_out.reference_script == None
  expect InlineDatum(raw_datum) = escrow_out.datum
  expect datum: EscrowDatum = raw_datum

  and {
    !config.paused,
    seed_spent,
    minted_name == deal_id,
    datum.deal_id == deal_id,
    settings.is_allowed_stablecoin(config, datum.stablecoin),
    datum.buyer_address.payment_credential == datum.buyer,
    datum.seller_address.payment_credential == datum.seller,
    validate_initial_milestones(datum.milestones, datum.total_amount),
    datum.current_milestone == 0,
    datum.delivery_deadline > 0,
    datum.inspection_period_ms >= config.min_inspection_ms,
    is_valid_holdback(datum.holdback_bps, datum.holdback_duration_ms),
    is_valid_broker(datum.broker, config.protocol_fee_bps),
    bytearray.length(datum.terms_hash) == 32,
    datum.min_ada_lovelace >= min_escrow_ada,
    datum.status == AwaitingFunding,
    value.has_strict_unfunded_assets(
      escrow_out.value,
      policy_id,
      deal_id,
      datum.min_ada_lovelace,
    ),
  }
}

/// Validate `BurnDeal` mint: burns `-1` of `deal_id` and never mints under `policy_id`.
/// Allows burning multiple deal NFTs in a single composable transaction.
pub fn validate_burn_deal(
  tx: Transaction,
  policy_id: PolicyId,
  deal_id: ByteArray,
) -> Bool {
  let policy_tokens = assets.tokens(tx.mint, policy_id)
  let all_single_burns = dict.foldl(
    policy_tokens,
    True,
    fn(_name, qty, acc) { acc && qty == -1 },
  )
  and {
    assets.quantity_of(tx.mint, policy_id, deal_id) == -1,
    all_single_burns,
  }
}

/// `AwaitingFunding -> Funded`: buyer locks exact `total_amount` stablecoin.
pub fn validate_fund_escrow(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
) -> Bool {
  expect AwaitingFunding = datum.status
  expect Some(upper) = time.finite_upper_bound(tx.validity_range)

  let buyer_ok = is_authorized(
    datum.buyer,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let kyc_ok = !datum.require_midnight_kyc || is_authorized(
    config.midnight_gate,
    tx.extra_signatories,
    tx.withdrawals,
  )

  let (cont_output, next_datum) = expect_continuing_output(
    tx.outputs,
    own_policy,
    own_input,
    datum.deal_id,
  )
  let expected_datum = EscrowDatum {
    ..datum,
    status: Funded { funded_at: upper, delivered_at: None, delivery_hash: None },
  }

  and {
    buyer_ok,
    kyc_ok,
    next_datum == expected_datum,
    value.has_strict_funded_assets_exact(
      cont_output.value,
      own_policy,
      datum.deal_id,
      datum.stablecoin,
      datum.total_amount,
      datum.min_ada_lovelace,
    ),
  }
}

/// `AwaitingFunding -> Closed`: buyer or seller cancels before funding, returning min-ADA to buyer.
pub fn validate_cancel_unfunded(
  tx: Transaction,
  own_policy: PolicyId,
  datum: EscrowDatum,
) -> Bool {
  expect AwaitingFunding = datum.status

  let party_ok = is_authorized(
    datum.buyer,
    tx.extra_signatories,
    tx.withdrawals,
  ) || is_authorized(datum.seller, tx.extra_signatories, tx.withdrawals)
  let burned = assets.quantity_of(tx.mint, own_policy, datum.deal_id) == -1
  let refund_ok = value.has_tagged_payout(
    tx.outputs,
    datum.buyer_address,
    datum.stablecoin,
    0,
    datum.min_ada_lovelace,
    PayoutTag {
      deal_id: datum.deal_id,
      milestone_idx: terminal_milestone_idx,
      role_tag: role_buyer,
    },
  )

  and {
    party_ok,
    burned,
    refund_ok,
  }
}

/// `Funded { delivered_at: None } -> Funded { delivered_at: Some(upper), delivery_hash: Some(hash) }`.
pub fn validate_mark_delivered(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  delivery_hash: ByteArray,
) -> Bool {
  expect Funded { funded_at, delivered_at: None, delivery_hash: None } = datum.status
  expect Some(upper) = time.finite_upper_bound(tx.validity_range)

  let seller_ok = is_authorized(
    datum.seller,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let before_deadline = time.must_be_before(
    tx.validity_range,
    datum.delivery_deadline,
  )
  let hash_ok = bytearray.length(delivery_hash) == 32

  let (cont_output, next_datum) = expect_continuing_output(
    tx.outputs,
    own_policy,
    own_input,
    datum.deal_id,
  )
  let expected_datum = EscrowDatum {
    ..datum,
    status: Funded {
      funded_at,
      delivered_at: Some(upper),
      delivery_hash: Some(delivery_hash),
    },
  }
  let old_stable = assets.quantity_of(
    own_input.output.value,
    datum.stablecoin.policy_id,
    datum.stablecoin.asset_name,
  )

  and {
    seller_ok,
    before_deadline,
    hash_ok,
    next_datum == expected_datum,
    value.has_strict_funded_assets(
      cont_output.value,
      own_policy,
      datum.deal_id,
      datum.stablecoin,
      old_stable,
      datum.min_ada_lovelace,
    ),
  }
}

/// Buyer approves a non-final milestone, releasing its net payout and advancing `current_milestone`.
pub fn validate_approve_milestone(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
) -> Bool {
  expect Funded { funded_at, .. } = datum.status

  let buyer_ok = is_authorized(
    datum.buyer,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let kyc_ok = !datum.require_midnight_kyc || is_authorized(
    config.midnight_gate,
    tx.extra_signatories,
    tx.withdrawals,
  )

  and {
    buyer_ok,
    kyc_ok,
    settle_non_final_milestone(
      tx,
      own_policy,
      own_input,
      datum,
      config,
      funded_at,
    ),
  }
}

/// Buyer approves the final milestone, closing the deal and settling payouts + optional vesting holdback.
pub fn validate_approve_final(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
) -> Bool {
  expect Funded { .. } = datum.status

  let buyer_ok = is_authorized(
    datum.buyer,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let kyc_ok = !datum.require_midnight_kyc || is_authorized(
    config.midnight_gate,
    tx.extra_signatories,
    tx.withdrawals,
  )

  and {
    buyer_ok,
    kyc_ok,
    settle_final_release(tx, own_policy, own_input, datum, config),
  }
}

/// Seller auto-releases the active milestone (non-final or final) once `delivered_at + inspection_period_ms` has passed.
pub fn validate_auto_release(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
) -> Bool {
  expect Funded { funded_at, delivered_at: Some(delivered_at), .. } = datum.status

  let seller_ok = is_authorized(
    datum.seller,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let inspection_elapsed = time.must_be_after(
    tx.validity_range,
    delivered_at + datum.inspection_period_ms,
  )
  let n = list.length(datum.milestones)
  let settlement_ok = if datum.current_milestone < n - 1 {
    settle_non_final_milestone(
      tx,
      own_policy,
      own_input,
      datum,
      config,
      funded_at,
    )
  } else {
    settle_final_release(tx, own_policy, own_input, datum, config)
  }

  and {
    seller_ok,
    inspection_elapsed,
    settlement_ok,
  }
}

/// `Funded -> Disputed`: buyer or seller escalates with a 32-byte Midnight evidence commitment.
pub fn validate_raise_dispute(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  evidence_root: ByteArray,
) -> Bool {
  expect Funded { .. } = datum.status
  expect Some(upper) = time.finite_upper_bound(tx.validity_range)

  let buyer_auth = is_authorized(
    datum.buyer,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let seller_auth = is_authorized(
    datum.seller,
    tx.extra_signatories,
    tx.withdrawals,
  )
  expect buyer_auth || seller_auth

  let (cont_output, next_datum) = expect_continuing_output(
    tx.outputs,
    own_policy,
    own_input,
    datum.deal_id,
  )
  expect  
      Disputed {
        disputed_at: next_disputed_at,
        raised_by_buyer: next_raised_by_buyer,
        evidence_root: next_evidence_root,
      }
    = next_datum.status

  let raiser_ok = if buyer_auth && seller_auth {
    True
  } else {
    next_raised_by_buyer == buyer_auth
  }
  let expected_datum = EscrowDatum {
    ..datum,
    status: Disputed {
      disputed_at: upper,
      raised_by_buyer: next_raised_by_buyer,
      evidence_root,
    },
  }
  let old_stable = assets.quantity_of(
    own_input.output.value,
    datum.stablecoin.policy_id,
    datum.stablecoin.asset_name,
  )

  and {
    bytearray.length(evidence_root) == 32,
    next_disputed_at == upper,
    next_evidence_root == evidence_root,
    raiser_ok,
    next_datum == expected_datum,
    value.has_strict_funded_assets(
      cont_output.value,
      own_policy,
      datum.deal_id,
      datum.stablecoin,
      old_stable,
      datum.min_ada_lovelace,
    ),
  }
}

/// `Disputed -> Closed`: arbiter + Midnight dispute verdict attestation settles remaining funds.
pub fn validate_resolve_dispute(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
  buyer_bps: Int,
  seller_bps: Int,
  verdict_hash: ByteArray,
) -> Bool {
  expect Disputed { .. } = datum.status

  let arbiter_ok = is_authorized(
    datum.arbiter,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let gate_ok = is_authorized(
    config.midnight_gate,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let split_params_ok = and {
    buyer_bps >= 0,
    seller_bps >= 0,
    buyer_bps + seller_bps == bps_denominator,
    bytearray.length(verdict_hash) == 32,
  }
  let burned = assets.quantity_of(tx.mint, own_policy, datum.deal_id) == -1

  let remaining = assets.quantity_of(
    own_input.output.value,
    datum.stablecoin.policy_id,
    datum.stablecoin.asset_name,
  )
  let split = value.calc_dispute_split(
    remaining,
    config.protocol_fee_bps,
    datum.broker,
    buyer_bps,
  )
  let payouts_ok = check_optional_payouts(
    tx,
    datum,
    config,
    terminal_milestone_idx,
    split.seller_net,
    split.broker_fee,
    split.protocol_fee,
  )
  let buyer_ok = value.has_tagged_payout(
    tx.outputs,
    datum.buyer_address,
    datum.stablecoin,
    split.buyer_share,
    datum.min_ada_lovelace,
    PayoutTag {
      deal_id: datum.deal_id,
      milestone_idx: terminal_milestone_idx,
      role_tag: role_buyer,
    },
  )

  and {
    arbiter_ok,
    gate_ok,
    split_params_ok,
    burned,
    payouts_ok,
    buyer_ok,
  }
}

/// `Funded | Disputed -> Closed`: buyer + seller mutually agree on an arbitrary split.
/// 100% buyer refund incurs zero protocol or broker fees.
pub fn validate_mutual_override(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
  buyer_bps: Int,
  seller_bps: Int,
) -> Bool {
  let valid_phase = when datum.status is {
    Funded { .. } -> True
    Disputed { .. } -> True
    AwaitingFunding -> False
  }
  let buyer_auth = is_authorized(
    datum.buyer,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let seller_auth = is_authorized(
    datum.seller,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let split_params_ok = and {
    buyer_bps >= 0,
    seller_bps >= 0,
    buyer_bps + seller_bps == bps_denominator,
  }
  let burned = assets.quantity_of(tx.mint, own_policy, datum.deal_id) == -1

  let remaining = assets.quantity_of(
    own_input.output.value,
    datum.stablecoin.policy_id,
    datum.stablecoin.asset_name,
  )
  let split = value.calc_mutual_split(
    remaining,
    config.protocol_fee_bps,
    datum.broker,
    buyer_bps,
  )
  let payouts_ok = check_optional_payouts(
    tx,
    datum,
    config,
    terminal_milestone_idx,
    split.seller_net,
    split.broker_fee,
    split.protocol_fee,
  )
  let buyer_ok = value.has_tagged_payout(
    tx.outputs,
    datum.buyer_address,
    datum.stablecoin,
    split.buyer_share,
    datum.min_ada_lovelace,
    PayoutTag {
      deal_id: datum.deal_id,
      milestone_idx: terminal_milestone_idx,
      role_tag: role_buyer,
    },
  )

  and {
    valid_phase,
    buyer_auth,
    seller_auth,
    split_params_ok,
    burned,
    payouts_ok,
    buyer_ok,
  }
}

/// `Funded { delivered_at: None } -> Closed`: buyer reclaims 100% after `delivery_deadline`.
pub fn validate_timeout_refund(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
) -> Bool {
  expect Funded { delivered_at: None, .. } = datum.status

  let buyer_ok = is_authorized(
    datum.buyer,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let deadline_passed = time.must_be_after(
    tx.validity_range,
    datum.delivery_deadline,
  )
  let burned = assets.quantity_of(tx.mint, own_policy, datum.deal_id) == -1
  let remaining = assets.quantity_of(
    own_input.output.value,
    datum.stablecoin.policy_id,
    datum.stablecoin.asset_name,
  )
  let refund_ok = value.has_tagged_payout(
    tx.outputs,
    datum.buyer_address,
    datum.stablecoin,
    remaining,
    datum.min_ada_lovelace,
    PayoutTag {
      deal_id: datum.deal_id,
      milestone_idx: terminal_milestone_idx,
      role_tag: role_buyer,
    },
  )

  and {
    buyer_ok,
    deadline_passed,
    burned,
    refund_ok,
  }
}

/// `Disputed -> Closed`: buyer reclaims 100% if arbiter fails to act within `config.dispute_timeout_ms`.
pub fn validate_arbiter_timeout_fallback(
  tx: Transaction,
  own_policy: PolicyId,
  own_input: Input,
  datum: EscrowDatum,
  config: EscrowConfig,
) -> Bool {
  expect Disputed { disputed_at, .. } = datum.status

  let buyer_ok = is_authorized(
    datum.buyer,
    tx.extra_signatories,
    tx.withdrawals,
  )
  let timeout_passed = time.must_be_after(
    tx.validity_range,
    disputed_at + config.dispute_timeout_ms,
  )
  let burned = assets.quantity_of(tx.mint, own_policy, datum.deal_id) == -1
  let remaining = assets.quantity_of(
    own_input.output.value,
    datum.stablecoin.policy_id,
    datum.stablecoin.asset_name,
  )
  let refund_ok = value.has_tagged_payout(
    tx.outputs,
    datum.buyer_address,
    datum.stablecoin,
    remaining,
    datum.min_ada_lovelace,
    PayoutTag {
      deal_id: datum.deal_id,
      milestone_idx: terminal_milestone_idx,
      role_tag: role_buyer,
    },
  )

  and {
    buyer_ok,
    timeout_passed,
    burned,
    refund_ok,
  }
}
