//// Unlockd `position` script (new for this hackathon).
////
//// One script, three handlers, one hash:
//// - `mint`:     reference/holder token pairs (policy id = script hash);
//// - `withdraw`: the withdraw-0 authorizer that the ContractsLibrary vesting
////               validator invokes for `beneficiary = Script(position)`;
//// - `publish`:  lets the stake credential be registered once (required for
////               withdraw-0), refusing every other certificate.
////
//// Parameters are fixed at deployment:
//// - `vesting_hash`: hash of the library `linear_vesting` validator;
//// - `settings_policy` / `settings_token_name`: the settings NFT holding the
////   protocol fee configuration.

use aiken/crypto.{ScriptHash}
use aiken/interval
use cardano/address.{Credential, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{
  Certificate, RegisterCredential, UnregisterCredential,
}
use cardano/transaction.{DatumHash, Input, Output, Transaction, placeholder}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use contracts_library/withdraw_zero
use unlockd/fees
use unlockd/fixtures as fx
use unlockd/position.{holder_name, position_id, reference_name} as position_logic
use unlockd/types.{BurnPositions, MintPosition, PositionMintRedeemer}

validator position(
  vesting_hash: ScriptHash,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  mint(redeemer: PositionMintRedeemer, own_policy: PolicyId, self: Transaction) {
    when redeemer is {
      MintPosition { seed } -> {
        let fee_config =
          fees.read_fees(self, settings_policy, settings_token_name)
        position_logic.validate_mint(vesting_hash, fee_config, seed, own_policy, self)
      }
      BurnPositions -> position_logic.validate_burn(own_policy, self)
    }
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    position_logic.validate_withdraw(vesting_hash, account, self)
  }

  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    withdraw_zero.accept_registration(certificate)
  }

  else(_) {
    fail
  }
}

// =============================================================================
// Tests: every negative case is the passing transaction with ONE change.
// =============================================================================

fn run_mint(tx: Transaction) -> Bool {
  position.mint(
    fx.vesting_hash,
    fx.settings_policy,
    fx.settings_name,
    MintPosition { seed: fx.seed() },
    fx.position_policy,
    tx,
  )
}

fn run_burn(tx: Transaction) -> Bool {
  position.mint(
    fx.vesting_hash,
    fx.settings_policy,
    fx.settings_name,
    BurnPositions,
    fx.position_policy,
    tx,
  )
}

fn run_withdraw(tx: Transaction) -> Bool {
  let redeemer: Data = Void
  position.withdraw(
    fx.vesting_hash,
    fx.settings_policy,
    fx.settings_name,
    redeemer,
    Script(fx.position_policy),
    tx,
  )
}

/// Replace the lock output (first output) of the mint transaction.
fn with_lock(lock: Output) -> Transaction {
  let tx = fx.mint_tx()
  expect [_, ..rest] = tx.outputs
  Transaction { ..tx, outputs: [lock, ..rest] }
}

fn with_datum(datum: VestingDatum) -> Transaction {
  with_lock(
    fx.lock_output(datum, fx.lock_value(fx.default_id(), fx.vested_total)),
  )
}

// ------------------------------------------------------------- ids ----------

/// Same bytes as `positionIdFromSeed` in off-chain/src/data.ts (the off-chain
/// unit tests assert the same constant).
test position_id_matches_off_chain() {
  position_id(fx.seed()) == #"d7fe829bc1202d4b45654a9f8d017ed3132639e28f419564a348a8c6"
}

// ----------------------------------------------------------------- mint -----

test mint_ok() {
  run_mint(fx.mint_tx())
}

