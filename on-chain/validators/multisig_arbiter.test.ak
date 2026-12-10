use cardano/address.{Script}
use cardano/certificate.{
  DelegateBlockProduction, DelegateCredential, RegisterCredential,
  UnregisterCredential,
}
use cardano/transaction.{Transaction, placeholder}
use multisig_arbiter
use threescrow/helpers.{
  test_arbiter_member_0, test_arbiter_member_1, test_arbiter_member_2,
  test_arbiter_script_hash, test_outsider_vkh,
}

const panel_members: List<ByteArray> =
  [test_arbiter_member_0, test_arbiter_member_1, test_arbiter_member_2]

const arbiter_cred = Script(test_arbiter_script_hash)

test withdraw_2_of_3_passes() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [test_arbiter_member_0, test_arbiter_member_2],
  }
  multisig_arbiter.multisig_arbiter.withdraw(
    panel_members,
    2,
    Void,
    arbiter_cred,
    tx,
  )
}

test withdraw_3_of_3_with_extra_non_member_passes() {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [
      test_outsider_vkh, test_arbiter_member_0, test_arbiter_member_1,
      test_arbiter_member_2,
    ],
  }
  multisig_arbiter.multisig_arbiter.withdraw(
    panel_members,
    2,
    Void,
    arbiter_cred,
    tx,
  )
}

test fail_withdraw_1_of_3_rejected() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [test_arbiter_member_1],
  }
  multisig_arbiter.multisig_arbiter.withdraw(
    panel_members,
    2,
    Void,
    arbiter_cred,
    tx,
  )
}

test fail_withdraw_non_members_only_rejected() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [test_outsider_vkh] }
  multisig_arbiter.multisig_arbiter.withdraw(
    panel_members,
    1,
    Void,
    arbiter_cred,
    tx,
  )
}

test fail_withdraw_duplicate_member_in_params_cannot_satisfy_threshold() fail {
  let dup_members = [
    test_arbiter_member_0, test_arbiter_member_0, test_arbiter_member_1,
  ]
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [test_arbiter_member_0, test_arbiter_member_0],
  }
  multisig_arbiter.multisig_arbiter.withdraw(
    dup_members,
    2,
    Void,
    arbiter_cred,
    tx,
  )
}

test fail_withdraw_threshold_exceeds_unique_members_rejected() fail {
  let dup_members = [test_arbiter_member_0, test_arbiter_member_0]
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [test_arbiter_member_0],
  }
  multisig_arbiter.multisig_arbiter.withdraw(
    dup_members,
    2,
    Void,
    arbiter_cred,
    tx,
  )
}

test fail_withdraw_zero_threshold_rejected() fail {
  let tx = Transaction {
    ..placeholder,
    extra_signatories: [test_arbiter_member_0],
  }
  multisig_arbiter.multisig_arbiter.withdraw(
    panel_members,
    0,
    Void,
    arbiter_cred,
    tx,
  )
}

test publish_register_credential_accepted() {
  let cert = RegisterCredential { credential: arbiter_cred, deposit: Never }
  multisig_arbiter.multisig_arbiter.publish(
    panel_members,
    2,
    Void,
    cert,
    placeholder,
  )
}

test fail_publish_unregister_credential_rejected() fail {
  let cert = UnregisterCredential { credential: arbiter_cred, refund: Never }
  multisig_arbiter.multisig_arbiter.publish(
    panel_members,
    2,
    Void,
    cert,
    placeholder,
  )
}

test fail_publish_delegate_credential_rejected() fail {
  let pool = #"12121212121212121212121212121212121212121212121212121212"
  let cert = DelegateCredential {
    credential: arbiter_cred,
    delegate: DelegateBlockProduction { stake_pool: pool },
  }
  multisig_arbiter.multisig_arbiter.publish(
    panel_members,
    2,
    Void,
    cert,
    placeholder,
  )
}
