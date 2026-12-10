use aiken/collection/list
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use threescrow/types.{
  AssetClass, EscrowConfig, ProtocolSettings, max_protocol_fee_bps,
}

/// Validate protocol governance invariants on `EscrowConfig`.
pub fn is_valid_config(config: EscrowConfig) -> Bool {
  and {
    config.protocol_fee_bps >= 0,
    config.protocol_fee_bps <= max_protocol_fee_bps,
    config.min_inspection_ms >= 0,
    config.dispute_timeout_ms > 0,
  }
}

/// Check whether `asset` is an allowlisted non-ADA stablecoin in `config`.
pub fn is_allowed_stablecoin(config: EscrowConfig, asset: AssetClass) -> Bool {
  asset.policy_id != assets.ada_policy_id && list.has(
    config.allowed_stablecoins,
    asset,
  )
}

/// Read and validate `EscrowConfig` from the NFT-authenticated ContractsLibrary
/// `Settings` CIP-31 reference input.
pub fn read_config(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> EscrowConfig {
  let settings_datum = get_settings_datum(
    tx,
    settings_policy,
    settings_token_name,
  )
  expect ProtocolSettings { config }: ProtocolSettings = settings_datum.current
  expect is_valid_config(config)
  config
}