test mint_rejects_unspent_seed() fail {
  let tx = fx.mint_tx()
  run_mint(
    Transaction {
      ..tx,
      inputs: [
        fx.wallet_input(
          fx.out_ref(#"0000aa", 0),
          fx.issuer_key,
          assets.from_lovelace(100_000_000),
        ),
      ],
    },
  )
}

test mint_rejects_second_holder_token() fail {
  let tx = fx.mint_tx()
  let id = fx.default_id()
  run_mint(
    Transaction {
      ..tx,
      mint: assets.add(tx.mint, fx.position_policy, holder_name(id), 1),
    },
  )
}

test mint_rejects_extra_token_of_policy() fail {
  let tx = fx.mint_tx()
  run_mint(
    Transaction {
      ..tx,
      mint: assets.add(tx.mint, fx.position_policy, "free money", 1),
    },
  )
}

test mint_rejects_lock_with_stake_credential() fail {
  let id = fx.default_id()
  let lock = fx.lock_output(fx.vesting_datum(id), fx.lock_value(id, 1000))
  with_lock(
    Output {
      ..lock,
      address: address.with_delegation_key(lock.address, fx.issuer_key),
    },
  )
    |> run_mint
}

test mint_rejects_lock_at_other_script() fail {
  let id = fx.default_id()
  let lock = fx.lock_output(fx.vesting_datum(id), fx.lock_value(id, 1000))
  with_lock(Output { ..lock, address: address.from_script(fx.market_hash) })
    |> run_mint
}

test mint_rejects_key_beneficiary() fail {
  with_datum(
    VestingDatum {
      ..fx.vesting_datum(fx.default_id()),
      beneficiary: VerificationKey(fx.attacker_key),
    },
  )
    |> run_mint
}

test mint_rejects_position_script_as_locker() fail {
  with_datum(
    VestingDatum {
      ..fx.vesting_datum(fx.default_id()),
      locker: Script(fx.position_policy),
    },
  )
    |> run_mint
}

test mint_rejects_start_after_end() fail {
  with_datum(
    VestingDatum {
      ..fx.vesting_datum(fx.default_id()),
      start_time: fx.end_time,
    },
  )
    |> run_mint
}

test mint_rejects_recovery_before_end() fail {
  with_datum(
    VestingDatum {
      ..fx.vesting_datum(fx.default_id()),
      recovery_time: fx.end_time,
    },
  )
    |> run_mint
}

test mint_rejects_unsorted_bundle() fail {
  let id = fx.default_id()
  let datum = fx.vesting_datum(id)
  expect [a, b] = datum.vesting
  with_datum(VestingDatum { ..datum, vesting: [b, a] }) |> run_mint
}

test mint_rejects_unlisted_reference_token() fail {
  let datum = fx.vesting_datum(fx.default_id())
  expect [_, b] = datum.vesting
  with_datum(VestingDatum { ..datum, vesting: [b] }) |> run_mint
}

test mint_rejects_reference_token_total_two() fail {
  let datum = fx.vesting_datum(fx.default_id())
  expect [a, b] = datum.vesting
  with_datum(VestingDatum { ..datum, vesting: [VestedAsset { ..a, total: 2 }, b] })
    |> run_mint
}

test mint_rejects_empty_position() fail {
  let datum = fx.vesting_datum(fx.default_id())
  expect [a, _] = datum.vesting
  with_lock(
    fx.lock_output(
      VestingDatum { ..datum, vesting: [a] },
      assets.from_lovelace(2_000_000)
        |> assets.add(fx.position_policy, a.name, 1),
    ),
  )
    |> run_mint
}

test mint_rejects_underfunded_lock() fail {
  let id = fx.default_id()
  with_lock(fx.lock_output(fx.vesting_datum(id), fx.lock_value(id, 999)))
    |> run_mint
}

test mint_rejects_unlisted_token_in_lock() fail {
  let id = fx.default_id()
  with_lock(
    fx.lock_output(
      fx.vesting_datum(id),
      fx.lock_value(id, 1000) |> assets.add(fx.token_policy, "SPAM", 1),
    ),
  )
    |> run_mint
}

test mint_rejects_holder_token_locked_in_vesting() fail {
  let id = fx.default_id()
  with_lock(
    fx.lock_output(
      fx.vesting_datum(id),
      fx.lock_value(id, 1000)
        |> assets.add(fx.position_policy, holder_name(id), 1),
    ),
  )
    |> run_mint
}

test mint_rejects_datum_hash_lock() fail {
  let id = fx.default_id()
  let lock = fx.lock_output(fx.vesting_datum(id), fx.lock_value(id, 1000))
  with_lock(Output { ..lock, datum: DatumHash(#"00") }) |> run_mint
}

test mint_rejects_reference_script_on_lock() fail {
  let id = fx.default_id()
  let lock = fx.lock_output(fx.vesting_datum(id), fx.lock_value(id, 1000))
  with_lock(Output { ..lock, reference_script: Some(fx.market_hash) })
    |> run_mint
}

test mint_rejects_missing_fee() fail {
  let tx = fx.mint_tx()
  expect [lock, holder, _fee] = tx.outputs
  run_mint(Transaction { ..tx, outputs: [lock, holder] })
}

test mint_rejects_short_fee() fail {
  let tx = fx.mint_tx()
  expect [lock, holder, _fee] = tx.outputs
  let tag: Data = fx.default_id()
  run_mint(
    Transaction { ..tx, outputs: [lock, holder, fx.fee_output(1_999_999, tag)] },
  )
}

test mint_rejects_fee_tagged_for_other_position() fail {
  let tx = fx.mint_tx()
  expect [lock, holder, _fee] = tx.outputs
  let other: Data = position_id(fx.out_ref(#"0000aa", 0))
  run_mint(
    Transaction { ..tx, outputs: [lock, holder, fx.fee_output(2_000_000, other)] },
  )
}

test mint_rejects_missing_settings() fail {
  let tx = fx.mint_tx()
  run_mint(Transaction { ..tx, reference_inputs: [] })
}

// ----------------------------------------------------------------- burn -----

test burn_pair_ok() {
  run_burn(fx.final_claim_tx())
}

test burn_rejects_lone_holder_token() fail {
  let tx = fx.final_claim_tx()
  run_burn(
    Transaction {
      ..tx,
      mint: assets.from_asset(
        fx.position_policy,
        holder_name(fx.default_id()),
        -1,
      ),
    },
  )
}

test burn_rejects_minting_under_burn_redeemer() fail {
  let tx = fx.final_claim_tx()
  let id = fx.default_id()
  run_burn(
    Transaction {
      ..tx,
      mint: assets.from_asset(fx.position_policy, reference_name(id), 1)
        |> assets.add(fx.position_policy, holder_name(id), 1),
    },
  )
}

// ------------------------------------------------- withdraw (authorizer) ----

test claim_partial_ok() {
  run_withdraw(fx.partial_claim_tx(1_500_000))
}

/// Composition: the unchanged library validator accepts the same claim, and
/// it only does so because our withdraw-0 is present.
test claim_partial_ok_with_library_validator() {
  let tx = fx.partial_claim_tx(1_500_000)
  expect [vesting_in, ..] = tx.inputs
  linear.validate_claim(fx.vesting_datum(fx.default_id()), vesting_in.output, tx) && run_withdraw(
    tx,
  )
}

test library_rejects_claim_without_withdraw_zero() fail {
  let tx = fx.partial_claim_tx(1_500_000)
  expect [vesting_in, ..] = tx.inputs
  linear.validate_claim(
    fx.vesting_datum(fx.default_id()),
    vesting_in.output,
    Transaction { ..tx, withdrawals: [] },
  )
}

test claim_rejects_without_holder_token() fail {
  let tx = fx.partial_claim_tx(1_500_000)
  expect [vesting_in, _holder] = tx.inputs
  run_withdraw(
    Transaction {
      ..tx,
      inputs: [
        vesting_in,
        fx.wallet_input(
          fx.out_ref(#"000003", 0),
          fx.attacker_key,
          assets.from_lovelace(5_000_000),
        ),
      ],
    },
  )
}

test claim_rejects_holder_token_of_other_position() fail {
  let tx = fx.partial_claim_tx(1_500_000)
  expect [vesting_in, _holder] = tx.inputs
  let other = position_id(fx.out_ref(#"0000aa", 0))
  run_withdraw(
    Transaction {
      ..tx,
      inputs: [
        vesting_in,
        fx.holder_input(fx.out_ref(#"000003", 0), fx.attacker_key, other),
      ],
    },
  )
}

/// Double satisfaction of the authorizer: one holder token must not
/// authorize claims on two different positions in the same transaction.
test claim_rejects_one_holder_two_positions() fail {
  let tx = fx.partial_claim_tx(1_500_000)
  let other = position_id(fx.out_ref(#"0000aa", 0))
  run_withdraw(
    Transaction {
      ..tx,
      inputs: [
        fx.vesting_input(fx.out_ref(#"000020", 0), other, 1000), ..tx.inputs
      ],
      outputs: [
        fx.lock_output(fx.vesting_datum(other), fx.lock_value(other, 500)),
        ..tx.outputs
      ],
    },
  )
}

test claim_rejects_reference_token_leaving_before_end() fail {
  let tx = fx.partial_claim_tx(1_500_000)
  let id = fx.default_id()
  expect [_lock, holder_out] = tx.outputs
  run_withdraw(
    Transaction {
      ..tx,
      outputs: [
        fx.lock_output(
          fx.vesting_datum(id),
          assets.from_lovelace(2_000_000)
            |> assets.add(fx.token_policy, fx.token_name, 500),
        ),
        holder_out,
      ],
    },
  )
}

test claim_rejects_continuation_with_new_terms() fail {
  let tx = fx.partial_claim_tx(1_500_000)
  let id = fx.default_id()
  expect [_lock, holder_out] = tx.outputs
  run_withdraw(
    Transaction {
      ..tx,
      outputs: [
        fx.lock_output(
          VestingDatum { ..fx.vesting_datum(id), end_time: 1_500_001 },
          fx.lock_value(id, 500),
        ),
        holder_out,
      ],
    },
  )
}

test claim_final_with_burn_ok() {
  run_withdraw(fx.final_claim_tx()) && run_burn(fx.final_claim_tx())
}

test claim_final_ok_with_library_validator() {
  let tx = fx.final_claim_tx()
  expect [vesting_in, ..] = tx.inputs
  linear.validate_claim(fx.vesting_datum(fx.default_id()), vesting_in.output, tx) && run_withdraw(
    tx,
  )
}

/// After `end_time` the library needs no continuation; we still forbid the
/// reference token from escaping (it could be re-locked under fake terms).
test claim_final_rejects_unburned_reference_token() fail {
  let tx = fx.final_claim_tx()
  let id = fx.default_id()
  run_withdraw(
    Transaction {
      ..tx,
      mint: assets.zero,
      outputs: [
        fx.wallet_output(
          fx.holder_key,
          assets.from_lovelace(7_000_000)
            |> assets.add(fx.token_policy, fx.token_name, 1000)
            |> assets.add(fx.position_policy, reference_name(id), 1)
            |> assets.add(fx.position_policy, holder_name(id), 1),
        ),
      ],
    },
  )
}

test authorizer_never_approves_cancel() fail {
  let tx = fx.partial_claim_tx(1_500_000)
  let id = fx.default_id()
  let datum =
    VestingDatum {
      ..fx.vesting_datum(id),
      beneficiary: VerificationKey(fx.attacker_key),
      locker: Script(fx.position_policy),
    }
  run_withdraw(
    Transaction {
      ..tx,
      inputs: [
        Input {
          output_reference: fx.out_ref(#"000002", 0),
          output: fx.lock_output(datum, fx.lock_value(id, 1000)),
        },
      ],
      outputs: [],
      validity_range: interval.after(fx.recovery_time + 1),
    },
  )
}

test claim_rejects_unbounded_validity() fail {
  let tx = fx.partial_claim_tx(1_500_000)
  run_withdraw(Transaction { ..tx, validity_range: interval.everything })
}

test authorizer_ignores_unrelated_vesting_inputs() {
  let tx = fx.partial_claim_tx(1_500_000)
  let id = fx.default_id()
  let unrelated =
    VestingDatum {
      ..fx.vesting_datum(id),
      beneficiary: VerificationKey(fx.buyer_key),
    }
  run_withdraw(
    Transaction {
      ..tx,
      inputs: [
        Input {
          output_reference: fx.out_ref(#"000030", 0),
          output: fx.lock_output(
            unrelated,
            assets.from_lovelace(2_000_000)
              |> assets.add(fx.token_policy, fx.token_name, 1000),
          ),
        },
        ..tx.inputs
      ],
    },
  )
}

// -------------------------------------------------------------- publish -----

test publish_accepts_registration() {
  let redeemer: Data = Void
  position.publish(
    fx.vesting_hash,
    fx.settings_policy,
    fx.settings_name,
    redeemer,
    RegisterCredential {
      credential: Script(fx.position_policy),
      deposit: Never,
    },
    placeholder,
  )
}

test publish_refuses_deregistration() fail {
  let redeemer: Data = Void
  position.publish(
    fx.vesting_hash,
    fx.settings_policy,
    fx.settings_name,
    redeemer,
    UnregisterCredential {
      credential: Script(fx.position_policy),
      refund: Never,
    },
    placeholder,
  )
}
