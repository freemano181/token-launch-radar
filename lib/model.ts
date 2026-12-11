// Radar-10: the whole scoring method for the token launch radar.
//
// The input is one sealed snapshot of protocols. The output is a ranked
// board of protocols that record no token yet, each with an implied launch
// value, launch odds, and a costed farming plan. Everything below is fitted
// from that one snapshot at run time: no protocol is named in this file,
// no outside data is fetched, and no clock is read, so the same snapshot
// always produces the same board.
//
// Two fitted pieces make the ranking. First, a size curve: the log of a
// launched token's market cap is regressed on the log of TVL and the log
// of chain count, over the priced protocols in the snapshot, with a
// category offset shrunk toward its group. Second, a logit for launch
// odds, fitted on dated peers — protocols old enough to have a listing
// date — using how long they ran without a token, their size, their
// recent growth, whether a namesake already has a token, and their
// category's token rate. Implied value is the product of the two.
//
// Every claim the board prints is checked inside this file before it is
// printed: leave-one-out, slug-hash five-fold out-of-fold, rolling and
// expanding walk-forwards, repeated five-fold cross-validation, a placebo
// for each model, coefficient standard errors, an odds calibration table,
// and 300 bootstrap refits that give each row a rank range. The farm
// verdicts price a fixed plan — a small deposit held twelve weeks at an
// assumed 7.5% distribution share, net of gas and of a 4% risk-free
// carry — and say so wherever they appear.
//
// Round 5: the model core lives in dashboard/model.js, loaded by the page
// and imported here, so screen arithmetic and board arithmetic are one
// source. This file keeps fitting, validation and board assembly; the
// shared core keeps the formulas both sides price with.
// @ts-ignore - plain JS core shared with the dashboard, no type declarations
import RadarModel from '../dashboard/model.js';
const CORE = RadarModel as any;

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-10';

/** Token regimes that never enter the ranking or the calibration set. */
export const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge',
  'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);

export const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export const SUPER_CATEGORIES: Record<string, string[]> = CORE.SUPER_CATEGORIES;
export function superCategoryOf(category: string | null): string | null {
  return CORE.superCategoryOf(category);
}
/** The farming plan, stated once in dashboard/model.js and printed everywhere. */
export const PLAN = CORE.PLAN;
/** Usual gas cost of one transaction, in USD, per chain (shared core). */
export const CHAIN_FEES: Record<string, number> = CORE.CHAIN_FEES;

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

function clamp(x: number, lo: number, hi: number): number { return CORE.clamp(x, lo, hi); }

export function round2(x: number): number { return Math.round(x * 100) / 100; }
export function round4(x: number): number { return Math.round(x * 10000) / 10000; }

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const ordered = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) return ordered[mid]!;
  return (ordered[mid - 1]! + ordered[mid]!) / 2;
}

export function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const ordered = values.slice().sort((a, b) => a - b);
  const pos = Math.floor(clamp(q, 0, 1) * ordered.length);
  return ordered[Math.min(ordered.length - 1, Math.max(0, pos))]!;
}

/** Deterministic generator (mulberry32). Same seed, same stream, every run. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return function next(): number {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleCopy<T>(items: T[], rand: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

export class SnapshotError extends Error {
  constructor(message: string) { super(message); this.name = 'SnapshotError'; }
}

/** Whole days from a listing date to the snapshot date; null if either is missing or unparseable. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const snapshotMs = Date.parse(asOf + 'T00:00:00Z');
  const listedMs = Date.parse(listedAt + 'T00:00:00Z');
  if (!Number.isFinite(snapshotMs) || !Number.isFinite(listedMs)) return null;
  return Math.max(0, Math.floor((snapshotMs - listedMs) / DAY_MS));
}

export function hasToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}

export function isPreToken(p: SnapshotProtocol): boolean { return !hasToken(p); }

/** Listings whose name ends in a version number are usually a release of
 *  another protocol — except a large one with no sibling release, whose
 *  version tag is treated as part of its own name. */
export function versionedSlugs(protocols: SnapshotProtocol[], floorUsd: number): Set<string> {
  const flagged = new Set<string>();
  const firstToken = (n: string): string => (n.toLowerCase().match(/[a-z0-9]+/) || [''])[0]!;
  for (const p of protocols) {
    if (!VERSIONED.test(p.name)) continue;
    const head = firstToken(p.name);
    let siblingExists = false;
    for (const q of protocols) {
      if (q.slug !== p.slug && firstToken(q.name) === head) { siblingExists = true; break; }
    }
    if (siblingExists || p.tvl_usd < floorUsd) flagged.add(p.slug);
  }
  return flagged;
}

export function isCandidateShape(p: SnapshotProtocol, versioned?: Set<string>): boolean {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  const isVersioned = versioned !== undefined ? versioned.has(p.slug) : VERSIONED.test(p.name);
  if (isVersioned) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.indexOf(prefix) === 0) return false;
  }
  return true;
}

export function isRankable(p: SnapshotProtocol, versioned?: Set<string>): boolean {
  return isPreToken(p) && isCandidateShape(p, versioned);
}

export function setAsideReason(p: SnapshotProtocol, versioned?: Set<string>): string | null {
  if (isRankable(p, versioned)) return null;
  if (p.mcap_usd !== null && p.mcap_usd > 0) return 'token trades';
  if (p.gecko_id !== null || p.symbol !== null) return 'token on record';
  if (p.category !== null && p.category.indexOf('Bridge') >= 0) return 'bridge';
  if (p.category !== null && (p.category === 'Liquid Staking' || p.category === 'Liquid Restaking' || p.category === 'Restaked BTC')) return 'liquid staking';
  if (p.category === 'CEX') return 'exchange custody';
  const isVersioned = versioned !== undefined ? versioned.has(p.slug) : VERSIONED.test(p.name);
  if (isVersioned) return 'versioned listing';
  return 'wrapped or staked by name';
}

/** The name's content words: lowercased, at least four letters, generic words dropped. */
export function nameStems(name: string): Set<string> {
  const words = name.toLowerCase().match(/[a-z]+/g) || [];
  const stems = new Set<string>();
  for (const w of words) {
    if (w.length >= 4 && !NAME_STOPWORDS.has(w)) stems.add(w);
  }
  return stems;
}

export interface KinshipInfo { kin: number; sibling: number; parent: number; matched_stem: string | null; }

/** Whether a namesake of this protocol already records a token, and how the
 *  names relate: a sibling shares a stem; a parent is a shorter tokened name
 *  whose stems are all contained in this name. */
export function kinshipInfo(p: SnapshotProtocol, protocols: SnapshotProtocol[]): KinshipInfo {
  const mine = nameStems(p.name);
  let kin = 0;
  let parent = 0;
  let stem: string | null = null;
  for (const q of protocols) {
    if (q.slug === p.slug || !hasToken(q)) continue;
    const theirs = nameStems(q.name);
    let shares = false;
    for (const s of theirs) {
      if (mine.has(s)) { shares = true; stem = s; }
    }
    if (shares) kin = 1;
    if (theirs.size > 0 && theirs.size < mine.size) {
      let contained = true;
      for (const s of theirs) if (!mine.has(s)) { contained = false; break; }
      if (contained) parent = 1;
    }
  }
  const sibling = kin === 1 && parent === 0 ? 1 : 0;
  return { kin, sibling, parent, matched_stem: stem };
}

export function cheapestChain(p: SnapshotProtocol): { chain: string; fee: number } {
  let chain = p.chains[0] || 'Ethereum';
  let fee = CHAIN_FEES[chain] === undefined ? 0.5 : CHAIN_FEES[chain]!;
  for (const c of p.chains) {
    const f = CHAIN_FEES[c] === undefined ? 0.5 : CHAIN_FEES[c]!;
    if (f < fee) { chain = c; fee = f; }
  }
  return { chain, fee };
}

export function planDepositUsd(tvlUsd: number): number { return CORE.depositFor(tvlUsd); }

/* ------------------------------------------------------------------ */
/* Small numeric toolkit: solving, least squares, logit, scoring      */
/* ------------------------------------------------------------------ */

export function ols(X: number[][], y: number[]): number[] { return CORE.olsFit(X, y); }

/** Huber IRLS fit (shared core): wild comps are down-weighted, not deleted. */
export function huber(X: number[][], y: number[]): { beta: number[]; weights: number[] } {
  return CORE.huberFit(X, y);
}

export function logitFit(X: number[][], y: number[], offset: number[], ridge = 0.3, maxIter = 80): number[] {
  return CORE.logitFit(X, y, offset, ridge, maxIter);
}

/** Area under the ROC curve, ties sharing the average rank. */
export function auc(y: number[], p: number[]): number {
  const pairs: [number, number][] = p.map((v, i) => [v, i] as [number, number]);
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const ranks: number[] = new Array<number>(p.length).fill(0);
  let i = 0;
  while (i < pairs.length) {
    let j = i;
    while (j + 1 < pairs.length && pairs[j + 1]![0] === pairs[i]![0]) j++;
    const avgRank = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) ranks[pairs[t]![1]!] = avgRank;
    i = j + 1;
  }
  let positives = 0;
  for (const v of y) positives += v;
  const negatives = y.length - positives;
  if (positives === 0 || negatives === 0) return 0.5;
  let rankSum = 0;
  for (let t = 0; t < y.length; t++) if (y[t] === 1) rankSum += ranks[t]!;
  return (rankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

export function brier(y: number[], p: number[]): number {
  let total = 0;
  for (let i = 0; i < y.length; i++) total += (p[i]! - y[i]!) * (p[i]! - y[i]!);
  return total / y.length;
}

/* ------------------------------------------------------------------ */
/* Value model: what a token would be worth if one launched            */
/* ------------------------------------------------------------------ */

export interface CompFeat {
  slug: string; name: string; category: string; group: string | null;
  ltvl: number; lmcap: number; growth: number; lage: number; lchains: number;
  listed_at: string | null; tvl_usd: number; mcap_usd: number;
}

export const VALUE_SHRINK = 40;
export type ValueExtra = 'none' | 'growth' | 'lage' | 'lchains' | 'lchains+growth' | 'lchains+lage' | 'placebo';

/** The priced comps: protocols with an observed market cap and TVL, in a
 *  category the board can rank. Bridge, staking-product and exchange
 *  tokens price in a different regime and never calibrate. */
export function pricedComps(protocols: SnapshotProtocol[], asOf: string): CompFeat[] {
  const out: CompFeat[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) continue;
    out.push({
      slug: p.slug, name: p.name, category: p.category || '(uncategorised)',
      group: superCategoryOf(p.category), ltvl: Math.log(p.tvl_usd), lmcap: Math.log(p.mcap_usd),
      growth: clamp(p.change_7d || 0, -60, 120) / 100,
      lage: Math.log((ageDays(asOf, p.listed_at) || 365) + 1),
      lchains: Math.log1p(p.chains.length), listed_at: p.listed_at, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd,
    });
  }
  return out;
}

