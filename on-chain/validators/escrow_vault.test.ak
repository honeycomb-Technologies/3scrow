use aiken/interval
use cardano/address.{Address, Inline, Script, VerificationKey}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, Spend, Transaction, placeholder,
}
use contracts_library/vesting/linear as linear_vesting
use contracts_library/vesting/types.{VestingDatum} as vesting_types
use escrow_vault
use multisig_arbiter
use test_stablecoin.{max_faucet_mint, tusdcx_asset_name}
use threescrow/helpers.{
  base_tx, default_config, default_datum, derived_deal_id, escrow_input,
  escrow_output, funded_value, mock_out_ref, mock_wallet_input, spend_tx,
  tagged_payout_output, test_arbiter_member_0, test_arbiter_member_1,
  test_arbiter_member_2, test_arbiter_script_hash, test_broker_addr,
  test_buyer_addr, test_buyer_vkh, test_buyer_wallet_hash, test_delivery_hash,
  test_dust_name, test_dust_policy, test_escrow_policy, test_evidence_root,
  test_midnight_gate_cred, test_milestone_0_deadline, test_milestone_1_deadline,
  test_outsider_vkh, test_seller_addr, test_seller_vkh, test_settings_policy,
  test_settings_token_name, test_spec_hash_0, test_spec_hash_1,
  test_stablecoin_policy, test_treasury_addr, test_verdict_hash, unfunded_value,
  vesting_holdback_output, with_status,
}
use threescrow/types.{
  ApproveFinal, ApproveMilestone, ArbiterTimeoutFallback, AssetClass,
  AutoRelease, BrokerConfig, BurnDeal, CancelUnfunded, CreateDeal, Disputed,
  EscrowConfig, EscrowDatum, FundEscrow, Funded, MarkDelivered, Milestone,
  MutualOverride, PayoutTag, RaiseDispute, ResolveDispute, TimeoutRefund,
  max_tx_window_ms, role_broker, role_buyer, role_seller, role_treasury,
  terminal_milestone_idx,
}

fn run_mint(rdmr, tx: Transaction) -> Bool {
  escrow_vault.escrow_vault.mint(
    test_settings_policy,
    test_settings_token_name,
    rdmr,
    test_escrow_policy,
    tx,
  )
}

fn run_spend(datum: EscrowDatum, rdmr, own_ref, tx: Transaction) -> Bool {
  escrow_vault.escrow_vault.spend(
    test_settings_policy,
    test_settings_token_name,
    Some(datum),
    rdmr,
    own_ref,
    tx,
  )
}

fn m1_ready_datum(seed) -> EscrowDatum {
  EscrowDatum {
    ..default_datum(seed),
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: Some(1_500_000_000),
      delivery_hash: Some(test_delivery_hash),
    },
  }
}

test create_deal_happy() {
  let seed = mock_out_ref(0)
  let datum = default_datum(seed)
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test create_deal_composable_with_unrelated_inputs_outputs_and_signers() {
  let seed = mock_out_ref(0)
  let datum = default_datum(seed)
  let unrelated_out = Output {
    address: test_seller_addr,
    value: assets.from_lovelace(5_000_000),
    datum: NoDatum,
    reference_script: None,
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [
      mock_wallet_input(mock_out_ref(5), test_seller_addr),
      mock_wallet_input(seed, test_buyer_addr),
    ],
    outputs: [
      unrelated_out,
      escrow_output(datum, unfunded_value(datum.deal_id, 2_500_000)),
      unrelated_out,
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1)
      |> assets.add(test_stablecoin_policy, tusdcx_asset_name, 50_000_000),
    extra_signatories: [test_buyer_vkh, test_seller_vkh],
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fund_escrow_happy_no_kyc() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
  let funded_datum = datum
    |> with_status(
        Funded {
          funded_at: 1_000_060_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      escrow_output(
        funded_datum,
        funded_value(datum.deal_id, 2_000_000, datum.total_amount),
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, FundEscrow, own_ref, tx)
}

test fund_escrow_happy_with_script_buyer_decoupled_address_and_midnight_kyc() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let sw_cred = Script(test_buyer_wallet_hash)
  let datum = EscrowDatum {
    ..default_datum(seed),
    buyer: sw_cred,
    buyer_address: test_buyer_addr,
    require_midnight_kyc: True,
  }
  let funded_datum = datum
    |> with_status(
        Funded {
          funded_at: 1_000_060_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      escrow_output(
        funded_datum,
        funded_value(datum.deal_id, 2_000_000, datum.total_amount),
      ),
    ],
    withdrawals: [Pair(sw_cred, 0), Pair(test_midnight_gate_cred, 0)],
  }
  run_spend(datum, FundEscrow, own_ref, tx)
}

test cancel_unfunded_by_buyer_happy() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, CancelUnfunded, own_ref, tx) && run_mint(
    BurnDeal { deal_id: datum.deal_id },
    tx,
  )
}

test cancel_unfunded_by_seller_returns_min_ada_to_buyer() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, CancelUnfunded, own_ref, tx)
}

