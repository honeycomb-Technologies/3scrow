use aiken/fuzz
use aiken/interval.{
  Finite, Interval, IntervalBound, NegativeInfinity, PositiveInfinity,
}
use cardano/address.{Address, VerificationKey}
use cardano/assets
use cardano/transaction.{Transaction}
use escrow_vault
use threescrow/helpers.{
  default_datum, escrow_input, funded_value, mock_out_ref, spend_tx,
  tagged_payout_output, test_broker_addr, test_buyer_addr, test_buyer_vkh,
  test_escrow_policy, test_evidence_root, test_milestone_0_deadline,
  test_seller_addr, test_seller_vkh, test_settings_policy,
  test_settings_token_name, test_spec_hash_0, test_treasury_addr,
  vesting_holdback_output,
}
use threescrow/time
use threescrow/types.{
  ApproveFinal, ArbiterTimeoutFallback, BrokerConfig, Disputed, EscrowDatum,
  Funded, Milestone, MutualOverride, PayoutTag, bps_denominator,
  max_broker_fee_bps, max_holdback_bps, max_protocol_fee_bps, max_tx_window_ms,
  role_broker, role_buyer, role_seller, role_treasury, terminal_milestone_idx,
}
use threescrow/value

fn fuzzer_broker() -> Fuzzer<Option<BrokerConfig>> {
  let has_broker <- fuzz.and_then(fuzz.bool())
  if has_broker {
    let bps <- fuzz.map(fuzz.int_between(1, max_broker_fee_bps))
    Some(
      BrokerConfig {
        address: Address(
          VerificationKey(
            #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
          ),
          None,
        ),
        fee_bps: bps,
      },
    )
  } else {
    fuzz.constant(None)
  }
}

test prop_milestone_value_conservation(
  (gross, protocol_bps, broker) via fuzz.tuple3(
    fuzz.int_between(1, 10_000_000_000_000),
    fuzz.int_between(0, max_protocol_fee_bps),
    fuzzer_broker(),
  ),
) {
  let s = value.calc_milestone_split(gross, protocol_bps, broker)
  and {
    s.protocol_fee >= 0,
    s.broker_fee >= 0,
    s.seller_net >= 0,
    s.protocol_fee + s.broker_fee + s.seller_net == gross,
  }
}

test prop_final_release_value_conservation(
  (gross, protocol_bps, broker, holdback_bps) via fuzz.tuple4(
    fuzz.int_between(1, 10_000_000_000_000),
    fuzz.int_between(0, max_protocol_fee_bps),
    fuzzer_broker(),
    fuzz.int_between(0, max_holdback_bps),
  ),
) {
  let s = value.calc_final_split(gross, protocol_bps, broker, holdback_bps)
  let net_pre_holdback = gross - s.protocol_fee - s.broker_fee
  and {
    s.protocol_fee >= 0,
    s.broker_fee >= 0,
    s.holdback_amount >= 0,
    s.immediate_seller >= 0,
    s.holdback_amount * 2 <= net_pre_holdback,
    s.protocol_fee + s.broker_fee + s.holdback_amount + s.immediate_seller == gross,
  }
}

test prop_protocol_fee_ceiling_bounds(
  (gross, bps) via fuzz.tuple(
    fuzz.int_between(1, 10_000_000_000_000),
    fuzz.int_between(0, max_protocol_fee_bps),
  ),
) {
  let fee = value.calc_protocol_fee(gross, bps)
  if bps == 0 {
    fee == 0
  } else {
    and {
      fee >= 1,
      fee <= gross,
      fee * bps_denominator >= gross * bps,
      fee * bps_denominator < gross * bps + bps_denominator,
    }
  }
}

test prop_dispute_split_conservation(
  (remaining, protocol_bps, broker, buyer_bps) via fuzz.tuple4(
    fuzz.int_between(1, 10_000_000_000_000),
    fuzz.int_between(0, max_protocol_fee_bps),
    fuzzer_broker(),
    fuzz.int_between(0, bps_denominator),
  ),
) {
  let s = value.calc_dispute_split(remaining, protocol_bps, broker, buyer_bps)
  and {
    s.protocol_fee >= 0,
    s.broker_fee >= 0,
    s.buyer_share >= 0,
    s.seller_net >= 0,
    s.protocol_fee + s.broker_fee + s.buyer_share + s.seller_net == remaining,
  }
}

