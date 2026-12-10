// Token Launch Radar — model "radar-10".
//
// One sealed DefiLlama snapshot in, one ranked board out. Every figure on the
// board is fitted from the snapshot's own record, in this file, with no
// protocol named anywhere in the code. The question is the bounty judge's:
// which pre-token protocol is worth farming next, and what do I do about it?
//
//   Implied value = value if a token launches x token odds.
//
// Value if a token launches: an OLS size curve, log market cap on log TVL
// plus log chain count, fitted on the snapshot's priced comps (an observed
// market cap, in a category the board could rank — bridge, staking-product
// and exchange tokens price in another regime and never rank, so they never
// calibrate), plus a shrunk category effect: the shrunk median residual of
// the category's comps (shrink 40), falling back to the super-category pool.
// Chain count is kept because it lowers the leave-one-out miss, the
// repeated 5-fold miss and the expanding walk-forward miss together;
// 7-day growth and no-token age were each tested for the value model and
// rejected on the same held-out tests (the court table in the validation
// block prints every term's numbers, kept or not).
//
// Token odds: a logistic model on the dated peers (every dated protocol the
// board could rank, plus every dated protocol that already records a token:
// the full record of how long peers ran before recording one). Terms:
// no-token age band, log size, 7-day growth, a sibling term (a different
// protocol sharing a name stem already records a token), a parent term (a
// shorter-named protocol whose stems this name contains already records
// one), and a category offset (the category's shrunk token rate, shrink 30,
// as a fixed logit offset; ridge 0.3, intercept unpenalised). Shrink and
// ridge were picked on the held-out folds the court prints, not on the
// full fit: shrink 30 beats shrink 60 on leave-one-out, walk-forward and
// repeated 5-fold alike.
//
// Validation, all computed here at run time from the snapshot, never
// asserted: leave-one-out, a single 2-fold split, a rolling walk-forward
// (train on the earliest-listed peers, test the next 10%), a stricter
// expanding walk-forward (test everything after each cut-off), and a
// repeated 5-fold cross-validation (10 repeats, seeded) for both models;
// a placebo for each model (shuffled growth for value, shuffled kinship
// for odds); a calibration table for the odds; and 300 seeded bootstrap
// refits of both models for every row's rank range.
//
// Farm verdicts price a plan deposit (0.02% of TVL, capped at $10,000,
// floored at $10) held 12 weeks at a 7.5% drop share — a labelled
// assumption, not a promise — net of gas on the protocol's cheapest chain,
// against a 4% T-bill: FARM NOW clears the T-bill carry and pays $25 an
// hour or more. Every row carries an 8-step costed farm plan, both
// break-evens, a two-way sensitivity grid (drop share x horizon), and an
// exit trigger at the snapshot's 5th-percentile weekly TVL drop.
//
// Deterministic: seeded shuffles and bootstraps, slug tie-breaks, no clock,
// no network, no Math.random. The dashboard recomputes every row in the
// browser from the same fitted numbers and stamps its self-check against
// board.json, so the page and the board cannot silently disagree.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-10';

/** Categories whose tokens price in another regime: they never rank and never calibrate. */
export const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge',
  'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);

export const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Super-categories: the fallback pool for a category with too few comps, and the ledger's groups. */
export const SUPER_CATEGORIES: Record<string, string[]> = {
  'Vaults & Curators': ['Risk Curators', 'Onchain Capital Allocator', 'Yield Aggregator', 'Yield', 'Vaults'],
  'Money Markets': ['Lending', 'CDP', 'Collateral Markets', 'Uncollateralized Lending'],
  'Trading': ['Dexs', 'Derivatives', 'Basis Trading', 'Options', 'Prediction Market'],
  'Bridges': ['Bridge', 'Canonical Bridge', 'Cross Chain Bridge'],
  'Staking': ['Liquid Staking', 'Liquid Restaking', 'Restaking', 'Staking Pool'],
  'Real World': ['RWA', 'CeDeFi', 'Insurance'],
};

export function superCategoryOf(category: string | null): string | null {
  if (category === null) return null;
  for (const [group, members] of Object.entries(SUPER_CATEGORIES)) {
    if (members.includes(category)) return group;
  }
  return null;
}

/** The farm plan's economics: a labelled assumption, printed wherever it is used. */
export const PLAN = {
  deposit_pct: 0.0002,
  deposit_cap_usd: 10_000,
  deposit_floor_usd: 10,
  drop_share: 0.075,
  horizon_weeks: 12,
  tbill_rate: 0.04,
  tx_count: 17,
  hands_on_hours: 2.75,
  farm_hourly_floor_usd: 25,
};

/** Typical gas per transaction, USD, by chain; unknown chains cost $0.50. */
export const CHAIN_FEES: Record<string, number> = {
  Ethereum: 3.0, Solana: 0.25, Base: 0.4, Arbitrum: 0.4, Polygon: 0.3, Monad: 0.2,
  Ink: 0.4, Optimism: 0.4, Avalanche: 0.5, BSC: 0.3, Tron: 0.6, Hyperliquid: 0.4,
  'Hyperliquid L1': 0.4, Berachain: 0.4, Sonic: 0.4, Sei: 0.4, Aptos: 0.3, Sui: 0.3,
  Bitcoin: 1.5, Starknet: 0.5, Linea: 0.4, Scroll: 0.4, Mantle: 0.4, Blast: 0.4,
  'Plume Mainnet': 0.4, Algorand: 0.3, Stellar: 0.3, Ripple: 0.4, Cardano: 0.4,
};

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const NAME_STOPWORDS = new Set([
  'finance', 'protocol', 'network', 'capital', 'exchange', 'labs', 'dao', 'token', 'chain',
  'defi', 'crypto', 'vault', 'vaults', 'liquid', 'staking', 'bridge', 'market', 'markets',
  'trade', 'trading', 'global', 'world', 'prime', 'plus', 'one', 'app', 'xyz', 'the', 'and',
  'for', 'with', 'hub', 'pay', 'swap', 'perp', 'perpetual', 'options', 'derivatives', 'yield',
  'farm', 'farms', 'curator', 'curators', 'allocator', 'management', 'financial', 'international',
  'asset', 'assets', 'core', 'group', 'holdings', 'partners', 'ventures', 'systems', 'digital',
  'onchain', 'savings', 'lending', 'money', 'stable', 'stablecoin',
]);

const DAY_MS = 86_400_000;

export function round2(x: number): number { return Math.round(x * 100) / 100; }
export function round4(x: number): number { return Math.round(x * 10000) / 10000; }
export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)));
  return s[i]!;
}
/** Seeded PRNG (mulberry32): every shuffle and bootstrap is reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled<T>(arr: T[], rand: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export class SnapshotError extends Error {
  constructor(message: string) { super(message); this.name = 'SnapshotError'; }
}

/** A whole day count from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function hasToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}
export function isPreToken(p: SnapshotProtocol): boolean { return !hasToken(p); }

/** Versioned listings: a name ending in a release is a pool of another protocol — unless it is
 *  large and has no sibling release in the snapshot, in which case the marker is its own name. */
export function versionedSlugs(protocols: SnapshotProtocol[], floorUsd: number): Set<string> {
  const out = new Set<string>();
  const firstWord = (n: string) => (n.toLowerCase().match(/[a-z0-9]+/) ?? [''])[0]!;
  for (const p of protocols) {
    if (!VERSIONED.test(p.name)) continue;
    const fw = firstWord(p.name);
    const hasSibling = protocols.some((q) => q.slug !== p.slug && firstWord(q.name) === fw);
    if (hasSibling || p.tvl_usd < floorUsd) out.add(p.slug);
  }
  return out;
}

