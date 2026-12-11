# Unlockd frontend: design direction

Reading this as: a DeFi app for token issuers and buyers of vesting streams, in a
"deed of title" style (a position is a title to a stream of money), dial
ENERGY 1 / RHYTHM 2 / MOTION 1.

Direction written by the builders of the hackathon entry (team SINGKAL ABADI).
It is the source for every visual decision below; the antislop filter applies on top.

## Identity motif

Every position is drawn as one **stream bar**: a horizontal strip from start to
end, the vested part filled, the locked part left as paper, and a thin ink line
for "now". The same bar appears on a held position, on a listing, and in the
mint preview, so a buyer reads a listing the way the holder reads their own.

## Palette (2 core + 1 accent)

| Role | Value | Why |
|---|---|---|
| Paper | `#F5F2EA` | Off-white like a printed certificate; keeps long tables calm |
| Ink | `#1B1E1A` | Near-black text, 15:1 on paper |
| Accent: vested | `#1F6B48` | Green of money that is already yours; used only for the vested fill and the primary action |
| Muted ink | `#5A5F57` | Secondary text, 6.3:1 on paper (passes AA) |
| Rule | `#CFC9BA` | Hairlines between rows, never for text |
| Error | `#9E2A1F` | Failed transactions only, 7.1:1 on paper |

No gradients, no glow, no dark default: the app shows money and dates, so the
page reads like a statement, in light mode only (one theme shipped, one theme tested).

## Typography

- Headings and position titles: `Georgia, "Times New Roman", serif`. A title
  deed is set in a serif; Georgia is on every OS, so nothing is downloaded.
- Body and controls: the system UI stack. Readable at small sizes, no network cost.
- Amounts and dates: `font-variant-numeric: tabular-nums` so columns line up.

## Layout

- One column, max 960px. The header holds the product name (text, no logo
  asset) and the wallet control.
- Three tabs that map to three real jobs: **Your streams** (claim, sell),
  **Market** (buy), **Issue a stream** (mint). A protocol panel at the bottom
  lists the real Preprod script addresses and policy ids.
- Rows, not cards, for lists: a position is a row of facts plus its stream bar.

## Motion

Hover and focus states only. The stream bar does not animate; "now" moves
because time moves, on refresh.

## Radius and elevation

2px radius on inputs and buttons, 0 on rows. No shadows: separation comes from
hairline rules, like a ledger.
