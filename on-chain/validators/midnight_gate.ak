use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{ScriptHash}
use aiken/primitive/bytearray
use cardano/address.{Credential, Script}
use cardano/assets
use cardano/certificate.{Certificate}
use cardano/transaction.{InlineDatum, Spend, Transaction}
use contracts_library/withdraw_zero
use threescrow/types.{
  ApproveFinal, ApproveMilestone, AttestorSig, AutoRelease, AwaitingFunding,
  Disputed, EscrowDatum, EscrowSpendRedeemer, FundEscrow, Funded, MarkDelivered,
  MidnightGateRedeemer, ResolveDispute, action_delivery_proof,
  action_dispute_verdict, action_kyc_compliance, bps_denominator,
  midnight_domain_prefix,
}

pub fn build_attestation_message(
  network_id: Int,
  deal_id: ByteArray,
  action_code: Int,
  terms_hash: ByteArray,
  payload_hash: ByteArray,
) -> ByteArray {
  midnight_domain_prefix
    |> bytearray.concat(bytearray.from_int_big_endian(network_id, 1))
    |> bytearray.concat(deal_id)
    |> bytearray.concat(bytearray.from_int_big_endian(action_code, 1))
    |> bytearray.concat(terms_hash)
    |> bytearray.concat(payload_hash)
    |> crypto.blake2b_256
}

pub fn build_verdict_commitment(
  deal_id: ByteArray,
  buyer_bps: Int,
  seller_bps: Int,
  verdict_hash: ByteArray,
) -> ByteArray {
  deal_id
    |> bytearray.concat(bytearray.from_int_big_endian(buyer_bps, 4))
    |> bytearray.concat(bytearray.from_int_big_endian(seller_bps, 4))
    |> bytearray.concat(verdict_hash)
    |> crypto.blake2b_256
}

/// Deduplicate by public key bytes so duplicate entries in `attestor_pks`
/// cannot inflate threshold counts.
fn verify_signatures(
  attestor_pks: List<ByteArray>,
  message: ByteArray,
  signatures: List<AttestorSig>,
  seen_pks: List<ByteArray>,
  valid_count: Int,
) -> Option<Int> {
  when signatures is {
    [] -> Some(valid_count)
    [AttestorSig { pk_index, signature }, ..rest] ->
      if pk_index < 0 {
        None
      } else {
        when list.at(attestor_pks, pk_index) is {
          None -> None
          Some(pk) ->
            if list.has(seen_pks, pk) {
              None
            } else if crypto.verify_ed25519_signature(pk, message, signature) {
              verify_signatures(
                attestor_pks,
                message,
                rest,
                [pk, ..seen_pks],
                valid_count + 1,
              )
            } else {
              None
            }
        }
      }
  }
}

validator midnight_gate(
  attestor_pks: List<ByteArray>,
  threshold: Int,
  network_id: Int,
  escrow_script_hash: ScriptHash,
) {
  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  withdraw(
    redeemer: MidnightGateRedeemer,
    _credential: Credential,
    tx: Transaction,
  ) {
    let params_ok = and {
      threshold > 0,
      network_id == 0 || network_id == 1,
      bytearray.length(redeemer.deal_id) == 32,
      bytearray.length(redeemer.terms_hash) == 32,
      bytearray.length(redeemer.payload_hash) == 32,
      redeemer.action_code == action_kyc_compliance || redeemer.action_code == action_delivery_proof || redeemer.action_code == action_dispute_verdict,
    }
    expect params_ok

    let message = build_attestation_message(
      network_id,
      redeemer.deal_id,
      redeemer.action_code,
      redeemer.terms_hash,
      redeemer.payload_hash,
    )
    expect Some(valid_sigs) = verify_signatures(
      attestor_pks,
      message,
      redeemer.signatures,
      [],
      0,
    )
    expect valid_sigs >= threshold

    let escrow_inputs = list.filter(
      tx.inputs,
      fn(input) {
        input.output.address.payment_credential == Script(escrow_script_hash)
      },
    )

    expect Some(matched_input) = list.find(
      escrow_inputs,
      fn(input) {
        if assets.quantity_of(
          input.output.value,
          escrow_script_hash,
          redeemer.deal_id,
        ) == 1 {
          when input.output.datum is {
            InlineDatum(raw_datum) -> {
              expect datum: EscrowDatum = raw_datum
              datum.deal_id == redeemer.deal_id && datum.terms_hash == redeemer.terms_hash
            }
            _ -> False
          }
        } else {
          False
        }
      },
    )

    expect InlineDatum(raw_matched) = matched_input.output.datum
    expect matched_datum: EscrowDatum = raw_matched

    // Prevent one withdraw-0 attestation from authorizing unrelated gated deals in the same tx.
    let no_other_gated_escrow = list.all(
      escrow_inputs,
      fn(input) {
        if input.output_reference == matched_input.output_reference {
          True
        } else {
          when input.output.datum is {
            InlineDatum(raw_other) -> {
              expect other: EscrowDatum = raw_other
              let other_is_disputed = when other.status is {
                Disputed { .. } -> True
                _ -> False
              }
              !other.require_midnight_kyc && !other_is_disputed
            }
            _ -> False
          }
        }
      },
    )

    expect Some(raw_spend_rdmr) = pairs.get_first(
      tx.redeemers,
      Spend(matched_input.output_reference),
    )
    expect spend_rdmr: EscrowSpendRedeemer = raw_spend_rdmr

    let action_binding_ok = when (matched_datum.status, spend_rdmr) is {
      (AwaitingFunding, FundEscrow) ->
        redeemer.action_code == action_kyc_compliance
      (Funded { .. }, ApproveMilestone) |
      (Funded { .. }, ApproveFinal) |
      (Funded { .. }, AutoRelease) ->
        redeemer.action_code == action_kyc_compliance
      (Funded { .. }, MarkDelivered { delivery_hash }) -> and {
          redeemer.action_code == action_delivery_proof,
          bytearray.length(delivery_hash) == 32,
          redeemer.payload_hash == delivery_hash,
        }
      (Disputed { .. }, ResolveDispute { buyer_bps, seller_bps, verdict_hash }) ->
        and {
          redeemer.action_code == action_dispute_verdict,
          buyer_bps >= 0,
          seller_bps >= 0,
          buyer_bps + seller_bps == bps_denominator,
          bytearray.length(verdict_hash) == 32,
          redeemer.payload_hash == build_verdict_commitment(
            redeemer.deal_id,
            buyer_bps,
            seller_bps,
            verdict_hash,
          ),
        }
      _ -> False
    }

    no_other_gated_escrow && action_binding_ok
  }

  else(_) {
    fail
  }
}