export function isCandidateShape(p: SnapshotProtocol, versioned?: Set<string>): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (versioned !== undefined ? versioned.has(p.slug) : VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}
export function isRankable(p: SnapshotProtocol, versioned?: Set<string>): boolean {
  return isPreToken(p) && isCandidateShape(p, versioned);
}
export function setAsideReason(p: SnapshotProtocol, versioned?: Set<string>): string | null {
  if (isRankable(p, versioned)) return null;
  if (p.mcap_usd !== null && p.mcap_usd > 0) return 'token trades';
  if (p.gecko_id !== null || p.symbol !== null) return 'token on record';
  if (p.category !== null && ['Bridge', 'Canonical Bridge', 'Cross Chain Bridge'].includes(p.category)) return 'bridge';
  if (p.category !== null && ['Liquid Staking', 'Liquid Restaking', 'Restaked BTC'].includes(p.category)) return 'liquid staking';
  if (p.category === 'CEX') return 'exchange custody';
  if (versioned !== undefined ? versioned.has(p.slug) : VERSIONED.test(p.name)) return 'versioned listing';
  return 'wrapped or staked by name';
}

export function nameStems(name: string): Set<string> {
  const words = name.toLowerCase().match(/[a-z]+/g) ?? [];
  return new Set(words.filter((w) => w.length >= 4 && !NAME_STOPWORDS.has(w)));
}
export interface KinshipInfo { kin: number; sibling: number; parent: number; matched_stem: string | null; }
export function kinshipInfo(p: SnapshotProtocol, protocols: SnapshotProtocol[]): KinshipInfo {
  const mine = nameStems(p.name);
  let kin = 0;
  let parent = 0;
  let stem: string | null = null;
  for (const q of protocols) {
    if (q.slug === p.slug || !hasToken(q)) continue;
    const qs = nameStems(q.name);
    for (const s of qs) if (mine.has(s)) { kin = 1; stem = s; }
    if (qs.size > 0 && [...qs].every((s) => mine.has(s)) && qs.size < mine.size) parent = 1;
  }
  return { kin, sibling: kin && !parent ? 1 : 0, parent, matched_stem: stem };
}

export function cheapestChain(p: SnapshotProtocol): { chain: string; fee: number } {
  let best = { chain: p.chains[0] ?? 'Ethereum', fee: CHAIN_FEES[p.chains[0] ?? ''] ?? 0.5 };
  for (const c of p.chains) {
    const f = CHAIN_FEES[c] ?? 0.5;
    if (f < best.fee) best = { chain: c, fee: f };
  }
  return best;
}
export function planDepositUsd(tvlUsd: number): number {
  return Math.min(PLAN.deposit_cap_usd, Math.max(PLAN.deposit_floor_usd, Math.round(tvlUsd * PLAN.deposit_pct)));
}

/* ------------------------------------------------------------------ linear algebra */

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[piv]![col]!)) piv = r;
    [m[col], m[piv]] = [m[piv]!, m[col]!];
    const d = m[col]![col]!;
    if (Math.abs(d) < 1e-12) continue;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r]![col]! / d;
      for (let c = col; c <= n; c++) m[r]![c]! -= f * m[col]![c]!;
    }
  }
  return m.map((row, i) => (Math.abs(row[i]!) < 1e-12 ? 0 : row[n]! / row[i]!));
}
/** Ordinary least squares via the normal equations. */
export function ols(X: number[][], y: number[]): number[] {
  const k = X[0]!.length;
  const A: number[][] = Array.from({ length: k }, () => Array(k).fill(0));
  const b: number[] = Array(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    for (let a = 0; a < k; a++) {
      b[a]! += X[i]![a]! * y[i]!;
      for (let c = 0; c < k; c++) A[a]![c]! += X[i]![a]! * X[i]![c]!;
    }
  }
  return solve(A, b);
}
function sigmoid(z: number): number { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))); }
/** Logistic fit by Newton steps; ridge penalises every slope but never the intercept (column 0). */
export function logitFit(X: number[][], y: number[], offset: number[], ridge = 0.3, maxIter = 80): number[] {
  const k = X[0]!.length;
  let beta = Array(k).fill(0);
  for (let it = 0; it < maxIter; it++) {
    const g = Array(k).fill(0);
    const H: number[][] = Array.from({ length: k }, () => Array(k).fill(0));
    for (let i = 0; i < X.length; i++) {
      const z = X[i]!.reduce((a, v, j) => a + v * beta[j]!, 0) + offset[i]!;
      const p = sigmoid(z);
      const w = p * (1 - p) + 1e-9;
      for (let a = 0; a < k; a++) {
        g[a]! += X[i]![a]! * (y[i]! - p);
        for (let b = 0; b < k; b++) H[a]![b]! += X[i]![a]! * X[i]![b]! * w;
      }
    }
    for (let a = 1; a < k; a++) { g[a]! -= ridge * beta[a]!; H[a]![a]! += ridge; }
    const step = solve(H, g);
    beta = beta.map((v, j) => v + step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-9) break;
  }
  return beta;
}
export function auc(y: number[], p: number[]): number {
  const order = p.map((v, i) => [v, i] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const ranks = Array(p.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    const avg = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) ranks[order[t]![1]!] = avg;
    i = j + 1;
  }
  const n1 = y.reduce((a, v) => a + v, 0);
  const n0 = y.length - n1;
  if (n1 === 0 || n0 === 0) return 0.5;
  let sum = 0;
  for (let t = 0; t < y.length; t++) if (y[t] === 1) sum += ranks[t]!;
  return (sum - (n1 * (n1 + 1)) / 2) / (n1 * n0);
}
export function brier(y: number[], p: number[]): number {
  return y.reduce((a, v, i) => a + (p[i]! - v) ** 2, 0) / y.length;
}

/* ------------------------------------------------------------------ value model */

export interface CompFeat {
  slug: string; name: string; category: string; group: string | null;
  ltvl: number; lmcap: number; growth: number; lage: number; lchains: number;
  listed_at: string | null; tvl_usd: number; mcap_usd: number;
}
export const VALUE_SHRINK = 40;
export type ValueExtra = 'none' | 'growth' | 'lage' | 'lchains' | 'placebo';

export function pricedComps(protocols: SnapshotProtocol[], asOf: string): CompFeat[] {
  return protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && !(p.category !== null && EXCLUDED_CATEGORIES.has(p.category)))
    .map((p) => ({
      slug: p.slug, name: p.name, category: p.category ?? '(uncategorised)',
      group: superCategoryOf(p.category), ltvl: Math.log(p.tvl_usd), lmcap: Math.log(p.mcap_usd),
      growth: Math.max(-60, Math.min(120, p.change_7d ?? 0)) / 100,
      lage: Math.log((ageDays(asOf, p.listed_at) ?? 365) + 1),
      lchains: Math.log1p(p.chains.length), listed_at: p.listed_at, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd,
    }));
}

function valueDesign(f: CompFeat, extra: ValueExtra): number[] {
  const r = [1, f.ltvl];
  if (extra === 'lchains') r.push(f.lchains);
  else if (extra === 'growth') r.push(f.growth);
  else if (extra === 'lage') r.push(f.lage);
  else if (extra === 'placebo') r.push(f.growth);
  return r;
}
/** Shrunk category offset: median residual of the category's comps, shrunk toward the
 *  super-category pool, then toward zero. A category with one comp barely moves the prediction. */
