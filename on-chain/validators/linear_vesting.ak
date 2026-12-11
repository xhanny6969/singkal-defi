//// ContractsLibrary reference validator for linear vesting, UNCHANGED.
////
//// Source: input-output-hk/contracts-library, onchain/validators/linear_vesting.ak
//// (Apache-2.0). Logic: input-output-hk/contracts-library-aiken v0.2.0,
//// `contracts_library/vesting/linear`. It is compiled here only so that our
//// blueprint carries the exact script Unlockd locks positions at; the
//// off-chain tests assert its hash equals the one bundled in
//// `@contracts-library/meshjs`. Not part of the work submitted for judging.

use cardano/transaction.{OutputReference, Transaction, find_input}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{
  Cancel, Claim, VestingDatum, VestingRedeemer,
}

validator linear_vesting {
  spend(
    datum: Option<VestingDatum>,
    redeemer: VestingRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(vesting_datum) = datum
    when redeemer is {
      Claim -> {
        expect Some(own_input) = find_input(self.inputs, own_ref)
        linear.validate_claim(vesting_datum, own_input.output, self)
      }
      Cancel -> linear.validate_cancel(vesting_datum, self)
    }
  }

  else(_) {
    fail
  }
}