test mark_delivered_happy() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let funded = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let delivered = funded
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(1_500_000_000),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_499_900_000, 1_500_000_000),
    inputs: [
      escrow_input(
        own_ref,
        funded,
        funded_value(funded.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        delivered,
        funded_value(funded.deal_id, 2_200_000, 100_000_000),
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(
    funded,
    MarkDelivered { delivery_hash: test_delivery_hash },
    own_ref,
    tx,
  )
}

test approve_milestone_happy_with_broker_treasury_and_kyc() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let base = EscrowDatum { ..default_datum(seed), require_midnight_kyc: True }
  let datum = base
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(1_500_000_000),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_buyer_vkh],
    withdrawals: [Pair(test_midnight_gate_cred, 0)],
  }
  run_spend(datum, ApproveMilestone, own_ref, tx)
}

test approve_final_happy_with_vesting_holdback_broker_and_treasury() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = m1_ready_datum(seed)
  let upper = 1_600_000_000
  let holdback_out = vesting_holdback_output(datum, 5_826_000, upper)
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_599_900_000, upper),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      holdback_out,
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }

  expect InlineDatum(raw_vesting) = holdback_out.datum
  expect v_datum: VestingDatum = raw_vesting
  let vesting_ref = mock_out_ref(20)
  let midpoint = upper + datum.holdback_duration_ms / 2
  let claim_mid_tx = Transaction {
    ..placeholder,
    validity_range: interval.after(midpoint),
    inputs: [Input { output_reference: vesting_ref, output: holdback_out }],
    outputs: [
      Output {
        ..holdback_out,
        value: assets.from_lovelace(2_000_000)
          |> assets.add(
              datum.stablecoin.policy_id,
              datum.stablecoin.asset_name,
              2_913_000,
            ),
      },
    ],
    extra_signatories: [test_seller_vkh],
  }
  let claim_full_tx = Transaction {
    ..placeholder,
    validity_range: interval.after(v_datum.end_time),
    inputs: [Input { output_reference: vesting_ref, output: holdback_out }],
    extra_signatories: [test_seller_vkh],
  }
  let cancel_after_recovery_tx = Transaction {
    ..placeholder,
    validity_range: interval.after(v_datum.recovery_time + 1),
    inputs: [Input { output_reference: vesting_ref, output: holdback_out }],
    extra_signatories: [test_buyer_vkh],
  }

  and {
    run_spend(datum, ApproveFinal, own_ref, tx),
    run_mint(BurnDeal { deal_id: datum.deal_id }, tx),
    linear_vesting.validate_claim(v_datum, holdback_out, claim_mid_tx),
    linear_vesting.validate_claim(v_datum, holdback_out, claim_full_tx),
    linear_vesting.validate_cancel(v_datum, cancel_after_recovery_tx),
  }
}

test approve_final_happy_zero_fee_no_broker_no_holdback() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum {
    ..default_datum(seed),
    broker: None,
    total_amount: 50_000_000,
    milestones: [
      Milestone {
        amount: 50_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: False,
      },
    ],
    current_milestone: 0,
    holdback_bps: 0,
    holdback_duration_ms: 0,
    protocol_fee_bps: 0,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 50_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        50_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveFinal, own_ref, tx)
}

test auto_release_non_final_milestone_happy() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let delivered_at = 1_500_000_000
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(delivered_at),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let unlock_time = delivered_at + datum.inspection_period_ms
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(unlock_time, unlock_time + 60_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, AutoRelease, own_ref, tx)
}

test auto_release_final_with_holdback_happy() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let delivered_at = 1_500_000_000
  let datum = m1_ready_datum(seed)
  let unlock_time = delivered_at + datum.inspection_period_ms
  let upper = unlock_time + 60_000
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(unlock_time, upper),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      vesting_holdback_output(datum, 5_826_000, upper),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, AutoRelease, own_ref, tx)
}

test raise_dispute_by_buyer_after_delivery_records_was_delivered_true() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(1_500_000_000),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let disputed = datum
    |> with_status(
        Disputed {
          disputed_at: 1_550_000_000,
          raised_by_buyer: True,
          was_delivered: True,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_549_900_000, 1_550_000_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        disputed,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(
    datum,
    RaiseDispute { evidence_root: test_evidence_root },
    own_ref,
    tx,
  )
}

test raise_dispute_by_seller_before_delivery_records_was_delivered_false() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let disputed = datum
    |> with_status(
        Disputed {
          disputed_at: 1_550_000_000,
          raised_by_buyer: False,
          was_delivered: False,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_549_900_000, 1_550_000_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        disputed,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(
    datum,
    RaiseDispute { evidence_root: test_evidence_root },
    own_ref,
    tx,
  )
}

test resolve_dispute_happy_40_60_with_multisig_arbiter_withdraw_zero() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let arbiter_cred = Script(test_arbiter_script_hash)
  let panel = [
    test_arbiter_member_0, test_arbiter_member_1, test_arbiter_member_2,
  ]
  let datum = EscrowDatum {
    ..default_datum(seed),
    arbiter: arbiter_cred,
    status: Disputed {
      disputed_at: 1_550_000_000,
      raised_by_buyer: True,
      was_delivered: True,
      evidence_root: test_evidence_root,
    },
  }
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        58_266_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        39_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_494_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        400_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_arbiter_member_0, test_arbiter_member_2],
    withdrawals: [Pair(arbiter_cred, 0), Pair(test_midnight_gate_cred, 0)],
  }
  and {
    multisig_arbiter.multisig_arbiter.withdraw(panel, 2, Void, arbiter_cred, tx),
    run_spend(
      datum,
      ResolveDispute {
        buyer_bps: 4000,
        seller_bps: 6000,
        verdict_hash: test_verdict_hash,
      },
      own_ref,
      tx,
    ),
  }
}