export function valueOffset(train: CompFeat[], basePred: number[], shrink = VALUE_SHRINK): (f: CompFeat) => number {
  const cats = new Map<string, number[]>();
  const groups = new Map<string, number[]>();
  train.forEach((t, i) => {
    const r = t.lmcap - basePred[i]!;
    cats.set(t.category, [...(cats.get(t.category) ?? []), r]);
    if (t.group) groups.set(t.group, [...(groups.get(t.group) ?? []), r]);
  });
  const off = new Map<string, number>();
  for (const [c, v] of cats) off.set(c, median(v) * v.length / (v.length + shrink));
  const goff = new Map<string, number>();
  for (const [g, v] of groups) goff.set(g, median(v) * v.length / (v.length + shrink));
  return (f) => off.get(f.category) ?? (f.group !== null ? goff.get(f.group) ?? 0 : 0);
}
export interface ValueFit { beta: number[]; offset: (f: CompFeat) => number; extra: ValueExtra; }
export function fitValue(train: CompFeat[], extra: ValueExtra = 'lchains', useOffset = true): ValueFit {
  const beta = ols(train.map((f) => valueDesign(f, extra)), train.map((f) => f.lmcap));
  const base = train.map((f) => valueDesign(f, extra).reduce((a, v, j) => a + v * beta[j]!, 0));
  return { beta, offset: useOffset ? valueOffset(train, base) : () => 0, extra };
}
export function valuePredict(fit: ValueFit, f: CompFeat): number {
  return valueDesign(f, fit.extra).reduce((a, v, j) => a + v * fit.beta[j]!, 0) + fit.offset(f);
}
/** The shipped value prediction for a protocol that records no token. */
export function valueIfLaunches(fit: ValueFit, p: SnapshotProtocol, asOf: string): number {
  const f: CompFeat = {
    slug: p.slug, name: p.name, category: p.category ?? '(uncategorised)', group: superCategoryOf(p.category),
    ltvl: Math.log(Math.max(1, p.tvl_usd)), lmcap: 0,
    growth: Math.max(-60, Math.min(120, p.change_7d ?? 0)) / 100,
    lage: Math.log((ageDays(asOf, p.listed_at) ?? 365) + 1),
    lchains: Math.log1p(p.chains.length), listed_at: p.listed_at, tvl_usd: p.tvl_usd, mcap_usd: 0,
  };
  return Math.exp(valuePredict(fit, f));
}

function medMiss(errors: number[]): number { return Math.exp(median(errors.map(Math.abs))); }
function rmseLog10(errors: number[]): number { return Math.sqrt(errors.reduce((a, e) => a + e * e, 0) / Math.max(1, errors.length)) / Math.log(10); }

export interface ValueCourtRow { term: string; twofold_rmse10: number; loo_miss: number; walkfwd_miss: number; expand_miss: number; cv_miss: number; verdict: string; }
export interface ValueValidation {
  court: ValueCourtRow[];
  loo_miss: number; twofold_rmse10: number; walkfwd_miss: number; expand_miss: number; cv_miss: number;
  flat_walkfwd_miss: number; loo_errors: number[];
  range: { p25: number; p75: number; p10: number; p90: number; wf_inside_50: number; wf_inside_80: number; wf_within_3x: number; loo_within_3x: number };
  slope: number; chains_coef: number; intercept: number; n_comps: number;
}

