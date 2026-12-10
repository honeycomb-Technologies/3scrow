use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Input, OutputReference, Transaction}
use threescrow/settings
use threescrow/transitions
use threescrow/types.{
  ApproveFinal, ApproveMilestone, ArbiterTimeoutFallback, AutoRelease, BurnDeal,
  CancelUnfunded, CreateDeal, EscrowDatum, EscrowMintRedeemer,
  EscrowSpendRedeemer, FundEscrow, MarkDelivered, MutualOverride, RaiseDispute,
  ResolveDispute, TimeoutRefund,
}

validator escrow_vault(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  mint(redeemer: EscrowMintRedeemer, policy_id: PolicyId, tx: Transaction) {
    when redeemer is {
      CreateDeal { seed_utxo } -> {
        let config = settings.read_config(
          tx,
          settings_policy,
          settings_token_name,
        )
        transitions.validate_create_deal(tx, policy_id, config, seed_utxo)
      }
      BurnDeal { deal_id } ->
        transitions.validate_burn_deal(tx, policy_id, deal_id)
    }
  }

  spend(
    datum_opt: Option<EscrowDatum>,
    redeemer: EscrowSpendRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(datum) = datum_opt
    let own_input = Input {
      output_reference: own_ref,
      output: transaction.resolve_input(tx.inputs, own_ref),
    }
    expect Script(own_policy) = own_input.output.address.payment_credential
    // Reject spoofed UTxOs that were sent to the script address without the one-shot beacon NFT.
    expect
      assets.quantity_of(own_input.output.value, own_policy, datum.deal_id) == 1

    when redeemer is {
      FundEscrow -> {
        let config = settings.read_config(
          tx,
          settings_policy,
          settings_token_name,
        )
        transitions.validate_fund_escrow(
          tx,
          own_policy,
          own_input,
          datum,
          config,
        )
      }
      CancelUnfunded ->
        transitions.validate_cancel_unfunded(tx, own_policy, datum)
      MarkDelivered { delivery_hash } ->
        transitions.validate_mark_delivered(
          tx,
          own_policy,
          own_input,
          datum,
          delivery_hash,
        )
      ApproveMilestone -> {
        let config = settings.read_config(
          tx,
          settings_policy,
          settings_token_name,
        )
        transitions.validate_approve_milestone(
          tx,
          own_policy,
          own_input,
          datum,
          config,
        )
      }
      ApproveFinal -> {
        let config = settings.read_config(
          tx,
          settings_policy,
          settings_token_name,
        )
        transitions.validate_approve_final(
          tx,
          own_policy,
          own_input,
          datum,
          config,
        )
      }
      AutoRelease -> {
        let config = settings.read_config(
          tx,
          settings_policy,
          settings_token_name,
        )
        transitions.validate_auto_release(
          tx,
          own_policy,
          own_input,
          datum,
          config,
        )
      }
      RaiseDispute { evidence_root } ->
        transitions.validate_raise_dispute(
          tx,
          own_policy,
          own_input,
          datum,
          evidence_root,
        )
      ResolveDispute { buyer_bps, seller_bps, verdict_hash } -> {
        let config = settings.read_config(
          tx,
          settings_policy,
          settings_token_name,
        )
        transitions.validate_resolve_dispute(
          tx,
          own_policy,
          own_input,
          datum,
          config,
          buyer_bps,
          seller_bps,
          verdict_hash,
        )
      }
      MutualOverride { buyer_bps, seller_bps } -> {
        let config = settings.read_config(
          tx,
          settings_policy,
          settings_token_name,
        )
        transitions.validate_mutual_override(
          tx,
          own_policy,
          own_input,
          datum,
          config,
          buyer_bps,
          seller_bps,
        )
      }
      TimeoutRefund ->
        transitions.validate_timeout_refund(tx, own_policy, own_input, datum)
      ArbiterTimeoutFallback -> {
        let config = settings.read_config(
          tx,
          settings_policy,
          settings_token_name,
        )
        transitions.validate_arbiter_timeout_fallback(
          tx,
          own_policy,
          own_input,
          datum,
          config,
        )
      }
    }
  }

  else(_) {
    fail
  }
}
