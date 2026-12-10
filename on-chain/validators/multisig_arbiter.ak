use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Credential}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/checks
use contracts_library/withdraw_zero

validator multisig_arbiter(members: List<VerificationKeyHash>, threshold: Int) {
  publish(_redeemer: Data, certificate: Certificate, _tx: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  withdraw(_redeemer: Data, _credential: Credential, tx: Transaction) {
    checks.members_signed(members, threshold, tx.extra_signatories)
  }

  else(_) {
    fail
  }
}