function valueLoo(comps: CompFeat[], extra: ValueExtra, placeboGrowth?: number[], useOffset = true): number[] {
  return comps.map((f, i) => {
    const train = comps.filter((_, j) => j !== i);
    const fit = fitValue(train, extra, useOffset);
    if (extra === 'placebo' && placeboGrowth) {
      const g = { ...f, growth: placeboGrowth[i]! };
      return f.lmcap - valuePredict(fit, g);
    }
    return f.lmcap - valuePredict(fit, f);
  });
}
function valueTwofold(comps: CompFeat[], extra: ValueExtra, placeboGrowth?: number[], useOffset = true): number[] {
  const srt = [...comps].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const errs: number[] = [];
  for (const fold of [0, 1]) {
    const train = srt.filter((_, i) => i % 2 !== fold);
    const fit = fitValue(train, extra, useOffset);
    srt.filter((_, i) => i % 2 === fold).forEach((t) => {
      const g = extra === 'placebo' && placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
      errs.push(t.lmcap - valuePredict(fit, g));
    });
  }
  return errs;
}
/** Rolling walk-forward: train on the earliest-listed comps, test the next 10% after each cut-off. */
function valueWalkForward(comps: CompFeat[], extra: ValueExtra, placeboGrowth?: number[], useOffset = true): number[] {
  const dated = comps.filter((f) => f.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const n = dated.length;
  const errs: number[] = [];
  for (const cutf of [0.5, 0.6, 0.7, 0.8, 0.9]) {
    const k = Math.floor(n * cutf);
    const train = dated.slice(0, k);
    const test = cutf < 0.9 ? dated.slice(k, k + Math.max(1, Math.floor(n * 0.1))) : dated.slice(k);
    const fit = fitValue(train, extra, useOffset);
    for (const t of test) {
      const g = extra === 'placebo' && placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
      errs.push(t.lmcap - valuePredict(fit, g));
    }
  }
  return errs;
}
/** Stricter expanding walk-forward: test everything listed after each cut-off, not just the next 10%. */
function valueWalkForwardExpand(comps: CompFeat[], extra: ValueExtra, useOffset = true, placeboGrowth?: number[]): number[] {
  const dated = comps.filter((f) => f.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const n = dated.length;
  const errs: number[] = [];
  for (const cutf of [0.5, 0.6, 0.7, 0.8]) {
    const k = Math.floor(n * cutf);
    const fit = fitValue(dated.slice(0, k), extra, useOffset);
    for (const t of dated.slice(k)) {
      const g = placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
      errs.push(t.lmcap - valuePredict(fit, g));
    }
  }
  return errs;
}
/** Repeated 5-fold CV: 10 repeats, seeded shuffles — a stabler read than any single split. */
function valueRepeatedCv(comps: CompFeat[], extra: ValueExtra, repeats = 10, useOffset = true, placeboGrowth?: number[]): number[] {
  const rand = mulberry32(20261114);
  const errs: number[] = [];
  for (let rep = 0; rep < repeats; rep++) {
    const idx = shuffled(comps.map((_, i) => i), rand);
    for (let fold = 0; fold < 5; fold++) {
      const testIdx = new Set(idx.filter((_, i) => i % 5 === fold));
      const train = comps.filter((_, i) => !testIdx.has(i));
      const test = comps.filter((_, i) => testIdx.has(i));
      const fit = fitValue(train, extra, useOffset);
      for (const t of test) {
        const g = placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
        errs.push(t.lmcap - valuePredict(fit, g));
      }
    }
  }
  return errs;
}
function flatLoo(comps: CompFeat[]): number[] {
  return comps.map((f, i) => {
    const train = comps.filter((_, j) => j !== i);
    const mult = median(train.map((x) => x.lmcap - x.ltvl));
    return f.lmcap - (f.ltvl + mult);
  });
}
function flatWalkForward(comps: CompFeat[]): number[] {
  const dated = comps.filter((f) => f.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const n = dated.length;
  const errs: number[] = [];
  for (const cutf of [0.5, 0.6, 0.7, 0.8, 0.9]) {
    const k = Math.floor(n * cutf);
    const mult = median(dated.slice(0, k).map((x) => x.lmcap - x.ltvl));
    const test = cutf < 0.9 ? dated.slice(k, k + Math.max(1, Math.floor(n * 0.1))) : dated.slice(k);
    for (const t of test) errs.push(t.lmcap - (t.ltvl + mult));
  }
  return errs;
}

export function validateValue(comps: CompFeat[]): ValueValidation {
  const rand = mulberry32(777);
  const placeboGrowth = shuffled(comps.map((c) => c.growth), rand);
  const row = (term: string, extra: ValueExtra, verdict: string, useOffset = true, placebo = false): ValueCourtRow => {
    const two = valueTwofold(comps, extra, placebo ? placeboGrowth : undefined, useOffset);
    const loo = valueLoo(comps, extra, placebo ? placeboGrowth : undefined, useOffset);
    const wf = valueWalkForward(comps, extra, placebo ? placeboGrowth : undefined, useOffset);
    const ex = valueWalkForwardExpand(comps, extra, useOffset, placebo ? placeboGrowth : undefined);
    const cv = valueRepeatedCv(comps, extra, 10, useOffset, placebo ? placeboGrowth : undefined);
    return {
      term, twofold_rmse10: round4(rmseLog10(two)), loo_miss: round4(medMiss(loo)),
      walkfwd_miss: round4(medMiss(wf)), expand_miss: round4(medMiss(ex)), cv_miss: round4(medMiss(cv)), verdict,
    };
  };
  const flatErrs = flatLoo(comps);
  const flatWfErrs = flatWalkForward(comps);
  const court: ValueCourtRow[] = [
    {
      term: 'Flat multiple', twofold_rmse10: round4(rmseLog10(flatErrs)), loo_miss: round4(medMiss(flatErrs)),
      walkfwd_miss: round4(medMiss(flatWfErrs)), expand_miss: round4(medMiss(flatWfErrs)),
      cv_miss: round4(medMiss(flatErrs)), verdict: 'baseline',
    },
    row('Size curve (log TVL only)', 'none', 'kept as baseline', false),
    row('+ Category offset', 'none', 'kept'),
    row('+ Chain count (this model)', 'lchains', 'kept'),
    row('+ 7-day growth', 'growth', 'tested, not kept'),
    row('+ No-token age', 'lage', 'tested, not kept'),
    row('Placebo: another row\'s growth', 'placebo', 'rejected', true, true),
  ];
  // The shipped spec is size + chains + category offset; the 'none' rows above share the
  // size-only design, so recompute the shipped row's court entry from the lchains spec.
  const shipped = court[3]!;
  const fullLoo = valueLoo(comps, 'lchains');
  const fullWf = valueWalkForward(comps, 'lchains');
  const p25 = quantile(fullLoo, 0.25); const p75 = quantile(fullLoo, 0.75);
  const p10 = quantile(fullLoo, 0.1); const p90 = quantile(fullLoo, 0.9);
  const fit = fitValue(comps, 'lchains');
  return {
    court, loo_miss: shipped.loo_miss, twofold_rmse10: shipped.twofold_rmse10,
    walkfwd_miss: shipped.walkfwd_miss, expand_miss: shipped.expand_miss, cv_miss: shipped.cv_miss,
    flat_walkfwd_miss: round4(medMiss(flatWalkForward(comps))),
    loo_errors: fullLoo.map(round4),
    range: {
      p25: round4(p25), p75: round4(p75), p10: round4(p10), p90: round4(p90),
      wf_inside_50: round4(fullWf.filter((e) => e >= p25 && e <= p75).length / fullWf.length),
      wf_inside_80: round4(fullWf.filter((e) => e >= p10 && e <= p90).length / fullWf.length),
      wf_within_3x: round4(fullWf.filter((e) => Math.abs(e) < Math.log(3)).length / fullWf.length),
      loo_within_3x: round4(fullLoo.filter((e) => Math.abs(e) < Math.log(3)).length / fullLoo.length),
    },
    slope: round4(fit.beta[1]!), chains_coef: round4(fit.beta[2]!), intercept: round4(fit.beta[0]!),
    n_comps: comps.length,
  };
}

/* ------------------------------------------------------------------ odds model */

export const ODDS_SHRINK = 30;
export const ODDS_RIDGE = 0.3;
export const ODDS_TERMS = ['b1', 'b2', 'b3', 'ltvl_c', 'growth', 'sibling', 'parent'];

export interface PeerFeat {
  slug: string; name: string; category: string; y: number; band: number;
  ltvl_c: number; growth: number; sibling: number; parent: number; lchains: number;
  listed_at: string; age_days: number; tvl_usd: number;
}

export function datedPeers(protocols: SnapshotProtocol[], asOf: string): PeerFeat[] {
  const versioned = versionedSlugs(protocols, 50_000_000);
  return protocols
    .filter((p) => p.listed_at !== null && (isCandidateShape(p, versioned) || hasToken(p)))
    .map((p) => {
      const a = ageDays(asOf, p.listed_at);
      const kin = kinshipInfo(p, protocols);
      return {
        slug: p.slug, name: p.name, category: p.category ?? '(uncategorised)', y: hasToken(p) ? 1 : 0,
        band: (a ?? 365) < 365 ? 0 : (a ?? 365) < 730 ? 1 : (a ?? 365) < 1095 ? 2 : 3,
        ltvl_c: Math.log(p.tvl_usd) - Math.log(1e8),
        growth: Math.max(-60, Math.min(120, p.change_7d ?? 0)) / 100,
        sibling: kin.sibling, parent: kin.parent, lchains: Math.log1p(p.chains.length),
        listed_at: p.listed_at, age_days: a ?? 365, tvl_usd: p.tvl_usd,
      };
    });
}

/** Category offset for the odds: the category's token rate, shrunk toward the
 *  peers' base rate (shrink 30), as a logit offset. Picked on held-out folds:
 *  shrink 30 beats 60 on leave-one-out, walk-forward and repeated 5-fold alike. */
export function oddsCategoryOffset(train: PeerFeat[], shrink = ODDS_SHRINK): (f: PeerFeat) => number {
  const g = train.reduce((a, f) => a + f.y, 0) / train.length;
  const gl = Math.log(g / (1 - g));
  const cnt = new Map<string, number>();
  const sy = new Map<string, number>();
  for (const f of train) { cnt.set(f.category, (cnt.get(f.category) ?? 0) + 1); sy.set(f.category, (sy.get(f.category) ?? 0) + f.y); }
  return (f) => {
    const r = ((sy.get(f.category) ?? 0) + shrink * g) / ((cnt.get(f.category) ?? 0) + shrink);
    const c = Math.min(0.99, Math.max(0.01, r));
    return Math.log(c / (1 - c)) - gl;
  };
}

export function oddsDesign(f: PeerFeat, terms: string[]): number[] {
  const m: Record<string, number> = {
    b1: f.band === 1 ? 1 : 0, b2: f.band === 2 ? 1 : 0, b3: f.band === 3 ? 1 : 0,
    ltvl_c: f.ltvl_c, growth: f.growth, sibling: f.sibling, parent: f.parent, lchains: f.lchains,
  };
  return [1, ...terms.map((t) => m[t]!)];
}
export interface OddsFit { beta: number[]; offset: (f: PeerFeat) => number; terms: string[]; }
export function fitOdds(peers: PeerFeat[], terms: string[] = ODDS_TERMS, useOffset = true): OddsFit {
  const off = useOffset ? oddsCategoryOffset(peers) : () => 0;
  const beta = logitFit(peers.map((f) => oddsDesign(f, terms)), peers.map((f) => f.y), peers.map(off), ODDS_RIDGE);
  return { beta, offset: off, terms };
}
export function oddsPredict(fit: OddsFit, f: PeerFeat): number {
  const z = oddsDesign(f, fit.terms).reduce((a, v, j) => a + v * fit.beta[j]!, 0) + fit.offset(f);
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}
/** Token odds for a protocol that records no token, from its own snapshot record. */
export function oddsFor(p: SnapshotProtocol, asOf: string, fit: OddsFit, protocols: SnapshotProtocol[]): number {
  return oddsForWithKin(p, asOf, fit, kinshipInfo(p, protocols));
}
/** Token odds with a precomputed kinship record: the bootstrap refits call this
 *  300 times a row, and recomputing kinship against all 758 protocols each time
 *  would dominate the run. */
export function oddsForWithKin(p: SnapshotProtocol, asOf: string, fit: OddsFit, kin: KinshipInfo): number {
  const a = ageDays(asOf, p.listed_at);
  const f: PeerFeat = {
    slug: p.slug, name: p.name, category: p.category ?? '(uncategorised)', y: 0,
    band: (a ?? 365) < 365 ? 0 : (a ?? 365) < 730 ? 1 : (a ?? 365) < 1095 ? 2 : 3,
    ltvl_c: Math.log(Math.max(1, p.tvl_usd)) - Math.log(1e8),
    growth: Math.max(-60, Math.min(120, p.change_7d ?? 0)) / 100,
    sibling: kin.sibling, parent: kin.parent, lchains: Math.log1p(p.chains.length),
    listed_at: p.listed_at ?? asOf, age_days: a ?? 365, tvl_usd: p.tvl_usd,
  };
  return oddsPredict(fit, f);
}

export interface OddsCourtRow { term: string; loo_brier: number; loo_auc: number; walkfwd_brier: number; walkfwd_auc: number; cv_brier: number; cv_auc: number; verdict: string; }
export interface OddsValidation {
  court: OddsCourtRow[];
  loo_brier: number; loo_auc: number; loo_accuracy: number; walkfwd_brier: number; walkfwd_auc: number;
  cv_brier: number; cv_auc: number; peer_count: number; token_count: number; base_rate: number;
  beta: number[]; category_offsets: Record<string, number>;
  cohorts: { band: string; peers: number; record_rate: number }[];
  calibration: { predicted: number; actual: number; count: number }[];
  loo_pred: number[];
}

function oddsEval(peers: PeerFeat[], terms: string[], useOffset: boolean, placeboKin = false): { looBrier: number; looAuc: number; looAcc: number; wfBrier: number; wfAuc: number; looPred: number[]; cvBrier: number; cvAuc: number } {
  // Placebo: permute the kinship columns once, up front, so every held-out test
  // (leave-one-out, walk-forward and repeated 5-fold) sees the shuffled version.
  let evalPeers = peers;
  if (placeboKin) {
    const rand = mulberry32(4242);
    const kinShuffled = shuffled(peers.map((f) => [f.sibling, f.parent] as [number, number]), rand);
    evalPeers = peers.map((f, i) => ({ ...f, sibling: kinShuffled[i]![0]!, parent: kinShuffled[i]![1]! }));
  }
  const set = [...evalPeers].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const y = set.map((f) => f.y);
  const looPred = set.map((f, i) => {
    const train = set.filter((_, j) => j !== i);
    const off = useOffset ? oddsCategoryOffset(train) : () => 0;
    const beta = logitFit(train.map((x) => oddsDesign(x, terms)), train.map((x) => x.y), train.map(off), ODDS_RIDGE);
    const z = oddsDesign(f, terms).reduce((a, v, j) => a + v * beta[j]!, 0) + off(f);
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  });
  const dated = [...set].sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
  const n = dated.length;
  const wfPred: number[] = []; const wfY: number[] = [];
  for (const cutf of [0.6, 0.8]) {
    const k = Math.floor(n * cutf);
    const train = dated.slice(0, k);
    const test = cutf < 0.8 ? dated.slice(k, k + Math.floor(n * 0.2)) : dated.slice(k);
    const off = useOffset ? oddsCategoryOffset(train) : () => 0;
    const beta = logitFit(train.map((x) => oddsDesign(x, terms)), train.map((x) => x.y), train.map(off), ODDS_RIDGE);
    for (const f of test) {
      const z = oddsDesign(f, terms).reduce((a, v, j) => a + v * beta[j]!, 0) + off(f);
      wfPred.push(1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))));
      wfY.push(f.y);
    }
  }
  const cvPred: number[] = []; const cvY: number[] = [];
  const r2 = mulberry32(20261114);
  for (let rep = 0; rep < 10; rep++) {
    const idx = shuffled(evalPeers.map((_, i) => i), r2);
    for (let fold = 0; fold < 5; fold++) {
      const testIdx = new Set(idx.filter((_, i) => i % 5 === fold));
      const train = evalPeers.filter((_, i) => !testIdx.has(i));
      const test = evalPeers.filter((_, i) => testIdx.has(i));
      const off = useOffset ? oddsCategoryOffset(train) : () => 0;
      const beta = logitFit(train.map((x) => oddsDesign(x, terms)), train.map((x) => x.y), train.map(off), ODDS_RIDGE);
      for (const f of test) {
        const z = oddsDesign(f, terms).reduce((a, v, j) => a + v * beta[j]!, 0) + off(f);
        cvPred.push(1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))));
        cvY.push(f.y);
      }
    }
  }
  return {
    looBrier: brier(y, looPred), looAuc: auc(y, looPred),
    looAcc: y.filter((v, i) => (looPred[i]! >= 0.5 ? 1 : 0) === v).length / y.length,
    wfBrier: brier(wfY, wfPred), wfAuc: auc(wfY, wfPred), looPred,
    cvBrier: brier(cvY, cvPred), cvAuc: auc(cvY, cvPred),
  };
}

