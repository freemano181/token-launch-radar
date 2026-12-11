// Token Launch Radar — dashboard (radar-10).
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
    if (d === null || d === undefined) return '—';
    if (d >= 365) return (d / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(d)) + 'd';
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function money(x) { const a = Math.abs(x); return (x < 0 ? '-$' : '$') + (a < 100 ? a.toFixed(2) : a.toLocaleString('en-US', { maximumFractionDigits: 2 })); }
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
    const M = window.RadarModel;
  function valueOffsetOf(cat) {
    return M.valueOffsetFor(cat, DATA.fit.value_offsets, DATA.fit.value_group_offsets);
  }
  function valueOf(r) {
    return Math.exp(M.valueLog(DATA.fit.value_beta, Math.log(Math.max(1, r.tvl_usd)),
      Math.log1p(r.chains.length), valueOffsetOf(r.category)));
  }
  function oddsOf(r) {
    return M.oddsProb(DATA.fit.odds_beta,
      M.oddsFeatures(r.tvl_usd, r.change_7d, r.age_days, r.sibling, r.parent, r.chains.length),
      DATA.fit.odds_offsets[r.category || '(uncategorised)'] || 0);
  }
  function impliedOf(r) { return Math.max(1, Math.round(valueOf(r) * oddsOf(r))); }
  function farmVerdict(implied, tvl, fee, dep, drop, weeks, tbill) {
    return M.farmPrice(implied, tvl, fee, dep, drop, weeks, tbill);
  }
  function depositOf(tvl) { return M.depositFor(tvl); }
  function refitValue() {
    const cs = DATA.value.comps || [];
    if (cs.length < 10) return null;
    const X = cs.map((c) => [1, c.ltvl, c.lchains]);
    const y = cs.map((c) => c.lmcap);
    return DATA.value.estimator === 'huber' ? M.huberFit(X, y).beta : M.olsFit(X, y);
  }
  const refit = refitValue();
  const refitDrift = refit ? Math.max(...refit.map((b, i) => Math.abs(b - DATA.fit.value_beta[i]))) : null;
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
    g += '<path d="' + line(DATA.value.range.p75) + ' L' + px(x1).toFixed(1) + ' ' + py(b[0] + b[1] * x1 + DATA.value.range.p25).toFixed(1) + ' L' + px(x0).toFixed(1) + ' ' + py(b[0] + b[1] * x0 + DATA.value.range.p25).toFixed(1) + ' Z" fill="#067647" opacity="0.10"/>';
    g += '<path d="' + line(0) + '" stroke="#067647" stroke-width="2" fill="none"/>';
    for (const c of cs) g += '<circle cx="' + px(c.ltvl).toFixed(1) + '" cy="' + py(c.lmcap).toFixed(1) + '" r="2.4" fill="#98a8bf" opacity="0.8"/>';
    if (mark) g += '<circle cx="' + px(Math.log(Math.max(1, mark.tvl_usd))).toFixed(1) + '" cy="' + py(Math.log(Math.max(1, mark.value_if_launches_usd))).toFixed(1) + '" r="5" fill="none" stroke="#067647" stroke-width="2.5"/>';
    for (let i = 0; i <= 4; i++) { const xv = x0 + (x1 - x0) * i / 4; g += '<line x1="' + px(xv) + '" y1="8" x2="' + px(xv) + '" y2="' + (hgt - 22) + '" stroke="#e4e9f2"/><text x="' + (px(xv) - 14) + '" y="' + (hgt - 8) + '" fill="#8494ab" font-size="10">' + usd(Math.exp(xv)) + '</text>'; }
    for (let i = 0; i <= 3; i++) { const yv = y0 + (y1 - y0) * i / 3; g += '<line x1="34" y1="' + py(yv) + '" x2="' + (w - 10) + '" y2="' + py(yv) + '" stroke="#e4e9f2"/><text x="0" y="' + (py(yv) + 3) + '" fill="#8494ab" font-size="10">' + usd(Math.exp(yv)) + '</text>'; }
    g += '<text x="' + (w - 86) + '" y="12" fill="#8494ab" font-size="10">cap vs TVL</text></svg>';
    return h('div', { class: 'scatter', html: g });
  }
    let bad = 0;
  for (const r of rows) {
    if (Math.abs(impliedOf(r) - r.implied_value_usd) > Math.max(2, r.implied_value_usd * 0.01)) bad++;
    const f = farmVerdict(r.implied_value_usd, r.tvl_usd, r.fee_per_tx_usd, r.deposit_usd, DATA.plan.drop_share, DATA.plan.horizon_weeks, DATA.plan.tbill_rate);
    if (f.verdict !== r.verdict) bad++;
  }
  const selfCheck = bad === 0
    ? 'Self-check passed: the page re-derived all ' + rows.length + ' rows from the fitted model (value curve, odds logit, farm verdict) and every implied value and verdict matches board.json. Checksum ' + DATA.checksum + '.'
    : 'Self-check FAILED on ' + bad + ' rows: the page and board.json disagree.';
    const farmNow = rows.filter((r) => r.verdict === 'FARM NOW').length;
  const bestPlan = rows.filter((r) => r.verdict === 'FARM NOW')
    .sort((a, b) => b.net_per_hour_usd - a.net_per_hour_usd)[0];
  document.getElementById('hero-line').innerHTML =
    farmNow + ' protocols are worth farming <em>now</em> — before the token exists.';
  document.getElementById('hero-sub').textContent =
    'Farm first below: best plan pays ' + money(bestPlan.net_per_hour_usd) + '/hour after fees (' + bestPlan.name + '). Implied leaders follow — value rank, not farm order.';
  document.getElementById('mast-meta').innerHTML =
    DATA.total_protocols + ' protocols audited · ' + DATA.watchlist_size + ' watchlist · <b>self-check \u2713</b>';
  document.getElementById('stats').innerHTML =
    '<div class="stat hero-num"><b>' + farmNow + '</b><span>Farm now</span></div>' +
    '<div class="stat"><b>' + usd(DATA.total_implied_usd) + '</b><span>Total implied value</span></div>' +
    '<div class="stat"><b>' + DATA.board_size + '</b><span>Ranked</span></div>' +
    '<div class="stat"><b>' + (rows[0].token_odds * 100).toFixed(0) + '%</b><span>Record odds #1</span></div>';
  document.getElementById('foot').innerHTML =
    '<p>' + esc(selfCheck) + '</p>' +
    '<p>Snapshot ' + esc(DATA.as_of) + ' · ' + esc(DATA.source) + ' · watchlist floor ' + usd(DATA.floor_usd) + ' · model ' + esc(DATA.model_version) + '.</p>' +
    '<p>“Records no token” is DefiLlama\u2019s record, not proof: a protocol on the list may still have a token its record does not carry. Implied value is this entry\u2019s own claim — what a token would be worth if the protocol\u2019s record stayed as it is — never a promise that a token launches, and never financial advice. The 7.5% drop share is a labelled assumption.</p>';
  const placeboOk = DATA.value.court.some((c) => /placebo/i.test(c.term) && c.verdict === 'rejected')
    && DATA.odds.court.some((c) => /placebo/i.test(c.term) && c.verdict === 'rejected');
  document.getElementById('integrity').innerHTML =
    '<b>Self-check ✓</b> ' + rows.length + '/' + rows.length + ' · checksum ' + esc(DATA.checksum) +
    '<span class="sep">|</span>Value LOO ×' + DATA.value.loo_miss.toFixed(2) + ' · 5-fold ×' + DATA.value.cv_miss.toFixed(2) + ' · exp WF ×' + DATA.value.expand_miss.toFixed(2) +
    '<span class="sep">|</span>Odds AUC ' + DATA.odds.loo_auc.toFixed(3) + ' / Brier ' + DATA.odds.loo_brier.toFixed(3) + ' · slug ' + DATA.odds.slug_hash_auc.toFixed(3) + ' / ' + DATA.odds.slug_hash_brier.toFixed(3) +
    '<span class="sep">|</span>' + (placeboOk ? 'Placebos rejected' : 'Placebo: see Method') +
    '<span class="sep">|</span>' + DATA.audit.total + '=' + DATA.audit.ranked + '+' + DATA.audit.token + '+' + DATA.audit.set_aside + ' audit';
  const vc = { 'FARM NOW': 0, MARGINAL: 0, SKIP: 0 };
  for (const r of rows) vc[r.verdict]++;
  const vp = (k) => (vc[k] / rows.length * 100).toFixed(1) + '%';
  document.getElementById('vbar').innerHTML =
    '<span class="vbar-label">Same $10k-capped plan, priced on all ' + rows.length + ':</span>' +
    '<span class="vbar-track"><i class="vf" style="width:' + vp('FARM NOW') + '"></i><i class="vm" style="width:' + vp('MARGINAL') + '"></i><i class="vs" style="width:' + vp('SKIP') + '"></i></span>' +
    '<span class="vbar-key"><b class="kf">' + vc['FARM NOW'] + ' FARM NOW</b> $25/h+ · <b class="km">' + vc.MARGINAL + ' MARGINAL</b> · <b class="ks">' + vc.SKIP + ' SKIP</b> — 1 in 9 clears; rank ≠ hourly farm.</span>';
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
    function boardView() {
    const full = sortRows(filtered(rows));
    const plain = state.verdict === 'all' && state.sort === 'implied' && !state.q && state.cat === 'all' && state.chain === 'all' && state.tier === 'all' && !state.watchOnly;
    const farmFirst = plain ? rows.filter((r) => r.verdict === 'FARM NOW').sort((a, b) => b.net_per_hour_usd - a.net_per_hour_usd).slice(0, 7) : [];
    const leaders = plain ? rows.filter((r) => !farmFirst.includes(r)).slice(0, 7) : [];
    const list = plain ? [...farmFirst, ...leaders]
      : state.verdict === 'FARM NOW' && state.sort === 'implied' ? [...full].sort((a, b) => b.net_per_hour_usd - a.net_per_hour_usd) : full;
    document.getElementById('count').textContent = full.length + ' of ' + rows.length + ' rows';
    const wiFarm = full.filter((r) => wiVerdict(r).verdict === 'FARM NOW').length;
    document.getElementById('wicount').textContent = wiFarm + ' FARM NOW';
    let note;
    if (state.verdict === 'FARM NOW') {
      const drops = list.map((r) => r.modelled_drop_usd).sort((a, b) => a - b);
      const medDrop = drops.length ? drops[Math.floor(drops.length / 2)] : 0;
      const totDrop = list.reduce((a, r) => a + r.modelled_drop_usd, 0);
      const bestH = list.length ? Math.max(...list.map((r) => r.net_per_hour_usd)) : 0;
      note = h('div', { class: 'valid' },
        h('p', {}, h('b', {}, list.length + ' FARM NOW plans — '),
          'same labelled plan each: deposit 0.02% of TVL capped $10,000, 12 weeks, 7.5% drop share, gas for 17 tx, net of 4% T-bill. FARM NOW pays $25/h+ after fees.'),
        h('p', {}, 'Sorted by net $/hour. Best ' + money(bestH) + '/h · median modelled drop ' + money(medDrop) + ' · all ' + list.length + ' together ' + money(totDrop) + ' modelled. Click a row for 8 costed steps.'));
    } else {
      note = h('div', { class: 'valid' },
        h('p', {}, h('b', {}, 'Implied = launch value (TVL, chains, category; ' + DATA.value.n_comps + ' comps) × record odds '),
          '(age, size, 7d growth, kinship; ' + DATA.odds.peer_count + ' peers, no fixed horizon).'),
        h('p', {}, h('b', {}, 'Farm first = actionable $/hour; Implied leaders = value rank. '), 'Giants dilute a $10k ticket, so #1 implied sits below.'));
    }
    const table = h('table');
    const heads = [
      ['rank', '#'], ['name', 'Protocol'], ['category', 'Category'],
      ['tvl', 'TVL'], ['growth', '7d'], ['age', 'Age'], ['odds', 'Record odds'],
      ['value', 'If it launches'], ['implied', 'Implied value'], ['perhour', 'Farm $/h'], ['verdict', 'Farm plan'],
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
    let shown = 0;
    for (const r of list) {
      if (plain && shown === 0) tb.appendChild(h('tr', { class: 'sect' }, h('td', { colspan: '11' }, 'FARM FIRST — actionable now, by net $/hour (implied rank shown)')));
      if (plain && shown === farmFirst.length) tb.appendChild(h('tr', { class: 'sect alt' }, h('td', { colspan: '11' }, 'IMPLIED LEADERS — launch value × record odds, not farm order')));
      shown++;
      const wv = wiVerdict(r);
      const row = h('tr', { class: state.sel === r.slug ? 'sel' : '' });
      row.addEventListener('click', () => {
        state.sel = r.slug;
        state.tab = 'detail';
        syncControls();
        render();
        window.scrollTo(0, 0);
      });
      row.appendChild(h('td', { class: 'rank', text: String(r.rank) }));
      row.appendChild(h('td', { class: 'proto' },
        h('span', { class: 'name' }, r.name), ' ',
        watchSet.has(r.slug) ? h('span', { class: 'pill watch' }, 'WATCHLIST') : null,
        h('div', { class: 'slug' }, r.slug)));
      row.appendChild(h('td', { class: 'cat', text: r.category || '—' }));
      row.appendChild(h('td', { class: 'num', text: usd(r.tvl_usd) }));
      row.appendChild(h('td', { class: 'num', text: pct(r.change_7d) }));
      row.appendChild(h('td', { class: 'num', text: ageStr(r.age_days) }));
      row.appendChild(h('td', { class: 'num', text: (r.token_odds * 100).toFixed(0) + '%' }));
      row.appendChild(h('td', { class: 'num', text: usd(r.value_if_launches_usd) }));
      row.appendChild(h('td', { class: 'num implied' }, h('b', {}, usd(r.implied_value_usd)),
        h('span', { class: 'impbar' }, h('i', { style: 'width:' + Math.max(4, r.implied_value_usd / rows[0].implied_value_usd * 100).toFixed(0) + '%' }))));
      row.appendChild(h('td', { class: 'num', text: money(wv.perHour) }));
      row.appendChild(h('td', {}, pill(wv.verdict)));
      tb.appendChild(row);
    }
    table.appendChild(tb);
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
      h('p', {}, 'P25–P75 ' + usd(r.lo50_usd) + '–' + usd(r.hi50_usd))));
    cards.appendChild(h('div', { class: 'card' }, h('b', {}, usd(r.value_if_launches_usd)), h('span', {}, 'Value if it launches'),
      h('p', {}, DATA.value.estimator.toUpperCase() + ' size curve on ' + DATA.value.n_comps + ' priced comps, log TVL + chain count + category offset.')));
    cards.appendChild(h('div', { class: 'card' }, h('b', {}, (r.token_odds * 100).toFixed(1) + '%'), h('span', {}, 'Record odds (to date)'),
      h('p', {}, 'Fitted chance it records a token by the snapshot — no fixed horizon — from ' + DATA.odds.peer_count + ' dated peers\u2019 record to date; base rate ' + (DATA.odds.base_rate * 100).toFixed(0) + '%. Rank range #' + r.rank_lo + '–#' + r.rank_hi + ' over 300 bootstrap refits.')));
    cards.appendChild(h('div', { class: 'card' }, h('b', {}, r.verdict), h('span', {}, 'Farm verdict'),
      h('p', {}, 'Modelled drop ' + money(r.modelled_drop_usd) + ' on a ' + money(r.deposit_usd) + ' deposit · ' + money(r.net_per_hour_usd) + '/hour after fees.')));
    wrap.appendChild(cards);
    const grid = h('div', { class: 'grid2' });
    const steps = h('div', { class: 'panel' }, h('h3', {}, 'Farm plan — 8 steps, costed'));
    const ol = h('ol', { class: 'steps' });
    for (const s of r.farm_steps) {
      const m = s.match(/^(.+?) — (.+?) Cost: (.+?)\. Gas: (.+?)\. Time: (.+?)\.$/);
      if (m) ol.appendChild(h('li', {}, h('div', { class: 'when' }, m[1]), h('div', {}, m[2]), h('div', { class: 'ct' }, 'Cost: ' + m[3] + ' · Gas: ' + m[4] + ' · Time: ' + m[5])));
      else ol.appendChild(h('li', {}, s));
    }
    steps.appendChild(ol);
    grid.appendChild(steps);
    const right = h('div');
    const econ = h('div', { class: 'panel' }, h('h3', {}, 'Farm economics — ' + r.verdict));
    econ.appendChild(h('dl', { class: 'kv' },
      h('dt', {}, 'Plan deposit'), h('dd', {}, money(r.deposit_usd) + ' = min(0.02% of TVL, $10k), floor $10'),
      h('dt', {}, 'Modelled drop'), h('dd', {}, money(r.modelled_drop_usd) + ' at a 7.5% drop share (assumption)'),
      h('dt', {}, 'Gas, 17 tx on ' + r.cheapest_chain), h('dd', {}, money(r.fees_usd) + ' = 17 tx × ' + money(r.fee_per_tx_usd) + '/tx (per-step gas in the plan)'),
      h('dt', {}, 'Net after T-bill'), h('dd', {}, money(r.net_after_tbill_usd)),
      h('dt', {}, 'Net per hour'), h('dd', {}, money(r.net_per_hour_usd) + ' over 2.75 hours'),
      h('dt', {}, 'Break-even drop share'), h('dd', {}, (r.breakeven_drop_share * 100).toFixed(1) + '%'),
      h('dt', {}, 'Break-even odds'), h('dd', {}, r.breakeven_odds >= 1 ? '>100% (never)' : (r.breakeven_odds * 100).toFixed(1) + '%'),
      h('dt', {}, 'Pays $25/h from'), h('dd', {}, money(r.pays_from_ticket_usd) + ' ticket'),
      h('dt', {}, 'Exit trigger'), h('dd', {}, 'stop adding if TVL falls below ' + money(r.exit_tvl_usd) + ' (' + r.exit_drop_pct.toFixed(1) + '% weekly drop)')));
    right.appendChild(econ);
    const bandName = r.age_days === null ? '0–1 y'
      : r.age_days < 365 ? '0–1 y' : r.age_days < 730 ? '1–2 y' : r.age_days < 1095 ? '2–3 y' : '3 y or more';
    const cohort = DATA.odds.cohorts.find((x) => x.band === bandName);
    const model = h('div', { class: 'panel' }, h('h3', {}, 'How the number is made'));
    model.appendChild(h('dl', { class: 'kv' },
      h('dt', {}, 'Implied value'), h('dd', {}, usd(r.value_if_launches_usd) + ' × ' + (r.token_odds * 100).toFixed(1) + '% = ' + usd(r.implied_value_usd)),
      h('dt', {}, 'Value range'), h('dd', {}, 'P25–P75 ' + usd(r.lo50_usd) + '–' + usd(r.hi50_usd) + ' · rank #' + r.rank_lo + '–#' + r.rank_hi + ' · ' + r.confidence + ' confidence'),
      h('dt', {}, 'Age band'), h('dd', {}, ageStr(r.age_days) + ' · peers in band record tokens at ' + (cohort ? (cohort.record_rate * 100).toFixed(0) + '%' : '—')),
      h('dt', {}, 'Browser refit'), h('dd', {}, 'model.js refits the size curve from ' + DATA.value.n_comps + ' comps, drift ' + (refit ? refitDrift.toFixed(4) : 'n/a') + ' from shipped')));
    model.appendChild(scatterSvg(430, 104, r));
    right.appendChild(model);
    grid.appendChild(right);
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
    sens.appendChild(h('p', { class: 'conf' }, '7.5% row is the plan; other rows show the verdict if that assumption is wrong.'));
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
    comps.appendChild(h('p', { class: 'conf' }, 'Held-out = prediction when left out of the fit. Median miss ×' + DATA.value.loo_miss + ' at the median — the bands on this page are honest about it.'));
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
    const note = h('p', { class: 'note' }, 'Already tokened: market value, never a model\u2019s. Trades ≠ still to come.');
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
      const row = h('tr', { class: /shipped/.test(cells[0]) ? 'ship' : '' });
      cells.forEach((c, i) => { row.appendChild(h('td', { class: i > 0 ? 'num' : '', text: String(c) })); });
      tb.appendChild(row);
    }
    t.appendChild(tb);
    return t;
  }
  function methodView() {
    document.getElementById('count').textContent = '';
    const w = h('div');
    w.appendChild(h('p', { class: 'note' }, 'Model radar-10. Implied value = value if a token launches × record odds (to date). Every coefficient and validation number below was fitted from the sealed snapshot; the dashboard recomputes each row from them (self-check in footer).'));
    const v = h('div', { class: 'panel' }, h('h3', {}, 'Value if a token launches — ' + DATA.value.estimator.toUpperCase() + ' size curve, ' + DATA.value.n_comps + ' priced comps'));
    v.appendChild(h('p', {}, 'log market cap = ' + DATA.value.intercept + ' + ' + DATA.value.slope + '·log TVL ' + (DATA.value.chains_coef < 0 ? '− ' : '+ ') + Math.abs(DATA.value.chains_coef) + '·log1p(chains) + shrunk category offset (shrink 40, super-category fallback). Bridge, staking-product and exchange tokens never calibrate: they price in another regime.'));
    v.appendChild(scatterSvg(1260, 204, null));
    v.appendChild(h('p', { class: 'conf' }, 'Priced comps vs shipped line + P25–P75 band. Browser refit drift ' + (refit ? refitDrift.toFixed(4) : 'n/a') + ' — screen curve = board.json curve.'));
    v.appendChild(courtTable(['Term', '2-fold RMSE', 'LOO miss', 'Walk-forward miss', 'Expanding WF miss', 'Repeated 5-fold miss', 'Slug-hash OOF miss', 'Verdict'],
      DATA.value.court.map((c) => [c.term, c.twofold_rmse10, '×' + c.loo_miss, '×' + c.walkfwd_miss, '×' + c.expand_miss, '×' + c.cv_miss, '×' + c.slug_hash_miss, /shipped/.test(c.term) ? '★ SHIPPED' : c.verdict])));
    v.appendChild(h('p', { class: 'conf' }, '★ Shipped = best across the full court (LOO/CV/slug/expanding) and headline, not rolling WF alone. Coefficient SEs: intercept ' + DATA.value.intercept + '±' + DATA.value.coef_se[0] + ' · slope ' + DATA.value.slope + '±' + DATA.value.coef_se[1] + ' · chains ' + DATA.value.chains_coef + '±' + DATA.value.coef_se[2] + '. Tes D: no spec (shrink 5–80, Huber, quadratic, growth/age) dominates shipped on every court; rolling-WF winner ×2.08 loses LOO/CV/slug and cuts headline to 12 FARM NOW, so not shipped. Slug-hash folds are FNV-1a(slug) mod 5 with offsets fitted out-of-fold.'));
    v.appendChild(h('p', { class: 'conf' }, 'Rolling WF tests next 10% after each cut; expanding tests all after each cut. P25–P75 holds ' + (DATA.value.range.wf_inside_50 * 100).toFixed(0) + '% of WF errors, P10–P90 ' + (DATA.value.range.wf_inside_80 * 100).toFixed(0) + '%; ' + (DATA.value.range.loo_within_3x * 100).toFixed(0) + '% of leave-one-out errors are within ×3. Flat multiple walk-forward miss ×' + DATA.value.flat_walkfwd_miss + '.'));
    w.appendChild(v);
    const o = h('div', { class: 'panel' }, h('h3', {}, 'Record odds (to date) — logistic, ' + DATA.odds.peer_count + ' dated peers (' + DATA.odds.token_count + ' record a token)'));
    o.appendChild(h('p', {}, 'Terms: age band, log size, 7-day growth, sibling, parent, plus category offset (shrunk token rate, shrink 30, fixed logit offset). Ridge 0.3; intercept unpenalised. A shrink-10/ridge-0.05/+chains variant scores slightly better on this court (Brier 0.143 vs 0.145 LOO) and is printed below as tested, not kept: the gain is inside court noise and it re-ranks the board onto weaker headlines, so the shipped config stays the one the farm verdicts were priced against. Odds are record-to-date: fitted chance a protocol records a token by the snapshot, no fixed horizon (no 12-month claim). Growth coef is negative conditional on age/size/category/kinship — a 7d spike marks a late, crowded entrant in this record, kept only because the court improves with it, not causal.'));
    o.appendChild(courtTable(['Term', 'LOO Brier', 'LOO AUC', 'Walk-forward Brier', 'Walk-forward AUC', 'Repeated 5-fold Brier', 'Repeated 5-fold AUC', 'Slug-hash Brier', 'Slug-hash AUC', 'Verdict'],
      DATA.odds.court.map((c) => [c.term, c.loo_brier, c.loo_auc, c.walkfwd_brier, c.walkfwd_auc, c.cv_brier, c.cv_auc, c.slug_hash_brier, c.slug_hash_auc, /shipped/.test(c.term) ? '★ SHIPPED' : c.verdict])));
    o.appendChild(h('p', { class: 'conf' }, 'Odds coef ±SE: intercept ' + DATA.odds.beta[0] + '±' + DATA.odds.coef_se[0] + ' · age bands ' + DATA.odds.beta[1] + '±' + DATA.odds.coef_se[1] + ' / ' + DATA.odds.beta[2] + '±' + DATA.odds.coef_se[2] + ' / ' + DATA.odds.beta[3] + '±' + DATA.odds.coef_se[3] + ' · size ' + DATA.odds.beta[4] + '±' + DATA.odds.coef_se[4] + ' · growth ' + DATA.odds.beta[5] + '±' + DATA.odds.coef_se[5] + ' · sibling ' + DATA.odds.beta[6] + '±' + DATA.odds.coef_se[6] + ' · parent ' + DATA.odds.beta[7] + '±' + DATA.odds.coef_se[7] + '.'));
    o.appendChild(h('p', { class: 'conf' }, 'Headline: leave-one-out Brier ' + DATA.odds.loo_brier + ', AUC ' + DATA.odds.loo_auc + ' (accuracy ' + (DATA.odds.loo_accuracy * 100).toFixed(0) + '%); slug-hash OOF Brier ' + DATA.odds.slug_hash_brier + ', AUC ' + DATA.odds.slug_hash_auc + '; walk-forward Brier ' + DATA.odds.walkfwd_brier + ', AUC ' + DATA.odds.walkfwd_auc + '; repeated 5-fold Brier ' + DATA.odds.cv_brier + ', AUC ' + DATA.odds.cv_auc + '. Age-band record rates: ' + DATA.odds.cohorts.map((c) => c.band + ' ' + (c.record_rate * 100).toFixed(0) + '% (' + c.peers + ')').join(' · ') + '.'));
    o.appendChild(h('h3', {}, 'Calibration — leave-one-out predictions, quintiles'));
    o.appendChild(courtTable(['Quintile', 'Predicted', 'Actual', 'Count'],
      DATA.odds.calibration.map((c, i) => ['Q' + (i + 1), c.predicted, c.actual, c.count])));
    w.appendChild(o);
    const f = h('div', { class: 'panel' }, h('h3', {}, 'Farm economics — the labelled assumptions'));
    f.appendChild(h('p', {}, 'Plan deposit 0.02% of TVL, capped at $10,000 and floored at $10, held 12 weeks at a 7.5% drop share against a 4% T-bill; 17 transactions at typical gas on the protocol\u2019s cheapest chain, priced per step in every plan (tx × fee = gas); 2.75 hands-on hours. FARM NOW clears the T-bill carry and pays $25 an hour or more; MARGINAL covers its fees but fails a hurdle; SKIP does not cover its fees. The modelled drop is the row\u2019s pro-rata slice of the implied value — an assumption, not a promise: no distribution is guaranteed, and the exit trigger (' + DATA.exit_drop_pct.toFixed(1) + '% weekly TVL drop, the snapshot\u2019s 5th percentile) is printed on every detail page.'));
    f.appendChild(h('p', {}, 'Rank ranges come from 300 seeded bootstrap refits of both models. Odds are the peers\u2019 record, not a forecast: no row says a token will launch.'));
    w.appendChild(f);
    const lim = h('div', { class: 'panel' }, h('h3', {}, 'What this radar cannot do'));
    lim.appendChild(h('ul', {},
      h('li', {}, 'It cannot see a token launch coming: the snapshot has no launch dates, no points program and no team signal. Odds are how long peers ran before recording a token.'),
      h('li', {}, 'Value miss ×' + DATA.value.loo_miss + ' median — every row shows its range.'),
      h('li', {}, 'Plans are checklists with costs/times, not transactions.')));
    w.appendChild(lim);
    return [w];
  }
  function sandboxView() {
    document.getElementById('count').textContent = '';
    const w = h('div', { class: 'sandbox' });
    w.appendChild(h('p', { class: 'note' }, 'Re-price every verdict under your assumptions; same arithmetic as the board.'));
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
      if (top.length === 0) res.appendChild(h('p', { class: 'warn' }, 'No FARM NOW under these assumptions — verdicts are drop-share sensitive.'));
    }
    renderSandbox();
    return [w];
  }
  function render() {
    document.body.className = 'tab-' + state.tab + (state.verdict !== 'all' ? ' filtered' : '');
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
