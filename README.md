# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/freemano181/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/freemano181/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Entry for [make.fun's best token launch radar bounty](https://make.fun/bounty/token-radar-01): a program plus the dashboard it writes, ranking pre-token protocols by implied launch value — what a token would be worth if the protocol's record stayed as it is, and what to do about each one.

## What it does

`main.ts` (Node 22, standard library only) reads the sealed DefiLlama snapshot (758 protocols, 40 on the watchlist), fits both models in `lib/model.ts` from the snapshot's own record, writes a ranked board of 198 pre-token protocols to `board.json`, writes the dashboard's data beside the page, and builds the judge's dossier with the vendored make.fun library.

- **Value if a token launches**: an OLS size curve (log market cap on log TVL plus log chain count) fitted on the snapshot's 90 priced comps, plus a shrunk category effect (shrink 40, super-category fallback). Leave-one-out miss ×3.37, rolling walk-forward ×2.37, stricter expanding walk-forward ×2.46, repeated 5-fold CV (10 seeded repeats) ×3.26 — against ×4.76 for a flat multiple. Growth and no-token age were each tested for the value model and rejected on the same held-out tests; a placebo (another row's growth) is rejected with them.
- **Token odds**: a logistic model on 518 dated peers (age band, log size, 7-day growth, sibling token, parent token, shrunk category offset, shrink 30, ridge 0.3). Leave-one-out Brier 0.145, AUC 0.861; walk-forward Brier 0.190, AUC 0.836; repeated 5-fold Brier 0.147, AUC 0.856. A placebo (shuffled kinship) collapses to AUC 0.822 / 0.739 walk-forward.
- **Implied value** = value × odds, with P25–P75 / P10–P90 ranges from leave-one-out residuals and rank ranges from 300 seeded bootstrap refits of both models.
- **Farm verdicts** price a plan deposit (0.02% of TVL, capped at $10,000) over 12 weeks at a 7.5% drop share — a labelled assumption, not a promise — net of gas on each protocol's cheapest chain, against a 4% T-bill: FARM NOW clears the carry and pays $25 an hour or more (21 rows). Every row carries an 8-step costed farm plan, both break-evens, a two-way sensitivity grid (drop share × horizon), and an exit trigger at the snapshot's 5th-percentile weekly TVL drop.
- **Coverage**: all 758 protocols are accounted for in exactly one group on the ledger tab — 198 ranked (40 watchlist + 158 early), 24 live-token protocols shown separately at the market's own value, the rest set aside with the reason.

No protocol is named anywhere in the code. The dashboard recomputes every row in the browser from the fitted numbers in `data.js` and stamps its self-check against `board.json`.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Then open `out/dashboard/index.html` (it reads `out/data.js`). The board, a protocol's detail view, a filtered view and the methodology view are the four screenshots in `screenshots/`; the page opens each from its URL hash (`#tab=board`, `#detail=<slug>`, `#tab=board&fverdict=FARM NOW`, `#tab=method`).

## Layout

- `main.ts` — entrypoint: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — the models, validation, board, farm plans (the whole method, radar-10)
- `dashboard/` — static page (no framework, no network) + methodology and farm sandbox
- `screenshots/` — the four dossier screenshots, rendered from this dashboard at 1440×800
- `vendor/makefun-board.ts` — make.fun's dossier library, byte for byte

## What it cannot do

It cannot see a launch coming: the snapshot has no launch dates, no points program and no team signal — odds are how long peers ran before recording a token. The value curve misses by ×3.37 at the median, which is why every row shows its range instead of hiding it. "Records no token" is DefiLlama's record, not proof. Implied value is this entry's own claim, never financial advice.

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