test prop_mutual_override_conservation(
  (remaining, protocol_bps, broker, buyer_bps) via fuzz.tuple4(
    fuzz.int_between(1, 10_000_000_000_000),
    fuzz.int_between(0, max_protocol_fee_bps),
    fuzzer_broker(),
    fuzz.int_between(0, bps_denominator),
  ),
) {
  let s = value.calc_mutual_split(remaining, protocol_bps, broker, buyer_bps)
  let zero_fee_on_full_refund = if buyer_bps == bps_denominator {
    s.protocol_fee == 0 && s.broker_fee == 0 && s.seller_net == 0 && s.buyer_share == remaining
  } else {
    True
  }
  and {
    s.protocol_fee >= 0,
    s.broker_fee >= 0,
    s.buyer_share >= 0,
    s.seller_net >= 0,
    s.protocol_fee + s.broker_fee + s.buyer_share + s.seller_net == remaining,
    zero_fee_on_full_refund,
  }
}

test prop_time_interval_strictness(
  (low, width, offset) via fuzz.tuple3(
    fuzz.int_between(1, 10_000_000_000),
    fuzz.int_between(0, max_tx_window_ms),
    fuzz.int_between(1, 1_000_000),
  ),
) {
  let high = low + width
  let valid_range = interval.between(low, high)
  let oversized_range = interval.between(low, low + max_tx_window_ms + offset)
  let inverted_range = interval.between(high + 1, low)
  let pos_inf_range = Interval {
    lower_bound: IntervalBound { bound_type: Finite(low), is_inclusive: True },
    upper_bound: IntervalBound {
      bound_type: PositiveInfinity,
      is_inclusive: True,
    },
  }
  let neg_inf_range = Interval {
    lower_bound: IntervalBound {
      bound_type: NegativeInfinity,
      is_inclusive: True,
    },
    upper_bound: IntervalBound { bound_type: Finite(high), is_inclusive: True },
  }
  and {
    time.finite_lower_bound(valid_range) == Some(low),
    time.finite_upper_bound(valid_range) == Some(high),
    time.bounded_upper_bound(valid_range, max_tx_window_ms) == Some(high),
    time.bounded_upper_bound(oversized_range, max_tx_window_ms) == None,
    time.bounded_upper_bound(pos_inf_range, max_tx_window_ms) == None,
    time.bounded_upper_bound(neg_inf_range, max_tx_window_ms) == None,
    time.bounded_upper_bound(inverted_range, max_tx_window_ms) == None,
    time.must_be_before(valid_range, high),
    !time.must_be_before(valid_range, high - 1),
    time.must_be_after(valid_range, low),
    !time.must_be_after(valid_range, low + 1),
    !time.must_be_before(pos_inf_range, high + offset),
    time.finite_upper_bound(pos_inf_range) == None,
    !time.must_be_after(neg_inf_range, low - offset),
    time.finite_lower_bound(neg_inf_range) == None,
    time.finite_lower_bound(inverted_range) == None,
    time.finite_upper_bound(inverted_range) == None,
    !time.must_be_before(inverted_range, high + offset),
    !time.must_be_after(inverted_range, 0),
  }
}

test prop_validator_approve_final_conserves_value(
  (remaining, protocol_bps, broker, holdback_bps) via fuzz.tuple4(
    fuzz.int_between(1, 10_000_000_000),
    fuzz.int_between(0, max_protocol_fee_bps),
    fuzzer_broker(),
    fuzz.int_between(0, max_holdback_bps),
  ),
) {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum {
    ..default_datum(seed),
    broker,
    total_amount: remaining,
    milestones: [
      Milestone {
        amount: remaining,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: False,
      },
    ],
    current_milestone: 0,
    holdback_bps,
    holdback_duration_ms: if holdback_bps > 0 {
      604_800_000
    } else {
      0
    },
    protocol_fee_bps: protocol_bps,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let split = value.calc_final_split(
    remaining,
    protocol_bps,
    broker,
    holdback_bps,
  )
  let upper = 1_500_000_000
  let outputs = [
    tagged_payout_output(
      test_buyer_addr,
      datum.min_ada_lovelace,
      0,
      PayoutTag {
        deal_id: datum.deal_id,
        milestone_idx: terminal_milestone_idx,
        role_tag: role_buyer,
      },
    ),
  ]
  let outputs = if split.immediate_seller > 0 {
    [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        split.immediate_seller,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }
  let outputs = if split.broker_fee > 0 {
    [
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        split.broker_fee,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }
  let outputs = if split.protocol_fee > 0 {
    [
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        split.protocol_fee,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }
  let outputs = if split.holdback_amount > 0 {
    [vesting_holdback_output(datum, split.holdback_amount, upper), ..outputs]
  } else {
    outputs
  }

  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_499_900_000, upper),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, datum.min_ada_lovelace, remaining),
      ),
    ],
    outputs,
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }

  and {
    split.immediate_seller + split.holdback_amount + split.broker_fee + split.protocol_fee == remaining,
    escrow_vault.escrow_vault.spend(
      test_settings_policy,
      test_settings_token_name,
      Some(datum),
      ApproveFinal,
      own_ref,
      tx,
    ),
  }
}