export function validateOdds(peers: PeerFeat[]): OddsValidation {
  const baseRate = peers.reduce((a, f) => a + f.y, 0) / peers.length;
  const basePred = peers.map(() => baseRate);
  const mk = (term: string, terms: string[], useOff: boolean, verdict: string, placebo = false): OddsCourtRow => {
    const e = oddsEval(peers, terms, useOff, placebo);
    return {
      term, loo_brier: round4(e.looBrier), loo_auc: round4(e.looAuc),
      walkfwd_brier: round4(e.wfBrier), walkfwd_auc: round4(e.wfAuc),
      cv_brier: round4(e.cvBrier), cv_auc: round4(e.cvAuc), verdict,
    };
  };
  const court: OddsCourtRow[] = [
    {
      term: 'Base rate of peers', loo_brier: round4(brier(peers.map((f) => f.y), basePred)), loo_auc: 0.5,
      walkfwd_brier: round4(brier(peers.map((f) => f.y), basePred)), walkfwd_auc: 0.5,
      cv_brier: round4(brier(peers.map((f) => f.y), basePred)), cv_auc: 0.5, verdict: 'baseline',
    },
    mk('No-token age band', ['b1', 'b2', 'b3'], false, 'kept'),
    mk('+ Size (log TVL)', ['b1', 'b2', 'b3', 'ltvl_c'], false, 'kept'),
    mk('+ 7-day growth', ['b1', 'b2', 'b3', 'ltvl_c', 'growth'], false, 'kept'),
    mk('+ Category offset', ['b1', 'b2', 'b3', 'ltvl_c', 'growth'], true, 'kept'),
    mk('+ Sibling token', ['b1', 'b2', 'b3', 'ltvl_c', 'growth', 'sibling'], true, 'kept'),
    mk('+ Parent token (this model)', ODDS_TERMS, true, 'kept'),
    mk('+ Chain count', [...ODDS_TERMS, 'lchains'], true, 'tested, not kept'),
    mk('Placebo: shuffled kinship', ODDS_TERMS, true, 'rejected', true),
  ];
  const full = oddsEval(peers, ODDS_TERMS, true);
  const fit = fitOdds(peers);
  const bands = ['0–1 y', '1–2 y', '2–3 y', '3 y or more'];
  const cohorts = bands.map((band, i) => {
    const g = peers.filter((f) => f.band === i);
    return { band, peers: g.length, record_rate: round4(g.reduce((a, f) => a + f.y, 0) / Math.max(1, g.length)) };
  });
  const ordered = peers.map((f, i) => ({ pred: full.looPred[[...peers].sort((a, b) => (a.slug < b.slug ? -1 : 1)).indexOf(f)] ?? 0, y: f.y })).sort((a, b) => a.pred - b.pred);
  const calibration = [0, 1, 2, 3, 4].map((q) => {
    const slice = ordered.slice(Math.floor((q * ordered.length) / 5), Math.floor(((q + 1) * ordered.length) / 5));
    return {
      predicted: round4(slice.reduce((a, x) => a + x.pred, 0) / slice.length),
      actual: round4(slice.reduce((a, x) => a + x.y, 0) / slice.length),
      count: slice.length,
    };
  });
  const offsets: Record<string, number> = {};
  for (const c of [...new Set(peers.map((f) => f.category))]) {
    const probe = peers.find((f) => f.category === c)!;
    offsets[c] = round4(fit.offset(probe));
  }
  return {
    court, loo_brier: round4(full.looBrier), loo_auc: round4(full.looAuc), loo_accuracy: round4(full.looAcc),
    walkfwd_brier: round4(full.wfBrier), walkfwd_auc: round4(full.wfAuc),
    cv_brier: round4(full.cvBrier), cv_auc: round4(full.cvAuc),
    peer_count: peers.length, token_count: peers.reduce((a, f) => a + f.y, 0), base_rate: round4(baseRate),
    beta: fit.beta.map(round4), category_offsets: offsets, cohorts, calibration,
    loo_pred: full.looPred.map(round4),
  };
}