test mutual_override_funded_full_buyer_refund_zero_fee() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh, test_seller_vkh],
  }
  run_spend(
    datum,
    MutualOverride { buyer_bps: 10_000, seller_bps: 0 },
    own_ref,
    tx,
  )
}

test mutual_override_disputed_50_50_split_bypasses_absent_arbiter() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Disputed {
          disputed_at: 1_550_000_000,
          raised_by_buyer: True,
          was_delivered: True,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        50_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        48_550_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_250_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        200_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh, test_seller_vkh],
  }
  run_spend(
    datum,
    MutualOverride { buyer_bps: 5_000, seller_bps: 5_000 },
    own_ref,
    tx,
  )
}

test timeout_refund_happy() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(test_milestone_0_deadline),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, TimeoutRefund, own_ref, tx)
}

test arbiter_timeout_fallback_undelivered_full_buyer_refund_happy() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let disputed_at = 1_550_000_000
  let datum = default_datum(seed)
    |> with_status(
        Disputed {
          disputed_at,
          raised_by_buyer: True,
          was_delivered: False,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(disputed_at + datum.dispute_timeout_ms),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ArbiterTimeoutFallback, own_ref, tx)
}

test m1_arbiter_timeout_fallback_delivered_50_50_split_by_buyer_and_seller() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let disputed_at = 1_550_000_000
  let datum = default_datum(seed)
    |> with_status(
        Disputed {
          disputed_at,
          raised_by_buyer: True,
          was_delivered: True,
          evidence_root: test_evidence_root,
        },
      )
  let base_fallback_tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(disputed_at + datum.dispute_timeout_ms),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        50_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        48_550_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_250_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        200_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
  }
  let buyer_tx = Transaction {
    ..base_fallback_tx,
    extra_signatories: [test_buyer_vkh],
  }
  let seller_tx = Transaction {
    ..base_fallback_tx,
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, ArbiterTimeoutFallback, own_ref, buyer_tx) && run_spend(
    datum,
    ArbiterTimeoutFallback,
    own_ref,
    seller_tx,
  )
}

test multi_deal_atomic_close_composable() {
  let datum_a = default_datum(mock_out_ref(0))
  let datum_b = default_datum(mock_out_ref(1))
  let ref_a = mock_out_ref(10)
  let ref_b = mock_out_ref(11)
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(ref_a, datum_a, unfunded_value(datum_a.deal_id, 2_000_000)),
      escrow_input(ref_b, datum_b, unfunded_value(datum_b.deal_id, 2_000_000)),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum_a.deal_id, -1)
      |> assets.add(test_escrow_policy, datum_b.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  and {
    run_mint(BurnDeal { deal_id: datum_a.deal_id }, tx),
    run_spend(datum_a, CancelUnfunded, ref_a, tx),
    run_spend(datum_b, CancelUnfunded, ref_b, tx),
  }
}

test stablecoin_faucet_mint_up_to_cap_happy() {
  let tx = Transaction {
    ..placeholder,
    mint: assets.from_asset(
      test_stablecoin_policy,
      tusdcx_asset_name,
      max_faucet_mint,
    ),
  }
  test_stablecoin.test_stablecoin.mint(Void, test_stablecoin_policy, tx)
}

test stablecoin_faucet_burn_happy() {
  let tx = Transaction {
    ..placeholder,
    mint: assets.from_asset(
      test_stablecoin_policy,
      tusdcx_asset_name,
      -5_000_000_000_000,
    ),
  }
  test_stablecoin.test_stablecoin.mint(Void, test_stablecoin_policy, tx)
}

test fail_stablecoin_faucet_exceeds_cap() fail {
  let tx = Transaction {
    ..placeholder,
    mint: assets.from_asset(
      test_stablecoin_policy,
      tusdcx_asset_name,
      max_faucet_mint + 1,
    ),
  }
  test_stablecoin.test_stablecoin.mint(Void, test_stablecoin_policy, tx)
}

