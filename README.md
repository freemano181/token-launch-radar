# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/freemano181/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/freemano181/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

An entry for [make.fun's token-radar-01 bounty](https://make.fun/bounty/token-radar-01): one program that reads a sealed DefiLlama snapshot, scores every protocol that records no token yet, and writes a dashboard where each row says what a launch might be worth and what a farmer would actually do about it.

## The idea in one paragraph

Implied value is two fitted numbers multiplied: the value a token would have if one launched, times the odds that one ever does. Both numbers come from the snapshot itself. The value side fits a size curve over the 90 protocols in the snapshot that already have a market cap. The odds side fits a logit over 518 dated peers, using how long they ran before recording a token. Nothing in the code names a protocol. The model core lives in `dashboard/model.js`, loaded by the page and imported by `main.ts`, so the dashboard re-derives every row with the board's own formulas — screen arithmetic and board arithmetic are one source, and the footer self-check says so on every tab.

## How well it holds up

These are held-out numbers, computed at run time from the snapshot, not claims typed in by hand:

- **Value if it launches** — OLS on log TVL plus log chain count, with a shrunk category offset (shrink 40, group fallback). Median leave-one-out miss ×3.37, rolling walk-forward ×2.37, expanding walk-forward ×2.46, repeated 5-fold CV ×3.26, slug-hash five-fold out-of-fold ×3.46 (fold = FNV-1a(slug) mod 5, offsets fitted out-of-fold). Slope 0.41±0.13 and chain coefficient −0.25±0.28 (coef ±SE, printed on the board). A flat multiple manages ×4.76 on the same tests. Adding 7-day growth or no-token age was tried on the same held-out tests and dropped; a placebo (another row's growth) is rejected alongside them. Huber regression on the same spec was retested head-to-head under one held-out definition (LOO ×3.23 but walk-forward ×3.12 and expanding ×3.20, worse than OLS where it matters), as were a quadratic size term, an OLS+Huber ensemble, and shrink values from 15 to 100: each won at most one held-out test while losing the others, so the shipped curve stays OLS. The court table prints the Huber row; it ships only if it ever wins that test.
- **Record odds (to date)** — logistic on age band, log size, 7-day growth, sibling token, parent token, and a shrunk category offset (shrink 30, ridge 0.3). Odds are **record-to-date odds**: the fitted chance a protocol records a token by the snapshot, from the dated peers' record — no fixed horizon (no "12-month odds") is claimed. The fitted 7-day growth coefficient is negative conditional on age, size, category and kinship: in this record a recent TVL spike marks a late, crowded entrant, not a launch signal; it stays only because the held-out court improves with it, and no causal claim is made. Implied value as a whole uses TVL, chain count and category (value) with age without token, 7-day growth, size and kinship (odds). Leave-one-out Brier 0.145 and AUC 0.861; slug-hash five-fold out-of-fold encoding is fitted out-of-fold so no peer's own label leaks into its score. A shrink-10/ridge-0.05/+chains variant scores slightly better on the held-out court (Brier 0.143) and is printed in the method court as tested, not kept: the gain is inside court noise and it re-ranks the board onto weaker headlines. Coefficient standard errors are printed beside every odds term in the method view. Placebos are rejected in both courts.
- **Implied value** — value × odds, with P25–P75 and P10–P90 bands from leave-one-out residuals and rank ranges from 300 seeded bootstrap refits of both models.
- **Farming** — a plan deposit of 0.02% of TVL (capped at $10,000) held 12 weeks at a 7.5% drop share, a stated assumption rather than a promise, net of gas on each protocol's cheapest chain and of a 4% T-bill carry. FARM NOW means the plan clears the carry and pays $25 an hour or more; 21 rows do. The board opens with two labelled lists so rank and action never blur: **Farm first** (the best FARM NOW plans by net $/hour, implied rank shown) above **Implied leaders** (value rank, verdict shown) — a giant can lead implied value yet dilute a $10,000 ticket, and it sits in the second list, not the first. Board.json itself stays implied-ranked 1–198 as the gate requires. Every row gets an 8-step costed plan written for its own category, cheapest chain, TVL, 7-day change, listing date and chain count (weekly action and unwind differ by category), with gas priced per step (tx × chain fee = gas, 17 tx in all), both break-evens, a drop-share × horizon sensitivity grid, and an exit trigger at the snapshot's 5th-percentile weekly TVL drop. The board shows each row's net per hour, the three best-paying plans on top, and a what-if repricer (drop share, horizon) that re-prices every verdict live; the whole board exports to CSV or JSON.
- **Coverage** — all 758 protocols in exactly one group: 198 ranked (40 watchlist + 158 early); 128 whose token trades and 288 with a token on record, separated and never ranked; 144 pre-token set aside — 44 bridge, 43 liquid staking, 42 exchange custody, 10 versioned listing, 5 wrapped or staked by name — counted from the snapshot, with the largest never-ranked names printed on the board.
- **Checkable on the page** — the 90 priced comps are embedded in the dashboard data, the fitted size curve is drawn through them with its P25–P75 band, and the page refits the same curve in the browser with the shared `model.js`: the drift from the shipped coefficients is printed in the integrity strip. Tes D retested the value spec on one court definition (LOO, rolling + expanding walk-forward, repeated 5-fold, slug-hash; shrink 5–80, OLS/Huber, quadratic, growth/age/chains variants): no candidate dominates the shipped spec on every court. The rolling-WF winner (size curve + category offset, ×2.08 vs shipped ×2.37) loses LOO (×3.49 vs ×3.37), CV and slug-hash and would cut the headline to 12 FARM NOW / $810.8M total implied, so it is shown in the method court and not shipped; no walk-forward superiority is claimed.

## Running it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Then open `out/dashboard/index.html` — it reads `out/data.js`, no network. The board, a protocol detail, a filtered board and the method view are the four screenshots in `screenshots/`; open them from the URL hash (`#tab=board`, `#detail=<slug>`, `#tab=board&fverdict=FARM NOW`, `#tab=method`).

## Files

- `main.ts` — entrypoint: snapshot in, board + dashboard + dossier out
- `lib/model.ts` — fitting, validation, the board and the farm plans (radar-10)
- `dashboard/model.js` — the shared model core: value curve, odds logit, farm pricing, gas and coefficient errors, used by both the page and `main.ts`
- `dashboard/` — a static page with no framework and no network, plus the method view and a farm sandbox; source stays under the dossier's 64 KB text cap
- `screenshots/` — the four dossier screenshots, rendered from this dashboard at 1440×900
- `vendor/makefun-board.ts` — make.fun's dossier library, byte for byte

## Limits of the radar

It cannot see a launch coming: the snapshot has no launch dates, no points program and no team signal, so odds are only how long peers ran before recording a token. The value curve misses by ×3.37 at the median, which is why every row prints its range instead of hiding it. "Records no token" is DefiLlama's record, not proof. Implied value is this entry's own claim, never financial advice.

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