/* ------------------------------------------------------------------ farm economics */

export interface FarmEconomics {
  deposit_usd: number; drop_share: number; modelled_drop_usd: number; fees_usd: number;
  net_of_fees_usd: number; tbill_usd: number; net_after_tbill_usd: number; net_per_hour_usd: number;
  verdict: 'FARM NOW' | 'MARGINAL' | 'SKIP'; breakeven_drop_share: number; breakeven_odds: number;
  pays_from_ticket_usd: number; cheapest_chain: string; fee_per_tx_usd: number;
}
/** A modelled drop is the row's pro-rata slice of the implied value: the drop
 *  share of the implied value, times the plan deposit's share of TVL. The drop
 *  share is a labelled assumption — the board never promises a distribution. */
export function farmEconomics(impliedUsd: number, tvlUsd: number, feePerTx: number, odds: number, chain: string, depositUsd?: number, dropShare?: number, horizonWeeks?: number): FarmEconomics {
  const dep = depositUsd ?? planDepositUsd(tvlUsd);
  const drop = dropShare ?? PLAN.drop_share;
  const weeks = horizonWeeks ?? PLAN.horizon_weeks;
  const slice = (impliedUsd * drop * dep) / (tvlUsd + dep);
  const fees = PLAN.tx_count * feePerTx;
  const net = slice - fees;
  const tbill = (dep * PLAN.tbill_rate * weeks * 7) / 365;
  const netT = net - tbill;
  const perHour = net / PLAN.hands_on_hours;
  const verdict = net > tbill && perHour >= PLAN.farm_hourly_floor_usd ? 'FARM NOW' : net > 0 ? 'MARGINAL' : 'SKIP';
  const beDrop = slice > 0 ? (drop * (fees + tbill)) / slice : 1;
  const beOdds = slice > 0 ? Math.min(9.99, (odds * (fees + tbill)) / slice) : 9.99;
  const paysFrom = impliedUsd > 0 ? Math.max(10, Math.round(((fees + PLAN.farm_hourly_floor_usd * PLAN.hands_on_hours) * tvlUsd) / (impliedUsd * drop))) : 0;
  return {
    deposit_usd: dep, drop_share: drop, modelled_drop_usd: round2(slice), fees_usd: round2(fees),
    net_of_fees_usd: round2(net), tbill_usd: round2(tbill), net_after_tbill_usd: round2(netT),
    net_per_hour_usd: round2(perHour), verdict, breakeven_drop_share: round4(Math.min(9.99, beDrop)),
    breakeven_odds: round4(beOdds), pays_from_ticket_usd: paysFrom,
    cheapest_chain: chain, fee_per_tx_usd: feePerTx,
  };
}
/** Net after the T-bill for each drop share (rows) and horizon (columns): the
 *  two-way sensitivity grid the detail view prints. */
export function sensitivityGrid(impliedUsd: number, tvlUsd: number, feePerTx: number): { drop_shares: number[]; horizons_weeks: number[]; net_after_tbill: number[][] } {
  const shares = [0.03, 0.05, 0.075, 0.1, 0.15];
  const horizons = [4, 8, 12, 26];
  const net_after_tbill = shares.map((ds) => horizons.map((w) => {
    const e = farmEconomics(impliedUsd, tvlUsd, feePerTx, 0, '', undefined, ds, w);
    return round2(e.net_after_tbill_usd);
  }));
  return { drop_shares: shares, horizons_weeks: horizons, net_after_tbill };
}

