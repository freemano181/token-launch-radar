# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/freemano181/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/freemano181/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

An entry for [make.fun's token-radar-01 bounty](https://make.fun/bounty/token-radar-01): one program that reads a sealed DefiLlama snapshot, scores every protocol that records no token yet, and writes a dashboard where each row says what a launch might be worth and what a farmer would actually do about it.

## The idea in one paragraph

Implied value is two fitted numbers multiplied: the value a token would have if one launched, times the odds that one ever does. Both numbers come from the snapshot itself. The value side fits a size curve over the 90 protocols in the snapshot that already have a market cap. The odds side fits a logit over 518 dated peers, using how long they ran before recording a token. Nothing in the code names a protocol, and the dashboard re-derives every row in the browser from the same fitted numbers, so the page and the board cannot quietly disagree — the footer self-check says so on every tab.

## How well it holds up

These are held-out numbers, computed at run time from the snapshot, not claims typed in by hand:

- **Value if it launches** — OLS on log TVL plus log chain count, with a shrunk category offset (shrink 40, group fallback). Median leave-one-out miss ×3.37, rolling walk-forward ×2.37, expanding walk-forward ×2.46, repeated 5-fold CV ×3.26. A flat multiple manages ×4.76 on the same tests. Adding 7-day growth or no-token age was tried on the same held-out tests and dropped; a placebo (another row's growth) is rejected alongside them. Huber regression, a quadratic size term, an OLS+Huber ensemble, and shrink values from 15 to 100 were tried the same way and also dropped: each one won at most one held-out test while losing the others, so the shipped curve stays OLS.
- **Token odds** — logistic on age band, log size, 7-day growth, sibling token, parent token, and a shrunk category offset (shrink 30, ridge 0.3). Leave-one-out Brier 0.145 and AUC 0.861; walk-forward Brier 0.190 and AUC 0.836; repeated 5-fold Brier 0.147 and AUC 0.856. A placebo with shuffled kinship collapses to AUC 0.822 leave-one-out and 0.739 walk-forward.
- **Implied value** — value × odds, with P25–P75 and P10–P90 bands from leave-one-out residuals and rank ranges from 300 seeded bootstrap refits of both models.
- **Farming** — a plan deposit of 0.02% of TVL (capped at $10,000) held 12 weeks at a 7.5% drop share, a stated assumption rather than a promise, net of gas on each protocol's cheapest chain and of a 4% T-bill carry. FARM NOW means the plan clears the carry and pays $25 an hour or more; 21 rows do. Every row gets an 8-step costed plan, both break-evens, a drop-share × horizon sensitivity grid, and an exit trigger at the snapshot's 5th-percentile weekly TVL drop. The board shows each row's net per hour, the three best-paying plans on top, and a what-if repricer (drop share, horizon) that re-prices every verdict live; the whole board exports to CSV or JSON.
- **Coverage** — all 758 protocols in exactly one group: 198 ranked (40 watchlist + 158 early), 416 that record a token separated and never ranked, 144 pre-token set aside as wrapped, staked, bridged, versioned or exchange-branded, with the largest never-ranked names printed on the board.
- **Checkable on the page** — the 90 priced comps are embedded in the dashboard data, the fitted size curve is drawn through them with its P25–P75 band, and the page refits the same OLS in the browser: the drift from the shipped coefficients is printed in the integrity strip. Simpler value specs reach walk-forward ×2.04–×2.08 but lose on leave-one-out and cross-validation, so they are shown in the method court and not shipped.

## Running it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Then open `out/dashboard/index.html` — it reads `out/data.js`, no network. The board, a protocol detail, a filtered board and the method view are the four screenshots in `screenshots/`; open them from the URL hash (`#tab=board`, `#detail=<slug>`, `#tab=board&fverdict=FARM NOW`, `#tab=method`).

## Files

- `main.ts` — entrypoint: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — the whole method (radar-10): both models, their validation, the board, the farm plans
- `dashboard/` — a static page with no framework and no network, plus the method view and a farm sandbox
- `screenshots/` — the four dossier screenshots, rendered from this dashboard at 1440×800
- `vendor/makefun-board.ts` — make.fun's dossier library, byte for byte

## Limits of the radar

It cannot see a launch coming: the snapshot has no launch dates, no points program and no team signal, so odds are only how long peers ran before recording a token. The value curve misses by ×3.37 at the median, which is why every row prints its range instead of hiding it. "Records no token" is DefiLlama's record, not proof. Implied value is this entry's own claim, never financial advice.

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