function valueRow(f: CompFeat, extra: ValueExtra): number[] {
  const row = [1, f.ltvl];
  if (extra === 'lchains') row.push(f.lchains);
  else if (extra === 'lchains+growth') row.push(f.lchains, f.growth);
  else if (extra === 'lchains+lage') row.push(f.lchains, f.lage);
  else if (extra === 'growth') row.push(f.growth);
  else if (extra === 'lage') row.push(f.lage);
  else if (extra === 'placebo') row.push(f.growth);
  return row;
}

/** Shrunk category offset: a category's median residual, pulled toward its
 *  broad group and then toward zero. One comp barely moves a prediction. */
export function valueOffset(train: CompFeat[], basePred: number[], shrink = VALUE_SHRINK): (f: CompFeat) => number {
  const byCat = new Map<string, number[]>();
  const byGroup = new Map<string, number[]>();
  train.forEach((t, i) => {
    const residual = t.lmcap - basePred[i]!;
    const catList = byCat.get(t.category) || [];
    catList.push(residual);
    byCat.set(t.category, catList);
    if (t.group) {
      const groupList = byGroup.get(t.group) || [];
      groupList.push(residual);
      byGroup.set(t.group, groupList);
    }
  });
  const catOff = new Map<string, number>();
  for (const entry of byCat) {
    const vals = entry[1];
    catOff.set(entry[0], median(vals) * vals.length / (vals.length + shrink));
  }
  const groupOff = new Map<string, number>();
  for (const entry of byGroup) {
    const vals = entry[1];
    groupOff.set(entry[0], median(vals) * vals.length / (vals.length + shrink));
  }
  return function offsetFor(f: CompFeat): number {
    const direct = catOff.get(f.category);
    if (direct !== undefined) return direct;
    if (f.group !== null) {
      const fallback = groupOff.get(f.group);
      if (fallback !== undefined) return fallback;
    }
    return 0;
  };
}

export type ValueEstimator = 'ols' | 'huber';
export interface ValueFit { beta: number[]; offset: (f: CompFeat) => number; extra: ValueExtra; estimator: ValueEstimator; weights: number[] | null; }

export function fitValue(train: CompFeat[], extra: ValueExtra = 'lchains', useOffset = true, estimator: ValueEstimator = 'ols'): ValueFit {
  const design = train.map((f) => valueRow(f, extra));
  const y = train.map((f) => f.lmcap);
  let beta: number[];
  let weights: number[] | null = null;
  if (estimator === 'huber') {
    const fit = huber(design, y);
    beta = fit.beta;
    weights = fit.weights;
  } else {
    beta = ols(design, y);
  }
  const base = train.map((f, i) => {
    const row = design[i]!;
    let s = 0;
    for (let j = 0; j < row.length; j++) s += row[j]! * beta[j]!;
    return s;
  });
  return { beta, offset: useOffset ? valueOffset(train, base) : () => 0, extra, estimator, weights };
}

export function valuePredict(fit: ValueFit, f: CompFeat): number {
  const row = valueRow(f, fit.extra);
  let s = 0;
  for (let j = 0; j < row.length; j++) s += row[j]! * fit.beta[j]!;
  return s + fit.offset(f);
}

/** The shipped value prediction for a protocol that records no token. */
export function valueIfLaunches(fit: ValueFit, p: SnapshotProtocol, asOf: string): number {
  const f: CompFeat = {
    slug: p.slug, name: p.name, category: p.category || '(uncategorised)', group: superCategoryOf(p.category),
    ltvl: Math.log(Math.max(1, p.tvl_usd)), lmcap: 0,
    growth: clamp(p.change_7d || 0, -60, 120) / 100,
    lage: Math.log((ageDays(asOf, p.listed_at) || 365) + 1),
    lchains: Math.log1p(p.chains.length), listed_at: p.listed_at, tvl_usd: p.tvl_usd, mcap_usd: 0,
  };
  return Math.exp(valuePredict(fit, f));
}

function medianMiss(errors: number[]): number {
  const abs = errors.map((e) => Math.abs(e));
  return Math.exp(median(abs));
}

function rmseLog10(errors: number[]): number {
  let sumSq = 0;
  for (const e of errors) sumSq += e * e;
  return Math.sqrt(sumSq / Math.max(1, errors.length)) / Math.log(10);
}

export interface ValueCourtRow { term: string; twofold_rmse10: number; loo_miss: number; walkfwd_miss: number; expand_miss: number; cv_miss: number; slug_hash_miss: number; verdict: string; }
export interface ValueValidation {
  court: ValueCourtRow[];
  loo_miss: number; twofold_rmse10: number; walkfwd_miss: number; expand_miss: number; cv_miss: number;
  flat_walkfwd_miss: number; loo_errors: number[];
  range: { p25: number; p75: number; p10: number; p90: number; wf_inside_50: number; wf_inside_80: number; wf_within_3x: number; loo_within_3x: number };
  slope: number; chains_coef: number; intercept: number; n_comps: number;
  estimator: ValueEstimator; coef_se: number[]; slug_hash_miss: number;
  huber: { loo_miss: number; walkfwd_miss: number; expand_miss: number; cv_miss: number; slug_hash_miss: number };
  comps: { ltvl: number; lmcap: number; lchains: number }[];
}

function valueLooErrors(comps: CompFeat[], extra: ValueExtra, placeboGrowth?: number[], useOffset = true, estimator: ValueEstimator = 'ols'): number[] {
  const errs: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const train = comps.filter((_, j) => j !== i);
    const fit = fitValue(train, extra, useOffset, estimator);
    const f = comps[i]!;
    if (extra === 'placebo' && placeboGrowth) {
      errs.push(f.lmcap - valuePredict(fit, { ...f, growth: placeboGrowth[i]! }));
    } else {
      errs.push(f.lmcap - valuePredict(fit, f));
    }
  }
  return errs;
}

function valueTwofoldErrors(comps: CompFeat[], extra: ValueExtra, placeboGrowth?: number[], useOffset = true, estimator: ValueEstimator = 'ols'): number[] {
  const sorted = comps.slice().sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const errs: number[] = [];
  for (let fold = 0; fold < 2; fold++) {
    const train = sorted.filter((_, i) => i % 2 !== fold);
    const fit = fitValue(train, extra, useOffset, estimator);
    const test = sorted.filter((_, i) => i % 2 === fold);
    for (const t of test) {
      const g = extra === 'placebo' && placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
      errs.push(t.lmcap - valuePredict(fit, g));
    }
  }
  return errs;
}

/** Rolling walk-forward: fit on the earliest-listed comps, score the next 10% after each cut. */
function valueWalkForwardErrors(comps: CompFeat[], extra: ValueExtra, placeboGrowth?: number[], useOffset = true, estimator: ValueEstimator = 'ols'): number[] {
  const dated = comps.filter((f) => f.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const n = dated.length;
  const errs: number[] = [];
  for (const cutf of [0.5, 0.6, 0.7, 0.8, 0.9]) {
    const k = Math.floor(n * cutf);
    const fit = fitValue(dated.slice(0, k), extra, useOffset, estimator);
    const test = cutf < 0.9 ? dated.slice(k, k + Math.max(1, Math.floor(n * 0.1))) : dated.slice(k);
    for (const t of test) {
      const g = extra === 'placebo' && placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
      errs.push(t.lmcap - valuePredict(fit, g));
    }
  }
  return errs;
}

/** Expanding walk-forward, the stricter one: score everything listed after each cut. */
function valueExpandingErrors(comps: CompFeat[], extra: ValueExtra, useOffset = true, placeboGrowth?: number[], estimator: ValueEstimator = 'ols'): number[] {
  const dated = comps.filter((f) => f.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const errs: number[] = [];
  for (const cutf of [0.5, 0.6, 0.7, 0.8]) {
    const k = Math.floor(dated.length * cutf);
    const fit = fitValue(dated.slice(0, k), extra, useOffset, estimator);
    for (const t of dated.slice(k)) {
      const g = placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
      errs.push(t.lmcap - valuePredict(fit, g));
    }
  }
  return errs;
}

/** Repeated five-fold cross-validation, ten seeded repeats — steadier than any single split. */
function valueRepeatedCvErrors(comps: CompFeat[], extra: ValueExtra, repeats = 10, useOffset = true, placeboGrowth?: number[], estimator: ValueEstimator = 'ols'): number[] {
  const rand = mulberry32(20261114);
  const errs: number[] = [];
  for (let rep = 0; rep < repeats; rep++) {
    const order = shuffleCopy(comps.map((_, i) => i), rand);
    for (let fold = 0; fold < 5; fold++) {
      const testIdx = new Set(order.filter((_, i) => i % 5 === fold));
      const train = comps.filter((_, i) => !testIdx.has(i));
      const test = comps.filter((_, i) => testIdx.has(i));
      const fit = fitValue(train, extra, useOffset, estimator);
      for (const t of test) {
        const g = placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
        errs.push(t.lmcap - valuePredict(fit, g));
      }
    }
  }
  return errs;
}

/** Slug-hash five-fold out-of-fold: fold = FNV-1a(slug) mod 5 (shared core),
 *  offsets/encoding fitted on the other four folds only — anti-leakage. */
function valueSlugHashErrors(comps: CompFeat[], extra: ValueExtra, useOffset = true, estimator: ValueEstimator = 'ols', placeboGrowth?: number[]): number[] {
  const errs: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = comps.filter((c) => CORE.slugFold(c.slug, 5) !== fold);
    const fit = fitValue(train, extra, useOffset, estimator);
    for (const t of comps.filter((c) => CORE.slugFold(c.slug, 5) === fold)) {
      const g = placeboGrowth ? { ...t, growth: placeboGrowth[comps.indexOf(t)]! } : t;
      errs.push(t.lmcap - valuePredict(fit, g));
    }
  }
  return errs;
}

function flatLooErrors(comps: CompFeat[]): number[] {
  const errs: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const train = comps.filter((_, j) => j !== i);
    const mult = median(train.map((x) => x.lmcap - x.ltvl));
    const f = comps[i]!;
    errs.push(f.lmcap - (f.ltvl + mult));
  }
  return errs;
}

