# Unlockd: tradable vesting streams on Cardano

Team **SINGKAL ABADI** · contact: singkalabadi@gmail.com
Built for the Cardano DevX Hackathon ("Build DeFi on Cardano", IOG × alwaystrue), 10 to 13 December 2026.

Unlockd turns a ContractsLibrary linear-vesting lock into a pair of tokens. A
**reference token** stays inside the vesting UTxO; a **holder token** goes to a
wallet. Whoever holds the holder token can claim the stream, list it for sale,
or sell it to a buyer who then claims the rest. A team allocation, an investor
tranche or a grant becomes a position that can change hands before it unlocks,
without the issuer re-locking anything.

- Frontend: `just frontend` (Cardano preprod, see [Run it](#run-it))
- Pitch: [`pitch/pitch-deck.pdf`](pitch/pitch-deck.pdf)
- Preprod deployment: [Deployed on preprod](#deployed-on-preprod)

## The problem

A vesting UTxO on Cardano names its beneficiary by credential. If that
credential is a key, the stream is welded to one wallet until it ends: the
recipient cannot sell future tokens, borrow against them, or move them to a
new wallet. Today such deals happen off-chain on trust ("send me ada now, I
send you the tokens later").

ContractsLibrary's vesting contract already allows a **script** beneficiary,
authorized through a withdraw-0. Unlockd plugs a script into that slot whose
only rule is "the holder of the matching token approves". Ownership of the
stream becomes a native asset, and every wallet, DEX or market that moves
native assets can move it.

## How it works

```mermaid
flowchart LR
    subgraph CL["ContractsLibrary (unchanged)"]
        V["linear_vesting<br/>spend: Claim / Cancel"]
        S["settings_typed<br/>fee configuration + NFT"]
    end
    subgraph NEW["Unlockd (new code)"]
        P["position<br/>mint + withdraw-0 + publish<br/>one script hash"]
        M["market<br/>spend: Buy / Delist"]
    end
    V -- "beneficiary = Script(position):<br/>is_authorized needs its withdraw-0" --> P
    P -- "reads fees (reference input)" --> S
    M -- "reads fees (reference input)" --> S
    M -- "checks the stream is live and backed<br/>(reference input)" --> V
```

| Action | Transaction | Library parts used | New parts |
|---|---|---|---|
| Deploy | Launch the fee settings; register the `position` stake credential | `settingsTypedScript`, `launchParts`, `registerWithdrawalScript`, `withdraw_zero.accept_registration` | fee datum `ProtocolSettings` |
| Issue | Lock the asset bundle plus the reference token at the vesting address; mint the token pair; pay the mint fee | `lockParts`, `sortVestingBundle`, `bundle_well_formed` | `position.mint` validates the lock |
| Claim (partial) | Spend the vesting UTxO with the holder token; the reference token stays in the continuation | `claimParts` with a script `authorizer`, `linear.validate_claim` | `position.withdraw` |
| Claim (final) | After `end_time`, take everything and burn the pair | `claimParts` | `position.withdraw` + burn |
| List / Delist | Holder token to the market with a `ListingDatum`; delist through the library's `is_authorized` | `authorization.is_authorized` | `market.spend` |
| Buy | Pay the seller and the treasury, both outputs tagged with the listing's output reference; the live vesting UTxO is a reference input | `linear.vested_quantity`, `bundle_well_formed` | `market.spend` |

The `position` script hash is at once the policy id of the token pairs, the
beneficiary credential of every Unlockd lock, and a registered stake
credential, because Aiken compiles its `mint`, `withdraw` and `publish`
handlers into one script. Token names follow CIP-67 labels: `(100)` for the
reference token, `(222)` for the holder token, then a 28-byte id taken from
`blake2b_256` of the seed UTxO the mint spends, so an id can exist once.

## Security

The ContractsLibrary authorization docs warn that a withdraw-0 "satisfies every
`is_authorized` check for that credential in the transaction". Unlockd's
authorizer therefore inspects every vesting input that relies on it. The rules,
and the Aiken test that attacks each one (every negative test is the passing
transaction with one change):

| Rule | Attack it stops | Tests (`on-chain/validators/*.ak`) |
|---|---|---|
| A claim needs the holder token of that exact position | anyone claiming; holder of position A claiming B | `claim_rejects_without_holder_token`, `claim_rejects_holder_token_of_other_position` |
| One holder token authorizes one position (double satisfaction of the authorizer) | claiming two streams with one token | `claim_rejects_one_holder_two_positions` |
| Before `end_time` the reference token stays with the same address and datum | moving the marker out, re-locking under new terms | `claim_rejects_reference_token_leaving_before_end`, `claim_rejects_continuation_with_new_terms` |
| From `end_time` the reference token must be burned | escaping marker re-locked as a fake position | `claim_final_rejects_unburned_reference_token` |
| The position script never authorizes a `Cancel` | locker = position script, anyone cancels | `authorizer_never_approves_cancel`, `mint_rejects_position_script_as_locker` |
| The lock is validated at mint: inline datum, schedule order, sorted bundle, reference token listed once with total 1, fully funded, no stake credential, no reference script, no unlisted token, something real vests | every malformed lock the library documents as "not validated on-chain" | 22 `mint_rejects_*` tests |
| Fees are paid in outputs tagged with a unique value (position id, listing out-ref) | one payment settling two mints or two purchases | `mint_rejects_fee_tagged_for_other_position`, `buy_rejects_one_payment_for_two_listings` |
| A purchase needs the live stream as a reference input, at the vesting address, with a library-valid datum, not yet recoverable, and still holding `total - vested(now)` | buying a drained, cancelled, re-located or fake stream | `buy_rejects_drained_position`, `buy_rejects_recoverable_position`, `buy_rejects_relocked_position_at_other_address`, `buy_rejects_position_with_key_beneficiary`, `buy_rejects_without_live_position` |
| Burns come in reference/holder pairs, each `-1` | burning a holder token alone, minting under the burn redeemer | `burn_rejects_*` |
| The stake credential accepts registration only | deregistering it to freeze every claim | `publish_refuses_deregistration` |

Composition tests run the **unchanged library validator** on the same
transactions (`claim_partial_ok_with_library_validator`,
`library_rejects_claim_without_withdraw_zero`). The devnet test also attacks
on a real chain: after the sale, the former holder builds a claim with the
withdraw-0 but without the token, and the script evaluation fails.

Known limits, stated in the app next to every stream:

- The **locker** (issuer) may recover whatever is unclaimed after
  `recovery_time`, as the library specifies. Buyers see that date.
- A `Cancel` releases the reference token to the locker. The market's
  live-position check is what keeps such a token from being sold as a stream.
- Fee changes go through the library settings contract: a proposal waits at
  least `apply_delay` (60 minutes on preprod) before it can apply.
- ContractsLibrary 0.2.0 is a preview release and not audited; neither is Unlockd.

## What is ours, what is reused

Only the new functionality is ours. Everything else is named here.

| Part | Origin |
|---|---|
| Project skeleton, `Justfile` layout, blueprint seam, `.env` seam, `devnet/` scripts | Generated by `cardano-init` 0.6.1 (first commit `3584f7d`, raw output). The gift-card example was replaced. |
| `on-chain/validators/linear_vesting.ak`, `settings_typed.ak` | ContractsLibrary reference validators, copied unchanged so the blueprint carries them. Their hashes equal the ones bundled in `@contracts-library/meshjs` 0.2.0 (`22de5b9b…` and `b3df3770…`), asserted by the off-chain tests. |
| `contracts_library/*` Aiken modules (vesting, settings, authorization, withdraw_zero) | Dependency `input-output-hk/contracts-library-aiken` v0.2.0 |
| `@contracts-library/meshjs` builders (`lockParts`, `claimParts`, `launchParts`, `registerWithdrawalScript`, …) | npm dependency 0.2.0 |
| `on-chain/validators/position.ak`, `market.ak`, `on-chain/lib/unlockd/*` | **New** |
| `off-chain/src/*` (transactions, CLI, tests), `frontend/*`, `pitch/*`, CI workflow | **New** |

## How we used cardano-init and ContractsLibrary

- `cardano-init --name singkal-defi --on-chain aiken --off-chain meshjs --devnet yaci`
  produced the first commit. We kept its contract between components:
  `on-chain` writes `blueprint/plutus.json`, `off-chain` bundles it at build
  time, the devnet script exports `INDEXER_URL` and runs the off-chain suite
  against a live Yaci DevKit chain, and `just build` / `just test` aggregate it all.
- ContractsLibrary is used at all three layers its README describes:
  **Use** (vesting and settings validators deployed unchanged),
  **Compose** (`is_authorized`, `bundle_well_formed`, `vested_quantity`,
  `get_settings_datum`, `accept_registration` called from our validators;
  `claimParts` with our script as `authorizer`), and the off-chain builders for
  every library transaction.

## Business model

Unlockd earns two fees, both paid to the treasury address stored in the
settings UTxO and changeable only through the library's delayed governance:

- **Issue fee**: a flat amount per stream (2 ada on preprod).
- **Market fee**: a share of each sale (1% on preprod, at least 2 ada so the
  fee output always meets the ledger minimum).

Revenue scales with the number of streams issued and the volume traded:
`revenue = streams × issue_fee + volume × 1%`. The pitch deck works through
the assumptions; no traction figures are claimed because there are none yet.

## Deployed on preprod

> Pending: the preprod deployment runs as soon as the deployer wallet is funded
> from the faucet. This table is then filled from `deployments/preprod.json`.

## Run it

Requirements: [`just`](https://just.systems), Node 22+, Aiken v1.1.24, and for
the devnet tests [Yaci DevKit](https://devkit.yaci.xyz) 0.12 with Java 21
(`npm install -g @bloxbean/yaci-devkit@0.12`; Linux x64 or macOS arm64).
`cardano-init doctor` lists anything missing.

```sh
just build      # Aiken blueprint, off-chain library
just test       # 63 Aiken tests, off-chain unit tests, then a Yaci devnet
                # with the full deploy -> issue -> claim -> list -> buy -> attack -> settle run
just frontend   # web app on http://127.0.0.1:5173 against preprod
```

The frontend reads `deployments/preprod.json` and talks to preprod through
Blockfrost, Demeter or Koios. Copy `frontend/.env.example` to
`frontend/.env.local` and set `VITE_BLOCKFROST_PROJECT_ID` (or
`VITE_DEMETER_API_KEY`); with no key it uses the public Koios API. Connect a
CIP-30 wallet (Eternl, Lace) switched to preprod.

Command line, against preprod (copy `off-chain/.env.example` to
`off-chain/.env.local`; `new-wallet` writes throwaway test mnemonics there):

```sh
just -f off-chain/Justfile new-wallet          # issuer test wallet
just -f off-chain/Justfile cli address          # fund it from the preprod faucet
just -f off-chain/Justfile cli deploy           # settings + position registration
just -f off-chain/Justfile cli mint 20 30       # vest 20 ada over 30 minutes
just -f off-chain/Justfile cli positions
just -f off-chain/Justfile cli claim <position-id>
just -f off-chain/Justfile cli list <position-id> 15
just -f off-chain/Justfile cli buy <position-id> --as buyer
```

CI (`.github/workflows/ci.yml`) runs `just build`, `just test` with
`CARDANO_INIT_REQUIRE_DEVNET=1` (a skipped devnet test fails the run) and the
frontend production build on every push.

## Repository layout

```
on-chain/     Aiken: position, market, library validators, 63 tests (lib/unlockd/fixtures.ak)
off-chain/    TypeScript: Unlockd class, CLI, unit tests, Yaci devnet end-to-end test
frontend/     Vite + React app (DESIGN.md explains the visual decisions)
devnet/       Yaci DevKit lifecycle from cardano-init
blueprint/    CIP-57 blueprint shared by every component
deployments/  preprod deployment record
pitch/        pitch deck (PDF and source)
spec/         protocol specification
```

## License

Apache-2.0, like ContractsLibrary.
