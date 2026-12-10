use cardano/assets
use cardano/certificate.{
  DelegateBlockProduction, DelegateCredential, RegisterCredential,
  UnregisterCredential,
}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Spend, Transaction, placeholder,
}
use midnight_gate.{build_attestation_message, build_verdict_commitment}
use threescrow/helpers.{
  default_datum, mock_out_ref, test_escrow_addr, test_escrow_policy,
  test_midnight_gate_cred, with_status,
}
use threescrow/types.{
  ApproveFinal, ApproveMilestone, AttestorSig, AutoRelease, Disputed,
  EscrowDatum, FundEscrow, Funded, MarkDelivered, MidnightGateRedeemer,
  ResolveDispute, TimeoutRefund, action_delivery_proof, action_dispute_verdict,
  action_kyc_compliance,
}

// RFC 8032 Ed25519 test keypairs and Blake2b-256 digests generated independently.
const pk_0: ByteArray =
  #"d04ab232742bb4ab3a1368bd4615e4e6d0224ab71a016baf8520a332c9778737"

const pk_1: ByteArray =
  #"a09aa5f47a6759802ff955f8dc2d2a14a5c99d23be97f864127ff9383455a4f0"

const pk_2: ByteArray =
  #"17cb79fb2b4120f2b1ec65e4198d6e08b28e813feb01e4a400839b85e18080ce"

const all_pks: List<ByteArray> = [pk_0, pk_1, pk_2]

const vec_deal_id: ByteArray =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const vec_terms_hash: ByteArray =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const vec_kyc_payload: ByteArray =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const vec_delivery_payload: ByteArray =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const vec_other_delivery_hash: ByteArray =
  #"1212121212121212121212121212121212121212121212121212121212121212"

const vec_verdict_hash: ByteArray =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

const vec_verdict_commitment: ByteArray =
  #"0e4c1d6307dd6ea5131d2319c8283c07ea9b2933f60ec0c5e9a7be31ea5baa8f"

const vec_msg_kyc: ByteArray =
  #"d9cd67ce9f6c388aed792cac587ed022a0dd9e55a233721f14e81a4ea7bbae35"

const vec_msg_delivery: ByteArray =
  #"0dae7cf09432613256b3c169f5064779d16f8d600900c69de1fd41b1ad5281eb"

const vec_msg_verdict: ByteArray =
  #"ae5352da58f6127854611d27af6c113744342d39552883ef6585c183c628d041"

const sig_kyc_0: ByteArray =
  #"869c701ec0ed6e1e90256e723d2eb91a80ffcbf8617d7479c61a7355d786837a01ef8968c6542f7ddf6f107faf45ff5eb2138e871621cc9d645926541335a504"

const sig_kyc_1: ByteArray =
  #"289f55e7730cc416982d45237f41d33032c2504af46718cc4ca255bffe1a6de656d9d6ca3f1cf10bea28db4ecdfe1b173e45d923d36f5ce18d658bf1c9996e03"

const sig_kyc_2: ByteArray =
  #"1de6bfe51ba375589cb59afb687ffd9fc55d1766443665c6e1152e2fe8309f0f609503657fe2d3f93149b63bacf8a332176994b6b288e34e75e2dc819af0e201"

const sig_delivery_0: ByteArray =
  #"89a34b24bad282f9eec7bd5db430cecf74eab8b86f5d2acffd70db665fb0d35c59d5c36ca41685e942a4a17aadad62b6ea387550b0b38c7481dc694950d2c10c"

const sig_delivery_2: ByteArray =
  #"18daaa9a35c0f4db6524981b42f675439366d3f2e10f331ba9b22442d69d6439d646ca96ad19ced61eec135c680f040669886b373c007646a255462b778bfd06"

const sig_verdict_0: ByteArray =
  #"c2ccb19d1a94c4b500bf596116b8278666451ec0681b07ccd4545a527da3f56be29d6fef2e4da43c1b9fd341887cc902c212a1306c783c77b5a996bb4ae2d700"

