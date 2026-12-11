//// Validation logic of the `position` script (mint + withdraw-0 authorizer).
////
//// The script hash is at once:
//// - the **policy id** of the reference/holder token pairs (mint handler), and
//// - the **beneficiary credential** of every Unlockd vesting UTxO (withdraw
////   handler), which the ContractsLibrary vesting validator checks through
////   `authorization.is_authorized` (withdraw-0).

use aiken/cbor
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, blake2b_256}
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script}
use cardano/assets.{
  Assets, PolicyId, ada_policy_id, flatten, quantity_of, tokens,
}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction,
}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestingDatum} as vesting_types
use unlockd/fees
use unlockd/types.{
  FeeConfig, holder_prefix, position_id_length, reference_prefix,
}

/// Position id derived from the seed UTxO: the first 28 bytes of
/// `blake2b_256(serialise(seed))`. A seed can be spent only once, so an id can
/// be minted only once.
pub fn position_id(seed: OutputReference) -> ByteArray {
  bytearray.take(blake2b_256(cbor.serialise(seed)), position_id_length)
}

/// `(100) ++ id`
pub fn reference_name(id: ByteArray) -> ByteArray {
  bytearray.concat(reference_prefix, id)
}

/// `(222) ++ id`
pub fn holder_name(id: ByteArray) -> ByteArray {
  bytearray.concat(holder_prefix, id)
}

/// The vesting script address Unlockd locks positions at: payment credential
/// `Script(vesting_hash)` and **no** stake credential, so delegation of the
/// locked ada cannot be captured by the issuer.
pub fn vesting_address(vesting_hash: ScriptHash) -> Address {
  Address { payment_credential: Script(vesting_hash), stake_credential: None }
}

/// Mint rule. Accepts only when the transaction:
///
/// 1. spends `seed` (one-shot id);
/// 2. mints exactly `{(100)id: 1, (222)id: 1}` under this policy, nothing else;
/// 3. locks the reference token in **one** output at the vesting address whose
///    inline `VestingDatum` is well formed (checked with the library's own
///    `bundle_well_formed`), has `beneficiary = Script(own)`, a different
///    `locker`, lists the reference token with `total = 1` and no other token
///    of this policy, lists at least one real asset, and is **fully funded**
///    and clean (no reference script, no unlisted tokens);
/// 4. pays the flat mint fee to the treasury, tagged with the position id.
///
/// Rule 3 closes the gap the library documents (the vesting lock is not
/// validated on-chain): every Unlockd position a buyer can see was checked at
/// mint time.
pub fn validate_mint(
  vesting_hash: ScriptHash,
  fee_config: FeeConfig,
  seed: OutputReference,
  own_policy: PolicyId,
  self: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, mint, .. } = self
  let id = position_id(seed)
  let ref_name = reference_name(id)
  let user_name = holder_name(id)

  // 1. one-shot seed
  expect list.any(inputs, fn(input) { input.output_reference == seed })

  // 2. exactly the pair (dict keys are sorted: 000643b0.. < 000de140..)
  expect
    dict.to_pairs(tokens(mint, own_policy)) == [
      Pair(ref_name, 1),
      Pair(user_name, 1),
    ]

  // 3. the reference token sits in exactly one output: the vesting lock
  expect [lock] =
    list.filter(
      outputs,
      fn(output) { quantity_of(output.value, own_policy, ref_name) > 0 },
    )
  expect lock.address == vesting_address(vesting_hash)
  expect quantity_of(lock.value, own_policy, ref_name) == 1
  expect lock.reference_script == None
  expect InlineDatum(raw) = lock.datum
  expect datum: VestingDatum = raw
  expect well_formed_lock(datum, lock, own_policy, ref_name)

  // The holder token must not be locked back into the vesting UTxO.
  expect quantity_of(lock.value, own_policy, user_name) == 0

  // 4. mint fee, tagged with the position id
  fees.paid_to(outputs, fee_config.treasury, fee_config.mint_fee, id)
}

