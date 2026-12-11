(function (root) {
  'use strict';
    var PLAN = {
    deposit_pct: 0.0002, deposit_cap_usd: 10000, deposit_floor_usd: 10,
    drop_share: 0.075, horizon_weeks: 12, tbill_rate: 0.04,
    tx_count: 17, hands_on_hours: 2.75, farm_hourly_floor_usd: 25,
  };
    var CHAIN_FEES = {
    Ethereum: 3.0, Solana: 0.25, Base: 0.4, Arbitrum: 0.4, Polygon: 0.3, Monad: 0.2,
    Ink: 0.4, Optimism: 0.4, Avalanche: 0.5, BSC: 0.3, Tron: 0.6, Hyperliquid: 0.4,
    'Hyperliquid L1': 0.4, Berachain: 0.4, Sonic: 0.4, Sei: 0.4, Aptos: 0.3, Sui: 0.3,
    Bitcoin: 1.5, Starknet: 0.5, Linea: 0.4, Scroll: 0.4, Mantle: 0.4, Blast: 0.4,
    'Plume Mainnet': 0.4, Algorand: 0.3, Stellar: 0.3, Ripple: 0.4, Cardano: 0.4,
  };
    var SUPER_CATEGORIES = {
    'Vaults & Curators': ['Risk Curators', 'Onchain Capital Allocator', 'Yield Aggregator', 'Yield', 'Vaults'],
    'Money Markets': ['Lending', 'CDP', 'Collateral Markets', 'Uncollateralized Lending'],
    'Trading': ['Dexs', 'Derivatives', 'Basis Trading', 'Options', 'Prediction Market'],
    'Bridges': ['Bridge', 'Canonical Bridge', 'Cross Chain Bridge'],
    'Staking': ['Liquid Staking', 'Liquid Restaking', 'Restaking', 'Staking Pool'],
    'Real World': ['RWA', 'CeDeFi', 'Insurance'],
  };
  function superCategoryOf(category) {
    if (!category) return null;
    for (var g in SUPER_CATEGORIES) if (SUPER_CATEGORIES[g].indexOf(category) >= 0) return g;
    return null;
  }
  function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }
  function sigmoid(z) { return 1 / (1 + Math.exp(-clamp(z, -30, 30))); }
  function ageBand(age) { return age < 365 ? 0 : age < 730 ? 1 : age < 1095 ? 2 : 3; }
  function depositFor(tvl) {
    return Math.min(PLAN.deposit_cap_usd, Math.max(PLAN.deposit_floor_usd, Math.round(tvl * PLAN.deposit_pct)));
  }
  function slugFold(slug, k) {
    var hash = 2166136261;
    for (var i = 0; i < slug.length; i++) { hash ^= slug.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    return (hash >>> 0) % k;
  }
  /* ---- linear algebra: solve, invert, least squares, Huber, logit ---- */
  function solveLinear(matrix, rhs) {
    var n = rhs.length, aug = [], col, r, c;
    for (var i = 0; i < n; i++) { var row = matrix[i].slice(); row.push(rhs[i]); aug.push(row); }
    for (col = 0; col < n; col++) {
      var pivot = col;
      for (r = col + 1; r < n; r++) if (Math.abs(aug[r][col]) > Math.abs(aug[pivot][col])) pivot = r;
      var tmp = aug[col]; aug[col] = aug[pivot]; aug[pivot] = tmp;
      var denom = aug[col][col];
      if (Math.abs(denom) < 1e-12) continue;
      for (r = 0; r < n; r++) {
        if (r === col) continue;
        var factor = aug[r][col] / denom;
        for (c = col; c <= n; c++) aug[r][c] -= factor * aug[col][c];
      }
    }
    var out = [];
    for (i = 0; i < n; i++) { var d = aug[i][i]; out.push(Math.abs(d) < 1e-12 ? 0 : aug[i][n] / d); }
    return out;
  }
  function invertMatrix(matrix) {
    var n = matrix.length, cols = [];
    for (var j = 0; j < n; j++) {
      var e = []; for (var i = 0; i < n; i++) e.push(i === j ? 1 : 0);
      cols.push(solveLinear(matrix, e));
    }
    var inv = [];
    for (i = 0; i < n; i++) { var row2 = []; for (j = 0; j < n; j++) row2.push(cols[j][i]); inv.push(row2); }
    return inv;
  }
  function normalEquations(X, y, weights) {
    var k = X[0].length, normal = [], rhs = [], a, c, i;
    for (a = 0; a < k; a++) { normal.push(new Array(k).fill(0)); rhs.push(0); }
    for (i = 0; i < X.length; i++) {
      var w = weights ? weights[i] : 1;
      for (a = 0; a < k; a++) {
        rhs[a] += w * X[i][a] * y[i];
        for (c = 0; c < k; c++) normal[a][c] += w * X[i][a] * X[i][c];
      }
    }
    return { normal: normal, rhs: rhs };
  }
  function olsFit(X, y) {
    var ne = normalEquations(X, y, null);
    return solveLinear(ne.normal, ne.rhs);
  }
  function huberFit(X, y) {
    var beta = olsFit(X, y), weights = null;
    for (var iter = 0; iter < 60; iter++) {
      var resid = y.map(function (yi, i) {
        var s = 0; for (var j = 0; j < beta.length; j++) s += X[i][j] * beta[j];
        return yi - s;
      });
      var abs = resid.map(Math.abs).sort(function (a, b) { return a - b; });
      var mad = abs[Math.floor(abs.length / 2)] || 0;
      var sigma = Math.max(1e-9, 1.4826 * mad);
      var cut = 1.345 * sigma;
      weights = resid.map(function (r) { var a = Math.abs(r); return a <= cut ? 1 : cut / a; });
      var ne = normalEquations(X, y, weights);
      var next = solveLinear(ne.normal, ne.rhs);
      var drift = 0;
      for (var j2 = 0; j2 < beta.length; j2++) drift = Math.max(drift, Math.abs(next[j2] - beta[j2]));
      beta = next;
      if (drift < 1e-10) break;
    }
    return { beta: beta, weights: weights };
  }
  function linearCoefErrors(X, y, beta, weights) {
    var k = beta.length, rss = 0, i, j;
    for (i = 0; i < X.length; i++) {
      var s = 0; for (j = 0; j < k; j++) s += X[i][j] * beta[j];
      var r = y[i] - s, w = weights ? weights[i] : 1;
      rss += w * r * r;
    }
    var sigma2 = rss / Math.max(1, X.length - k);
    var inv = invertMatrix(normalEquations(X, y, weights).normal);
    var se = [];
    for (j = 0; j < k; j++) se.push(Math.sqrt(Math.max(0, sigma2 * inv[j][j])));
    return se;
  }
  function logitFit(X, y, offset, ridge, maxIter) {
    ridge = ridge === undefined ? 0.3 : ridge;
    maxIter = maxIter === undefined ? 80 : maxIter;
    var k = X[0].length, beta = new Array(k).fill(0);
    for (var iter = 0; iter < maxIter; iter++) {
      var grad = new Array(k).fill(0), hess = [], a, b, i, j;
      for (a = 0; a < k; a++) hess.push(new Array(k).fill(0));
      for (i = 0; i < X.length; i++) {
        var z = offset[i];
        for (j = 0; j < k; j++) z += X[i][j] * beta[j];
        var p = sigmoid(z), w = p * (1 - p) + 1e-9;
        for (a = 0; a < k; a++) {
          grad[a] += X[i][a] * (y[i] - p);
          for (b = 0; b < k; b++) hess[a][b] += X[i][a] * X[i][b] * w;
        }
      }
      for (a = 1; a < k; a++) { grad[a] -= ridge * beta[a]; hess[a][a] += ridge; }
      var step = solveLinear(hess, grad), biggest = 0;
      for (j = 0; j < k; j++) { beta[j] += step[j]; biggest = Math.max(biggest, Math.abs(step[j])); }
      if (biggest < 1e-9) break;
    }
    return beta;
  }
  function logitCoefErrors(X, y, offset, beta, ridge) {
    ridge = ridge === undefined ? 0.3 : ridge;
    var k = beta.length, hess = [], a, b, i, j;
    for (a = 0; a < k; a++) hess.push(new Array(k).fill(0));
    for (i = 0; i < X.length; i++) {
      var z = offset[i];
      for (j = 0; j < k; j++) z += X[i][j] * beta[j];
      var p = sigmoid(z), w = p * (1 - p) + 1e-9;
      for (a = 0; a < k; a++) for (b = 0; b < k; b++) hess[a][b] += X[i][a] * X[i][b] * w;
    }
    for (a = 1; a < k; a++) hess[a][a] += ridge;
    var inv = invertMatrix(hess), se = [];
    for (j = 0; j < k; j++) se.push(Math.sqrt(Math.max(0, inv[j][j])));
    return se;
  }
  /* ---- the two fitted pieces, as the page and the board both price them ---- */
  function valueLog(beta, ltvl, lchains, offset) {
    return beta[0] + beta[1] * ltvl + beta[2] * lchains + offset;
  }
  function valueOffsetFor(category, offsets, groupOffsets) {
    var c = category || '(uncategorised)';
    if (offsets[c] !== undefined) return offsets[c];
    var g = superCategoryOf(c);
    if (g && groupOffsets[g] !== undefined) return groupOffsets[g];
    return 0;
  }
  function oddsProb(beta, f, offset) {
    var z = beta[0]
      + (f.band === 1 ? beta[1] : 0) + (f.band === 2 ? beta[2] : 0) + (f.band === 3 ? beta[3] : 0)
      + beta[4] * f.ltvl_c + beta[5] * f.growth + beta[6] * f.sibling + beta[7] * f.parent + (beta[8] || 0) * (f.lchains || 0)
      + offset;
    return sigmoid(z);
  }
  function oddsFeatures(tvl, change7d, ageDays, sibling, parent, chains) {
    var age = ageDays === null || ageDays === undefined ? 365 : ageDays;
    return {
      band: ageBand(age),
      ltvl_c: Math.log(Math.max(1, tvl)) - Math.log(1e8),
      growth: clamp(change7d === null || change7d === undefined ? 0 : change7d, -60, 120) / 100,
      sibling: sibling, parent: parent, lchains: Math.log1p(chains || 0),
    };
  }
  function farmPrice(implied, tvl, feePerTx, deposit, dropShare, weeks, tbillRate) {
    var slice = (implied * dropShare * deposit) / (tvl + deposit);
    var fees = PLAN.tx_count * feePerTx;
    var net = slice - fees;
    var carry = (deposit * tbillRate * weeks * 7) / 365;
    var perHour = net / PLAN.hands_on_hours;
    return {
      slice: slice, fees: fees, net: net, carry: carry, perHour: perHour,
      netAfterCarry: net - carry,
      verdict: net > carry && perHour >= PLAN.farm_hourly_floor_usd ? 'FARM NOW' : net > 0 ? 'MARGINAL' : 'SKIP',
    };
  }
    function stepGas(tx, feePerTx) { return tx * feePerTx; }
  var api = {
    PLAN: PLAN, CHAIN_FEES: CHAIN_FEES, SUPER_CATEGORIES: SUPER_CATEGORIES,
    superCategoryOf: superCategoryOf, clamp: clamp, sigmoid: sigmoid,
    ageBand: ageBand, depositFor: depositFor, slugFold: slugFold,
    solveLinear: solveLinear, invertMatrix: invertMatrix,
    olsFit: olsFit, huberFit: huberFit, linearCoefErrors: linearCoefErrors,
    logitFit: logitFit, logitCoefErrors: logitCoefErrors,
    valueLog: valueLog, valueOffsetFor: valueOffsetFor,
    oddsProb: oddsProb, oddsFeatures: oddsFeatures,
    farmPrice: farmPrice, stepGas: stepGas,
  };
  root.RadarModel = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
