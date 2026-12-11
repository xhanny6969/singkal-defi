# Unlockd: tradable vesting streams on Cardano

Team **SINGKAL ABADI** · contact: singkalabadi@gmail.com
Built for the Cardano DevX Hackathon ("Build DeFi on Cardano", IOG × alwaystrue), 10 to 13 December 2026.

Unlockd turns a ContractsLibrary linear-vesting lock into a pair of tokens. A
**reference token** stays inside the vesting UTxO; a **holder token** goes to a
wallet. Whoever holds the holder token can claim the stream, list it for sale,
or sell it to a buyer who then claims the rest. A team allocation, an investor
tranche or a grant becomes a position that can change hands before it unlocks,
without the issuer re-locking anything.

- Frontend: `just frontend` (Cardano preprod, see [Run it](#run-it)); hosted copy at https://xhanny6969.github.io/singkal-defi/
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

Recorded in [`deployments/preprod.json`](deployments/preprod.json), which the
CLI and the frontend read. Every script below is deployed by address (scripts
are attached to the transactions that use them; no reference-script UTxOs).

| Script | Kind | Hash / policy id | Address |
|---|---|---|---|
| `position` (new) | policy id of the token pairs, stake credential, vesting beneficiary | `57ae40cd968edbd2b4132f30dfe1191fd736cf7bd734ae8974c5ab23` | withdraw-0 credential (registered in `a6eda4f1…`) |
| `market` (new) | spend | `8e0c44ab61cf338bf9a83470aaa2b04db86d2a79cb4314dc02e20a84` | `addr_test1wz8qc39tv88n8zle4q68p24zkpxmsmf20895x9xuqt3q4pqpqxzvp` |
| `linear_vesting` (ContractsLibrary) | spend | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` | `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq` |
| `settings_typed` (ContractsLibrary) | spend + policy id of the settings NFT | `20acbfa284e5392c06101c18ec628ac321071ef4f6c28011b8990208` | `addr_test1wqs2e0azsnjnjtqxzqwp3mrz3tpjzpc77nmv9qq3hzvsyzq2t8xnr` |

Live transactions (two test wallets, the issuer and a buyer):

| Step | Transaction |
|---|---|
| Launch the fee settings (library `launchParts`) | [`c05abb37…7f29`](https://preprod.cardanoscan.io/transaction/c05abb376378a63e27729364c0b519ceb2ae035cb109e3c17a0adc19960a7f29) |
| Register the `position` stake credential (`publish`) | [`a6eda4f1…dd7f`](https://preprod.cardanoscan.io/transaction/a6eda4f1f48e0423fd6c799a0f771771eb83b96b0cf2ecacc607b791a491dd7f) |
| Issue stream `998cc510…`: 100 tada over 20 minutes | [`7518b7d6…8298`](https://preprod.cardanoscan.io/transaction/7518b7d62b36e6f901954bac8824fb1ad4b401b04985d09a7b2a83488ee18298) |
| Partial claim by the issuer (holder) | [`3197f1e8…124d`](https://preprod.cardanoscan.io/transaction/3197f1e846127b3d4cdba8ad6cb29d9c86c93af13d58fa68a7fdd6d244f3124d) |
| List the stream for 60 tada | [`0f88e698…f9fc`](https://preprod.cardanoscan.io/transaction/0f88e6981419312b1258ccc1d092f08b2a44e9cf40c3066fbdb240385c63f9fc) |
| Buy by a second wallet (seller paid 58, treasury 2) | [`91a17e54…b8a2`](https://preprod.cardanoscan.io/transaction/91a17e544d4ba1f3e628009ed971d502e58c13be8acf29398c3b4534db45b8a2) |
| Partial claim by the buyer, the new holder | [`3103fc5c…00fe8`](https://preprod.cardanoscan.io/transaction/3103fc5cd9356f2ed4beb9fe3d06fe2bb9d7a3d91527a5b240510bdc87e00fe8) |
| Final claim by the buyer, pair burned | [`6adafedc…9cf4`](https://preprod.cardanoscan.io/transaction/6adafedc3fcbdaeed641080021043804a8e5185377c38e6f42fa0bbb51319cf4) |
| Issue stream `d211c9a7…` (50 tada over 3 days), first listed for 35 tada | [`fe55f1b3…a7d8`](https://preprod.cardanoscan.io/transaction/fe55f1b365646e630a5397ca41692546bceb3277d00c578a457fdff4687da7d8), [`c3ce9e37…9471`](https://preprod.cardanoscan.io/transaction/c3ce9e3785c42913ce01bf75f60b5443961c336fbe794e521380a5bd3d7d9471) |

The same actions made by clicking through the web app (`just frontend`,
buyer test wallet, transactions built and signed in the browser):

| Button | Transaction |
|---|---|
| Market: "Buy this stream for 35 ada" | [`0c5305f8…7867`](https://preprod.cardanoscan.io/transaction/0c5305f8956c93f50943436e1af162acbfd28bef75205d24afec186f4ef57867) |
| Your streams: "Claim 0.34 ada" | [`72b36e69…a70d`](https://preprod.cardanoscan.io/transaction/72b36e69a55d200540e336687daca4e79b8f1a36db0a4fb2daaf27159d73a70d) |
| Your streams: "List for sale" (30 tada) | [`b461615f…7fad`](https://preprod.cardanoscan.io/transaction/b461615f2ad1a5cd1c15a7ca7bacd03891257311284240304d6b42acc7a17fad) |
| Issue a stream: "Issue stream" (5 tada over 60 minutes) | [`019a3813…1c8e`](https://preprod.cardanoscan.io/transaction/019a38139f3d8ff8e266041e8f27a7ddc489beeaf9b5c3a5df016cdf79d61c8e) |
| Market: "Withdraw listing" | [`b941daf1…cdf1`](https://preprod.cardanoscan.io/transaction/b941daf1fdd5cb48965d0c74f85eb0e91ffc15a5766988de275fd07a0a0acdf1) |
| Your streams: "List for sale" again (30 tada), left open for anyone to buy | [`a2596e12…117e`](https://preprod.cardanoscan.io/transaction/a2596e121550d2f825d20e3c3f784d2b114402349f9ca46c4fcd57dcd71b117e) |

Through Koios the page can wait a few minutes for a confirmation: the
indexer behind `tx_info` lags the chain tip.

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
`VITE_DEMETER_API_KEY`). With no key, `just frontend` still works: the dev
server proxies the public Koios API (Koios answers browsers without a CORS
header, so a direct call from the page fails). Connect a CIP-30 wallet
(Eternl, Lace) switched to preprod.

A hosted copy is built by `.github/workflows/pages.yml` at
https://xhanny6969.github.io/singkal-defi/. It has no server to proxy through,
so it asks the visitor for a Blockfrost preprod project id and keeps it in that
browser only; no key is committed or published.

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

## Tooling notes from building this

Things we hit while building, for the cardano-init and ContractsLibrary teams:

- `cardano-init` has a `--contracts-library` flag (it is in the CI matrix and
  snapshots), but neither the README nor `cardano-init help` examples mention
  it; we only found it while reading the CI workflow, after the first commit.
- Yaci DevKit's npm package ships Linux x64 and macOS arm64 binaries only, so
  on Windows `just test` cannot start the devnet; we ran the devnet suite in
  GitHub Actions. `cardano-init doctor` on Windows does not warn about this.
- ContractsLibrary `launchParts` defaults the settings output to 1.5 ada, below
  min-UTxO once the datum carries an address; the devnet test caught it. Same
  pattern for any tagged fee output under ~1.2 ada.
- MeshJS 2.0.1 `new KoiosProvider(url)` sends `Authorization: Bearer undefined`,
  Koios answers 403, and the provider returns `[]` instead of an error, so a
  funded wallet looks empty. Separately, Koios' public API sends no
  `Access-Control-Allow-Origin` on responses, so browsers cannot call it directly.
- The authorization docs' warning that one withdraw-0 satisfies every
  `is_authorized` check for that credential shaped our design: the
  authorizer inspects every vesting input that relies on it.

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
