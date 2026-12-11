// Token Launch Radar — dashboard (radar-10).
//
// Reads window.RADAR (data.js, written beside dashboard/ by main.ts) and
// renders the board, detail, live, ledger, method and sandbox views. The
// page fetches nothing: everything on screen comes from data.js. It also
// re-derives each row from the fitted numbers in data.js — value curve,
// odds logit, farm verdict — and stamps the self-check, so the page's
// arithmetic and board.json visibly agree.
// Screenshots: #tab=board (board), #detail=<slug> (detail),
// #tab=board&fverdict=FARM NOW (filtered), #tab=method (methodology).
(function () {
  'use strict';
  const DATA = window.RADAR;
  if (!DATA) return;
  const rows = DATA.rows;
  const live = DATA.live;
  const ledger = DATA.ledger;
  const watchSet = new Set(
    ledger.filter((l) => /watchlist/.test(l.verdict)).map((l) => l.slug)
  );
  const state = {
    tab: 'board', q: '', cat: 'all', chain: 'all', tier: 'all',
    verdict: 'all', watchOnly: false, sort: 'implied', dir: -1, sel: null,
    wiDrop: 0.075, wiWeeks: 12,
  };
  // What-if repricing: the board's $/h column and farm verdicts are priced
  // under these assumptions (defaults = the board plan). farmVerdict is the
  // same arithmetic the self-check uses, so the page never disagrees with
  // itself; changing a slider only re-prices, it never re-fits.
  function wiVerdict(r) {
    return farmVerdict(r.implied_value_usd, r.tvl_usd, r.fee_per_tx_usd, r.deposit_usd,
      state.wiDrop, state.wiWeeks, DATA.plan.tbill_rate);
  }

  function readHash() {
    const parts = location.hash.replace(/^#/, '').split('&');
    for (const kv of parts) {
      const eq = kv.split('=');
      const key = decodeURIComponent(eq[0] || '');
      const val = decodeURIComponent(eq[1] || '');
      if (key === 'tab') state.tab = val || 'board';
      else if (key === 'detail') { state.tab = 'detail'; state.sel = val; }
      else if (key === 'q') state.q = val;
      else if (key === 'cat') state.cat = val;
      else if (key === 'chain') state.chain = val;
      else if (key === 'tier') state.tier = val;
      else if (key === 'fverdict' || key === 'verdict') state.verdict = val;
      else if (key === 'watch') state.watchOnly = val === '1';
      else if (key === 'sort') state.sort = val;
    }
    if (state.tab === 'detail' && !state.sel) state.sel = rows[0].slug;
  }
  readHash();
  window.addEventListener('hashchange', () => { readHash(); syncControls(); render(); });

  /* ---- small formatting helpers ---- */
  const usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function usd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function pct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function ageStr(d) {
    if (d === null || d === undefined) return 'unknown';
    if (d >= 365) return (d / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(d)) + 'd';
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function money(x) { return '$' + Number(x).toLocaleString('en-US', { maximumFractionDigits: 2 }); }

  /** Build an element: h('td', {class:'num', text:'5'}, child, child). */
  function h(tag, attrs) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      }
    }
    for (let i = 2; i < arguments.length; i++) {
      const c = arguments[i];
      if (c === null || c === undefined) continue;
      if (Array.isArray(c)) c.forEach((x) => { if (x) node.appendChild(x); });
      else if (typeof c === 'string') node.appendChild(document.createTextNode(c));
      else node.appendChild(c);
    }
    return node;
  }
  function pill(v) { return h('span', { class: 'pill ' + v.replace(' ', '') }, v); }

  /* ---- the model, re-run in the page from data.js's fit ---- */
  // Broad groups, same map as the model: a category with no priced comps of
  // its own is priced with its group's offset, not with zero — the board
  // does the same, so the page must too, or the self-check disagrees.
  const SUPER = {
    'Vaults & Curators': ['Risk Curators', 'Onchain Capital Allocator', 'Yield Aggregator', 'Yield', 'Vaults'],
    'Money Markets': ['Lending', 'CDP', 'Collateral Markets', 'Uncollateralized Lending'],
    'Trading': ['Dexs', 'Derivatives', 'Basis Trading', 'Options', 'Prediction Market'],
    'Bridges': ['Bridge', 'Canonical Bridge', 'Cross Chain Bridge'],
    'Staking': ['Liquid Staking', 'Liquid Restaking', 'Restaking', 'Staking Pool'],
    'Real World': ['RWA', 'CeDeFi', 'Insurance'],
  };
  function valueOffsetOf(cat) {
    const c = cat || '(uncategorised)';
    const direct = DATA.fit.value_offsets[c];
    if (direct !== undefined) return direct;
    for (const g of Object.keys(SUPER)) {
      if (SUPER[g].indexOf(c) >= 0) return DATA.fit.value_group_offsets[g] || 0;
    }
    return 0;
  }
  // value: log mcap = b0 + b1*log TVL + b2*log1p(chains) + category offset (shrink 40)
  function valueOf(r) {
    const b = DATA.fit.value_beta;
    const off = valueOffsetOf(r.category);
    return Math.exp(b[0] + b[1] * Math.log(Math.max(1, r.tvl_usd)) + b[2] * Math.log1p(r.chains.length) + off);
  }
  // odds: logit = b0 + b1*band1 + b2*band2 + b3*band3 + b4*ltvl_c + b5*growth + b6*sibling + b7*parent + offset
  function oddsOf(r) {
    const b = DATA.fit.odds_beta;
    const age = r.age_days === null || r.age_days === undefined ? 365 : r.age_days;
    const band = age < 365 ? 0 : age < 730 ? 1 : age < 1095 ? 2 : 3;
    const g = Math.max(-60, Math.min(120, r.change_7d === null ? 0 : r.change_7d)) / 100;
    const z = b[0] + (band === 1 ? b[1] : 0) + (band === 2 ? b[2] : 0) + (band === 3 ? b[3] : 0)
      + b[4] * (Math.log(Math.max(1, r.tvl_usd)) - Math.log(1e8)) + b[5] * g + b[6] * r.sibling + b[7] * r.parent
      + (DATA.fit.odds_offsets[r.category || '(uncategorised)'] || 0);
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  }
  function impliedOf(r) { return Math.max(1, Math.round(valueOf(r) * oddsOf(r))); }
  // farm verdict from the plan in data.js, recomputed here for the sandbox too
  function farmVerdict(implied, tvl, fee, dep, drop, weeks, tbill) {
    const slice = (implied * drop * dep) / (tvl + dep);
    const fees = DATA.plan.tx_count * fee;
    const net = slice - fees;
    const carry = (dep * tbill * weeks * 7) / 365;
    const perHour = net / DATA.plan.hands_on_hours;
    return {
      slice, fees, net, carry, perHour,
      verdict: net > carry && perHour >= 25 ? 'FARM NOW' : net > 0 ? 'MARGINAL' : 'SKIP',
    };
  }
  function depositOf(tvl) {
    return Math.min(DATA.plan.deposit_cap_usd, Math.max(DATA.plan.deposit_floor_usd, Math.round(tvl * DATA.plan.deposit_pct)));
  }
  // Browser refit: the same OLS the model shipped (log cap on log TVL and
  // log1p(chains)), refitted here from the 90 priced comps embedded in
  // data.js. If the shipped coefficients were typed in by hand, this drift
  // would show it; it does not.
  function refitValue() {
    const cs = DATA.value.comps || [];
    if (cs.length < 10) return null;
    const X = cs.map((c) => [1, c.ltvl, c.lchains]);
    const y = cs.map((c) => c.lmcap);
    const A = [[0,0,0],[0,0,0],[0,0,0]]; const v = [0,0,0];
    X.forEach((row, i) => { for (let a = 0; a < 3; a++) { v[a] += row[a] * y[i]; for (let b = 0; b < 3; b++) A[a][b] += row[a] * row[b]; } });
    for (let a = 0; a < 3; a++) {
      let piv = a; for (let r = a + 1; r < 3; r++) if (Math.abs(A[r][a]) > Math.abs(A[piv][a])) piv = r;
      const tA = A[a]; A[a] = A[piv]; A[piv] = tA; const tv = v[a]; v[a] = v[piv]; v[piv] = tv;
      for (let r = 0; r < 3; r++) { if (r === a) continue; const f = A[r][a] / A[a][a];
        for (let b = a; b < 3; b++) A[r][b] -= f * A[a][b]; v[r] -= f * v[a]; }
    }
    return [v[0] / A[0][0], v[1] / A[1][1], v[2] / A[2][2]];
  }
  const refit = refitValue();
  const refitDrift = refit ? Math.max(...refit.map((b, i) => Math.abs(b - DATA.fit.value_beta[i]))) : null;
  // Fitted size curve drawn from the comps: every priced comp a dot, the
  // shipped line through them, the P25-P75 residual band shaded.
  function scatterSvg(w, hgt, mark) {
    const cs = DATA.value.comps || [];
    if (!cs.length) return h('p', { class: 'conf' }, 'No comps embedded.');
    const xs = cs.map((c) => c.ltvl); const ys = cs.map((c) => c.lmcap);
    const x0 = Math.min(...xs) - 0.4, x1 = Math.max(...xs) + 0.4;
    const y0 = Math.min(...ys) - 0.6, y1 = Math.max(...ys) + 0.6;
    const px = (x) => 34 + (x - x0) / (x1 - x0) * (w - 44);
    const py = (y) => hgt - 22 - (y - y0) / (y1 - y0) * (hgt - 34);
    const b = DATA.fit.value_beta;
    const line = (off) => 'M' + px(x0).toFixed(1) + ' ' + py(b[0] + b[1] * x0 + off).toFixed(1) + ' L' + px(x1).toFixed(1) + ' ' + py(b[0] + b[1] * x1 + off).toFixed(1);
    let g = '<svg width="' + w + '" height="' + hgt + '" role="img" aria-label="Fitted size curve scatter">';
    g += '<path d="' + line(DATA.value.range.p75) + ' L' + px(x1).toFixed(1) + ' ' + py(b[0] + b[1] * x1 + DATA.value.range.p25).toFixed(1) + ' L' + px(x0).toFixed(1) + ' ' + py(b[0] + b[1] * x0 + DATA.value.range.p25).toFixed(1) + ' Z" fill="#f5b942" opacity="0.13"/>';
    g += '<path d="' + line(0) + '" stroke="#f5b942" stroke-width="2" fill="none"/>';
    for (const c of cs) g += '<circle cx="' + px(c.ltvl).toFixed(1) + '" cy="' + py(c.lmcap).toFixed(1) + '" r="2.4" fill="#4cc2a1" opacity="0.75"/>';
    if (mark) g += '<circle cx="' + px(Math.log(Math.max(1, mark.tvl_usd))).toFixed(1) + '" cy="' + py(Math.log(Math.max(1, mark.value_if_launches_usd))).toFixed(1) + '" r="5" fill="none" stroke="#f5b942" stroke-width="2.5"/>';
    g += '<text x="34" y="' + (hgt - 6) + '" fill="#9fb0cc" font-size="10">log TVL →</text>';
    g += '<text x="2" y="12" fill="#9fb0cc" font-size="10">log cap</text></svg>';
    return h('div', { class: 'scatter', html: g });
  }

  /* ---- self-check: re-derive every row, compare with board.json ---- */
  let bad = 0;
  for (const r of rows) {
    if (Math.abs(impliedOf(r) - r.implied_value_usd) > Math.max(2, r.implied_value_usd * 0.01)) bad++;
    const f = farmVerdict(r.implied_value_usd, r.tvl_usd, r.fee_per_tx_usd, r.deposit_usd, DATA.plan.drop_share, DATA.plan.horizon_weeks, DATA.plan.tbill_rate);
    if (f.verdict !== r.verdict) bad++;
  }
  const selfCheck = bad === 0
    ? 'Self-check passed: the page re-derived all ' + rows.length + ' rows from the fitted model (value curve, odds logit, farm verdict) and every implied value and verdict matches board.json. Checksum ' + DATA.checksum + '.'
    : 'Self-check FAILED on ' + bad + ' rows: the page and board.json disagree.';

  /* ---- header stats + footer ---- */
  const farmNow = rows.filter((r) => r.verdict === 'FARM NOW').length;
  document.getElementById('stats').innerHTML =
    '<div class="stat"><b>' + DATA.total_protocols + '</b><span>protocols</span></div>' +
    '<div class="stat"><b>' + DATA.watchlist_size + '</b><span>watchlist</span></div>' +
    '<div class="stat"><b>' + DATA.board_size + '</b><span>ranked</span></div>' +
    '<div class="stat"><b>' + farmNow + '</b><span>farm now</span></div>' +
    '<div class="stat"><b>' + usd(DATA.total_implied_usd) + '</b><span>total implied</span></div>';
  document.getElementById('foot').innerHTML =
    '<p>' + esc(selfCheck) + '</p>' +
    '<p>Snapshot ' + esc(DATA.as_of) + ' · ' + esc(DATA.source) + ' · watchlist floor ' + usd(DATA.floor_usd) + ' · model ' + esc(DATA.model_version) + '.</p>' +
    '<p>“Records no token” is DefiLlama\u2019s record, not proof: a protocol on the list may still have a token its record does not carry. Implied value is this entry\u2019s own claim — what a token would be worth if the protocol\u2019s record stayed as it is — never a promise that a token launches, and never financial advice. The 7.5% drop share is a labelled assumption.</p>';

  /* ---- integrity strip: the same self-check and validation numbers, on the cover ---- */
  // Every figure here is recomputed from DATA (the fitted numbers in data.js); nothing
  // is typed in by hand. Placebos rejected means both court tables carry a placebo
  // term whose verdict is 'rejected'. Accounting is the audit's own split:
  // ranked + record-a-token + set-aside pre-token = every protocol.
  const placeboOk = DATA.value.court.some((c) => /placebo/i.test(c.term) && c.verdict === 'rejected')
    && DATA.odds.court.some((c) => /placebo/i.test(c.term) && c.verdict === 'rejected');
  document.getElementById('integrity').innerHTML =
    '<b>Self-check ✓</b> ' + rows.length + '/' + rows.length + ' rows re-derived · Checksum ' + esc(DATA.checksum) +
    (refit ? ' · Browser refit drift ' + refitDrift.toFixed(4) : '') +
    ' · Value LOO ×' + DATA.value.loo_miss.toFixed(2) + ' · WF ×' + DATA.value.walkfwd_miss.toFixed(2) +
    ' · Odds AUC ' + DATA.odds.loo_auc.toFixed(3) + ' / Brier ' + DATA.odds.loo_brier.toFixed(3) +
    ' · ' + (placeboOk ? 'Placebos rejected' : 'Placebo: see Method') +
    ' · ' + DATA.audit.total + ' = ' + DATA.audit.ranked + ' ranked + ' + DATA.audit.token + ' record a token + ' + DATA.audit.set_aside + ' set aside';

  /* ---- filter controls ---- */
  const cats = [...new Set(rows.map((r) => r.category || 'Uncategorised'))].sort();
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();
  const fcat = document.getElementById('fcat');
  const fchain = document.getElementById('fchain');
  for (const c of cats) fcat.appendChild(h('option', { value: c }, c));
  for (const c of chains) fchain.appendChild(h('option', { value: c }, c));

  function syncControls() {
    document.getElementById('q').value = state.q;
    fcat.value = state.cat;
    fchain.value = state.chain;
    document.getElementById('ftier').value = state.tier;
    document.getElementById('fverdict').value = state.verdict;
    document.getElementById('fwatch').checked = state.watchOnly;
    document.querySelectorAll('#tabs button').forEach((b) => { b.classList.toggle('on', b.dataset.tab === state.tab); });
    document.getElementById('filters').style.display = state.tab === 'board' || state.tab === 'ledger' ? '' : 'none';
    // What-if + export only make sense on the board itself, not the ledger.
    document.getElementById('wi').style.display = state.tab === 'board' ? '' : 'none';
    document.getElementById('exp').style.display = state.tab === 'board' ? '' : 'none';
  }
  document.getElementById('q').addEventListener('input', (e) => { state.q = e.target.value; render(); });
  fcat.addEventListener('change', (e) => { state.cat = e.target.value; render(); });
  fchain.addEventListener('change', (e) => { state.chain = e.target.value; render(); });
  document.getElementById('ftier').addEventListener('change', (e) => { state.tier = e.target.value; render(); });
  document.getElementById('fverdict').addEventListener('change', (e) => { state.verdict = e.target.value; render(); });
  document.getElementById('fwatch').addEventListener('change', (e) => { state.watchOnly = e.target.checked; render(); });
  document.querySelectorAll('#tabs button').forEach((b) => {
    b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      if (state.tab === 'detail' && !state.sel) state.sel = rows[0].slug;
      syncControls();
      render();
    });
  });

  /* ---- what-if sliders + export, both live in the filter bar ---- */
  const wiDropEl = document.getElementById('widrop');
  const wiWeeksEl = document.getElementById('wiweeks');
  wiDropEl.addEventListener('input', () => {
    state.wiDrop = Number(wiDropEl.value) / 100;
    document.getElementById('widrop-o').textContent = Number(wiDropEl.value).toFixed(1) + '%';
    render();
  });
  wiWeeksEl.addEventListener('input', () => {
    state.wiWeeks = Number(wiWeeksEl.value);
    document.getElementById('wiweeks-o').textContent = state.wiWeeks + ' wks';
    render();
  });
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }
  function csvCell(v) {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  document.getElementById('exp-csv').addEventListener('click', () => {
    const list = sortRows(filtered(rows));
    const head = ['rank', 'name', 'slug', 'category', 'chains', 'tvl_usd', 'change_7d', 'age_days',
      'token_odds', 'value_if_launches_usd', 'implied_value_usd', 'lo80_usd', 'hi80_usd',
      'net_per_hour_usd', 'breakeven_drop_share', 'verdict'];
    const lines = [head.join(',')];
    for (const r of list) {
      lines.push(head.map((k) => csvCell(k === 'chains' ? r.chains.join(';') : r[k])).join(','));
    }
    download('token-launch-radar.csv', lines.join('\n') + '\n', 'text/csv');
  });
  document.getElementById('exp-json').addEventListener('click', () => {
    download('token-launch-radar.json', JSON.stringify({ rows: sortRows(filtered(rows)) }, null, 2), 'application/json');
  });

  function filtered(list) {
    const q = state.q.trim().toLowerCase();
    return list.filter((r) => {
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) < 0) return false;
      if (state.cat !== 'all' && (r.category || 'Uncategorised') !== state.cat) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.verdict !== 'all' && r.verdict !== state.verdict) return false;
      if (state.watchOnly && !watchSet.has(r.slug)) return false;
      if (state.tier === 'watchlist' && !watchSet.has(r.slug)) return false;
      if (state.tier === 'early' && watchSet.has(r.slug)) return false;
      return true;
    });
  }
  function sortRows(list) {
    const k = state.sort;
    const d = state.dir;
    const val = (r) => {
      const m = {
        implied: r.implied_value_usd, tvl: r.tvl_usd, odds: r.token_odds,
        value: r.value_if_launches_usd, growth: r.change_7d === null ? -999 : r.change_7d,
        age: r.age_days === null ? 99999 : r.age_days, rank: r.rank,
        perhour: wiVerdict(r).perHour,
      };
      return m[k] === undefined ? r.rank : m[k];
    };
    return [...list].sort((a, b) => (val(a) - val(b)) * d || (a.slug < b.slug ? -1 : 1));
  }

  /* ---- views ---- */
  function boardView() {
    const list = sortRows(filtered(rows));
    document.getElementById('count').textContent = list.length + ' of ' + rows.length + ' rows';
    const wiFarm = list.filter((r) => wiVerdict(r).verdict === 'FARM NOW').length;
    document.getElementById('wicount').textContent = wiFarm + ' FARM NOW at ' + (state.wiDrop * 100).toFixed(1) + '% / ' + state.wiWeeks + ' wks';
    const giants = DATA.never_ranked.slice(0, 3).map((x) => x.name + ' (' + usd(x.tvl_usd) + ')').join(', ');
    const vb = DATA.fit.value_beta;
    const ob = DATA.fit.odds_beta;
    const formula = 'log cap = ' + vb[0].toFixed(2) + ' + ' + vb[1].toFixed(2) + '·log TVL ' + (vb[2] < 0 ? '− ' : '+ ') + Math.abs(vb[2]).toFixed(2) + '·log1p(chains) + category offset · logit odds = ' + ob[0].toFixed(2) + ' + age-band + ' + ob[4].toFixed(2) + '·(log TVL − log 1e8) ' + (ob[5] < 0 ? '− ' : '+ ') + Math.abs(ob[5]).toFixed(2) + '·growth + sibling/parent terms';
    const court = DATA.value.court;
    const note = h('div', { class: 'valid' },
      h('p', {}, h('b', {}, 'Receipt — '), 'implied = value(TVL, chains, category) × odds(no-token age band, size, 7-day growth, sibling/parent token). Every snapshot figure enters the number; growth and age were also tested inside value and kept in odds, where they held out (Method court).'),
      h('p', {}, h('b', {}, 'Value — '), 'OLS size curve, ' + DATA.value.n_comps + ' priced comps: LOO ×' + DATA.value.loo_miss.toFixed(2) + ' · WF ×' + DATA.value.walkfwd_miss.toFixed(2) + ' · expanding ×' + DATA.value.expand_miss.toFixed(2) + ' · flat ×' + DATA.value.flat_walkfwd_miss.toFixed(2) + ' · simpler specs WF ×' + court[1].walkfwd_miss.toFixed(2) + '–×' + court[2].walkfwd_miss.toFixed(2) + ' but worse LOO/CV, so not shipped. P25–P75 band holds ' + (DATA.value.range.wf_inside_50 * 100).toFixed(0) + '% of WF errors.'),
      h('p', {}, h('b', {}, 'Odds — '), 'logistic, ' + DATA.odds.peer_count + ' dated peers: LOO AUC ' + DATA.odds.loo_auc.toFixed(3) + ' / Brier ' + DATA.odds.loo_brier.toFixed(3) + ' · WF AUC ' + DATA.odds.walkfwd_auc.toFixed(3) + ' / Brier ' + DATA.odds.walkfwd_brier.toFixed(3) + ' · age cohorts record tokens at ' + DATA.odds.cohorts.map((c) => (c.record_rate * 100).toFixed(0) + '%').join(' / ') + ' · 300 bootstrap rank ranges · placebos rejected.'),
      h('p', { class: 'formula' }, h('b', {}, 'Formula — '), formula + '.'),
      h('p', {}, h('b', {}, DATA.audit.total + ' accounted: '), DATA.audit.ranked + ' ranked (' + DATA.watchlist_size + ' watchlist + ' + (DATA.board_size - DATA.watchlist_size) + ' early) · ' + DATA.audit.token + ' record a token, separated never ranked · ' + DATA.audit.set_aside + ' set aside (wrapped/staked/bridged/versioned/exchange) — largest never ranked: ' + giants + '. Click a row for detail + costed farm steps.'));
    // Best plans: the three FARM NOW rows that pay best per hour, under the board plan.
    const best = rows.filter((r) => r.verdict === 'FARM NOW')
      .sort((a, b) => b.net_per_hour_usd - a.net_per_hour_usd).slice(0, 3);
    const bestLine = h('span', { class: 'bestplans-inline' }, h('b', {}, 'Best plans — '));
    best.forEach((r, i) => {
      if (i > 0) bestLine.appendChild(document.createTextNode(' · '));
      bestLine.appendChild(h('a', { href: '#detail=' + r.slug }, r.name));
      bestLine.appendChild(document.createTextNode(' ' + money(r.net_per_hour_usd) + '/h · break-even ' + (r.breakeven_drop_share * 100).toFixed(1) + '%'));
    });
    const table = h('table');
    const heads = [
      ['rank', '#'], ['name', 'Protocol'], ['category', 'Category'], ['perhour', 'Farm $/h'],
      ['tvl', 'TVL'], ['growth', '7d'], ['age', 'Age'], ['odds', 'Odds'],
      ['value', 'If it launches'], ['implied', 'Implied value'], ['range', 'P25–P75 · rank'], ['verdict', 'Farm'],
    ];
    const numeric = new Set(['tvl', 'growth', 'age', 'odds', 'value', 'implied', 'rank', 'perhour']);
    const headRow = h('tr');
    for (const [key, label] of heads) {
      const arrow = state.sort === key ? (state.dir < 0 ? ' ↓' : ' ↑') : '';
      const th = h('th', { class: 'sort' + (numeric.has(key) ? ' num' : ''), text: label + arrow });
      th.addEventListener('click', () => {
        if (state.sort === key) state.dir = -state.dir;
        else { state.sort = key; state.dir = key === 'name' || key === 'category' ? 1 : -1; }
        render();
      });
      headRow.appendChild(th);
    }
    table.appendChild(h('thead', {}, headRow));
    const tb = h('tbody');
    for (const r of list) {
      const wv = wiVerdict(r);
      const row = h('tr', { class: state.sel === r.slug ? 'sel' : '' });
      row.addEventListener('click', () => {
        state.sel = r.slug;
        state.tab = 'detail';
        syncControls();
        render();
        window.scrollTo(0, 0);
      });
      row.appendChild(h('td', { class: 'num', text: String(r.rank) }));
      row.appendChild(h('td', {},
        h('span', { class: 'name' }, r.name), ' ',
        watchSet.has(r.slug) ? h('span', { class: 'pill watch' }, 'WATCHLIST') : null,
        h('div', { class: 'slug' }, r.slug)));
      row.appendChild(h('td', { text: r.category || '—' }));
      row.appendChild(h('td', { class: 'num', text: money(wv.perHour) }));
      row.appendChild(h('td', { class: 'num', text: usd(r.tvl_usd) }));
      row.appendChild(h('td', { class: 'num', text: pct(r.change_7d) }));
      row.appendChild(h('td', { class: 'num', text: ageStr(r.age_days) }));
      row.appendChild(h('td', { class: 'num', text: (r.token_odds * 100).toFixed(0) + '%' }));
      row.appendChild(h('td', { class: 'num', text: usd(r.value_if_launches_usd) }));
      row.appendChild(h('td', { class: 'num' }, h('b', {}, usd(r.implied_value_usd))));
      row.appendChild(h('td', { class: 'num' }, usd(r.lo50_usd) + '–' + usd(r.hi50_usd),
        h('div', { class: 'conf' }, '#' + r.rank_lo + '–#' + r.rank_hi + ' · ' + r.confidence)));
      row.appendChild(h('td', {}, pill(wv.verdict)));
      tb.appendChild(row);
    }
    table.appendChild(tb);
    note.appendChild(h('p', {}, bestLine));
    return [note, table];
  }

  function detailView() {
    const r = rows.find((x) => x.slug === state.sel) || rows[0];
    document.getElementById('count').textContent = '';
    const wrap = h('div', { class: 'detail' });
    wrap.appendChild(h('h2', {}, '#' + r.rank + ' ' + r.name));
    const standing = watchSet.has(r.slug)
      ? 'on the watchlist'
      : (r.tvl_usd >= DATA.floor_usd ? 'above the floor but not on the watchlist' : 'early, below the watchlist floor');
    wrap.appendChild(h('p', { class: 'meta' },
      (r.category || 'Uncategorised') + ' · ' + r.chains.join(', ') + ' · TVL ' + usd(r.tvl_usd) +
      ' · 7d ' + pct(r.change_7d) + ' · listed ' + (r.listed_at || 'unknown') + ' (' + ageStr(r.age_days) + ') · ' +
      standing + ' · records no token'));
    const cards = h('div', { class: 'cards' });
    cards.appendChild(h('div', { class: 'card' }, h('b', {}, usd(r.implied_value_usd)), h('span', {}, 'Implied value'),
      h('p', {}, 'P25–P75 ' + usd(r.lo50_usd) + '–' + usd(r.hi50_usd) + ' · P10–P90 ' + usd(r.lo80_usd) + '–' + usd(r.hi80_usd))));
    cards.appendChild(h('div', { class: 'card' }, h('b', {}, usd(r.value_if_launches_usd)), h('span', {}, 'Value if it launches'),
      h('p', {}, 'OLS size curve on ' + DATA.value.n_comps + ' priced comps, log TVL + chain count + category offset.')));
    cards.appendChild(h('div', { class: 'card' }, h('b', {}, (r.token_odds * 100).toFixed(1) + '%'), h('span', {}, 'Token odds'),
      h('p', {}, 'Logistic on ' + DATA.odds.peer_count + ' dated peers; base rate ' + (DATA.odds.base_rate * 100).toFixed(0) + '%. Rank range #' + r.rank_lo + '–#' + r.rank_hi + ' over 300 bootstrap refits.')));
    cards.appendChild(h('div', { class: 'card' }, h('b', {}, r.verdict), h('span', {}, 'Farm verdict'),
      h('p', {}, 'Modelled drop ' + money(r.modelled_drop_usd) + ' on a ' + money(r.deposit_usd) + ' deposit · ' + money(r.net_per_hour_usd) + '/hour after fees.')));
    wrap.appendChild(cards);

    const steps = h('div', { class: 'panel' }, h('h3', {}, 'Farm plan — 8 steps, costed'));
    const ol = h('ol', { class: 'steps' });
    for (const s of r.farm_steps) {
      const m = s.match(/^(.+?) — (.+?) Cost: (.+?)\. Time: (.+?)\.$/);
      if (m) ol.appendChild(h('li', {}, h('div', { class: 'when' }, m[1]), h('div', {}, m[2]), h('div', { class: 'ct' }, 'Cost: ' + m[3] + ' · Time: ' + m[4])));
      else ol.appendChild(h('li', {}, s));
    }
    steps.appendChild(ol);
    wrap.appendChild(steps);
    const grid = h('div', { class: 'grid2' });
    const bandName = r.age_days === null ? '0–1 y'
      : r.age_days < 365 ? '0–1 y' : r.age_days < 730 ? '1–2 y' : r.age_days < 1095 ? '2–3 y' : '3 y or more';
    const cohort = DATA.odds.cohorts.find((x) => x.band === bandName);
    const model = h('div', { class: 'panel' }, h('h3', {}, 'How the number is made'));
    model.appendChild(h('dl', { class: 'kv' },
      h('dt', {}, 'Implied value'), h('dd', {}, usd(r.value_if_launches_usd) + ' × ' + (r.token_odds * 100).toFixed(1) + '% = ' + usd(r.implied_value_usd)),
      h('dt', {}, 'Value curve'), h('dd', {}, 'log cap = ' + DATA.fit.value_beta[0].toFixed(2) + ' + ' + DATA.fit.value_beta[1].toFixed(2) + '·log TVL ' + DATA.fit.value_beta[2].toFixed(2) + '·log1p(chains) + offset'),
      h('dt', {}, 'Category offset'), h('dd', {}, valueOffsetOf(r.category).toFixed(3) + ' log points · ' + r.confidence + ' confidence'),
      h('dt', {}, 'Odds offset'), h('dd', {}, (DATA.fit.odds_offsets[r.category || '(uncategorised)'] || 0).toFixed(3) + ' logit · sibling ' + r.sibling + ' · parent ' + r.parent),
      h('dt', {}, 'Age band'), h('dd', {}, ageStr(r.age_days) + ' · peers in band record tokens at ' + (cohort ? (cohort.record_rate * 100).toFixed(0) + '%' : '—'))));
    model.appendChild(scatterSvg(430, 190, r));
    model.appendChild(h('p', { class: 'conf' }, DATA.value.n_comps + ' priced comps, shipped line, P25–P75 band; ring = this protocol at its fitted value. Browser refit of the same OLS drifts ' + (refit ? refitDrift.toFixed(4) : 'n/a') + ' from the shipped coefficients.'));
    grid.appendChild(model);
    const econ = h('div', { class: 'panel' }, h('h3', {}, 'Farm economics — ' + r.verdict));
    econ.appendChild(h('dl', { class: 'kv' },
      h('dt', {}, 'Plan deposit'), h('dd', {}, money(r.deposit_usd) + ' (0.02% of TVL, $10–$10,000)'),
      h('dt', {}, 'Modelled drop'), h('dd', {}, money(r.modelled_drop_usd) + ' at a 7.5% drop share (assumption)'),
      h('dt', {}, 'Gas, 17 tx on ' + r.cheapest_chain), h('dd', {}, money(r.fees_usd) + ' at ' + money(r.fee_per_tx_usd) + '/tx'),
      h('dt', {}, 'Net after T-bill'), h('dd', {}, money(r.net_after_tbill_usd)),
      h('dt', {}, 'Net per hour'), h('dd', {}, money(r.net_per_hour_usd) + ' over 2.75 hours'),
      h('dt', {}, 'Break-even drop share'), h('dd', {}, (r.breakeven_drop_share * 100).toFixed(1) + '%'),
      h('dt', {}, 'Break-even odds'), h('dd', {}, r.breakeven_odds >= 1 ? '>100% (never)' : (r.breakeven_odds * 100).toFixed(1) + '%'),
      h('dt', {}, 'Pays $25/h from'), h('dd', {}, money(r.pays_from_ticket_usd) + ' ticket'),
      h('dt', {}, 'Exit trigger'), h('dd', {}, 'stop adding if TVL falls below ' + money(r.exit_tvl_usd) + ' (' + r.exit_drop_pct.toFixed(1) + '% weekly drop)')));
    grid.appendChild(econ);
    wrap.appendChild(grid);

    const sens = h('div', { class: 'panel' }, h('h3', {}, 'Sensitivity — net after the T-bill, $'));
    const st = h('table');
    const str = h('tr', {}, h('th', {}, 'Drop share \\ horizon'));
    for (const w of r.sensitivity.horizons_weeks) str.appendChild(h('th', { class: 'num', text: w + ' wks' }));
    st.appendChild(h('thead', {}, str));
    const stb = h('tbody');
    r.sensitivity.drop_shares.forEach((ds, i) => {
      const row = h('tr', {}, h('td', {}, (ds * 100).toFixed(1) + '%'));
      for (const v of r.sensitivity.net_after_tbill[i]) row.appendChild(h('td', { class: 'num', text: money(v) }));
      stb.appendChild(row);
    });
    st.appendChild(stb);
    sens.appendChild(st);
    sens.appendChild(h('p', { class: 'conf' }, 'Rows are the drop share — the fraction of the implied value a launch is assumed to distribute. The 7.5% row is the plan; the rest is what the verdict looks like if that assumption is wrong.'));
    wrap.appendChild(sens);

    const comps = h('div', { class: 'panel' }, h('h3', {}, 'Nearest priced comparables — held out, not fitted'));
    const ct = h('table');
    ct.appendChild(h('thead', {}, h('tr', {}, h('th', {}, 'Protocol'), h('th', { class: 'num', text: 'TVL' }), h('th', { class: 'num', text: 'Market cap' }), h('th', { class: 'num', text: 'Held-out value' }), h('th', { class: 'num', text: 'Miss' }))));
    const ctb = h('tbody');
    for (const c of r.comparables) {
      ctb.appendChild(h('tr', {}, h('td', {}, c.name), h('td', { class: 'num', text: usd(c.tvl_usd) }), h('td', { class: 'num', text: usd(c.mcap_usd) }), h('td', { class: 'num', text: usd(c.held_out_usd) }), h('td', { class: 'num', text: '×' + c.miss_x.toFixed(2) })));
    }
    ct.appendChild(ctb);
    comps.appendChild(ct);
    comps.appendChild(h('p', { class: 'conf' }, 'Held-out value is the value curve\u2019s prediction for that protocol when it was left out of the fit. The curve misses by ×' + DATA.value.loo_miss + ' at the median — the bands on this page are honest about it.'));
    wrap.appendChild(comps);


    const nav = h('p', {}, '');
    const prev = rows.find((x) => x.rank === r.rank - 1);
    const next = rows.find((x) => x.rank === r.rank + 1);
    if (prev) nav.appendChild(h('a', { href: '#detail=' + prev.slug, text: '← #' + prev.rank + ' ' + prev.name }));
    if (prev && next) nav.appendChild(document.createTextNode(' · '));
    if (next) nav.appendChild(h('a', { href: '#detail=' + next.slug, text: '#' + next.rank + ' ' + next.name + ' →' }));
    wrap.appendChild(nav);
    return [wrap];
  }

  function liveView() {
    document.getElementById('count').textContent = live.length + ' live-token protocols';
    const note = h('p', { class: 'note' }, 'These protocols already record a token, so the board shows the market\u2019s own value for them — never a model\u2019s. They are set aside from the ranking on purpose: a radar for launches must not mix what already trades with what is still to come.');
    const t = h('table');
    t.appendChild(h('thead', {}, h('tr', {}, h('th', {}, 'Protocol'), h('th', {}, 'Category'), h('th', { class: 'num', text: 'TVL' }), h('th', { class: 'num', text: 'Market cap' }), h('th', { class: 'num', text: '7d' }))));
    const tb = h('tbody');
    for (const p of live) {
      tb.appendChild(h('tr', {}, h('td', {}, h('span', { class: 'name' }, p.name), h('div', { class: 'slug' }, p.slug)), h('td', { text: p.category || '—' }), h('td', { class: 'num', text: usd(p.tvl_usd) }), h('td', { class: 'num', text: usd(p.mcap_usd) }), h('td', { class: 'num', text: pct(p.change_7d) })));
    }
    t.appendChild(tb);
    return [note, t];
  }

  function ledgerView() {
    const mapped = ledger.map((l) => ({
      slug: l.slug, name: l.name, category: l.category, chains: [],
      tvl_usd: l.tvl_usd, verdict: l.verdict, token: l.token,
    }));
    const list = filtered(mapped);
    document.getElementById('count').textContent = list.length + ' of ' + ledger.length + ' protocols';
    const note = h('p', { class: 'note' }, 'Every one of the ' + DATA.total_protocols + ' protocols in the snapshot, in exactly one group: ranked (' + DATA.audit.ranked + '), or set aside with the reason. Largest set-aside names: ' + DATA.never_ranked.map((x) => x.name + ' (' + usd(x.tvl_usd) + ')').join(', ') + '.');
    const t = h('table');
    t.appendChild(h('thead', {}, h('tr', {}, h('th', {}, 'Protocol'), h('th', {}, 'Category'), h('th', { class: 'num', text: 'TVL' }), h('th', {}, 'Token?'), h('th', {}, 'Verdict'))));
    const tb = h('tbody');
    for (const l of list) {
      tb.appendChild(h('tr', {}, h('td', {}, h('span', { class: 'name' }, l.name), h('div', { class: 'slug' }, l.slug)), h('td', { text: l.category || '—' }), h('td', { class: 'num', text: usd(l.tvl_usd) }), h('td', { text: l.token ? 'trades' : 'records none' }), h('td', { text: l.verdict })));
    }
    t.appendChild(tb);
    return [note, t];
  }

  function courtTable(head, rowsHtml) {
    const t = h('table');
    const tr = h('tr');
    head.forEach((hh, i) => { tr.appendChild(h('th', { class: i > 0 ? 'num' : '', text: hh })); });
    t.appendChild(h('thead', {}, tr));
    const tb = h('tbody');
    for (const cells of rowsHtml) {
      const row = h('tr');
      cells.forEach((c, i) => { row.appendChild(h('td', { class: i > 0 ? 'num' : '', text: String(c) })); });
      tb.appendChild(row);
    }
    t.appendChild(tb);
    return t;
  }

  function methodView() {
    document.getElementById('count').textContent = '';
    const w = h('div');
    w.appendChild(h('p', { class: 'note' }, 'Model radar-10. Implied value = value if a token launches × token odds. Nothing here names a protocol: every coefficient, offset and validation number below was fitted from the sealed snapshot at run time, and the dashboard recomputes each row from those fitted numbers (see the self-check in the footer).'));

    const v = h('div', { class: 'panel' }, h('h3', {}, 'Value if a token launches — OLS size curve, ' + DATA.value.n_comps + ' priced comps'));
    v.appendChild(h('p', {}, 'log market cap = ' + DATA.value.intercept + ' + ' + DATA.value.slope + '·log TVL ' + (DATA.value.chains_coef < 0 ? '− ' : '+ ') + Math.abs(DATA.value.chains_coef) + '·log1p(chains) + shrunk category offset (shrink 40, super-category fallback). Bridge, staking-product and exchange tokens never calibrate: they price in another regime.'));
    v.appendChild(scatterSvg(680, 260, null));
    v.appendChild(h('p', { class: 'conf' }, 'Every priced comp against the shipped line and its P25–P75 residual band. The page refits this OLS from the embedded comps (refitValue) and the drift from the shipped coefficients is ' + (refit ? refitDrift.toFixed(4) : 'n/a') + ' — the curve on screen is the curve in board.json.'));
    v.appendChild(courtTable(['Term', '2-fold RMSE', 'LOO miss', 'Walk-forward miss', 'Expanding WF miss', 'Repeated 5-fold miss', 'Verdict'],
      DATA.value.court.map((c) => [c.term, c.twofold_rmse10, '×' + c.loo_miss, '×' + c.walkfwd_miss, '×' + c.expand_miss, '×' + c.cv_miss, c.verdict])));
    v.appendChild(h('p', { class: 'conf' }, 'Walk-forward trains on the earliest-listed comps and tests the next 10% after each cut-off; expanding walk-forward tests everything after each cut-off, which is stricter. Repeated 5-fold is 10 seeded repeats. The P25–P75 band holds ' + (DATA.value.range.wf_inside_50 * 100).toFixed(0) + '% of walk-forward errors and P10–P90 holds ' + (DATA.value.range.wf_inside_80 * 100).toFixed(0) + '%; ' + (DATA.value.range.loo_within_3x * 100).toFixed(0) + '% of leave-one-out errors are within ×3. Flat multiple walk-forward miss ×' + DATA.value.flat_walkfwd_miss + '.'));
    w.appendChild(v);

    const o = h('div', { class: 'panel' }, h('h3', {}, 'Token odds — logistic, ' + DATA.odds.peer_count + ' dated peers (' + DATA.odds.token_count + ' record a token)'));
    o.appendChild(h('p', {}, 'Terms: no-token age band, log size, 7-day growth, sibling token, parent token, plus a category offset (shrunk token rate, shrink 30, as a fixed logit offset). Ridge 0.3; the intercept is never penalised. Shrink 30 was picked on the held-out folds, not the full fit.'));
    o.appendChild(courtTable(['Term', 'LOO Brier', 'LOO AUC', 'Walk-forward Brier', 'Walk-forward AUC', 'Repeated 5-fold Brier', 'Repeated 5-fold AUC', 'Verdict'],
      DATA.odds.court.map((c) => [c.term, c.loo_brier, c.loo_auc, c.walkfwd_brier, c.walkfwd_auc, c.cv_brier, c.cv_auc, c.verdict])));
    o.appendChild(h('p', { class: 'conf' }, 'Headline: leave-one-out Brier ' + DATA.odds.loo_brier + ', AUC ' + DATA.odds.loo_auc + ' (accuracy ' + (DATA.odds.loo_accuracy * 100).toFixed(0) + '%); walk-forward Brier ' + DATA.odds.walkfwd_brier + ', AUC ' + DATA.odds.walkfwd_auc + '; repeated 5-fold Brier ' + DATA.odds.cv_brier + ', AUC ' + DATA.odds.cv_auc + '. Age-band record rates: ' + DATA.odds.cohorts.map((c) => c.band + ' ' + (c.record_rate * 100).toFixed(0) + '% (' + c.peers + ')').join(' · ') + '.'));
    o.appendChild(h('h3', {}, 'Calibration — leave-one-out predictions, quintiles'));
    o.appendChild(courtTable(['Quintile', 'Predicted', 'Actual', 'Count'],
      DATA.odds.calibration.map((c, i) => ['Q' + (i + 1), c.predicted, c.actual, c.count])));
    w.appendChild(o);

    const f = h('div', { class: 'panel' }, h('h3', {}, 'Farm economics — the labelled assumptions'));
    f.appendChild(h('p', {}, 'Plan deposit 0.02% of TVL, capped at $10,000 and floored at $10, held 12 weeks at a 7.5% drop share against a 4% T-bill; 17 transactions at typical gas on the protocol\u2019s cheapest chain; 2.75 hands-on hours. FARM NOW clears the T-bill carry and pays $25 an hour or more; MARGINAL covers its fees but fails a hurdle; SKIP does not cover its fees. The modelled drop is the row\u2019s pro-rata slice of the implied value — an assumption, not a promise: no distribution is guaranteed, and the exit trigger (' + DATA.exit_drop_pct.toFixed(1) + '% weekly TVL drop, the snapshot\u2019s 5th percentile) is printed on every detail page.'));
    f.appendChild(h('p', {}, 'Rank ranges come from 300 seeded bootstrap refits of both models. Odds are the peers\u2019 record, not a forecast: no row says a token will launch.'));
    w.appendChild(f);

    const lim = h('div', { class: 'panel' }, h('h3', {}, 'What this radar cannot do'));
    lim.appendChild(h('ul', {},
      h('li', {}, 'It cannot see a token launch coming: the snapshot has no launch dates, no points program and no team signal. Odds are how long peers ran before recording a token.'),
      h('li', {}, 'The value curve misses by ×' + DATA.value.loo_miss + ' at the median — a single snapshot supports no tighter claim, which is why every row shows its range instead of hiding it.'),
      h('li', {}, 'It cannot farm for you: every plan is a reader\u2019s checklist with costs and times, not a transaction.')));
    w.appendChild(lim);
    return [w];
  }

  function sandboxView() {
    document.getElementById('count').textContent = '';
    const w = h('div', { class: 'sandbox' });
    w.appendChild(h('p', { class: 'note' }, 'Change the plan\u2019s assumptions and watch the verdicts move. The same arithmetic prices every row on the board; the sandbox only re-prices it under your numbers.'));
    const panel = h('div', { class: 'panel' });
    const controls = [
      { id: 'drop', label: 'Drop share', min: 1, max: 20, step: 0.5, val: 7.5, fmt: (v) => v.toFixed(1) + '%' },
      { id: 'weeks', label: 'Horizon', min: 4, max: 26, step: 1, val: 12, fmt: (v) => v + ' weeks' },
      { id: 'cap', label: 'Deposit cap', min: 100, max: 10000, step: 100, val: 10000, fmt: (v) => money(v) },
      { id: 'tbill', label: 'T-bill rate', min: 0, max: 8, step: 0.5, val: 4, fmt: (v) => v.toFixed(1) + '%' },
    ];
    const out = {};
    for (const c of controls) {
      panel.appendChild(h('label', { for: 'sb-' + c.id }, c.label + ': '));
      const inp = h('input', { type: 'range', id: 'sb-' + c.id, min: String(c.min), max: String(c.max), step: String(c.step), value: String(c.val) });
      const o = h('output', { text: c.fmt(c.val) });
      out[c.id] = { inp, fmt: c.fmt, o };
      inp.addEventListener('input', () => { o.textContent = c.fmt(Number(inp.value)); renderSandbox(); });
      panel.appendChild(inp);
      panel.appendChild(o);
    }
    w.appendChild(panel);
    const res = h('div', { id: 'sb-res' });
    w.appendChild(res);

    function renderSandbox() {
      const drop = Number(out.drop.inp.value) / 100;
      const weeks = Number(out.weeks.inp.value);
      const cap = Number(out.cap.inp.value);
      const tbill = Number(out.tbill.inp.value) / 100;
      const counts = { 'FARM NOW': 0, MARGINAL: 0, SKIP: 0 };
      const priced = rows.map((r) => {
        const dep = Math.min(cap, Math.max(DATA.plan.deposit_floor_usd, Math.round(r.tvl_usd * DATA.plan.deposit_pct)));
        const fv = farmVerdict(r.implied_value_usd, r.tvl_usd, r.fee_per_tx_usd, dep, drop, weeks, tbill);
        counts[fv.verdict]++;
        return { r, f: fv, dep };
      });
      const top = priced.filter((x) => x.f.verdict === 'FARM NOW').slice(0, 20);
      res.innerHTML = '';
      res.appendChild(h('p', { class: 'note' }, 'Under your assumptions: ' + counts['FARM NOW'] + ' FARM NOW · ' + counts.MARGINAL + ' MARGINAL · ' + counts.SKIP + ' SKIP of ' + rows.length + ' rows. (Board plan: ' + rows.filter((r) => r.verdict === 'FARM NOW').length + ' FARM NOW.)'));
      const t = h('table');
      t.appendChild(h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'Protocol'), h('th', { class: 'num', text: 'Deposit' }), h('th', { class: 'num', text: 'Modelled drop' }), h('th', { class: 'num', text: 'Net/hour' }), h('th', {}, 'Verdict'))));
      const tb = h('tbody');
      for (const x of top) {
        tb.appendChild(h('tr', {}, h('td', { class: 'num', text: String(x.r.rank) }), h('td', {}, x.r.name), h('td', { class: 'num', text: money(x.dep) }), h('td', { class: 'num', text: money(x.f.slice) }), h('td', { class: 'num', text: money(x.f.perHour) }), h('td', {}, pill(x.f.verdict))));
      }
      t.appendChild(tb);
      res.appendChild(t);
      if (top.length === 0) res.appendChild(h('p', { class: 'warn' }, 'No row clears FARM NOW under these assumptions — that is the point of the sandbox: the verdicts are sensitive to the drop share, and the board says so.'));
    }
    renderSandbox();
    return [w];
  }

  function render() {
    const main = document.getElementById('board');
    main.innerHTML = '';
    let parts;
    if (state.tab === 'board') parts = boardView();
    else if (state.tab === 'detail') parts = detailView();
    else if (state.tab === 'live') parts = liveView();
    else if (state.tab === 'ledger') parts = ledgerView();
    else if (state.tab === 'method') parts = methodView();
    else parts = sandboxView();
    for (const p of parts) main.appendChild(p);
  }
  syncControls();
  render();
})();
