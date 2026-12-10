use aiken/collection/dict
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}

pub const tusdcx_asset_name: AssetName = #"745553444378"

pub const max_faucet_mint: Int = 1_000_000_000_000

/// Open testnet faucet minting policy for `tUSDCx` (`#"745553444378"`).
/// Caps each mint transaction at 1,000,000 tUSDCx (6 decimals) and allows unrestricted burns.
validator test_stablecoin {
  mint(_redeemer: Data, policy_id: PolicyId, tx: Transaction) {
    expect [Pair(asset_name, quantity)] = tx.mint
      |> assets.tokens(policy_id)
      |> dict.to_pairs()
    and {
      asset_name == tusdcx_asset_name,
      quantity != 0,
      quantity <= max_faucet_mint,
    }
  }

  else(_) {
    fail
  }
}
