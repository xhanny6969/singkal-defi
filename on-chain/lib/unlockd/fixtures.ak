//// Test fixtures: deterministic hashes, a settings reference input, and
//// builders for Unlockd transactions. Used only by tests.

use aiken/interval
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use contracts_library/settings/types.{SettingsDatum} as settings_types
use contracts_library/vesting/types.{VestedAsset, VestingDatum} as vesting_types
use unlockd/position.{holder_name, position_id, reference_name}
use unlockd/types.{FeeConfig, ListingDatum, ProtocolSettings}

/// The real ContractsLibrary linear_vesting hash (v0.2.0).
pub const vesting_hash =
  #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

pub const position_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

pub const market_hash =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

pub const settings_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

pub const settings_name = "settings"

pub const token_policy =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

pub const token_name = "TOKEN"

pub const issuer_key =
  #"11111111111111111111111111111111111111111111111111111111"

pub const holder_key =
  #"22222222222222222222222222222222222222222222222222222222"

pub const buyer_key =
  #"33333333333333333333333333333333333333333333333333333333"

pub const attacker_key =
  #"44444444444444444444444444444444444444444444444444444444"

pub const treasury_key =
  #"99999999999999999999999999999999999999999999999999999999"

pub const start_time = 1_000_000

pub const end_time = 2_000_000

pub const recovery_time = 3_000_000

pub const vested_total = 1_000

pub fn treasury() -> Address {
  address.from_verification_key(treasury_key)
}

pub fn wallet(key: ByteArray) -> Address {
  address.from_verification_key(key)
}

pub fn fee_config() -> FeeConfig {
  FeeConfig {
    treasury: treasury(),
    mint_fee: 2_000_000,
    market_fee_bps: 100,
    min_market_fee: 1_000_000,
  }
}

/// A 32-byte transaction id ending in `tag` (3 bytes) and an index.
pub fn out_ref(tag: ByteArray, index: Int) -> OutputReference {
  OutputReference {
    transaction_id: bytearray.concat(
      #"0000000000000000000000000000000000000000000000000000000000",
      tag,
    ),
    output_index: index,
  }
}

