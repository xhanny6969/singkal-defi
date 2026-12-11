//// Protocol fee helpers: read the fee configuration from the ContractsLibrary
//// settings UTxO (as a reference input) and check that a fee was paid.

use aiken/collection/list
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId, lovelace_of}
use cardano/transaction.{InlineDatum, Output, Transaction}
use contracts_library/settings/utils.{get_settings_datum}
use unlockd/types.{FeeConfig, ProtocolSettings}

/// The active fee configuration (`current`) of the settings instance
/// identified by `settings_policy` / `settings_token_name`.
///
/// Both identifiers must be validator **parameters**: the settings NFT is
/// one-shot and stays locked at the settings script, which is what makes the
/// reference input authentic (see `get_settings_datum`).
pub fn read_fees(
  self: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> FeeConfig {
  let settings = get_settings_datum(self, settings_policy, settings_token_name)
  expect ProtocolSettings { fees }: ProtocolSettings = settings.current
  fees
}

/// Is there an output paying at least `amount` lovelace to `treasury`, tagged
/// with the inline datum `tag`?
///
/// The tag is unique per action (a position id, or a listing's output
/// reference), so one output can never pay the fee of two actions in the same
/// transaction (double satisfaction).
pub fn paid_to(
  outputs: List<Output>,
  recipient: Address,
  amount: Int,
  tag: Data,
) -> Bool {
  list.any(
    outputs,
    fn(output) {
      output.address == recipient && lovelace_of(output.value) >= amount && output.datum == InlineDatum(
        tag,
      )
    },
  )
}

/// Market fee for a sale at `price`: `max(min_fee, price * bps / 10_000)`.
pub fn market_fee(fees: FeeConfig, price: Int) -> Int {
  let proportional = price * fees.market_fee_bps / 10_000
  if proportional > fees.min_market_fee {
    proportional
  } else {
    fees.min_market_fee
  }
}