/// Mint-time invariants of a vesting lock (see `validate_mint`, rule 3).
pub fn well_formed_lock(
  datum: VestingDatum,
  lock: Output,
  own_policy: PolicyId,
  ref_name: ByteArray,
) -> Bool {
  let own = Script(own_policy)
  and {
    datum.beneficiary == own,
    datum.locker != own,
    datum.start_time < datum.end_time,
    datum.end_time < datum.recovery_time,
    // library predicate: strictly ascending keys, non-negative totals
    linear.bundle_well_formed(datum.vesting),
    // the reference token is listed with total 1 ...
    list.any(
      datum.vesting,
      fn(a) { a.policy == own_policy && a.name == ref_name && a.total == 1 },
    ),
    // ... and is the only asset of this policy in the bundle
    list.all(
      datum.vesting,
      fn(a) { a.policy != own_policy || a.name == ref_name },
    ),
    // a position must vest something real
    list.any(datum.vesting, fn(a) { a.policy != own_policy && a.total > 0 }),
    // fully funded: every listed total is present
    list.all(
      datum.vesting,
      fn(a) { quantity_of(lock.value, a.policy, a.name) >= a.total },
    ),
    // clean: only ada and listed assets
    list.all(
      flatten(lock.value),
      fn(entry) {
        let (policy, name, _) = entry
        policy == ada_policy_id || list.any(
          datum.vesting,
          fn(a) { a.policy == policy && a.name == name },
        )
      },
    ),
  }
}

/// Burn rule: every token of this policy in `mint` has quantity `-1`, and
/// reference and holder tokens are burned in matching pairs.
pub fn validate_burn(own_policy: PolicyId, self: Transaction) -> Bool {
  let burned = dict.to_pairs(tokens(self.mint, own_policy))
  !list.is_empty(burned) && list.all(
    burned,
    fn(pair) {
      let Pair(name, quantity) = pair
      let id = bytearray.drop(name, 4)
      let prefix = bytearray.take(name, 4)
      quantity == -1 && if prefix == reference_prefix {
        list.has(burned, Pair(holder_name(id), -1))
      } else if prefix == holder_prefix {
        list.has(burned, Pair(reference_name(id), -1))
      } else {
        False
      }
    },
  )
}

/// Withdraw-0 authorizer. The library's `is_authorized` is satisfied by the
/// mere presence of this withdrawal, so this rule inspects **every** vesting
/// input that relies on it:
///
/// - inputs whose `beneficiary` is this script must carry exactly one
///   reference token of this policy, the matching holder token must be spent
///   in the same transaction, and the reference token must either stay in a
///   continuation with the same address and datum (partial claim) or be
///   burned (claim at or after `end_time`);
/// - inputs whose `locker` is this script are refused: this credential never
///   authorizes a `Cancel`.
///
/// Vesting inputs that name neither role are not ours and are ignored.
pub fn validate_withdraw(
  vesting_hash: ScriptHash,
  own: Credential,
  self: Transaction,
) -> Bool {
  expect Script(own_policy) = own
  let Transaction { inputs, outputs, mint, validity_range, .. } = self
  expect Finite(now) = validity_range.lower_bound.bound_type
  list.all(
    inputs,
    fn(input) {
      if input.output.address.payment_credential == Script(vesting_hash) {
        when input.output.datum is {
          InlineDatum(raw) ->
            if raw is datum: VestingDatum {
              if datum.beneficiary == own {
                authorized_claim(input, datum, own_policy, inputs, outputs, mint, now)
              } else {
                datum.locker != own
              }
            } else {
              True
            }
          _ -> True
        }
      } else {
        True
      }
    },
  )
}

fn authorized_claim(
  input: Input,
  datum: VestingDatum,
  own_policy: PolicyId,
  inputs: List<Input>,
  outputs: List<Output>,
  mint: Assets,
  now: Int,
) -> Bool {
  // exactly one token of this policy: the reference token
  expect [Pair(ref_name, 1)] =
    dict.to_pairs(tokens(input.output.value, own_policy))
  expect bytearray.take(ref_name, 4) == reference_prefix
  let id = bytearray.drop(ref_name, 4)
  let user_name = holder_name(id)

  // the holder of the bearer token authorizes this claim
  expect
    list.any(
      inputs,
      fn(other) { quantity_of(other.output.value, own_policy, user_name) > 0 },
    )

  if now >= datum.end_time {
    // final claim: the reference token must leave the chain with the position
    quantity_of(mint, own_policy, ref_name) == -1
  } else {
    // partial claim: the reference token stays with the same terms
    list.any(
      outputs,
      fn(output) {
        output.address == input.output.address && output.datum == input.output.datum && quantity_of(
          output.value,
          own_policy,
          ref_name,
        ) == 1
      },
    )
  }
}
