//// Unlockd `market` script (new for this hackathon): fixed-price listings of
//// holder tokens, i.e. a secondary market for vesting streams.
////
//// Parameters are fixed at deployment:
//// - `position_policy`: the `position` script hash;
//// - `vesting_hash`: the library `linear_vesting` validator hash;
//// - `settings_policy` / `settings_token_name`: the fee settings NFT.

use aiken/crypto.{ScriptHash}
use aiken/interval
use cardano/address.{Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use contracts_library/vesting/types.{VestingDatum} as vesting_types
use unlockd/fees
use unlockd/fixtures as fx
use unlockd/market as market_logic
use unlockd/types.{Buy, Delist, ListingDatum, MarketRedeemer}

validator market(
  position_policy: PolicyId,
  vesting_hash: ScriptHash,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  spend(
    datum: Option<ListingDatum>,
    redeemer: MarketRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(listing) = datum
    when redeemer is {
      Buy -> {
        let fee_config =
          fees.read_fees(self, settings_policy, settings_token_name)
        market_logic.validate_buy(
          position_policy,
          vesting_hash,
          fee_config,
          listing,
          own_ref,
          self,
        )
      }
      Delist -> market_logic.validate_delist(listing, self)
    }
  }

  else(_) {
    fail
  }
}

// =============================================================================
// Tests: every negative case is the passing purchase with ONE change.
// =============================================================================

const price = 50_000_000

const now = 1_500_000

fn run(redeemer: MarketRedeemer, tx: Transaction) -> Bool {
  expect [listing_in, ..] = tx.inputs
  expect InlineDatum(raw) = listing_in.output.datum
  expect datum: ListingDatum = raw
  market.spend(
    fx.position_policy,
    fx.vesting_hash,
    fx.settings_policy,
    fx.settings_name,
    Some(datum),
    redeemer,
    listing_in.output_reference,
    tx,
  )
}

fn tag() -> Data {
  let reference: Data = fx.listing_ref()
  reference
}

fn payout(lovelace: Int, tag: Data) -> Output {
  Output {
    address: fx.wallet(fx.holder_key),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

fn with_outputs(outputs: List<Output>) -> Transaction {
  Transaction { ..fx.buy_tx(now, price), outputs: outputs }
}

/// Replace the live vesting reference input (second reference input).
fn with_live(live: Input) -> Transaction {
  let tx = fx.buy_tx(now, price)
  expect [settings, _] = tx.reference_inputs
  Transaction { ..tx, reference_inputs: [settings, live] }
}

test market_fee_is_max_of_floor_and_bps() {
  and {
    fees.market_fee(fx.fee_config(), 50_000_000) == 1_000_000,
    fees.market_fee(fx.fee_config(), 500_000_000) == 5_000_000,
  }
}

test buy_ok() {
  run(Buy, fx.buy_tx(now, price))
}

test buy_ok_after_end_while_still_backed() {
  run(Buy, fx.buy_tx(fx.end_time, price))
}

test buy_rejects_short_payout() fail {
  with_outputs([payout(price - 1_000_001, tag()), fx.fee_output(1_000_000, tag())])
    |> run(Buy, _)
}

test buy_rejects_payout_to_other_address() fail {
  with_outputs(
    [
      Output { ..payout(price - 1_000_000, tag()), address: fx.wallet(fx.attacker_key) },
      fx.fee_output(1_000_000, tag()),
    ],
  )
    |> run(Buy, _)
}

test buy_rejects_untagged_payout() fail {
  with_outputs(
    [
      Output { ..payout(price - 1_000_000, tag()), datum: NoDatum },
      fx.fee_output(1_000_000, tag()),
    ],
  )
    |> run(Buy, _)
}

test buy_rejects_missing_fee() fail {
  with_outputs([payout(price - 1_000_000, tag())]) |> run(Buy, _)
}

test buy_rejects_short_fee() fail {
  with_outputs([payout(price - 1_000_000, tag()), fx.fee_output(999_999, tag())])
    |> run(Buy, _)
}

/// Double satisfaction: two listings by the same seller at the same price,
/// one payout and one fee. Each listing needs its own tagged payments.
test buy_rejects_one_payment_for_two_listings() fail {
  let tx = fx.buy_tx(now, price)
  let id = fx.default_id()
  let second_ref = fx.out_ref(#"000012", 0)
  let second = fx.listing_input(second_ref, fx.listing_datum(id, price))
  let both = Transaction { ..tx, inputs: [second, ..tx.inputs] }
  // the first listing's payments exist; validate the second one
  let redeemer = Buy
  market.spend(
    fx.position_policy,
    fx.vesting_hash,
    fx.settings_policy,
    fx.settings_name,
    Some(fx.listing_datum(id, price)),
    redeemer,
    second_ref,
    both,
  )
}

test buy_rejects_listing_without_token() fail {
  let tx = fx.buy_tx(now, price)
  expect [listing_in, buyer_in] = tx.inputs
  let empty =
    Input {
      ..listing_in,
      output: Output {
        ..listing_in.output,
        value: assets.from_lovelace(2_000_000),
      },
    }
  run(Buy, Transaction { ..tx, inputs: [empty, buyer_in] })
}

test buy_rejects_price_not_above_fee() fail {
  let tx = fx.buy_tx(now, 1_000_000)
  run(Buy, tx)
}

test buy_rejects_without_live_position() fail {
  let tx = fx.buy_tx(now, price)
  expect [settings, _] = tx.reference_inputs
  run(Buy, Transaction { ..tx, reference_inputs: [settings] })
}

test buy_rejects_drained_position() fail {
  // at `now` (half way) 500 TOKEN must still be locked; only 499 are
  with_live(fx.vesting_input(fx.out_ref(#"000002", 0), fx.default_id(), 499))
    |> run(Buy, _)
}

test buy_rejects_recoverable_position() fail {
  run(Buy, fx.buy_tx(fx.recovery_time, price))
}

test buy_rejects_relocked_position_at_other_address() fail {
  let live = fx.vesting_input(fx.out_ref(#"000002", 0), fx.default_id(), 1000)
  with_live(
    Input {
      ..live,
      output: Output {
        ..live.output,
        address: address.with_delegation_key(
          live.output.address,
          fx.attacker_key,
        ),
      },
    },
  )
    |> run(Buy, _)
}

test buy_rejects_position_with_key_beneficiary() fail {
  let id = fx.default_id()
  with_live(
    Input {
      output_reference: fx.out_ref(#"000002", 0),
      output: fx.lock_output(
        VestingDatum {
          ..fx.vesting_datum(id),
          beneficiary: VerificationKey(fx.attacker_key),
        },
        fx.lock_value(id, 1000),
      ),
    },
  )
    |> run(Buy, _)
}

test buy_rejects_unbounded_validity() fail {
  let tx = fx.buy_tx(now, price)
  run(Buy, Transaction { ..tx, validity_range: interval.everything })
}

test delist_by_seller_ok() {
  let tx = fx.buy_tx(now, price)
  run(Delist, Transaction { ..tx, extra_signatories: [fx.holder_key] })
}

test delist_rejects_other_signer() fail {
  let tx = fx.buy_tx(now, price)
  run(Delist, Transaction { ..tx, extra_signatories: [fx.attacker_key] })
}

test delist_by_script_seller_needs_withdraw_zero() {
  let tx = fx.buy_tx(now, price)
  let id = fx.default_id()
  let datum =
    ListingDatum {
      ..fx.listing_datum(id, price),
      seller: Script(fx.market_hash),
    }
  market.spend(
    fx.position_policy,
    fx.vesting_hash,
    fx.settings_policy,
    fx.settings_name,
    Some(datum),
    Delist,
    fx.listing_ref(),
    Transaction { ..tx, withdrawals: [Pair(Script(fx.market_hash), 0)] },
  )
}