test prop_validator_mutual_override_conserves_value(
  (remaining, protocol_bps, broker, buyer_bps) via fuzz.tuple4(
    fuzz.int_between(1, 10_000_000_000),
    fuzz.int_between(0, max_protocol_fee_bps),
    fuzzer_broker(),
    fuzz.int_between(0, bps_denominator),
  ),
) {
  let seller_bps = bps_denominator - buyer_bps
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum {
    ..default_datum(seed),
    broker,
    total_amount: remaining,
    milestones: [
      Milestone {
        amount: remaining,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: False,
      },
    ],
    current_milestone: 0,
    protocol_fee_bps: protocol_bps,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let split = value.calc_mutual_split(
    remaining,
    protocol_bps,
    broker,
    buyer_bps,
  )
  let outputs = [
    tagged_payout_output(
      test_buyer_addr,
      datum.min_ada_lovelace,
      split.buyer_share,
      PayoutTag {
        deal_id: datum.deal_id,
        milestone_idx: terminal_milestone_idx,
        role_tag: role_buyer,
      },
    ),
  ]
  let outputs = if split.seller_net > 0 {
    [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        split.seller_net,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }
  let outputs = if split.broker_fee > 0 {
    [
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        split.broker_fee,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }
  let outputs = if split.protocol_fee > 0 {
    [
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        split.protocol_fee,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }

  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, datum.min_ada_lovelace, remaining),
      ),
    ],
    outputs,
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh, test_seller_vkh],
  }

  and {
    split.buyer_share + split.seller_net + split.broker_fee + split.protocol_fee == remaining,
    escrow_vault.escrow_vault.spend(
      test_settings_policy,
      test_settings_token_name,
      Some(datum),
      MutualOverride { buyer_bps, seller_bps },
      own_ref,
      tx,
    ),
  }
}

test prop_validator_arbiter_timeout_delivered_50_50_conserves_value(
  (remaining, protocol_bps, broker) via fuzz.tuple3(
    fuzz.int_between(1, 10_000_000_000),
    fuzz.int_between(0, max_protocol_fee_bps),
    fuzzer_broker(),
  ),
) {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let disputed_at = 1_550_000_000
  let datum = EscrowDatum {
    ..default_datum(seed),
    broker,
    total_amount: remaining,
    milestones: [
      Milestone {
        amount: remaining,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: False,
      },
    ],
    current_milestone: 0,
    protocol_fee_bps: protocol_bps,
    status: Disputed {
      disputed_at,
      raised_by_buyer: True,
      was_delivered: True,
      evidence_root: test_evidence_root,
    },
  }
  let split = value.calc_mutual_split(remaining, protocol_bps, broker, 5_000)
  let outputs = [
    tagged_payout_output(
      test_buyer_addr,
      datum.min_ada_lovelace,
      split.buyer_share,
      PayoutTag {
        deal_id: datum.deal_id,
        milestone_idx: terminal_milestone_idx,
        role_tag: role_buyer,
      },
    ),
  ]
  let outputs = if split.seller_net > 0 {
    [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        split.seller_net,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }
  let outputs = if split.broker_fee > 0 {
    [
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        split.broker_fee,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }
  let outputs = if split.protocol_fee > 0 {
    [
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        split.protocol_fee,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      ..outputs
    ]
  } else {
    outputs
  }

  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(disputed_at + datum.dispute_timeout_ms),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, datum.min_ada_lovelace, remaining),
      ),
    ],
    outputs,
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_seller_vkh],
  }

  and {
    split.buyer_share + split.seller_net + split.broker_fee + split.protocol_fee == remaining,
    escrow_vault.escrow_vault.spend(
      test_settings_policy,
      test_settings_token_name,
      Some(datum),
      ArbiterTimeoutFallback,
      own_ref,
      tx,
    ),
  }
}