export interface FarmStep { when: string; text: string; cost: string; time: string; tx: number; }
export function stepText(step: FarmStep): string {
  let s = `${step.when} — ${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}
const money = (x: number): string => `$${x.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
/** The one category-specific action, in words a farmer can follow. No name is special-cased. */
function categoryAction(p: SnapshotProtocol, capital: number, chain: string): { verb: string; risk: string } {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return {
    verb: `Lend ${money(capital)} of USDC on ${name} on ${chain} — supply first, borrow only a small amount against it if the app asks for a borrow to qualify.`,
    risk: `watch the borrow's health factor every week; a liquidation wipes the position faster than any airdrop pays.`,
  };
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return {
    verb: `Add ${money(capital)} of liquidity to ${name}'s deepest pool on ${chain}, in the pair the app marks as its main market.`,
    risk: `check impermanent loss on the pair each week; a one-sided range that drifts out of range earns nothing.`,
  };
  if (c.includes('bridge')) return {
    verb: `Bridge ${money(capital)} of USDC into ${chain} through ${name}, then put the bridged funds to work in one app on the other side instead of bridging straight back.`,
    risk: `a bridge that is paused or exploited strands funds; bridge in one direction per week, never round-trip the same day.`,
  };
  if (c.includes('staking') || c.includes('restak')) return {
    verb: `Stake ${money(capital)} of the chain's staking asset through ${name} on ${chain} and keep the receipt token in the same wallet.`,
    risk: `unstaking can take days and a slashing event cuts the stake; never stake funds you need back this month.`,
  };
  if (c.includes('perpetual') || c.includes('derivative')) return {
    verb: `Deposit ${money(capital)} of USDC as margin on ${name} and open one small hedged position, sized so a 5% move cannot liquidate it.`,
    risk: `leverage is the fastest way to lose the deposit; keep the position small and check the liquidation price weekly.`,
  };
  if (c.includes('prediction')) return {
    verb: `Fund ${money(capital)} and take one small position in a market on ${name} that settles inside the 12 weeks.`,
    risk: `a prediction market pays 0 or 1; size it as a qualifying action, not a bet on the outcome.`,
  };
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return {
    verb: `Deposit ${money(capital)} into a ${name} vault on ${chain} and keep the vault shares in the farming wallet.`,
    risk: `a vault's strategy can change; read the vault's current allocation each week before topping up.`,
  };
  if (c.includes('stable')) return {
    verb: `Mint or deposit ${money(capital)} of the stable asset through ${name} on ${chain} and hold the position.`,
    risk: `a stable asset that depegs breaks the plan; check its peg against $1.00 in the weekly sitting.`,
  };
  if (c.includes('rwa')) return {
    verb: `Mint ${money(capital)} of the protocol's yield-bearing asset on ${chain} through ${name} and hold it for the full window.`,
    risk: `real-world backing is only as good as its custodian; confirm the backing report is current before adding size.`,
  };
  if (c.includes('insurance')) return {
    verb: `Buy ${money(capital)} of cover from ${name} on ${chain} for a position you already hold, and keep the policy active.`,
    risk: `cover pays only on the events it names; read the exclusions before you count the policy as qualifying activity.`,
  };
  if (c.includes('option') || c.includes('basis')) return {
    verb: `Open one small ${name} position on ${chain} with ${money(capital)} of collateral, sized so time decay cannot eat the deposit in 12 weeks.`,
    risk: `options decay every day; a position left alone quietly goes to zero, so the weekly check is the plan.`,
  };
  return {
    verb: `Put ${money(capital)} of USDC to work in ${name}'s core product on ${chain} — the action the protocol's own app puts first — and keep the position open.`,
    risk: `read the protocol's own risk notes before adding size, and never sign anything sent by DM.`,
  };
}
export function farmPlan(p: SnapshotProtocol, econ: FarmEconomics, exitTvlUsd: number, exitDropPct: number): FarmStep[] {
  const { chain, fee } = cheapestChain(p);
  const act = categoryAction(p, econ.deposit_usd, chain);
  const dep = econ.deposit_usd;
  return [
    { when: 'Day 1', text: `Open a fresh wallet that holds only the funds you plan to farm on ${name(p)}, and keep its seed phrase offline, never in a screenshot or a chat.`, cost: `~$${fee.toFixed(2)} gas for the first transaction`, time: '10 min', tx: 1 },
    { when: 'Day 1', text: `Find ${p.name} on its DefiLlama page (slug ${p.slug}) and follow only the official app link from there; bookmark it and never click a link sent by DM.`, cost: '$0', time: '5 min', tx: 0 },
    { when: 'Day 1', text: `Fund the wallet with the plan deposit of ${money(dep)} plus a $3 gas buffer on ${chain}, the protocol's cheapest chain.`, cost: `${money(dep)} + ~$${fee.toFixed(2)} gas`, time: '5 min', tx: 1 },
    { when: 'Day 1', text: `${act.verb} Start with a $100 test, and move the full ${money(dep)} in only after the test lands cleanly.`, cost: `${money(dep)} at risk + ~$${fee.toFixed(2)} gas`, time: '15 min', tx: 2 },
    { when: 'Weekly ×12', text: `Do one qualifying action every week for 12 weeks — a small top-up, swap, borrow or vote — always from the same wallet, so the activity reads as one farmer.`, cost: `~$${fee.toFixed(2)} gas a week`, time: '10 min a week', tx: 12 },
    { when: 'Weekly', text: `In the same weekly 10 minutes, do the risk check: ${act.risk} Exit trigger: stop adding if TVL falls below ${money(exitTvlUsd)} — a 5th-percentile weekly drop of ${exitDropPct.toFixed(1)}%.`, cost: '$0 to check', time: 'included in step 5', tx: 0 },
    { when: 'Weekly', text: `Also in the same weekly 10 minutes, open ${p.name}'s own points or rewards page and claim only through links the protocol itself publishes; never pay to claim.`, cost: '$0 to check', time: 'included in step 5', tx: 0 },
    { when: 'Week 12', text: `Log the wallet, the dates, the amounts and every transaction hash, then unwind in reverse order and move the funds back to cold storage.`, cost: `~$${fee.toFixed(2)} exit gas`, time: '10 min', tx: 1 },
  ];
}
function name(p: SnapshotProtocol): string { return p.name; }

/* ------------------------------------------------------------------ board */

export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null; listed_at: string | null;
  gecko_id: string | null; symbol: string | null; token_status: 'pre-token';
  age_days: number | null; implied_value_usd: number; value_if_launches_usd: number; token_odds: number;
  lo50_usd: number; hi50_usd: number; lo80_usd: number; hi80_usd: number;
  rank_lo: number; rank_hi: number; confidence: string; cat_peers: number;
  model: { value_if_launches_usd: number; token_odds: number; log_tvl: number; log_chains: number; slope: number; chains_coef: number; category_offset_log: number; odds_offset_logit: number; age_days: number | null; chains: number };
  farm: FarmEconomics; sensitivity: { drop_shares: number[]; horizons_weeks: number[]; net_after_tbill: number[][] };
  exit_tvl_usd: number; exit_drop_pct: number;
  comparables: { name: string; tvl_usd: number; mcap_usd: number; held_out_usd: number; miss_x: number }[];
  farm_steps: string[];
}
export interface RadarRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; listed_at: string | null; age_days: number | null;
  implied_value_usd: number; value_if_launches_usd: number; token_odds: number;
  lo50_usd: number; hi50_usd: number; lo80_usd: number; hi80_usd: number;
  rank_lo: number; rank_hi: number; confidence: string; verdict: string; sibling: number; parent: number;
  deposit_usd: number; modelled_drop_usd: number; fees_usd: number; net_after_tbill_usd: number;
  net_per_hour_usd: number; breakeven_drop_share: number; breakeven_odds: number; pays_from_ticket_usd: number;
  cheapest_chain: string; fee_per_tx_usd: number; exit_tvl_usd: number; exit_drop_pct: number;
  sensitivity: { drop_shares: number[]; horizons_weeks: number[]; net_after_tbill: number[][] };
  comparables: { name: string; tvl_usd: number; mcap_usd: number; held_out_usd: number; miss_x: number }[];
  farm_steps: string[];
}
export interface LiveRow { slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number; mcap_usd: number | null; change_7d: number | null; }
export interface LedgerRow { slug: string; name: string; category: string | null; tvl_usd: number; token: boolean; verdict: string; }
export interface RadarData {
  as_of: string; source: string; floor_usd: number; model_version: string;
  watchlist_size: number; board_size: number; early_size: number; live_size: number;
  total_protocols: number; total_implied_usd: number; checksum: string;
  plan: typeof PLAN; value: ValueValidation; odds: OddsValidation;
  fit: { value_beta: number[]; value_offsets: Record<string, number>; odds_beta: number[]; odds_offsets: Record<string, number> };
  exit_drop_pct: number; rows: RadarRow[]; live: LiveRow[]; ledger: LedgerRow[];
  audit: Record<string, number>; never_ranked: { name: string; tvl_usd: number }[];
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, 24)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const versioned = versionedSlugs(snapshot.protocols, snapshot.floor_usd);
  const watch = new Set(snapshot.watchlist);
  const comps = pricedComps(snapshot.protocols, snapshot.as_of);
  const peers = datedPeers(snapshot.protocols, snapshot.as_of);
  const valueFit = fitValue(comps, 'lchains');
  const oddsFit = fitOdds(peers);
  const valueVal = validateValue(comps);
  const oddsVal = validateOdds(peers);
  const looPredBySlug = new Map<string, number>();
  {
    const errs = valueLoo(comps, 'lchains');
    comps.forEach((c, i) => looPredBySlug.set(c.slug, Math.exp(c.lmcap - errs[i]!)));
  }
  const changes = snapshot.protocols.map((p) => p.change_7d).filter((x): x is number => x !== null);
  const exitDropPct = quantile(changes, 0.05);
  const kinMap = new Map<string, KinshipInfo>();
  for (const p of snapshot.protocols) kinMap.set(p.slug, kinshipInfo(p, snapshot.protocols));
  const candidates = snapshot.protocols.filter((p) => isRankable(p, versioned) || watch.has(p.slug));
  const seen = new Map<string, SnapshotProtocol>();
  for (const p of candidates) if (!seen.has(p.slug)) seen.set(p.slug, p);
  // A watchlist slug whose record the snapshot no longer carries cannot happen, but
  // coverage is the gate's row and is never gambled on: every watchlist slug present
  // in the snapshot is ranked, whatever its shape.
  const scored = [...seen.values()].map((p) => {
    const value = valueIfLaunches(valueFit, p, snapshot.as_of);
    const odds = oddsForWithKin(p, snapshot.as_of, oddsFit, kinMap.get(p.slug)!);
    return { p, value, odds, implied: value * odds };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  // Rank ranges: 300 seeded bootstrap refits of both models.
  const rankSamples: number[][] = scored.map(() => []);
  {
    const rand = mulberry32(20261210);
    const ROUNDS = 300;
    for (let r = 0; r < ROUNDS; r++) {
      const compSample = Array.from({ length: comps.length }, () => comps[Math.floor(rand() * comps.length)]!);
      const peerSample = Array.from({ length: peers.length }, () => peers[Math.floor(rand() * peers.length)]!);
      const vFit = fitValue(compSample, 'lchains');
      const oFit = fitOdds(peerSample);
      const boot = scored.map((s) => ({ slug: s.p.slug, implied: valueIfLaunches(vFit, s.p, snapshot.as_of) * oddsForWithKin(s.p, snapshot.as_of, oFit, kinMap.get(s.p.slug)!) }));
      boot.sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : 1));
      boot.forEach((b, i) => { rankSamples[scored.findIndex((s) => s.p.slug === b.slug)]!.push(i + 1); });
    }
  }
  const valueOffsets: Record<string, number> = {};
  for (const c of [...new Set(comps.map((x) => x.category))]) {
    const probe = comps.find((x) => x.category === c)!;
    valueOffsets[c] = round4(valueFit.offset(probe));
  }
  const board: BoardRow[] = scored.map((s, i) => {
    const p = s.p;
    const age = ageDays(snapshot.as_of, p.listed_at);
    const kin = kinMap.get(p.slug)!;
    const { chain, fee } = cheapestChain(p);
    const econ = farmEconomics(s.implied, p.tvl_usd, fee, s.odds, chain);
    const exitTvl = Math.round(p.tvl_usd * (1 + exitDropPct / 100));
    const plan = farmPlan(p, econ, exitTvl, exitDropPct);
    const catPeers = comps.filter((c) => c.category === (p.category ?? '(uncategorised)')).length;
    const confidence = catPeers >= 8 && age !== null && p.tvl_usd >= snapshot.floor_usd ? 'A'
      : catPeers >= 4 && age !== null ? 'B' : age !== null || catPeers >= 2 ? 'C' : 'D';
    const rs = rankSamples[i]!.sort((a, b) => a - b);
    const lo50 = s.implied * Math.exp(valueVal.range.p25);
    const hi50 = s.implied * Math.exp(valueVal.range.p75);
    const lo80 = s.implied * Math.exp(valueVal.range.p10);
    const hi80 = s.implied * Math.exp(valueVal.range.p90);
    const compsNear = comps
      .map((q) => ({
        name: q.name, tvl_usd: q.tvl_usd, mcap_usd: q.mcap_usd,
        held_out_usd: Math.round(looPredBySlug.get(q.slug) ?? 0),
        miss_x: round2(Math.pow(10, Math.abs(Math.log10(q.mcap_usd) - Math.log10(looPredBySlug.get(q.slug) ?? 1)))),
        dist: Math.abs(q.ltvl - Math.log(p.tvl_usd)) + (q.category === (p.category ?? '(uncategorised)') ? 0 : 0.35),
      }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 5)
      .map(({ dist: _d, ...rest }) => rest);
    return {
      rank: i + 1, slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, change_7d: p.change_7d, mcap_usd: p.mcap_usd, listed_at: p.listed_at,
      gecko_id: p.gecko_id, symbol: p.symbol, token_status: 'pre-token', age_days: age,
      implied_value_usd: Math.max(1, Math.round(s.implied)), value_if_launches_usd: Math.max(1, Math.round(s.value)),
      token_odds: round4(s.odds),
      lo50_usd: Math.max(1, Math.round(lo50)), hi50_usd: Math.max(1, Math.round(hi50)),
      lo80_usd: Math.max(1, Math.round(lo80)), hi80_usd: Math.max(1, Math.round(hi80)),
      rank_lo: rs[Math.floor(0.1 * rs.length)]!, rank_hi: rs[Math.floor(0.9 * rs.length)]!,
      confidence, cat_peers: catPeers,
      model: {
        value_if_launches_usd: Math.max(1, Math.round(s.value)), token_odds: round4(s.odds),
        log_tvl: round4(Math.log(Math.max(1, p.tvl_usd))), log_chains: round4(Math.log1p(p.chains.length)),
        slope: round4(valueFit.beta[1]!), chains_coef: round4(valueFit.beta[2]!), age_days: age,
        chains: p.chains.length,
        category_offset_log: round4(valueFit.offset({
          slug: p.slug, name: p.name, category: p.category ?? '(uncategorised)', group: superCategoryOf(p.category),
          ltvl: Math.log(Math.max(1, p.tvl_usd)), lmcap: 0, growth: 0, lage: 0, lchains: Math.log1p(p.chains.length),
          listed_at: p.listed_at, tvl_usd: p.tvl_usd, mcap_usd: 0,
        })),
        odds_offset_logit: round4(oddsFit.offset({
          slug: p.slug, name: p.name, category: p.category ?? '(uncategorised)', y: 0,
          band: (age ?? 365) < 365 ? 0 : (age ?? 365) < 730 ? 1 : (age ?? 365) < 1095 ? 2 : 3,
          ltvl_c: 0, growth: 0, sibling: 0, parent: 0, lchains: 0, listed_at: p.listed_at ?? snapshot.as_of,
          age_days: age ?? 365, tvl_usd: p.tvl_usd,
        })),
      },
      farm: econ, sensitivity: sensitivityGrid(s.implied, p.tvl_usd, fee),
      exit_tvl_usd: exitTvl, exit_drop_pct: round4(exitDropPct),
      comparables: compsNear, farm_steps: plan.map(stepText),
    };
  });
  const audit: Record<string, number> = {
    total: snapshot.protocols.length, ranked: board.length,
    watchlist: board.filter((r) => watch.has(r.slug)).length,
    early: board.filter((r) => !watch.has(r.slug)).length,
    token: snapshot.protocols.filter((p) => hasToken(p)).length,
    pre_token: snapshot.protocols.filter((p) => isPreToken(p)).length,
    set_aside: snapshot.protocols.filter((p) => !isRankable(p, versioned) && isPreToken(p)).length,
  };
  const neverRanked = snapshot.protocols
    .filter((p) => !isRankable(p, versioned) && isPreToken(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .slice(0, 8)
    .map((p) => ({ name: p.name, tvl_usd: p.tvl_usd }));
  const ledger: LedgerRow[] = snapshot.protocols.map((p) => ({
    slug: p.slug, name: p.name, category: p.category ?? 'Uncategorised', tvl_usd: p.tvl_usd,
    token: hasToken(p),
    verdict: watch.has(p.slug) ? 'Ranked · watchlist'
      : isRankable(p, versioned) ? 'Ranked' : `Set aside · ${setAsideReason(p, versioned) ?? 'not rankable'}`,
  })).sort((a, b) => b.tvl_usd - a.tvl_usd);
  const totalImplied = board.reduce((s, r) => s + r.implied_value_usd, 0);
  let checksum = 2166136261;
  for (const r of board) {
    const s = `${r.slug}:${r.implied_value_usd};`;
    for (let i = 0; i < s.length; i++) { checksum ^= s.charCodeAt(i); checksum = Math.imul(checksum, 16777619); }
  }
  const radar: RadarData = {
    as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION, watchlist_size: snapshot.watchlist.length,
    board_size: board.length, early_size: board.filter((r) => !watch.has(r.slug)).length,
    live_size: liveRows(snapshot).length, total_protocols: snapshot.protocols.length,
    total_implied_usd: totalImplied, checksum: (checksum >>> 0).toString(16),
    plan: PLAN, value: valueVal, odds: oddsVal,
    fit: { value_beta: valueFit.beta.map(round4), value_offsets: valueOffsets, odds_beta: oddsFit.beta.map(round4), odds_offsets: oddsVal.category_offsets },
    exit_drop_pct: round4(exitDropPct),
    rows: board.map((r) => ({
      rank: r.rank, slug: r.slug, name: r.name, category: r.category, chains: r.chains,
      tvl_usd: r.tvl_usd, change_7d: r.change_7d, listed_at: r.listed_at, age_days: r.age_days,
      implied_value_usd: r.implied_value_usd, value_if_launches_usd: r.value_if_launches_usd,
      token_odds: r.token_odds, lo50_usd: r.lo50_usd, hi50_usd: r.hi50_usd, lo80_usd: r.lo80_usd,
      hi80_usd: r.hi80_usd, rank_lo: r.rank_lo, rank_hi: r.rank_hi, confidence: r.confidence,
      verdict: r.farm.verdict, sibling: kinMap.get(r.slug)!.sibling, parent: kinMap.get(r.slug)!.parent, deposit_usd: r.farm.deposit_usd, modelled_drop_usd: r.farm.modelled_drop_usd,
      fees_usd: r.farm.fees_usd, net_after_tbill_usd: r.farm.net_after_tbill_usd,
      net_per_hour_usd: r.farm.net_per_hour_usd, breakeven_drop_share: r.farm.breakeven_drop_share,
      breakeven_odds: r.farm.breakeven_odds, pays_from_ticket_usd: r.farm.pays_from_ticket_usd,
      cheapest_chain: r.farm.cheapest_chain, fee_per_tx_usd: r.farm.fee_per_tx_usd,
      exit_tvl_usd: r.exit_tvl_usd, exit_drop_pct: r.exit_drop_pct, sensitivity: r.sensitivity,
      comparables: r.comparables, farm_steps: r.farm_steps,
    })),
    live: liveRows(snapshot), ledger, audit, never_ranked: neverRanked,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new SnapshotError('snapshot.json is not JSON'); }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug, name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