/// The seed UTxO of the default position.
pub fn seed() -> OutputReference {
  out_ref(#"000001", 0)
}

pub fn default_id() -> ByteArray {
  position_id(seed())
}

pub fn settings_input() -> Input {
  let current: Data = ProtocolSettings { fees: fee_config() }
  Input {
    output_reference: out_ref(#"0000ff", 0),
    output: Output {
      address: address.from_script(settings_policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(settings_policy, settings_name, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

/// Vesting bundle of a position: its reference token (total 1) and
/// `vested_total` units of TOKEN, sorted as the library requires.
pub fn bundle(id: ByteArray) -> List<VestedAsset> {
  [
    VestedAsset { policy: position_policy, name: reference_name(id), total: 1 },
    VestedAsset { policy: token_policy, name: token_name, total: vested_total },
  ]
}

pub fn vesting_datum(id: ByteArray) -> VestingDatum {
  VestingDatum {
    beneficiary: Script(position_policy),
    locker: VerificationKey(issuer_key),
    vesting: bundle(id),
    start_time,
    end_time,
    recovery_time,
  }
}

pub fn vesting_address() -> Address {
  Address { payment_credential: Script(vesting_hash), stake_credential: None }
}

/// Value of a fully funded lock for position `id` holding `tokens` TOKEN.
pub fn lock_value(id: ByteArray, tokens: Int) -> Assets {
  assets.from_lovelace(2_000_000)
    |> assets.add(position_policy, reference_name(id), 1)
    |> assets.add(token_policy, token_name, tokens)
}

pub fn lock_output(datum: VestingDatum, value: Assets) -> Output {
  Output {
    address: vesting_address(),
    value,
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

pub fn wallet_input(ref: OutputReference, key: ByteArray, value: Assets) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: wallet(key),
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

pub fn wallet_output(key: ByteArray, value: Assets) -> Output {
  Output { address: wallet(key), value, datum: NoDatum, reference_script: None }
}

pub fn fee_output(lovelace: Int, tag: Data) -> Output {
  Output {
    address: treasury(),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

/// A valid mint transaction for the default position.
pub fn mint_tx() -> Transaction {
  let id = default_id()
  let id_tag: Data = id
  Transaction {
    ..placeholder,
    inputs: [
      wallet_input(seed(), issuer_key, assets.from_lovelace(100_000_000)),
    ],
    reference_inputs: [settings_input()],
    outputs: [
      lock_output(vesting_datum(id), lock_value(id, vested_total)),
      wallet_output(
        holder_key,
        assets.from_asset(position_policy, holder_name(id), 1)
          |> assets.add(#"", #"", 2_000_000),
      ),
      fee_output(2_000_000, id_tag),
    ],
    mint: assets.from_asset(position_policy, reference_name(id), 1)
      |> assets.add(position_policy, holder_name(id), 1),
  }
}

/// A vesting input for position `id` holding `tokens` TOKEN.
pub fn vesting_input(ref: OutputReference, id: ByteArray, tokens: Int) -> Input {
  Input {
    output_reference: ref,
    output: lock_output(vesting_datum(id), lock_value(id, tokens)),
  }
}

/// The holder's wallet input carrying the holder token of `id`.
pub fn holder_input(ref: OutputReference, key: ByteArray, id: ByteArray) -> Input {
  wallet_input(
    ref,
    key,
    assets.from_lovelace(5_000_000)
      |> assets.add(position_policy, holder_name(id), 1),
  )
}

/// A partial claim at `now` (half way): keep 500 TOKEN + the reference token.
pub fn partial_claim_tx(now: Int) -> Transaction {
  let id = default_id()
  Transaction {
    ..placeholder,
    inputs: [
      vesting_input(out_ref(#"000002", 0), id, vested_total),
      holder_input(out_ref(#"000003", 0), holder_key, id),
    ],
    outputs: [
      lock_output(vesting_datum(id), lock_value(id, 500)),
      wallet_output(
        holder_key,
        assets.from_lovelace(5_000_000)
          |> assets.add(position_policy, holder_name(id), 1)
          |> assets.add(token_policy, token_name, 500),
      ),
    ],
    withdrawals: [Pair(Script(position_policy), 0)],
    validity_range: interval.after(now),
    extra_signatories: [holder_key],
  }
}

/// A final claim at or after `end_time`: everything out, the pair burned.
pub fn final_claim_tx() -> Transaction {
  let id = default_id()
  Transaction {
    ..placeholder,
    inputs: [
      vesting_input(out_ref(#"000002", 0), id, vested_total),
      holder_input(out_ref(#"000003", 0), holder_key, id),
    ],
    outputs: [
      wallet_output(
        holder_key,
        assets.from_lovelace(7_000_000)
          |> assets.add(token_policy, token_name, vested_total),
      ),
    ],
    mint: assets.from_asset(position_policy, reference_name(id), -1)
      |> assets.add(position_policy, holder_name(id), -1),
    withdrawals: [Pair(Script(position_policy), 0)],
    validity_range: interval.after(end_time),
    extra_signatories: [holder_key],
  }
}

pub fn listing_datum(id: ByteArray, price: Int) -> ListingDatum {
  ListingDatum {
    seller: VerificationKey(holder_key),
    payout: wallet(holder_key),
    position_id: id,
    price,
  }
}

pub fn listing_input(ref: OutputReference, datum: ListingDatum) -> Input {
  Input {
    output_reference: ref,
    output: Output {
      address: address.from_script(market_hash),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(position_policy, holder_name(datum.position_id), 1),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

pub fn listing_ref() -> OutputReference {
  out_ref(#"000010", 0)
}

/// A valid purchase at `now` of the default position listed at `price`:
/// fee = max(1 ada, 1%) = 1 ada for 50 ada.
pub fn buy_tx(now: Int, price: Int) -> Transaction {
  let id = default_id()
  let tag: Data = listing_ref()
  Transaction {
    ..placeholder,
    inputs: [
      listing_input(listing_ref(), listing_datum(id, price)),
      wallet_input(
        out_ref(#"000011", 0),
        buyer_key,
        assets.from_lovelace(100_000_000),
      ),
    ],
    reference_inputs: [
      settings_input(), vesting_input(out_ref(#"000002", 0), id, vested_total),
    ],
    outputs: [
      Output {
        address: wallet(holder_key),
        value: assets.from_lovelace(price - 1_000_000),
        datum: InlineDatum(tag),
        reference_script: None,
      },
      fee_output(1_000_000, tag),
      wallet_output(
        buyer_key,
        assets.from_lovelace(40_000_000)
          |> assets.add(position_policy, holder_name(id), 1),
      ),
    ],
    validity_range: interval.after(now),
  }
}
