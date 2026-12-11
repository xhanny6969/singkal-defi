//// ContractsLibrary typed settings validator, UNCHANGED.
////
//// Source: input-output-hk/contracts-library,
//// onchain/validators/settings/settings_typed.ak (Apache-2.0). Unlockd stores
//// its fee configuration (`ProtocolSettings`) in one instance of it, so fee
//// changes go through the library's delayed-apply governance. Not part of the
//// work submitted for judging.

use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/settings/reference
use contracts_library/settings/typed.{validate_datum}
use contracts_library/settings/types.{
  MintRedeemer, SettingsDatum, SpendRedeemer,
}

validator settings_typed(
  seed_utxo: OutputReference,
  propose_auth: Credential,
  apply_auth: Credential,
  apply_delay: Int,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<SettingsDatum>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    reference.reference_spend(
      propose_auth,
      apply_auth,
      apply_delay,
      datum,
      redeemer,
      own_ref,
      self,
      validate_datum,
    )
  }

  mint(redeemer: MintRedeemer, own_policy: PolicyId, self: Transaction) {
    reference.reference_mint(
      seed_utxo,
      apply_auth,
      settings_token_name,
      redeemer,
      own_policy,
      self,
      validate_datum,
    )
  }

  else(_) {
    fail
  }
}