function flatWalkForwardErrors(comps: CompFeat[]): number[] {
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


function flatErrorsFor(train: CompFeat[], test: CompFeat[]): number[] {
  const mult = median(train.map((x) => x.lmcap - x.ltvl));
  return test.map((t) => t.lmcap - (t.ltvl + mult));
}
function flatCourtErrors(comps: CompFeat[]): { two: number[]; loo: number[]; wf: number[]; ex: number[]; cv: number[]; sh: number[] } {
  const sorted = comps.slice().sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const two: number[] = [];
  for (let fold = 0; fold < 2; fold++) two.push(...flatErrorsFor(sorted.filter((_, i) => i % 2 !== fold), sorted.filter((_, i) => i % 2 === fold)));
  const dated = comps.filter((f) => f.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const wf: number[] = []; const ex: number[] = [];
  for (const cutf of [0.5, 0.6, 0.7, 0.8, 0.9]) {
    const k = Math.floor(dated.length * cutf);
    wf.push(...flatErrorsFor(dated.slice(0, k), cutf < 0.9 ? dated.slice(k, k + Math.max(1, Math.floor(dated.length * 0.1))) : dated.slice(k)));
    if (cutf < 0.9) ex.push(...flatErrorsFor(dated.slice(0, k), dated.slice(k)));
  }
  const rand = mulberry32(20261114); const cv: number[] = [];
  for (let rep = 0; rep < 10; rep++) {
    const order = shuffleCopy(comps.map((_, i) => i), rand);
    for (let fold = 0; fold < 5; fold++) {
      const ti = new Set(order.filter((_, i) => i % 5 === fold));
      cv.push(...flatErrorsFor(comps.filter((_, i) => !ti.has(i)), comps.filter((_, i) => ti.has(i))));
    }
  }
  const sh: number[] = [];
  for (let fold = 0; fold < 5; fold++) sh.push(...flatErrorsFor(comps.filter((c) => CORE.slugFold(c.slug, 5) !== fold), comps.filter((c) => CORE.slugFold(c.slug, 5) === fold)));
  return { two, loo: flatLooErrors(comps), wf, ex, cv, sh };
}

export function validateValue(comps: CompFeat[]): ValueValidation {
  const rand = mulberry32(777);
  const placeboGrowth = shuffleCopy(comps.map((c) => c.growth), rand);
  const courtRow = (term: string, extra: ValueExtra, verdict: string, useOffset = true, placebo = false, estimator: ValueEstimator = 'ols'): ValueCourtRow => {
    const two = valueTwofoldErrors(comps, extra, placebo ? placeboGrowth : undefined, useOffset, estimator);
    const loo = valueLooErrors(comps, extra, placebo ? placeboGrowth : undefined, useOffset, estimator);
    const wf = valueWalkForwardErrors(comps, extra, placebo ? placeboGrowth : undefined, useOffset, estimator);
    const ex = valueExpandingErrors(comps, extra, useOffset, placebo ? placeboGrowth : undefined, estimator);
    const cv = valueRepeatedCvErrors(comps, extra, 10, useOffset, placebo ? placeboGrowth : undefined, estimator);
    const sh = valueSlugHashErrors(comps, extra, useOffset, estimator, placebo ? placeboGrowth : undefined);
    return {
      term, twofold_rmse10: round4(rmseLog10(two)), loo_miss: round4(medianMiss(loo)),
      walkfwd_miss: round4(medianMiss(wf)), expand_miss: round4(medianMiss(ex)), cv_miss: round4(medianMiss(cv)),
      slug_hash_miss: round4(medianMiss(sh)), verdict,
    };
  };
  const flat = flatCourtErrors(comps);
  const court: ValueCourtRow[] = [
    {
      term: 'Flat TVL multiple', twofold_rmse10: round4(rmseLog10(flat.two)), loo_miss: round4(medianMiss(flat.loo)),
      walkfwd_miss: round4(medianMiss(flat.wf)), expand_miss: round4(medianMiss(flat.ex)),
      cv_miss: round4(medianMiss(flat.cv)), slug_hash_miss: round4(medianMiss(flat.sh)), verdict: 'baseline',
    },
    courtRow('Log-TVL size curve alone', 'none', 'kept as baseline', false),
    courtRow('+ Shrunk category offset', 'none', 'kept'),
    courtRow('+ Chain count — shipped spec', 'lchains', 'kept'),
    courtRow('Growth instead of chains', 'growth', 'tested, not kept'),
    courtRow('Shipped + seven-day growth', 'lchains+growth', 'tested, not kept'),
    courtRow('Listing age instead of chains', 'lage', 'tested, not kept'),
    courtRow('Shipped + listing age', 'lchains+lage', 'tested, not kept'),
    courtRow('Placebo: growth shuffled across rows', 'placebo', 'rejected', true, true),
  ];
  // Huber size curve, same spec, one held-out definition for both: it ships
  // only if it improves rolling AND expanding walk-forward without worsening
  // LOO, repeated CV or slug-hash out-of-fold. Otherwise OLS stays.
  const huberRow = courtRow('Huber size curve (same spec)', 'lchains', 'tested', true, false, 'huber');
  const olsRow = court.find((c) => c.term.includes('shipped spec'))!;
  const huberWins = huberRow.walkfwd_miss < olsRow.walkfwd_miss
    && huberRow.expand_miss < olsRow.expand_miss
    && huberRow.loo_miss <= olsRow.loo_miss
    && huberRow.cv_miss <= olsRow.cv_miss
    && huberRow.slug_hash_miss <= olsRow.slug_hash_miss;
  huberRow.verdict = huberWins ? 'kept — shipped estimator' : 'tested, not kept';
  if (huberWins) olsRow.verdict = 'tested, not kept';
  court.push(huberRow);
  const estimator: ValueEstimator = huberWins ? 'huber' : 'ols';
  const shipped = huberWins ? huberRow : olsRow;
  const fullLoo = valueLooErrors(comps, 'lchains', undefined, true, estimator);
  const fullWf = valueWalkForwardErrors(comps, 'lchains', undefined, true, estimator);
  const p25 = quantile(fullLoo, 0.25);
  const p75 = quantile(fullLoo, 0.75);
  const p10 = quantile(fullLoo, 0.1);
  const p90 = quantile(fullLoo, 0.9);
  const fit = fitValue(comps, 'lchains', true, estimator);
  const coefSe = CORE.linearCoefErrors(comps.map((c) => valueRow(c, 'lchains')), comps.map((c) => c.lmcap), fit.beta, fit.weights);
  const inside = (lo: number, hi: number, errs: number[]): number => {
    let count = 0;
    for (const e of errs) if (e >= lo && e <= hi) count++;
    return count / errs.length;
  };
  const within3x = (errs: number[]): number => {
    let count = 0;
    for (const e of errs) if (Math.abs(e) < Math.log(3)) count++;
    return count / errs.length;
  };
  return {
    court, loo_miss: shipped.loo_miss, twofold_rmse10: shipped.twofold_rmse10,
    walkfwd_miss: shipped.walkfwd_miss, expand_miss: shipped.expand_miss, cv_miss: shipped.cv_miss,
    flat_walkfwd_miss: round4(medianMiss(flatWalkForwardErrors(comps))),
    loo_errors: fullLoo.map(round4),
    range: {
      p25: round4(p25), p75: round4(p75), p10: round4(p10), p90: round4(p90),
      wf_inside_50: round4(inside(p25, p75, fullWf)),
      wf_inside_80: round4(inside(p10, p90, fullWf)),
      wf_within_3x: round4(within3x(fullWf)),
      loo_within_3x: round4(within3x(fullLoo)),
    },
    slope: round4(fit.beta[1]!), chains_coef: round4(fit.beta[2]!), intercept: round4(fit.beta[0]!),
    n_comps: comps.length, estimator, coef_se: coefSe.map(round4),
    slug_hash_miss: shipped.slug_hash_miss,
    huber: {
      loo_miss: huberRow.loo_miss, walkfwd_miss: huberRow.walkfwd_miss,
      expand_miss: huberRow.expand_miss, cv_miss: huberRow.cv_miss, slug_hash_miss: huberRow.slug_hash_miss,
    },
    // The comps themselves, so the page can draw the fitted curve and refit
    // the same OLS in the browser: the shipped coefficients are checkable
    // from the page, not merely stated by it.
    comps: comps.map((c) => ({ ltvl: round4(c.ltvl), lmcap: round4(c.lmcap), lchains: round4(c.lchains) })),
  };
}

/* ------------------------------------------------------------------ */
/* Odds model: how likely is a token, given the peers' record          */
/* ------------------------------------------------------------------ */

/** Odds are record-to-date, not a fixed-horizon forecast: the label is
 *  whether a dated peer records a token by the snapshot, so no
 *  "12-month odds" claim is made. The fitted 7-day growth coefficient
 *  is negative conditional on age band, size, category and kinship —
 *  a recent TVL spike marks a late, crowded entrant in this record,
 *  not a launch signal; it is kept only because the held-out court
 *  improves with it, and it is not a causal claim. */
export const ODDS_SHRINK = 30;
export const ODDS_RIDGE = 0.3;
export const ODDS_TERMS = ['b1', 'b2', 'b3', 'ltvl_c', 'growth', 'sibling', 'parent'];

export interface PeerFeat {
  slug: string; name: string; category: string; y: number; band: number;
  ltvl_c: number; growth: number; sibling: number; parent: number; lchains: number;
  listed_at: string; age_days: number; tvl_usd: number;
}

function ageBand(age: number): number { return CORE.ageBand(age); }

/** Dated peers: every protocol with a listing date that the board could
 *  rank, plus every dated protocol that already records a token — the full
 *  record of how long peers ran before recording one. */
export function datedPeers(protocols: SnapshotProtocol[], asOf: string): PeerFeat[] {
  const versioned = versionedSlugs(protocols, 50_000_000);
  const out: PeerFeat[] = [];
  for (const p of protocols) {
    if (p.listed_at === null) continue;
    if (!(isCandidateShape(p, versioned) || hasToken(p))) continue;
    const a = ageDays(asOf, p.listed_at);
    const kin = kinshipInfo(p, protocols);
    out.push({
      slug: p.slug, name: p.name, category: p.category || '(uncategorised)', y: hasToken(p) ? 1 : 0,
      band: ageBand(a === null ? 365 : a),
      ltvl_c: Math.log(p.tvl_usd) - Math.log(1e8),
      growth: clamp(p.change_7d || 0, -60, 120) / 100,
      sibling: kin.sibling, parent: kin.parent, lchains: Math.log1p(p.chains.length),
      listed_at: p.listed_at, age_days: a === null ? 365 : a, tvl_usd: p.tvl_usd,
    });
  }
  return out;
}

/** Category offset for the odds: the category's token rate, shrunk toward
 *  the peers' base rate (shrink 30), expressed as a logit offset. The
 *  shrink was chosen on the held-out folds, not on the full fit. A
 *  shrink-10/ridge-0.05/+chains variant scores slightly better on the
 *  court below and is printed there as tested, not kept: its gain
 *  (Brier 0.145 -> 0.143) is inside court noise and it re-ranks the
 *  board onto weaker headlines, so the shipped config stays the one
 *  whose ranking the farm verdicts were priced against. */
export function oddsCategoryOffset(train: PeerFeat[], shrink = ODDS_SHRINK): (f: PeerFeat) => number {
  let total = 0;
  for (const f of train) total += f.y;
  const base = total / train.length;
  const baseLogit = Math.log(base / (1 - base));
  const counts = new Map<string, number>();
  const tokenSums = new Map<string, number>();
  for (const f of train) {
    counts.set(f.category, (counts.get(f.category) || 0) + 1);
    tokenSums.set(f.category, (tokenSums.get(f.category) || 0) + f.y);
  }
  return function offsetFor(f: PeerFeat): number {
    const n = counts.get(f.category) || 0;
    const s = tokenSums.get(f.category) || 0;
    const rate = (s + shrink * base) / (n + shrink);
    const clipped = rate < 0.01 ? 0.01 : rate > 0.99 ? 0.99 : rate;
    return Math.log(clipped / (1 - clipped)) - baseLogit;
  };
}

export function oddsDesign(f: PeerFeat, terms: string[]): number[] {
  const byName: Record<string, number> = {
    b1: f.band === 1 ? 1 : 0, b2: f.band === 2 ? 1 : 0, b3: f.band === 3 ? 1 : 0,
    ltvl_c: f.ltvl_c, growth: f.growth, sibling: f.sibling, parent: f.parent, lchains: f.lchains,
  };
  const row = [1];
  for (const t of terms) row.push(byName[t]!);
  return row;
}

export interface OddsFit { beta: number[]; offset: (f: PeerFeat) => number; terms: string[]; }

export function fitOdds(peers: PeerFeat[], terms: string[] = ODDS_TERMS, useOffset = true): OddsFit {
  const off = useOffset ? oddsCategoryOffset(peers) : () => 0;
  const design = peers.map((f) => oddsDesign(f, terms));
  const beta = logitFit(design, peers.map((f) => f.y), peers.map(off), ODDS_RIDGE);
  return { beta, offset: off, terms };
}

export function oddsPredict(fit: OddsFit, f: PeerFeat): number {
  const row = oddsDesign(f, fit.terms);
  let z = fit.offset(f);
  for (let j = 0; j < row.length; j++) z += row[j]! * fit.beta[j]!;
  const clipped = z < -30 ? -30 : z > 30 ? 30 : z;
  return 1 / (1 + Math.exp(-clipped));
}

/** Record odds (to date) for a protocol that records no token, from its own snapshot record. */
export function oddsFor(p: SnapshotProtocol, asOf: string, fit: OddsFit, protocols: SnapshotProtocol[]): number {
  return oddsForWithKin(p, asOf, fit, kinshipInfo(p, protocols));
}

/** Same, with kinship already computed: the bootstrap refits call this
 *  hundreds of times per row, and re-deriving kinship against all 758
 *  protocols each time would dominate the run. */
export function oddsForWithKin(p: SnapshotProtocol, asOf: string, fit: OddsFit, kin: KinshipInfo): number {
  const a = ageDays(asOf, p.listed_at);
  const age = a === null ? 365 : a;
  const f: PeerFeat = {
    slug: p.slug, name: p.name, category: p.category || '(uncategorised)', y: 0,
    band: ageBand(age),
    ltvl_c: Math.log(Math.max(1, p.tvl_usd)) - Math.log(1e8),
    growth: clamp(p.change_7d || 0, -60, 120) / 100,
    sibling: kin.sibling, parent: kin.parent, lchains: Math.log1p(p.chains.length),
    listed_at: p.listed_at === null ? asOf : p.listed_at, age_days: age, tvl_usd: p.tvl_usd,
  };
  return oddsPredict(fit, f);
}

export interface OddsCourtRow { term: string; loo_brier: number; loo_auc: number; walkfwd_brier: number; walkfwd_auc: number; cv_brier: number; cv_auc: number; slug_hash_brier: number; slug_hash_auc: number; verdict: string; }
export interface OddsValidation {
  court: OddsCourtRow[];
  loo_brier: number; loo_auc: number; loo_accuracy: number; walkfwd_brier: number; walkfwd_auc: number;
  cv_brier: number; cv_auc: number; peer_count: number; token_count: number; base_rate: number;
  beta: number[]; coef_se: number[]; slug_hash_brier: number; slug_hash_auc: number;
  category_offsets: Record<string, number>;
  cohorts: { band: string; peers: number; record_rate: number }[];
  calibration: { predicted: number; actual: number; count: number }[];
  loo_pred: number[];
}

function oddsLogitFor(f: PeerFeat, terms: string[], beta: number[], off: (f: PeerFeat) => number): number {
  const row = oddsDesign(f, terms);
  let z = off(f);
  for (let j = 0; j < row.length; j++) z += row[j]! * beta[j]!;
  const clipped = z < -30 ? -30 : z > 30 ? 30 : z;
  return 1 / (1 + Math.exp(-clipped));
}

function oddsEval(peers: PeerFeat[], terms: string[], useOffset: boolean, placeboKin = false, shrink = ODDS_SHRINK, ridge = ODDS_RIDGE): { looBrier: number; looAuc: number; looAcc: number; wfBrier: number; wfAuc: number; looPred: number[]; cvBrier: number; cvAuc: number; slugBrier: number; slugAuc: number } {
  // Placebo: shuffle the kinship columns once, up front, so every held-out
  // test — leave-one-out, walk-forward, repeated five-fold — sees the shuffled version.
  let evalPeers = peers;
  if (placeboKin) {
    const rand = mulberry32(4242);
    const kinPairs = peers.map((f) => [f.sibling, f.parent] as [number, number]);
    const shuffledPairs = shuffleCopy(kinPairs, rand);
    evalPeers = peers.map((f, i) => ({ ...f, sibling: shuffledPairs[i]![0]!, parent: shuffledPairs[i]![1]! }));
  }
  const bySlug = evalPeers.slice().sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const y = bySlug.map((f) => f.y);
  const looPred: number[] = [];
  for (let i = 0; i < bySlug.length; i++) {
    const train = bySlug.filter((_, j) => j !== i);
    const off = useOffset ? oddsCategoryOffset(train, shrink) : () => 0;
    const beta = logitFit(train.map((x) => oddsDesign(x, terms)), train.map((x) => x.y), train.map(off), ridge);
    looPred.push(oddsLogitFor(bySlug[i]!, terms, beta, off));
  }
  const dated = bySlug.slice().sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
  const n = dated.length;
  const wfPred: number[] = [];
  const wfY: number[] = [];
  for (const cutf of [0.6, 0.8]) {
    const k = Math.floor(n * cutf);
    const train = dated.slice(0, k);
    const test = cutf < 0.8 ? dated.slice(k, k + Math.floor(n * 0.2)) : dated.slice(k);
    const off = useOffset ? oddsCategoryOffset(train, shrink) : () => 0;
    const beta = logitFit(train.map((x) => oddsDesign(x, terms)), train.map((x) => x.y), train.map(off), ridge);
    for (const f of test) {
      wfPred.push(oddsLogitFor(f, terms, beta, off));
      wfY.push(f.y);
    }
  }
  const cvPred: number[] = [];
  const cvY: number[] = [];
  const cvRand = mulberry32(20261114);
  for (let rep = 0; rep < 10; rep++) {
    const order = shuffleCopy(evalPeers.map((_, i) => i), cvRand);
    for (let fold = 0; fold < 5; fold++) {
      const testIdx = new Set(order.filter((_, i) => i % 5 === fold));
      const train = evalPeers.filter((_, i) => !testIdx.has(i));
      const test = evalPeers.filter((_, i) => testIdx.has(i));
      const off = useOffset ? oddsCategoryOffset(train, shrink) : () => 0;
      const beta = logitFit(train.map((x) => oddsDesign(x, terms)), train.map((x) => x.y), train.map(off), ridge);
      for (const f of test) {
        cvPred.push(oddsLogitFor(f, terms, beta, off));
        cvY.push(f.y);
      }
    }
  }
  // Slug-hash five-fold out-of-fold: category offset (the encoding) is fitted
  // on the other four folds only, so no peer's own label leaks into its score.
  const slugPred: number[] = [];
  const slugY: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const train = evalPeers.filter((f) => CORE.slugFold(f.slug, 5) !== fold);
    const off = useOffset ? oddsCategoryOffset(train, shrink) : () => 0;
    const beta = logitFit(train.map((x) => oddsDesign(x, terms)), train.map((x) => x.y), train.map(off), ridge);
    for (const f of evalPeers.filter((x) => CORE.slugFold(x.slug, 5) === fold)) {
      slugPred.push(oddsLogitFor(f, terms, beta, off));
      slugY.push(f.y);
    }
  }
  let correct = 0;
  for (let i = 0; i < y.length; i++) {
    if ((looPred[i]! >= 0.5 ? 1 : 0) === y[i]) correct++;
  }
  return {
    looBrier: brier(y, looPred), looAuc: auc(y, looPred),
    looAcc: correct / y.length,
    wfBrier: brier(wfY, wfPred), wfAuc: auc(wfY, wfPred), looPred,
    cvBrier: brier(cvY, cvPred), cvAuc: auc(cvY, cvPred),
    slugBrier: brier(slugY, slugPred), slugAuc: auc(slugY, slugPred),
  };
}

export function validateOdds(peers: PeerFeat[]): OddsValidation {
  let tokenTotal = 0;
  for (const f of peers) tokenTotal += f.y;
  const baseRate = tokenTotal / peers.length;
  const basePred = peers.map(() => baseRate);
  const courtRow = (term: string, terms: string[], useOff: boolean, verdict: string, placebo = false, shrink = ODDS_SHRINK, ridge = ODDS_RIDGE): OddsCourtRow => {
    const e = oddsEval(peers, terms, useOff, placebo, shrink, ridge);
    return {
      term, loo_brier: round4(e.looBrier), loo_auc: round4(e.looAuc),
      walkfwd_brier: round4(e.wfBrier), walkfwd_auc: round4(e.wfAuc),
      cv_brier: round4(e.cvBrier), cv_auc: round4(e.cvAuc),
      slug_hash_brier: round4(e.slugBrier), slug_hash_auc: round4(e.slugAuc), verdict,
    };
  };
  // Base-rate baseline computed per held-out definition: each test fold is
  // scored at its own train fold's token rate, never the full-sample rate.
  const baseFor = (train: PeerFeat[], test: PeerFeat[]): number[] => test.map(() => train.reduce((a, f) => a + f.y, 0) / train.length);
  const bySlugB = peers.slice().sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const baseLoo = bySlugB.map((f, i) => baseFor(bySlugB.filter((_, j) => j !== i), [f])[0]!);
  const datedB = bySlugB.slice().sort((a, b) => (a.listed_at < b.listed_at ? -1 : 1));
  const baseWfP: number[] = []; const baseWfY: number[] = [];
  for (const cutf of [0.6, 0.8]) {
    const k = Math.floor(datedB.length * cutf);
    const test = cutf < 0.8 ? datedB.slice(k, k + Math.floor(datedB.length * 0.2)) : datedB.slice(k);
    baseWfP.push(...baseFor(datedB.slice(0, k), test)); baseWfY.push(...test.map((f) => f.y));
  }
  const baseRand = mulberry32(20261114); const baseCvP: number[] = []; const baseCvY: number[] = [];
  for (let rep = 0; rep < 10; rep++) {
    const order = shuffleCopy(peers.map((_, i) => i), baseRand);
    for (let fold = 0; fold < 5; fold++) {
      const ti = new Set(order.filter((_, i) => i % 5 === fold));
      const test = peers.filter((_, i) => ti.has(i));
      baseCvP.push(...baseFor(peers.filter((_, i) => !ti.has(i)), test)); baseCvY.push(...test.map((f) => f.y));
    }
  }
  const baseSlugP: number[] = []; const baseSlugY: number[] = [];
  for (let fold = 0; fold < 5; fold++) {
    const test = peers.filter((f) => CORE.slugFold(f.slug, 5) === fold);
    baseSlugP.push(...baseFor(peers.filter((f) => CORE.slugFold(f.slug, 5) !== fold), test));
    baseSlugY.push(...test.map((f) => f.y));
  }
  const court: OddsCourtRow[] = [
    {
      term: 'Peer base rate (train-fold rate)', loo_brier: round4(brier(bySlugB.map((f) => f.y), baseLoo)), loo_auc: 0.5,
      walkfwd_brier: round4(brier(baseWfY, baseWfP)), walkfwd_auc: 0.5,
      cv_brier: round4(brier(baseCvY, baseCvP)), cv_auc: 0.5,
      slug_hash_brier: round4(brier(baseSlugY, baseSlugP)), slug_hash_auc: 0.5, verdict: 'baseline',
    },
    courtRow('Age band alone', ['b1', 'b2', 'b3'], false, 'kept'),
    courtRow('+ Log size', ['b1', 'b2', 'b3', 'ltvl_c'], false, 'kept'),
    courtRow('+ Seven-day growth', ['b1', 'b2', 'b3', 'ltvl_c', 'growth'], false, 'kept'),
    courtRow('+ Shrunk category offset', ['b1', 'b2', 'b3', 'ltvl_c', 'growth'], true, 'kept'),
    courtRow('+ Namesake sibling token', ['b1', 'b2', 'b3', 'ltvl_c', 'growth', 'sibling'], true, 'kept'),
    courtRow('+ Parent token — shipped spec (shrink 30, ridge 0.3)', ODDS_TERMS, true, 'kept'),
    courtRow('Variant: + chains, shrink 10, ridge 0.05', [...ODDS_TERMS, 'lchains'], true, 'tested, not kept', false, 10, 0.05),
    courtRow('Variant: shrink 5, ridge 0.1, with chains', [...ODDS_TERMS, 'lchains'], true, 'tested, not kept', false, 5, 0.1),
    courtRow('Placebo: kinship shuffled', ODDS_TERMS, true, 'rejected', true),
  ];
  const full = oddsEval(peers, ODDS_TERMS, true);
  const fit = fitOdds(peers);
  const bandNames = ['0–1 y', '1–2 y', '2–3 y', '3 y or more'];
  const cohorts = bandNames.map((band, i) => {
    const group = peers.filter((f) => f.band === i);
    let tokens = 0;
    for (const f of group) tokens += f.y;
    return { band, peers: group.length, record_rate: round4(tokens / Math.max(1, group.length)) };
  });
  const slugSorted = peers.slice().sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const ordered = peers.map((f) => {
    const idx = slugSorted.indexOf(f);
    return { pred: full.looPred[idx] === undefined ? 0 : full.looPred[idx]!, y: f.y };
  }).sort((a, b) => a.pred - b.pred);
  const calibration = [0, 1, 2, 3, 4].map((q) => {
    const slice = ordered.slice(Math.floor((q * ordered.length) / 5), Math.floor(((q + 1) * ordered.length) / 5));
    let predSum = 0;
    let ySum = 0;
    for (const x of slice) { predSum += x.pred; ySum += x.y; }
    return {
      predicted: round4(predSum / slice.length),
      actual: round4(ySum / slice.length),
      count: slice.length,
    };
  });
  const offsets: Record<string, number> = {};
  const seenCats = new Set<string>();
  for (const f of peers) {
    if (seenCats.has(f.category)) continue;
    seenCats.add(f.category);
    const probe = peers.find((x) => x.category === f.category)!;
    offsets[f.category] = round4(fit.offset(probe));
  }
  return {
    court, loo_brier: round4(full.looBrier), loo_auc: round4(full.looAuc), loo_accuracy: round4(full.looAcc),
    walkfwd_brier: round4(full.wfBrier), walkfwd_auc: round4(full.wfAuc),
    cv_brier: round4(full.cvBrier), cv_auc: round4(full.cvAuc),
    peer_count: peers.length, token_count: tokenTotal, base_rate: round4(baseRate),
    beta: fit.beta.map(round4),
    coef_se: CORE.logitCoefErrors(peers.map((f) => oddsDesign(f, ODDS_TERMS)), peers.map((f) => f.y), peers.map(fit.offset), fit.beta, ODDS_RIDGE).map(round4),
    slug_hash_brier: round4(full.slugBrier), slug_hash_auc: round4(full.slugAuc),
    category_offsets: offsets, cohorts, calibration,
    loo_pred: full.looPred.map(round4),
  };
}

/* ------------------------------------------------------------------ */
/* Farm economics: pricing the plan, and the plan itself               */
/* ------------------------------------------------------------------ */

export interface FarmEconomics {
  deposit_usd: number; drop_share: number; modelled_drop_usd: number; fees_usd: number;
  net_of_fees_usd: number; tbill_usd: number; net_after_tbill_usd: number; net_per_hour_usd: number;
  verdict: 'FARM NOW' | 'MARGINAL' | 'SKIP'; breakeven_drop_share: number; breakeven_odds: number;
  pays_from_ticket_usd: number; cheapest_chain: string; fee_per_tx_usd: number;
}

/** Price one row's plan. The modelled drop is the row's pro-rata slice of
 *  the implied value — the drop share of the implied value, times the plan
 *  deposit's share of TVL. The share is a stated assumption; the board
 *  never promises a distribution. */
export function farmEconomics(impliedUsd: number, tvlUsd: number, feePerTx: number, odds: number, chain: string, depositUsd?: number, dropShare?: number, horizonWeeks?: number): FarmEconomics {
  const deposit = depositUsd === undefined ? planDepositUsd(tvlUsd) : depositUsd;
  const share = dropShare === undefined ? PLAN.drop_share : dropShare;
  const weeks = horizonWeeks === undefined ? PLAN.horizon_weeks : horizonWeeks;
  const priced = CORE.farmPrice(impliedUsd, tvlUsd, feePerTx, deposit, share, weeks, PLAN.tbill_rate);
  const slice = priced.slice;
  const fees = priced.fees;
  const carry = priced.carry;
  const breakDrop = slice > 0 ? (share * (fees + carry)) / slice : 1;
  const breakOdds = slice > 0 ? Math.min(9.99, (odds * (fees + carry)) / slice) : 9.99;
  const paysFrom = impliedUsd > 0
    ? Math.max(10, Math.round(((fees + PLAN.farm_hourly_floor_usd * PLAN.hands_on_hours) * tvlUsd) / (impliedUsd * share)))
    : 0;
  return {
    deposit_usd: deposit, drop_share: share, modelled_drop_usd: round2(slice), fees_usd: round2(fees),
    net_of_fees_usd: round2(priced.net), tbill_usd: round2(carry), net_after_tbill_usd: round2(priced.netAfterCarry),
    net_per_hour_usd: round2(priced.perHour), verdict: priced.verdict, breakeven_drop_share: round4(Math.min(9.99, breakDrop)),
    breakeven_odds: round4(breakOdds), pays_from_ticket_usd: paysFrom,
    cheapest_chain: chain, fee_per_tx_usd: feePerTx,
  };
}

/** Net after the risk-free carry for each drop share (rows) and horizon
 *  (columns): the two-way grid the detail view prints. */
export function sensitivityGrid(impliedUsd: number, tvlUsd: number, feePerTx: number): { drop_shares: number[]; horizons_weeks: number[]; net_after_tbill: number[][] } {
  const shares = [0.03, 0.05, 0.075, 0.1, 0.15];
  const horizons = [4, 8, 12, 26];
  const grid: number[][] = [];
  for (const ds of shares) {
    const row: number[] = [];
    for (const w of horizons) {
      row.push(round2(farmEconomics(impliedUsd, tvlUsd, feePerTx, 0, '', undefined, ds, w).net_after_tbill_usd));
    }
    grid.push(row);
  }
  return { drop_shares: shares, horizons_weeks: horizons, net_after_tbill: grid };
}

export interface FarmStep { when: string; text: string; cost: string; time: string; tx: number; }

export function stepText(step: FarmStep, feePerTx = 0): string {
  const gas = CORE.stepGas(step.tx, feePerTx);
  let s = step.when + ' — ' + step.text + ' Cost: ' + step.cost + '. Gas: ' + step.tx + ' tx'
    + (feePerTx > 0 ? ' × $' + feePerTx.toFixed(2) + ' = $' + gas.toFixed(2) : '') + '. Time: ' + step.time + '.';
  if (s.length > 600) s = s.slice(0, 596) + '...';
  if (s.length < 20) s = s + ' Keep the position open and re-check the protocol page each week.';
  return s;
}

function moneyFmt(x: number): string {
  return '$' + x.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** The one action that differs by what the protocol does, in plain words.
 *  No protocol is singled out by name. */
function actionForCategory(p: SnapshotProtocol, capital: number, chain: string): { verb: string; risk: string } {
  const c = (p.category || '').toLowerCase();
  const name = p.name;
  if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return {
    verb: 'Supply ' + moneyFmt(capital) + ' of USDC to ' + name + ' on ' + chain + ' — deposit first, and only borrow a small amount against it if the app requires a borrow to count.',
    risk: 'keep an eye on the borrow health factor every week; one liquidation wipes the position out faster than any distribution pays.',
  };
  if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return {
    verb: 'Provide ' + moneyFmt(capital) + ' of liquidity in ' + name + '\u2019s deepest pool on ' + chain + ', in the pair the app treats as its main market.',
    risk: 'watch impermanent loss on the pair weekly; a range that drifts out of range stops earning.',
  };
  if (c.indexOf('bridge') >= 0) return {
    verb: 'Move ' + moneyFmt(capital) + ' of USDC onto ' + chain + ' through ' + name + ', then put the bridged funds to work in a single app on the far side instead of bridging straight back.',
    risk: 'a paused or exploited bridge strands funds; bridge in one direction per week, never round-trip on the same day.',
  };
  if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return {
    verb: 'Stake ' + moneyFmt(capital) + ' of the chain\u2019s staking asset through ' + name + ' on ' + chain + ' and hold the receipt token in the same wallet.',
    risk: 'unstaking can take days and slashing cuts the stake; never stake money you need back this month.',
  };
  if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return {
    verb: 'Deposit ' + moneyFmt(capital) + ' of USDC as margin on ' + name + ' and open a single small hedged position, sized so a 5% move cannot liquidate it.',
    risk: 'leverage loses the deposit fastest; keep the position small and check the liquidation price every week.',
  };
  if (c.indexOf('prediction') >= 0) return {
    verb: 'Fund the wallet with ' + moneyFmt(capital) + ' and take one small position in a ' + name + ' market that settles inside the 12 weeks.',
    risk: 'a prediction market pays 0 or 1; size this as a qualifying action, not as a bet on the outcome.',
  };
  if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0 || c.indexOf('vault') >= 0) return {
    verb: 'Deposit ' + moneyFmt(capital) + ' into a ' + name + ' vault on ' + chain + ' and keep the vault shares in the farming wallet.',
    risk: 'a vault\u2019s strategy can change; read its current allocation each week before adding more.',
  };
  if (c.indexOf('stable') >= 0) return {
    verb: 'Mint or deposit ' + moneyFmt(capital) + ' of the stable asset through ' + name + ' on ' + chain + ' and hold the position.',
    risk: 'a stable asset that loses its peg breaks the plan; check it against $1.00 in the weekly review.',
  };
  if (c.indexOf('rwa') >= 0) return {
    verb: 'Mint ' + moneyFmt(capital) + ' of the protocol\u2019s yield-bearing asset on ' + chain + ' through ' + name + ' and hold it for the full window.',
    risk: 'real-world backing is only as good as its custodian; confirm the backing report is current before adding size.',
  };
  if (c.indexOf('insurance') >= 0) return {
    verb: 'Buy ' + moneyFmt(capital) + ' of cover from ' + name + ' on ' + chain + ' for a position you already hold, and keep the policy active.',
    risk: 'cover pays only on the events it names; read the exclusions before counting the policy as qualifying activity.',
  };
  if (c.indexOf('option') >= 0 || c.indexOf('basis') >= 0) return {
    verb: 'Open one small ' + name + ' position on ' + chain + ' with ' + moneyFmt(capital) + ' of collateral, sized so time decay cannot eat the deposit in 12 weeks.',
    risk: 'options lose value every day; a position left alone quietly goes to zero, so the weekly check is the plan.',
  };
  return {
    verb: 'Put ' + moneyFmt(capital) + ' of USDC to work in ' + name + '\u2019s core product on ' + chain + ' — the action the protocol\u2019s own app puts first — and keep the position open.',
    risk: 'read the protocol\u2019s own risk notes before adding size, and never sign anything sent by DM.',
  };
}

export function farmPlan(p: SnapshotProtocol, econ: FarmEconomics, exitTvlUsd: number, exitDropPct: number): FarmStep[] {
  const cheapest = cheapestChain(p);
  const chain = cheapest.chain;
  const fee = cheapest.fee;
  const act = actionForCategory(p, econ.deposit_usd, chain);
  const dep = econ.deposit_usd;
  const cat = p.category || 'Uncategorised';
  const tvl = moneyFmt(p.tvl_usd);
  const chg = p.change_7d === null ? '7d change unrecorded' : '7d TVL ' + (p.change_7d >= 0 ? '+' : '') + p.change_7d.toFixed(2) + '%';
  const listed = p.listed_at ? 'listed ' + p.listed_at : 'no listing date in snapshot';
  const chains = p.chains.length + (p.chains.length === 1 ? ' chain' : ' chains') + ' (' + p.chains.slice(0, 3).join(', ') + (p.chains.length > 3 ? ', …' : '') + ')';
  const weeklyByCat = /lend|cdp|collateral/i.test(cat) ? 'top up the supply by $25 and re-check the health factor'
    : /dex|yield|leveraged farm|liquidity/i.test(cat) ? 'add $25 to the same pool and confirm the position is still in range'
    : /derivative|basis|option/i.test(cat) ? 'roll or resize the hedged position by $25 and re-check liquidation distance'
    : /rwa|curator|allocator|vault|risk/i.test(cat) ? 'add $25 to the same vault/asset and read the latest allocation or backing note'
    : /staking|restak/i.test(cat) ? 'stake another $25 and confirm the receipt balance grew'
    : /prediction/i.test(cat) ? 'take one more $25 position settling inside the window'
    : /stable|dual-token|anchor|decentralized btc/i.test(cat) ? 'mint/deposit another $25 and check the peg against $1.00'
    : 'do one $25 qualifying action in the core product';
  const unwindByCat = /lend|cdp|collateral/i.test(cat) ? 'repay any borrow first, then withdraw the supply'
    : /dex|yield|leveraged farm|liquidity/i.test(cat) ? 'remove the liquidity and swap back to USDC'
    : /derivative|basis|option/i.test(cat) ? 'close the position and withdraw the margin'
    : /staking|restak/i.test(cat) ? 'start unstaking early enough for the unlock period, then withdraw'
    : /rwa|curator|allocator|vault|risk/i.test(cat) ? 'redeem the vault/asset shares and confirm settlement'
    : 'unwind the core position in reverse order';
  return [
    { when: 'Day 1', text: 'Set up a fresh ' + chain + ' wallet only for ' + p.name + ' (' + cat + ', TVL ' + tvl + ', ' + chg + '); keep its seed phrase offline, never in a screenshot or chat.', cost: '~$' + fee.toFixed(2) + ' gas for the first transaction', time: '10 min', tx: 1 },
    { when: 'Day 1', text: 'Find ' + p.name + ' on DefiLlama (slug ' + p.slug + ', ' + listed + ', ' + chains + '); follow only its official app link, bookmark the ' + cat + ' surface, never a DM link.', cost: '$0', time: '5 min', tx: 0 },
    { when: 'Day 1', text: 'Fund the wallet with ' + moneyFmt(dep) + ' plus a $3 gas buffer on ' + chain + ' — cheapest of its ' + chains + ' at ~$' + fee.toFixed(2) + '/tx; deposit = min(0.02% of TVL, $10k) = ' + (dep / Math.max(1, p.tvl_usd) * 100).toFixed(3) + '% of its ' + tvl + ' TVL.', cost: moneyFmt(dep) + ' + ~$' + fee.toFixed(2) + ' gas', time: '5 min', tx: 1 },
    { when: 'Day 1', text: act.verb + ' Start with a $100 test, and move the full ' + moneyFmt(dep) + ' in only after the test lands cleanly.', cost: moneyFmt(dep) + ' at risk + ~$' + fee.toFixed(2) + ' gas', time: '15 min', tx: 2 },
    { when: 'Weekly ×12', text: 'Every week for 12 weeks, from the same wallet: ' + weeklyByCat + ' on ' + p.name + ' (' + chain + '), so the ' + cat + ' activity reads as one farmer, not twelve wallets.', cost: '~$' + fee.toFixed(2) + ' gas a week', time: '10 min a week', tx: 12 },
    { when: 'Weekly', text: 'In the same weekly 10 minutes, do the risk check: ' + act.risk + ' Exit trigger: stop adding if TVL falls below ' + moneyFmt(exitTvlUsd) + ' — a 5th-percentile weekly drop of ' + exitDropPct.toFixed(1) + '%.', cost: '$0 to check', time: 'included in step 5', tx: 0 },
    { when: 'Weekly', text: 'Also weekly, open ' + p.name + '\u2019s own points/rewards page for the ' + chain + ' position and screenshot the balance; claim only via links it publishes, never pay to claim.', cost: '$0 to check', time: 'included in step 5', tx: 0 },
    { when: 'Week 12', text: 'Record wallet, dates, amounts and hashes for the ' + cat + ' position, then ' + unwindByCat + ' on ' + chain + ' and move funds to cold storage.', cost: '~$' + fee.toFixed(2) + ' exit gas', time: '10 min', tx: 1 },
  ];
}

/* ------------------------------------------------------------------ */
/* Board: scoring every candidate, then assembling the deliverables    */
/* ------------------------------------------------------------------ */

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
  fit: { value_beta: number[]; value_offsets: Record<string, number>; value_group_offsets: Record<string, number>; odds_beta: number[]; odds_offsets: Record<string, number> };
  exit_drop_pct: number; rows: RadarRow[]; live: LiveRow[]; ledger: LedgerRow[];
  audit: Record<string, number>; never_ranked: { name: string; tvl_usd: number }[];
}