test fail_stablecoin_faucet_wrong_asset_name() fail {
  let tx = Transaction {
    ..placeholder,
    mint: assets.from_asset(test_stablecoin_policy, #"deadbeef", 1_000_000),
  }
  test_stablecoin.test_stablecoin.mint(Void, test_stablecoin_policy, tx)
}

test fail_c1_batched_duplicate_holdback_double_satisfaction_rejected() fail {
  let datum_a = m1_ready_datum(mock_out_ref(0))
  let datum_b = m1_ready_datum(mock_out_ref(1))
  let ref_a = mock_out_ref(10)
  let ref_b = mock_out_ref(11)
  let upper = 1_600_000_000
  let r_final: Data = ApproveFinal
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_599_900_000, upper),
    inputs: [
      escrow_input(
        ref_a,
        datum_a,
        funded_value(datum_a.deal_id, 2_000_000, 60_000_000),
      ),
      escrow_input(
        ref_b,
        datum_b,
        funded_value(datum_b.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      vesting_holdback_output(datum_a, 5_826_000, upper),
    ],
    mint: assets.from_asset(test_escrow_policy, datum_a.deal_id, -1)
      |> assets.add(test_escrow_policy, datum_b.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
    redeemers: [Pair(Spend(ref_a), r_final), Pair(Spend(ref_b), r_final)],
  }
  run_spend(datum_a, ApproveFinal, ref_a, tx)
}

test c1_batched_duplicate_holdback_with_two_vesting_outputs_passes() {
  let datum_a = m1_ready_datum(mock_out_ref(0))
  let datum_b = m1_ready_datum(mock_out_ref(1))
  let ref_a = mock_out_ref(10)
  let ref_b = mock_out_ref(11)
  let upper = 1_600_000_000
  let r_final: Data = ApproveFinal
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_599_900_000, upper),
    inputs: [
      escrow_input(
        ref_a,
        datum_a,
        funded_value(datum_a.deal_id, 2_000_000, 60_000_000),
      ),
      escrow_input(
        ref_b,
        datum_b,
        funded_value(datum_b.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      vesting_holdback_output(datum_a, 5_826_000, upper),
      vesting_holdback_output(datum_b, 5_826_000, upper),
    ],
    mint: assets.from_asset(test_escrow_policy, datum_a.deal_id, -1)
      |> assets.add(test_escrow_policy, datum_b.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
    redeemers: [Pair(Spend(ref_a), r_final), Pair(Spend(ref_b), r_final)],
  }
  run_spend(datum_a, ApproveFinal, ref_a, tx) && run_spend(
    datum_b,
    ApproveFinal,
    ref_b,
    tx,
  )
}

test fail_c1_batched_approve_final_and_auto_release_single_holdback_rejected() fail {
  let datum_a = m1_ready_datum(mock_out_ref(0))
  let datum_b = m1_ready_datum(mock_out_ref(1))
  let ref_a = mock_out_ref(10)
  let ref_b = mock_out_ref(11)
  let unlock_time = 1_500_000_000 + datum_b.inspection_period_ms
  let upper = unlock_time + 60_000
  let r_final: Data = ApproveFinal
  let r_auto: Data = AutoRelease
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(unlock_time, upper),
    inputs: [
      escrow_input(
        ref_a,
        datum_a,
        funded_value(datum_a.deal_id, 2_000_000, 60_000_000),
      ),
      escrow_input(
        ref_b,
        datum_b,
        funded_value(datum_b.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      vesting_holdback_output(datum_a, 5_826_000, upper),
    ],
    mint: assets.from_asset(test_escrow_policy, datum_a.deal_id, -1)
      |> assets.add(test_escrow_policy, datum_b.deal_id, -1),
    extra_signatories: [test_buyer_vkh, test_seller_vkh],
    redeemers: [Pair(Spend(ref_a), r_final), Pair(Spend(ref_b), r_auto)],
  }
  run_spend(datum_a, ApproveFinal, ref_a, tx)
}

test c1_batched_approve_final_with_non_final_auto_release_single_holdback_passes() {
  let datum_a = m1_ready_datum(mock_out_ref(0))
  let delivered_at = 1_500_000_000
  let datum_b = default_datum(mock_out_ref(1))
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(delivered_at),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let next_datum_b = EscrowDatum {
    ..datum_b,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let ref_a = mock_out_ref(10)
  let ref_b = mock_out_ref(11)
  let unlock_time = delivered_at + datum_b.inspection_period_ms
  let upper = unlock_time + 60_000
  let r_final: Data = ApproveFinal
  let r_auto: Data = AutoRelease
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(unlock_time, upper),
    inputs: [
      escrow_input(
        ref_a,
        datum_a,
        funded_value(datum_a.deal_id, 2_000_000, 60_000_000),
      ),
      escrow_input(
        ref_b,
        datum_b,
        funded_value(datum_b.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum_a.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      vesting_holdback_output(datum_a, 5_826_000, upper),
      escrow_output(
        next_datum_b,
        funded_value(datum_b.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum_b.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum_a.deal_id, -1),
    extra_signatories: [test_buyer_vkh, test_seller_vkh],
    redeemers: [Pair(Spend(ref_a), r_final), Pair(Spend(ref_b), r_auto)],
  }
  run_spend(datum_a, ApproveFinal, ref_a, tx) && run_spend(
    datum_b,
    AutoRelease,
    ref_b,
    tx,
  )
}

test c2_create_deal_script_party_with_decoupled_payout_address_passes() {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum {
    ..default_datum(seed),
    buyer: Script(test_buyer_wallet_hash),
    buyer_address: test_buyer_addr,
    seller: Script(test_arbiter_script_hash),
    seller_address: test_seller_addr,
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_c2_create_deal_vkh_buyer_mismatched_payout_address_rejected() fail {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum {
    ..default_datum(seed),
    buyer_address: test_seller_addr,
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_c3_approve_final_holdback_100_year_validity_window_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = m1_ready_datum(seed)
  let lower = 1_600_000_000
  let hundred_years_ms = 3_153_600_000_000
  let upper = lower + hundred_years_ms
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(lower, upper),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      vesting_holdback_output(datum, 5_826_000, upper),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveFinal, own_ref, tx)
}

test fail_c3_raise_dispute_oversized_validity_window_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let lower = 1_550_000_000
  let upper = lower + max_tx_window_ms + 1
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let disputed = datum
    |> with_status(
        Disputed {
          disputed_at: upper,
          raised_by_buyer: True,
          was_delivered: False,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(lower, upper),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        disputed,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(
    datum,
    RaiseDispute { evidence_root: test_evidence_root },
    own_ref,
    tx,
  )
}

test fail_c3_fund_escrow_unbounded_negative_infinity_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
  let upper = 1_000_060_000
  let funded_datum = datum
    |> with_status(
        Funded { funded_at: upper, delivered_at: None, delivery_hash: None },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.before(upper),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      escrow_output(
        funded_datum,
        funded_value(datum.deal_id, 2_000_000, datum.total_amount),
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, FundEscrow, own_ref, tx)
}

test c3_exact_max_tx_window_ms_accepted() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let lower = 1_000_000_000
  let upper = lower + max_tx_window_ms
  let datum = default_datum(seed)
  let funded_datum = datum
    |> with_status(
        Funded { funded_at: upper, delivered_at: None, delivery_hash: None },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(lower, upper),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      escrow_output(
        funded_datum,
        funded_value(datum.deal_id, 2_000_000, datum.total_amount),
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, FundEscrow, own_ref, tx)
}

test fail_h1_auto_release_without_midnight_kyc_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let delivered_at = 1_500_000_000
  let datum = EscrowDatum {
    ..default_datum(seed),
    require_midnight_kyc: True,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: Some(delivered_at),
      delivery_hash: Some(test_delivery_hash),
    },
  }
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let unlock_time = delivered_at + datum.inspection_period_ms
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(unlock_time, unlock_time + 60_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, AutoRelease, own_ref, tx)
}

test fail_h1_auto_release_final_without_midnight_kyc_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let delivered_at = 1_500_000_000
  let datum = EscrowDatum { ..m1_ready_datum(seed), require_midnight_kyc: True }
  let unlock_time = delivered_at + datum.inspection_period_ms
  let upper = unlock_time + 60_000
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(unlock_time, upper),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      vesting_holdback_output(datum, 5_826_000, upper),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, AutoRelease, own_ref, tx)
}

test h1_auto_release_with_midnight_kyc_passes() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let delivered_at = 1_500_000_000
  let datum = EscrowDatum {
    ..default_datum(seed),
    require_midnight_kyc: True,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: Some(delivered_at),
      delivery_hash: Some(test_delivery_hash),
    },
  }
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let unlock_time = delivered_at + datum.inspection_period_ms
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(unlock_time, unlock_time + 60_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_seller_vkh],
    withdrawals: [Pair(test_midnight_gate_cred, 0)],
  }
  run_spend(datum, AutoRelease, own_ref, tx)
}

test fail_h2_create_deal_non_monotonic_milestone_deadlines_rejected() fail {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum {
    ..default_datum(seed),
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: 3_000_000_000,
        released: False,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: 2_999_999_999,
        released: False,
      },
    ],
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_h2_create_deal_zero_first_milestone_deadline_rejected() fail {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum {
    ..default_datum(seed),
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: 0,
        released: False,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_h2_fund_escrow_after_first_milestone_deadline_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
  let upper = test_milestone_0_deadline + 1
  let funded_datum = datum
    |> with_status(
        Funded { funded_at: upper, delivered_at: None, delivery_hash: None },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(test_milestone_0_deadline, upper),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      escrow_output(
        funded_datum,
        funded_value(datum.deal_id, 2_000_000, datum.total_amount),
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, FundEscrow, own_ref, tx)
}

test h2_milestone_1_mark_delivered_after_m0_deadline_passes() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum {
    ..m1_ready_datum(seed),
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let upper = test_milestone_0_deadline + 500_000_000
  let delivered = datum
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(upper),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(upper - 60_000, upper),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        delivered,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(
    datum,
    MarkDelivered { delivery_hash: test_delivery_hash },
    own_ref,
    tx,
  )
}

test fail_h2_milestone_1_timeout_refund_before_m1_deadline_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum {
    ..m1_ready_datum(seed),
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(test_milestone_1_deadline - 1),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        60_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, TimeoutRefund, own_ref, tx)
}

test h2_milestone_1_timeout_refund_at_m1_deadline_passes() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum {
    ..m1_ready_datum(seed),
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(test_milestone_1_deadline),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        60_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, TimeoutRefund, own_ref, tx)
}

test fail_h3_create_deal_tampered_settings_snapshot_rejected() fail {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum { ..default_datum(seed), protocol_fee_bps: 0 }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_h3_create_deal_tampered_fee_treasury_snapshot_rejected() fail {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum {
    ..default_datum(seed),
    fee_treasury: test_buyer_addr,
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test h3_active_deal_uses_snapshotted_terms_even_if_live_settings_changed() {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let rug_config = EscrowConfig {
    ..default_config(),
    paused: True,
    protocol_fee_bps: 200,
    fee_treasury: test_seller_addr,
    dispute_timeout_ms: 999_999_999_999,
  }
  let datum = m1_ready_datum(seed)
  let upper = 1_600_000_000
  let tx = Transaction {
    ..base_tx(rug_config),
    validity_range: interval.between(1_599_900_000, upper),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        52_434_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
      vesting_holdback_output(datum, 5_826_000, upper),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveFinal, own_ref, tx)
}

test fail_m1_arbiter_timeout_fallback_delivered_full_buyer_refund_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let disputed_at = 1_550_000_000
  let datum = default_datum(seed)
    |> with_status(
        Disputed {
          disputed_at,
          raised_by_buyer: True,
          was_delivered: True,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(disputed_at + datum.dispute_timeout_ms),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ArbiterTimeoutFallback, own_ref, tx)
}

test fail_m1_raise_dispute_spoofs_was_delivered_false_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(1_500_000_000),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let spoofed = datum
    |> with_status(
        Disputed {
          disputed_at: 1_550_000_000,
          raised_by_buyer: True,
          was_delivered: False,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_549_900_000, 1_550_000_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        spoofed,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(
    datum,
    RaiseDispute { evidence_root: test_evidence_root },
    own_ref,
    tx,
  )
}

test fail_m1_arbiter_timeout_fallback_outsider_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let disputed_at = 1_550_000_000
  let datum = default_datum(seed)
    |> with_status(
        Disputed {
          disputed_at,
          raised_by_buyer: True,
          was_delivered: False,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(disputed_at + datum.dispute_timeout_ms),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_outsider_vkh],
  }
  run_spend(datum, ArbiterTimeoutFallback, own_ref, tx)
}

test fail_m5_create_deal_with_stake_credential_rejected() fail {
  let seed = mock_out_ref(0)
  let datum = default_datum(seed)
  let staked_addr = Address(
    Script(test_escrow_policy),
    Some(Inline(VerificationKey(test_buyer_vkh))),
  )
  let staked_out = Output {
    address: staked_addr,
    value: unfunded_value(datum.deal_id, 2_000_000),
    datum: InlineDatum(datum),
    reference_script: None,
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [staked_out],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_threat1_double_satisfaction_wrong_deal_id_tag() fail {
  let datum_a = default_datum(mock_out_ref(0))
  let deal_b_id = derived_deal_id(mock_out_ref(9))
  let own_ref = mock_out_ref(1)
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(own_ref, datum_a, unfunded_value(datum_a.deal_id, 2_000_000)),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        4_000_000,
        0,
        PayoutTag {
          deal_id: deal_b_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum_a.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum_a, CancelUnfunded, own_ref, tx)
}

test fail_threat1_double_satisfaction_role_tag_collision_seller_and_broker() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum {
    ..default_datum(seed),
    broker: Some(BrokerConfig { address: test_seller_addr, fee_bps: 250 }),
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
  }
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        39_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveMilestone, own_ref, tx)
}

test fail_threat2_create_deal_without_spending_seed_utxo() fail {
  let seed = mock_out_ref(0)
  let datum = default_datum(seed)
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(mock_out_ref(99), test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_threat2_create_deal_mints_extra_fake_beacon() fail {
  let seed = mock_out_ref(0)
  let datum = default_datum(seed)
  let fake_id = derived_deal_id(mock_out_ref(77))
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1)
      |> assets.add(test_escrow_policy, fake_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_threat2_burn_deal_attempts_to_mint_positive() fail {
  let deal_a = derived_deal_id(mock_out_ref(0))
  let fake_b = derived_deal_id(mock_out_ref(1))
  let tx = Transaction {
    ..placeholder,
    mint: assets.from_asset(test_escrow_policy, deal_a, -1)
      |> assets.add(test_escrow_policy, fake_b, 1),
  }
  run_mint(BurnDeal { deal_id: deal_a }, tx)
}

test fail_threat2_spend_spoofed_utxo_lacking_beacon_nft() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
  let tx = Transaction {
    ..spend_tx(),
    inputs: [escrow_input(own_ref, datum, assets.from_lovelace(2_000_000))],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, CancelUnfunded, own_ref, tx)
}

test fail_threat3_approve_final_steals_buyer_min_ada() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum {
    ..default_datum(seed),
    broker: None,
    total_amount: 50_000_000,
    milestones: [
      Milestone {
        amount: 50_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: False,
      },
    ],
    current_milestone: 0,
    holdback_bps: 0,
    holdback_duration_ms: 0,
    min_ada_lovelace: 3_000_000,
    protocol_fee_bps: 0,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 3_000_000, 50_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        3_000_000,
        50_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveFinal, own_ref, tx)
}

test fail_threat4_mark_delivered_unbounded_positive_infinity() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let funded = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let delivered = funded
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(1_500_000_000),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(1_400_000_000),
    inputs: [
      escrow_input(
        own_ref,
        funded,
        funded_value(funded.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        delivered,
        funded_value(funded.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(
    funded,
    MarkDelivered { delivery_hash: test_delivery_hash },
    own_ref,
    tx,
  )
}

test fail_threat4_timeout_refund_unbounded_negative_infinity() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.before(9_999_999_999),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, TimeoutRefund, own_ref, tx)
}

test fail_threat4_auto_release_unbounded_negative_infinity() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let delivered_at = 1_500_000_000
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(delivered_at),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.before(9_999_999_999),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, AutoRelease, own_ref, tx)
}

test fail_threat5_approve_milestone_siphons_remaining_value() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
  }
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 59_999_999),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveMilestone, own_ref, tx)
}

test fail_threat5_approve_milestone_mutates_immutable_terms_hash() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tampered_next = EscrowDatum {
    ..datum,
    terms_hash: #"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
  }
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        tampered_next,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveMilestone, own_ref, tx)
}

test fail_threat6_create_deal_rejects_extraneous_dust_token() fail {
  let seed = mock_out_ref(0)
  let datum = default_datum(seed)
  let dusty_val = unfunded_value(datum.deal_id, 2_000_000)
    |> assets.add(test_dust_policy, test_dust_name, 1)
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, dusty_val)],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_threat6_fund_escrow_rejects_extraneous_dust_token() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
  let funded_datum = datum
    |> with_status(
        Funded {
          funded_at: 1_000_060_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let dusty_funded = funded_value(datum.deal_id, 2_000_000, datum.total_amount)
    |> assets.add(test_dust_policy, test_dust_name, 1)
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [escrow_output(funded_datum, dusty_funded)],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, FundEscrow, own_ref, tx)
}