const sig_verdict_1: ByteArray =
  #"6478b4604e90dee8f585d2f6e667fef231acf3f6f221591694b831464db2b64ff8701a2b4ab219d6975a1508ea6d5af5ca8eea81e618102f3929250ac4eb3c0b"

const sig_kyc_0_tampered: ByteArray =
  #"879c701ec0ed6e1e90256e723d2eb91a80ffcbf8617d7479c61a7355d786837a01ef8968c6542f7ddf6f107faf45ff5eb2138e871621cc9d645926541335a504"

fn vec_escrow_input(out_ref: OutputReference, datum: EscrowDatum) -> Input {
  Input {
    output_reference: out_ref,
    output: Output {
      address: test_escrow_addr,
      value: assets.from_lovelace(2_000_000)
        |> assets.add(test_escrow_policy, datum.deal_id, 1),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

fn vec_base_datum() -> EscrowDatum {
  let d = default_datum(mock_out_ref(0))
  EscrowDatum {
    ..d,
    deal_id: vec_deal_id,
    terms_hash: vec_terms_hash,
    require_midnight_kyc: True,
  }
}

test digest_vectors_match_spec_byte_for_byte() {
  and {
    build_verdict_commitment(vec_deal_id, 4000, 6000, vec_verdict_hash) == vec_verdict_commitment,
    build_attestation_message(
      0,
      vec_deal_id,
      action_kyc_compliance,
      vec_terms_hash,
      vec_kyc_payload,
    ) == vec_msg_kyc,
    build_attestation_message(
      0,
      vec_deal_id,
      action_delivery_proof,
      vec_terms_hash,
      vec_delivery_payload,
    ) == vec_msg_delivery,
    build_attestation_message(
      0,
      vec_deal_id,
      action_dispute_verdict,
      vec_terms_hash,
      vec_verdict_commitment,
    ) == vec_msg_verdict,
  }
}

test withdraw_1_of_1_kyc_attestation_on_fund_escrow_passes() {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [AttestorSig { pk_index: 0, signature: sig_kyc_0 }],
  }
  midnight_gate.midnight_gate.withdraw(
    [pk_0],
    1,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test withdraw_2_of_3_kyc_attestation_on_approve_and_auto_release_passes() {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Funded { funded_at: 1_000, delivered_at: None, delivery_hash: None },
      )
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_kyc_0 },
      AttestorSig { pk_index: 2, signature: sig_kyc_2 },
    ],
  }
  let r_milestone: Data = ApproveMilestone
  let r_final: Data = ApproveFinal
  let r_auto: Data = AutoRelease
  let tx_m = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), r_milestone)],
  }
  let tx_f = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), r_final)],
  }
  let tx_a = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), r_auto)],
  }
  and {
    midnight_gate.midnight_gate.withdraw(
      all_pks,
      2,
      0,
      test_escrow_policy,
      rdmr,
      test_midnight_gate_cred,
      tx_m,
    ),
    midnight_gate.midnight_gate.withdraw(
      all_pks,
      2,
      0,
      test_escrow_policy,
      rdmr,
      test_midnight_gate_cred,
      tx_f,
    ),
    midnight_gate.midnight_gate.withdraw(
      all_pks,
      2,
      0,
      test_escrow_policy,
      rdmr,
      test_midnight_gate_cred,
      tx_a,
    ),
  }
}

