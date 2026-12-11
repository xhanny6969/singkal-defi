# Unlockd: specification

Status: hackathon release (preprod). Contracts: `position`, `market` (new),
composed with ContractsLibrary `linear_vesting` and `settings_typed` (unchanged,
v0.2.0). Times are POSIX milliseconds. "Now" is the lower bound of the
transaction validity range, as in the library vesting spec §5.2.

## 1. Actors

- **Issuer**: locks an asset bundle on a linear schedule and is the vesting
  `locker` (may recover leftovers after `recovery_time`).
- **Holder**: whoever holds the holder token of a position; the only party
  who can claim it.
- **Buyer / seller**: trade holder tokens through the market.
- **Admin**: the settings `propose_auth` / `apply_auth` credential; changes
  fees with the library's delayed-apply governance.
- **Treasury**: the address in the fee configuration that receives every fee.

## 2. Assets

| Asset | Policy | Name | Lives in |
|---|---|---|---|
| Reference token | `position` hash | `000643b0 ++ id` (CIP-67 label 100) | the vesting UTxO of the position |
| Holder token | `position` hash | `000de140 ++ id` (CIP-67 label 222) | any wallet or script |
| Settings NFT | `settings_typed` hash | `"settings"` | the settings UTxO |

`id = blake2b_256(serialise(seed))[0..28]` where `seed` is an output reference
the minting transaction spends. A seed can be spent once, so each id is minted once.

## 3. Fee configuration

The settings UTxO's `current` value is `ProtocolSettings { fees: FeeConfig }`
(`Constr 0 [Constr 0 [treasury, mint_fee, market_fee_bps, min_market_fee]]`),
the `Constr(0, [_])` shape `settings_typed` requires. Consumers read it as a
reference input with `get_settings_datum`, located by the settings NFT whose
policy and name are validator parameters.

`market_fee(price) = max(min_market_fee, price * market_fee_bps / 10_000)`.

## 4. Validators

### 4.1 `position(vesting_hash, settings_policy, settings_token_name)`

One script; its hash is the token policy id, the vesting beneficiary
credential and a stake credential.

**mint, `MintPosition { seed }`** accepts iff:

- M1. `seed` is spent by the transaction.
- M2. The transaction mints exactly `{(100)id: 1, (222)id: 1}` under this policy.
- M3. Exactly one output holds the reference token, at address
  `Script(vesting_hash)` with no stake credential, with no reference script and
  an inline `VestingDatum` where:
  `beneficiary = Script(own)`, `locker ≠ Script(own)`,
  `start_time < end_time < recovery_time`, `bundle_well_formed(vesting)`
  (library), `vesting` lists `(own, (100)id, 1)` and no other asset of this
  policy, lists at least one other asset with `total > 0`, the output holds at
  least `total` of every listed asset, and holds nothing but ada and listed assets.
- M4. The holder token is not in that output.
- M5. An output pays at least `mint_fee` lovelace to `treasury` with inline datum `id`.

**mint, `BurnPositions`** accepts iff every quantity of this policy in the mint
is `-1` and reference and holder tokens are burned in matching pairs.

**withdraw (withdraw-0)** accepts iff the validity range has a finite lower
bound `now` and, for every input at payment credential `Script(vesting_hash)`
whose inline datum decodes as a `VestingDatum`:

- W1. if `beneficiary = Script(own)`: the input holds exactly one token of this
  policy, a reference token `(100)id`; some input of the transaction holds
  `(222)id`; and
  - if `now ≥ end_time`: the transaction burns `(100)id`;
  - else: an output at the same address with the same datum holds `(100)id`.
- W2. else, `locker ≠ Script(own)` (this credential never authorizes a `Cancel`).

Inputs that are not decodable vesting datums are not Unlockd's and are ignored.

**publish** accepts only `RegisterCredential` (library `accept_registration`).

### 4.2 `market(position_policy, vesting_hash, settings_policy, settings_token_name)`

Datum `ListingDatum { seller: Credential, payout: Address, position_id, price }`.

**Buy** accepts iff:

- B1. The listing input holds `(222)position_id` of `position_policy`.
- B2. With `fee = market_fee(price)`: `price > fee`; an output pays at least
  `price - fee` to `payout` and an output pays at least `fee` to `treasury`,
  both with inline datum = this listing's output reference.
- B3. A reference input holds `(100)position_id`, sits at
  `Script(vesting_hash)` without stake credential, has an inline
  `VestingDatum` with `beneficiary = Script(position_policy)`,
  `locker ≠ Script(position_policy)`, `start_time < end_time`,
  `now < recovery_time`, `bundle_well_formed(vesting)`, and holds at least
  `total - vested_quantity(total, start, end, now)` of every listed asset
  (library `vested_quantity`).

**Delist** accepts iff `is_authorized(seller, extra_signatories, withdrawals)` (library).

### 4.3 Library validators

`linear_vesting` and `settings_typed` behave as their ContractsLibrary specs
(`docs/vesting/spec.md`, `docs/settings/spec.md`) describe.

## 5. Transactions

| Name | Spends | Produces | Mints | Reference inputs |
|---|---|---|---|---|
| Launch settings | seed (key) | settings UTxO (NFT, fee datum) | settings NFT | |
| Register | wallet | | | |
| Issue | seed, wallet | vesting lock, holder token output, tagged mint fee | pair | settings |
| Claim (partial) | vesting lock (`Claim`), holder token UTxO | continuation with same datum + reference token | | |
| Claim (final) | vesting lock (`Claim`), holder token UTxO | | burn pair | |
| List | holder token UTxO | listing UTxO | | |
| Buy | listing (`Buy`), buyer wallet | tagged payout, tagged market fee | | settings, live vesting UTxO |
| Delist | listing (`Delist`) | | | |

Register carries a Conway `RegisterCredential` certificate for the `position`
stake credential, witnessed by the script (`publish`).

## 6. Invariants

- I1. A position can be claimed only in a transaction that spends its holder token.
- I2. A reference token exists only inside a vesting UTxO whose terms passed
  M3, in a continuation of such a UTxO, or in the locker's hands after a library
  `Cancel`. It never leaves through a claim.
- I3. One holder token authorizes claims on one position only.
- I4. Every fee output is bound to one action by its tag; one output never pays
  for two mints or two purchases.
- I5. A buyer only pays for a stream that is live at the vesting address,
  backed for `total - vested(now)` of every asset, and not yet recoverable.
- I6. Fee parameters change only through the settings contract's delayed apply.

## 7. Threats out of scope

- The locker recovering unclaimed funds after `recovery_time` (library
  behaviour, displayed to buyers).
- Price discovery and front-running between buyers of the same listing: the
  first valid purchase wins, the others fail because the listing UTxO is spent.
- The library's own correctness (preview release, not audited).