test fail_threat6_continuing_output_rejects_reference_script() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let funded = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let delivered = funded
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(1_500_000_000),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let bloated_out = Output {
    ..escrow_output(
      delivered,
      funded_value(funded.deal_id, 2_000_000, 100_000_000),
    ),
    reference_script: Some(test_escrow_policy),
  }
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_499_900_000, 1_500_000_000),
    inputs: [
      escrow_input(
        own_ref,
        funded,
        funded_value(funded.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [bloated_out],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(
    funded,
    MarkDelivered { delivery_hash: test_delivery_hash },
    own_ref,
    tx,
  )
}

test fail_threat7_rogue_arbiter_without_midnight_gate_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Disputed {
          disputed_at: 1_550_000_000,
          raised_by_buyer: True,
          was_delivered: True,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        99_600_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        400_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [
      #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    ],
  }
  run_spend(
    datum,
    ResolveDispute {
      buyer_bps: 10_000,
      seller_bps: 0,
      verdict_hash: test_verdict_hash,
    },
    own_ref,
    tx,
  )
}

test fail_threat7_arbiter_timeout_fallback_before_timeout_rejected() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let disputed_at = 1_550_000_000
  let datum = default_datum(seed)
    |> with_status(
        Disputed {
          disputed_at,
          raised_by_buyer: True,
          was_delivered: False,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(disputed_at + datum.dispute_timeout_ms - 1),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ArbiterTimeoutFallback, own_ref, tx)
}

test fail_threat8_create_deal_when_paused() fail {
  let seed = mock_out_ref(0)
  let datum = default_datum(seed)
  let paused_config = EscrowConfig { ..default_config(), paused: True }
  let tx = Transaction {
    ..base_tx(paused_config),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_threat8_create_deal_disallowed_stablecoin() fail {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum {
    ..default_datum(seed),
    stablecoin: AssetClass {
      policy_id: test_dust_policy,
      asset_name: test_dust_name,
    },
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_threat8_settings_protocol_fee_exceeds_200_bps_cap() fail {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum { ..default_datum(seed), protocol_fee_bps: 201 }
  let bad_config = EscrowConfig { ..default_config(), protocol_fee_bps: 201 }
  let tx = Transaction {
    ..base_tx(bad_config),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_threat8_create_deal_broker_fee_exceeds_2000_bps() fail {
  let seed = mock_out_ref(0)
  let datum = EscrowDatum {
    ..default_datum(seed),
    broker: Some(BrokerConfig { address: test_broker_addr, fee_bps: 2_001 }),
  }
  let tx = Transaction {
    ..base_tx(default_config()),
    inputs: [mock_wallet_input(seed, test_buyer_addr)],
    outputs: [escrow_output(datum, unfunded_value(datum.deal_id, 2_000_000))],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, 1),
  }
  run_mint(CreateDeal { seed_utxo: seed }, tx)
}

test fail_threat8_approve_milestone_evades_treasury_fee() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
  }
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        159_999,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveMilestone, own_ref, tx)
}

test fail_threat8_approve_final_omits_vesting_holdback() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = m1_ready_datum(seed)
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        58_260_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        0,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_500_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        240_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_treasury,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, ApproveFinal, own_ref, tx)
}

test fail_threat9_fund_escrow_missing_midnight_kyc_gate() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = EscrowDatum { ..default_datum(seed), require_midnight_kyc: True }
  let funded_datum = datum
    |> with_status(
        Funded {
          funded_at: 1_000_060_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      escrow_output(
        funded_datum,
        funded_value(datum.deal_id, 2_000_000, datum.total_amount),
      ),
    ],
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, FundEscrow, own_ref, tx)
}

test fail_threat10_auto_release_before_inspection_window_expires() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let delivered_at = 1_500_000_000
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(delivered_at),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let next_datum = EscrowDatum {
    ..datum,
    milestones: [
      Milestone {
        amount: 40_000_000,
        spec_hash: test_spec_hash_0,
        deadline: test_milestone_0_deadline,
        released: True,
      },
      Milestone {
        amount: 60_000_000,
        spec_hash: test_spec_hash_1,
        deadline: test_milestone_1_deadline,
        released: False,
      },
    ],
    current_milestone: 1,
    status: Funded {
      funded_at: 1_000_000_000,
      delivered_at: None,
      delivery_hash: None,
    },
  }
  let too_early = delivered_at + datum.inspection_period_ms - 1
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(too_early, too_early + 60_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        next_datum,
        funded_value(datum.deal_id, 2_000_000, 60_000_000),
      ),
      tagged_payout_output(
        test_seller_addr,
        2_000_000,
        38_840_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_seller,
        },
      ),
      tagged_payout_output(
        test_broker_addr,
        2_000_000,
        1_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_broker,
        },
      ),
      tagged_payout_output(
        test_treasury_addr,
        2_000_000,
        160_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: 0,
          role_tag: role_treasury,
        },
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, AutoRelease, own_ref, tx)
}

