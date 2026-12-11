//// Validation logic of the Unlockd market: fixed-price listings of holder
//// tokens, i.e. secondary sales of vesting streams.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/interval.{Finite}
use cardano/address.{Script}
use cardano/assets.{PolicyId, quantity_of}
use cardano/transaction.{
  InlineDatum, Input, OutputReference, Transaction, find_input,
}
use contracts_library/authorization
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestingDatum} as vesting_types
use unlockd/fees
use unlockd/position.{holder_name, reference_name}
use unlockd/types.{FeeConfig, ListingDatum}

/// `Buy` accepts only when:
///
/// 1. the listing UTxO really holds the listed holder token;
/// 2. the seller is paid `price - fee` at `payout` and the treasury is paid
///    `fee`, both outputs tagged with **this listing's output reference**
///    (one payment can never settle two listings: no double satisfaction);
/// 3. the position is **live**: a reference input at the vesting address holds
///    its reference token, with a library-well-formed datum whose beneficiary
///    is the position script, that is not yet recoverable by the locker, and
///    whose value still covers `total - vested(now)` for every asset
///    (computed with the library's `vested_quantity`).
///
/// Rule 3 means a buyer can never pay for a stream that was already emptied,
/// cancelled or re-locked with different terms.
pub fn validate_buy(
  position_policy: PolicyId,
  vesting_hash: ScriptHash,
  fee_config: FeeConfig,
  datum: ListingDatum,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  let Transaction { inputs, outputs, reference_inputs, validity_range, .. } =
    self
  expect Some(own_input) = find_input(inputs, own_ref)
  let id = datum.position_id

  // 1. the listing holds what it sells
  expect quantity_of(own_input.output.value, position_policy, holder_name(id)) == 1

  // 2. payments, tagged with this listing
  let fee = fees.market_fee(fee_config, datum.price)
  expect datum.price > fee
  let tag: Data = own_ref
  expect fees.paid_to(outputs, datum.payout, datum.price - fee, tag)
  expect fees.paid_to(outputs, fee_config.treasury, fee, tag)

  // 3. the stream being bought is live and fully backed
  expect Finite(now) = validity_range.lower_bound.bound_type
  expect Some(live) =
    list.find(
      reference_inputs,
      fn(input) {
        quantity_of(input.output.value, position_policy, reference_name(id)) == 1
      },
    )
  live_position(live, vesting_hash, position_policy, now)
}

/// See `validate_buy`, rule 3.
pub fn live_position(
  live: Input,
  vesting_hash: ScriptHash,
  position_policy: PolicyId,
  now: Int,
) -> Bool {
  expect live.output.address == position.vesting_address(vesting_hash)
  expect InlineDatum(raw) = live.output.datum
  expect datum: VestingDatum = raw
  and {
    datum.beneficiary == Script(position_policy),
    datum.locker != Script(position_policy),
    datum.start_time < datum.end_time,
    now < datum.recovery_time,
    linear.bundle_well_formed(datum.vesting),
    list.all(
      datum.vesting,
      fn(a) {
        let required =
          a.total - linear.vested_quantity(
            a.total,
            datum.start_time,
            datum.end_time,
            now,
          )
        quantity_of(live.output.value, a.policy, a.name) >= required
      },
    ),
  }
}

/// `Delist`: the seller credential is satisfied (key signature, or its script
/// runs as a withdraw-0), using the library's pluggable authorization.
pub fn validate_delist(datum: ListingDatum, self: Transaction) -> Bool {
  authorization.is_authorized(
    datum.seller,
    self.extra_signatories,
    self.withdrawals,
  )
}