test withdraw_2_of_3_delivery_proof_binds_mark_delivered_hash_passes() {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Funded { funded_at: 1_000, delivered_at: None, delivery_hash: None },
      )
  let spend_rdmr: Data = MarkDelivered { delivery_hash: vec_delivery_payload }
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_delivery_proof,
    terms_hash: vec_terms_hash,
    payload_hash: vec_delivery_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_delivery_0 },
      AttestorSig { pk_index: 2, signature: sig_delivery_2 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test withdraw_2_of_3_dispute_verdict_binds_resolve_redeemer_passes() {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Disputed {
          disputed_at: 2_000,
          raised_by_buyer: True,
          was_delivered: True,
          evidence_root: vec_kyc_payload,
        },
      )
  let spend_rdmr: Data = ResolveDispute {
    buyer_bps: 4000,
    seller_bps: 6000,
    verdict_hash: vec_verdict_hash,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_dispute_verdict,
    terms_hash: vec_terms_hash,
    payload_hash: vec_verdict_commitment,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_verdict_0 },
      AttestorSig { pk_index: 1, signature: sig_verdict_1 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test withdraw_duplicate_pk_list_distinct_keys_passes() {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_kyc_0 },
      AttestorSig { pk_index: 2, signature: sig_kyc_1 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    [pk_0, pk_0, pk_1],
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_duplicate_pk_index_replay_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_kyc_0 },
      AttestorSig { pk_index: 0, signature: sig_kyc_0 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_m4_duplicate_pk_bytes_at_distinct_indices_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_kyc_0 },
      AttestorSig { pk_index: 1, signature: sig_kyc_0 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    [pk_0, pk_0, pk_1],
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_h1_delivery_proof_impersonating_kyc_on_approve_final_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Funded { funded_at: 1_000, delivered_at: None, delivery_hash: None },
      )
  let spend_rdmr: Data = ApproveFinal
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_delivery_proof,
    terms_hash: vec_terms_hash,
    payload_hash: vec_delivery_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_delivery_0 },
      AttestorSig { pk_index: 2, signature: sig_delivery_2 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_h1_delivery_proof_impersonating_kyc_on_auto_release_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Funded { funded_at: 1_000, delivered_at: None, delivery_hash: None },
      )
  let spend_rdmr: Data = AutoRelease
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_delivery_proof,
    terms_hash: vec_terms_hash,
    payload_hash: vec_delivery_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_delivery_0 },
      AttestorSig { pk_index: 2, signature: sig_delivery_2 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_h1_delivery_proof_mismatched_delivery_hash_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Funded { funded_at: 1_000, delivered_at: None, delivery_hash: None },
      )
  let spend_rdmr: Data = MarkDelivered {
    delivery_hash: vec_other_delivery_hash,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_delivery_proof,
    terms_hash: vec_terms_hash,
    payload_hash: vec_delivery_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_delivery_0 },
      AttestorSig { pk_index: 2, signature: sig_delivery_2 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_h1_kyc_attestation_on_mark_delivered_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Funded { funded_at: 1_000, delivered_at: None, delivery_hash: None },
      )
  let spend_rdmr: Data = MarkDelivered { delivery_hash: vec_delivery_payload }
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_kyc_0 },
      AttestorSig { pk_index: 2, signature: sig_kyc_2 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_h1_unsupported_spend_redeemer_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Funded { funded_at: 1_000, delivered_at: None, delivery_hash: None },
      )
  let spend_rdmr: Data = TimeoutRefund
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_kyc_0 },
      AttestorSig { pk_index: 2, signature: sig_kyc_2 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_below_threshold_signatures_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [AttestorSig { pk_index: 1, signature: sig_kyc_1 }],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_tampered_ed25519_signature_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [AttestorSig { pk_index: 0, signature: sig_kyc_0_tampered }],
  }
  midnight_gate.midnight_gate.withdraw(
    [pk_0],
    1,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_wrong_deal_id_in_escrow_input_rejected() fail {
  let out_ref = mock_out_ref(1)
  let other_deal_id = #"9999999999999999999999999999999999999999999999999999999999999999"
  let datum = EscrowDatum { ..vec_base_datum(), deal_id: other_deal_id }
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [AttestorSig { pk_index: 0, signature: sig_kyc_0 }],
  }
  midnight_gate.midnight_gate.withdraw(
    [pk_0],
    1,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_wrong_verdict_split_in_resolve_redeemer_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Disputed {
          disputed_at: 2_000,
          raised_by_buyer: True,
          was_delivered: True,
          evidence_root: vec_kyc_payload,
        },
      )
  let tampered_spend_rdmr: Data = ResolveDispute {
    buyer_bps: 1000,
    seller_bps: 9000,
    verdict_hash: vec_verdict_hash,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), tampered_spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_dispute_verdict,
    terms_hash: vec_terms_hash,
    payload_hash: vec_verdict_commitment,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_verdict_0 },
      AttestorSig { pk_index: 1, signature: sig_verdict_1 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_replay_kyc_attestation_on_disputed_deal_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
    |> with_status(
        Disputed {
          disputed_at: 2_000,
          raised_by_buyer: True,
          was_delivered: True,
          evidence_root: vec_kyc_payload,
        },
      )
  let spend_rdmr: Data = ResolveDispute {
    buyer_bps: 4000,
    seller_bps: 6000,
    verdict_hash: vec_verdict_hash,
  }
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [
      AttestorSig { pk_index: 0, signature: sig_kyc_0 },
      AttestorSig { pk_index: 1, signature: sig_kyc_1 },
    ],
  }
  midnight_gate.midnight_gate.withdraw(
    all_pks,
    2,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_cross_deal_piggyback_second_kyc_escrow_rejected() fail {
  let out_ref_1 = mock_out_ref(1)
  let out_ref_2 = mock_out_ref(2)
  let datum_1 = vec_base_datum()
  let datum_2 = EscrowDatum {
    ..vec_base_datum(),
    deal_id: #"7777777777777777777777777777777777777777777777777777777777777777",
    require_midnight_kyc: True,
  }
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [
      vec_escrow_input(out_ref_1, datum_1),
      vec_escrow_input(out_ref_2, datum_2),
    ],
    redeemers: [
      Pair(Spend(out_ref_1), spend_rdmr),
      Pair(Spend(out_ref_2), spend_rdmr),
    ],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [AttestorSig { pk_index: 0, signature: sig_kyc_0 }],
  }
  midnight_gate.midnight_gate.withdraw(
    [pk_0],
    1,
    0,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test fail_wrong_network_id_domain_separation_rejected() fail {
  let out_ref = mock_out_ref(1)
  let datum = vec_base_datum()
  let spend_rdmr: Data = FundEscrow
  let tx = Transaction {
    ..placeholder,
    inputs: [vec_escrow_input(out_ref, datum)],
    redeemers: [Pair(Spend(out_ref), spend_rdmr)],
  }
  let rdmr = MidnightGateRedeemer {
    deal_id: vec_deal_id,
    action_code: action_kyc_compliance,
    terms_hash: vec_terms_hash,
    payload_hash: vec_kyc_payload,
    signatures: [AttestorSig { pk_index: 0, signature: sig_kyc_0 }],
  }
  midnight_gate.midnight_gate.withdraw(
    [pk_0],
    1,
    1,
    test_escrow_policy,
    rdmr,
    test_midnight_gate_cred,
    tx,
  )
}

test publish_register_credential_accepted() {
  let cert = RegisterCredential {
    credential: test_midnight_gate_cred,
    deposit: Never,
  }
  midnight_gate.midnight_gate.publish(
    all_pks,
    2,
    0,
    test_escrow_policy,
    Void,
    cert,
    placeholder,
  )
}

test fail_publish_unregister_credential_rejected() fail {
  let cert = UnregisterCredential {
    credential: test_midnight_gate_cred,
    refund: Never,
  }
  midnight_gate.midnight_gate.publish(
    all_pks,
    2,
    0,
    test_escrow_policy,
    Void,
    cert,
    placeholder,
  )
}

test fail_publish_delegate_credential_rejected() fail {
  let pool = #"12121212121212121212121212121212121212121212121212121212"
  let cert = DelegateCredential {
    credential: test_midnight_gate_cred,
    delegate: DelegateBlockProduction { stake_pool: pool },
  }
  midnight_gate.midnight_gate.publish(
    all_pks,
    2,
    0,
    test_escrow_policy,
    Void,
    cert,
    placeholder,
  )
}