test fail_threat10_mark_delivered_after_active_milestone_deadline() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let funded = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let late_upper = test_milestone_0_deadline + 1
  let delivered = funded
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(late_upper),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(test_milestone_0_deadline, late_upper),
    inputs: [
      escrow_input(
        own_ref,
        funded,
        funded_value(funded.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        delivered,
        funded_value(funded.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(
    funded,
    MarkDelivered { delivery_hash: test_delivery_hash },
    own_ref,
    tx,
  )
}

test fail_threat10_timeout_refund_rejected_after_delivery() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: Some(1_500_000_000),
          delivery_hash: Some(test_delivery_hash),
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.after(test_milestone_0_deadline + 10_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(datum, TimeoutRefund, own_ref, tx)
}

test fail_fund_escrow_unauthorized_signer() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
  let funded_datum = datum
    |> with_status(
        Funded {
          funded_at: 1_000_060_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(own_ref, datum, unfunded_value(datum.deal_id, 2_000_000)),
    ],
    outputs: [
      escrow_output(
        funded_datum,
        funded_value(datum.deal_id, 2_000_000, datum.total_amount),
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(datum, FundEscrow, own_ref, tx)
}

test fail_raise_dispute_spoofed_raiser_flag() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let spoofed = datum
    |> with_status(
        Disputed {
          disputed_at: 1_550_000_000,
          raised_by_buyer: True,
          was_delivered: False,
          evidence_root: test_evidence_root,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    validity_range: interval.between(1_549_900_000, 1_550_000_000),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      escrow_output(
        spoofed,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    extra_signatories: [test_seller_vkh],
  }
  run_spend(
    datum,
    RaiseDispute { evidence_root: test_evidence_root },
    own_ref,
    tx,
  )
}

test fail_mutual_override_only_buyer_signed() fail {
  let seed = mock_out_ref(0)
  let own_ref = mock_out_ref(1)
  let datum = default_datum(seed)
    |> with_status(
        Funded {
          funded_at: 1_000_000_000,
          delivered_at: None,
          delivery_hash: None,
        },
      )
  let tx = Transaction {
    ..spend_tx(),
    inputs: [
      escrow_input(
        own_ref,
        datum,
        funded_value(datum.deal_id, 2_000_000, 100_000_000),
      ),
    ],
    outputs: [
      tagged_payout_output(
        test_buyer_addr,
        2_000_000,
        100_000_000,
        PayoutTag {
          deal_id: datum.deal_id,
          milestone_idx: terminal_milestone_idx,
          role_tag: role_buyer,
        },
      ),
    ],
    mint: assets.from_asset(test_escrow_policy, datum.deal_id, -1),
    extra_signatories: [test_buyer_vkh],
  }
  run_spend(
    datum,
    MutualOverride { buyer_bps: 10_000, seller_bps: 0 },
    own_ref,
    tx,
  )
}