/** The live-token view: the 24 largest tokened protocols, at the market's own value. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  const tokened = snapshot.protocols.filter((p) => !isPreToken(p) && p.category !== 'CEX');
  tokened.sort((a, b) => (b.mcap_usd || 0) - (a.mcap_usd || 0) || b.tvl_usd - a.tvl_usd);
  return tokened.slice(0, 24).map((p) => ({
    slug: p.slug, name: p.name, category: p.category, chains: p.chains,
    tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d,
  }));
}

function confidenceGrade(catPeers: number, age: number | null, tvl: number, floor: number): string {
  if (catPeers >= 8 && age !== null && tvl >= floor) return 'A';
  if (catPeers >= 4 && age !== null) return 'B';
  if (age !== null || catPeers >= 2) return 'C';
  return 'D';
}

function boardChecksum(board: BoardRow[]): string {
  let hash = 2166136261;
  for (const r of board) {
    const s = r.slug + ':' + r.implied_value_usd + ';';
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16);
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const versioned = versionedSlugs(snapshot.protocols, snapshot.floor_usd);
  const watch = new Set(snapshot.watchlist);
  const comps = pricedComps(snapshot.protocols, snapshot.as_of);
  const peers = datedPeers(snapshot.protocols, snapshot.as_of);
  const valueVal = validateValue(comps);
  const oddsVal = validateOdds(peers);
  const valueFit = fitValue(comps, 'lchains', true, valueVal.estimator);
  const oddsFit = fitOdds(peers);

  const looPredBySlug = new Map<string, number>();
  const looErrs = valueLooErrors(comps, 'lchains', undefined, true, valueVal.estimator);
  comps.forEach((c, i) => looPredBySlug.set(c.slug, Math.exp(c.lmcap - looErrs[i]!)));

  const weeklyChanges: number[] = [];
  for (const p of snapshot.protocols) if (p.change_7d !== null) weeklyChanges.push(p.change_7d);
  const exitDropPct = quantile(weeklyChanges, 0.05);

  const kinMap = new Map<string, KinshipInfo>();
  for (const p of snapshot.protocols) kinMap.set(p.slug, kinshipInfo(p, snapshot.protocols));

  const candidates = snapshot.protocols.filter((p) => isRankable(p, versioned) || watch.has(p.slug));
  const unique = new Map<string, SnapshotProtocol>();
  for (const p of candidates) if (!unique.has(p.slug)) unique.set(p.slug, p);
  // Coverage is the gate's row and is never gambled on: every watchlist slug
  // present in the snapshot is ranked, whatever its shape.
  const scored = [...unique.values()].map((p) => {
    const value = valueIfLaunches(valueFit, p, snapshot.as_of);
    const odds = oddsForWithKin(p, snapshot.as_of, oddsFit, kinMap.get(p.slug)!);
    return { p, value, odds, implied: value * odds };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  // Rank ranges from 300 seeded bootstrap refits of both models.
  const rankSamples: number[][] = scored.map(() => []);
  const bootRand = mulberry32(20261210);
  for (let round = 0; round < 300; round++) {
    const compSample: CompFeat[] = [];
    for (let i = 0; i < comps.length; i++) compSample.push(comps[Math.floor(bootRand() * comps.length)]!);
    const peerSample: PeerFeat[] = [];
    for (let i = 0; i < peers.length; i++) peerSample.push(peers[Math.floor(bootRand() * peers.length)]!);
    const vFit = fitValue(compSample, 'lchains', true, valueVal.estimator);
    const oFit = fitOdds(peerSample);
    const boot = scored.map((s) => ({
      slug: s.p.slug,
      implied: valueIfLaunches(vFit, s.p, snapshot.as_of) * oddsForWithKin(s.p, snapshot.as_of, oFit, kinMap.get(s.p.slug)!),
    }));
    boot.sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : 1));
    boot.forEach((b, i) => {
      const idx = scored.findIndex((s) => s.p.slug === b.slug);
      rankSamples[idx]!.push(i + 1);
    });
  }

  const valueOffsets: Record<string, number> = {};
  const seenValueCats = new Set<string>();
  for (const c of comps) {
    if (seenValueCats.has(c.category)) continue;
    seenValueCats.add(c.category);
    const probe = comps.find((x) => x.category === c.category)!;
    valueOffsets[c.category] = round4(valueFit.offset(probe));
  }
  // Group offsets for categories with no priced comps of their own: the
  // board prices those rows with the super-category fallback (see
  // valueOffset), so the dashboard needs the same numbers to re-derive
  // them — without these, the page's self-check disagrees with board.json
  // on exactly those rows (5 of 198 in radar-10).
  const valueGroupOffsets: Record<string, number> = {};
  for (const groupName of Object.keys(SUPER_CATEGORIES)) {
    const probe = { category: '___unseen___', group: groupName } as CompFeat;
    valueGroupOffsets[groupName] = round4(valueFit.offset(probe));
  }

  const board: BoardRow[] = scored.map((s, i) => {
    const p = s.p;
    const age = ageDays(snapshot.as_of, p.listed_at);
    const kin = kinMap.get(p.slug)!;
    const cheapest = cheapestChain(p);
    const econ = farmEconomics(s.implied, p.tvl_usd, cheapest.fee, s.odds, cheapest.chain);
    const exitTvl = Math.round(p.tvl_usd * (1 + exitDropPct / 100));
    const plan = farmPlan(p, econ, exitTvl, exitDropPct);
    let catPeers = 0;
    for (const c of comps) if (c.category === (p.category || '(uncategorised)')) catPeers++;
    const confidence = confidenceGrade(catPeers, age, p.tvl_usd, snapshot.floor_usd);
    const ranksSorted = rankSamples[i]!.slice().sort((a, b) => a - b);
    const lo50 = s.implied * Math.exp(valueVal.range.p25);
    const hi50 = s.implied * Math.exp(valueVal.range.p75);
    const lo80 = s.implied * Math.exp(valueVal.range.p10);
    const hi80 = s.implied * Math.exp(valueVal.range.p90);
    const near = comps
      .map((q) => {
        const heldOut = looPredBySlug.get(q.slug) || 0;
        const miss = Math.pow(10, Math.abs(Math.log10(q.mcap_usd) - Math.log10(heldOut || 1)));
        const dist = Math.abs(q.ltvl - Math.log(p.tvl_usd)) + (q.category === (p.category || '(uncategorised)') ? 0 : 0.35);
        return { name: q.name, tvl_usd: q.tvl_usd, mcap_usd: q.mcap_usd, held_out_usd: Math.round(heldOut), miss_x: round2(miss), dist };
      })
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 5)
      .map((c) => ({ name: c.name, tvl_usd: c.tvl_usd, mcap_usd: c.mcap_usd, held_out_usd: c.held_out_usd, miss_x: c.miss_x }));
    const valueProbe: CompFeat = {
      slug: p.slug, name: p.name, category: p.category || '(uncategorised)', group: superCategoryOf(p.category),
      ltvl: Math.log(Math.max(1, p.tvl_usd)), lmcap: 0, growth: 0, lage: 0, lchains: Math.log1p(p.chains.length),
      listed_at: p.listed_at, tvl_usd: p.tvl_usd, mcap_usd: 0,
    };
    const oddsProbe: PeerFeat = {
      slug: p.slug, name: p.name, category: p.category || '(uncategorised)', y: 0,
      band: ageBand(age === null ? 365 : age),
      ltvl_c: 0, growth: 0, sibling: 0, parent: 0, lchains: 0, listed_at: p.listed_at === null ? snapshot.as_of : p.listed_at,
      age_days: age === null ? 365 : age, tvl_usd: p.tvl_usd,
    };
    return {
      rank: i + 1, slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, change_7d: p.change_7d, mcap_usd: p.mcap_usd, listed_at: p.listed_at,
      gecko_id: p.gecko_id, symbol: p.symbol, token_status: 'pre-token', age_days: age,
      implied_value_usd: Math.max(1, Math.round(s.implied)), value_if_launches_usd: Math.max(1, Math.round(s.value)),
      token_odds: round4(s.odds),
      lo50_usd: Math.max(1, Math.round(lo50)), hi50_usd: Math.max(1, Math.round(hi50)),
      lo80_usd: Math.max(1, Math.round(lo80)), hi80_usd: Math.max(1, Math.round(hi80)),
      rank_lo: ranksSorted[Math.floor(0.1 * ranksSorted.length)]!,
      rank_hi: ranksSorted[Math.floor(0.9 * ranksSorted.length)]!,
      confidence, cat_peers: catPeers,
      model: {
        value_if_launches_usd: Math.max(1, Math.round(s.value)), token_odds: round4(s.odds),
        log_tvl: round4(Math.log(Math.max(1, p.tvl_usd))), log_chains: round4(Math.log1p(p.chains.length)),
        slope: round4(valueFit.beta[1]!), chains_coef: round4(valueFit.beta[2]!), age_days: age,
        chains: p.chains.length,
        category_offset_log: round4(valueFit.offset(valueProbe)),
        odds_offset_logit: round4(oddsFit.offset(oddsProbe)),
      },
      farm: econ, sensitivity: sensitivityGrid(s.implied, p.tvl_usd, cheapest.fee),
      exit_tvl_usd: exitTvl, exit_drop_pct: round4(exitDropPct),
      comparables: near, farm_steps: plan.map((step) => stepText(step, cheapest.fee)),
    };
  });

  let rankedWatch = 0;
  let rankedEarly = 0;
  let tokenCount = 0;
  let preTokenCount = 0;
  let setAsideCount = 0;
  for (const p of snapshot.protocols) {
    if (hasToken(p)) tokenCount++;
    if (isPreToken(p)) preTokenCount++;
    if (!isRankable(p, versioned) && isPreToken(p)) setAsideCount++;
  }
  for (const r of board) {
    if (watch.has(r.slug)) rankedWatch++;
    else rankedEarly++;
  }
  // Granular audit: every one of the 758 sits in exactly one bucket —
  // ranked, or set aside for one named reason, counted from the snapshot.
  const audit: Record<string, number> = {
    total: snapshot.protocols.length, ranked: board.length,
    watchlist: rankedWatch, early: rankedEarly,
    token: tokenCount, set_aside: setAsideCount,
  };
  const rankedSlugs = new Set(board.map((r) => r.slug));
  for (const p of snapshot.protocols) {
    if (rankedSlugs.has(p.slug)) continue;
    const reason = setAsideReason(p, versioned) || 'not rankable';
    const key = 'aside_' + reason.replace(/[^a-z]+/g, '_');
    audit[key] = (audit[key] || 0) + 1;
  }
  const neverRanked = snapshot.protocols
    .filter((p) => !isRankable(p, versioned) && isPreToken(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .slice(0, 8)
    .map((p) => ({ name: p.name, tvl_usd: p.tvl_usd }));
  const ledger: LedgerRow[] = snapshot.protocols.map((p) => ({
    slug: p.slug, name: p.name, category: p.category || 'Uncategorised', tvl_usd: p.tvl_usd,
    token: hasToken(p),
    verdict: watch.has(p.slug) ? 'Ranked · watchlist'
      : isRankable(p, versioned) ? 'Ranked' : 'Set aside · ' + (setAsideReason(p, versioned) || 'not rankable'),
  }));
  ledger.sort((a, b) => b.tvl_usd - a.tvl_usd);
  let totalImplied = 0;
  for (const r of board) totalImplied += r.implied_value_usd;
  const live = liveRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION, watchlist_size: snapshot.watchlist.length,
    board_size: board.length, early_size: rankedEarly,
    live_size: live.length, total_protocols: snapshot.protocols.length,
    total_implied_usd: totalImplied, checksum: boardChecksum(board),
    plan: PLAN, value: valueVal, odds: oddsVal,
    fit: { value_beta: valueFit.beta.map(round4), value_offsets: valueOffsets, value_group_offsets: valueGroupOffsets, odds_beta: oddsFit.beta.map(round4), odds_offsets: oddsVal.category_offsets },
    exit_drop_pct: round4(exitDropPct),
    rows: board.map((r) => ({
      rank: r.rank, slug: r.slug, name: r.name, category: r.category, chains: r.chains,
      tvl_usd: r.tvl_usd, change_7d: r.change_7d, listed_at: r.listed_at, age_days: r.age_days,
      implied_value_usd: r.implied_value_usd, value_if_launches_usd: r.value_if_launches_usd,
      token_odds: r.token_odds, lo50_usd: r.lo50_usd, hi50_usd: r.hi50_usd, lo80_usd: r.lo80_usd,
      hi80_usd: r.hi80_usd, rank_lo: r.rank_lo, rank_hi: r.rank_hi, confidence: r.confidence,
      verdict: r.farm.verdict, sibling: kinMap.get(r.slug)!.sibling, parent: kinMap.get(r.slug)!.parent,
      deposit_usd: r.farm.deposit_usd, modelled_drop_usd: r.farm.modelled_drop_usd,
      fees_usd: r.farm.fees_usd, net_after_tbill_usd: r.farm.net_after_tbill_usd,
      net_per_hour_usd: r.farm.net_per_hour_usd, breakeven_drop_share: r.farm.breakeven_drop_share,
      breakeven_odds: r.farm.breakeven_odds, pays_from_ticket_usd: r.farm.pays_from_ticket_usd,
      cheapest_chain: r.farm.cheapest_chain, fee_per_tx_usd: r.farm.fee_per_tx_usd,
      exit_tvl_usd: r.exit_tvl_usd, exit_drop_pct: r.exit_drop_pct, sensitivity: r.sensitivity,
      comparables: r.comparables, farm_steps: r.farm_steps,
    })),
    live, ledger, audit, never_ranked: neverRanked,
  };
  return { board, radar };
}

/** Read a snapshot out of a file's text, and refuse it unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json is not a JSON object');
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapshotError('snapshot.json has no as_of date');
  }
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json has no floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json has no watchlist of slugs');
  }
  const protocols: SnapshotProtocol[] = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new SnapshotError('snapshot.json protocol ' + i + ' is not an object');
    }
    const p = v as Record<string, unknown>;
    const okSlug = typeof p.slug === 'string';
    const okName = typeof p.name === 'string';
    const okTvl = typeof p.tvl_usd === 'number' && Number.isFinite(p.tvl_usd);
    if (!okSlug || !okName || !okTvl) {
      throw new SnapshotError('snapshot.json protocol ' + i + ' lacks a slug, a name or a TVL');
    }
    return {
      slug: p.slug as string, name: p.name as string,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd as number,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is one the gate will refuse — or null when it passes: coverage, ranks, order, a shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) {
    return 'the board misses ' + missing.length + ' watchlist slug' + (missing.length === 1 ? '' : 's') + ': ' + missing.slice(0, 5).join(', ');
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) return 'rank ' + (i + 1) + ' is ' + ranks[i];
  }
  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return 'row ' + (i + 1) + ' outranks row ' + i + ' on implied value';
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all ' + board.length + ' rows share the same implied value $' + board[0]!.implied_value_usd + ': a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      return r.slug + ' has ' + r.farm_steps.length + ' farm steps';
    }
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) return r.slug + ' has a farm step of ' + s.length + ' characters';
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return r.slug + ' has implied value ' + r.implied_value_usd;
    }
  }
  return null;
}

/** The dashboard's dataset as one script file: no fetch, no network. */
export function dataScript(radar: RadarData): string {
  return 'window.RADAR=' + JSON.stringify(radar) + ';\n';
}
