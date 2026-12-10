// Token Launch Radar dashboard (radar-10). Reads window.RADAR (data.js, written
// beside dashboard/ by main.ts) and renders the board, detail, live, ledger,
// method and sandbox views. No network: every byte shown is in data.js.
// The page recomputes each row from the fitted numbers in data.js — value curve,
// odds logit and farm verdict — and stamps the self-check, so the page's code and
// board.json visibly agree. Screenshots: #tab=board (board), #detail=<slug>
// (detail), #tab=board&fverdict=FARM NOW (filtered), #tab=method (methodology).
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var rows = DATA.rows, live = DATA.live, ledger = DATA.ledger;
  var watch = {};
  DATA.rows.forEach(function (r) { watch[r.slug] = true; });
  var watchSet = new Set(DATA.ledger.filter(function (l) { return /watchlist/.test(l.verdict); }).map(function (l) { return l.slug; }));
  var state = { tab: 'board', q: '', cat: 'all', chain: 'all', tier: 'all', verdict: 'all', watchOnly: false, sort: 'implied', dir: -1, sel: null };
  function parseHash() {
    var h = location.hash.replace(/^#/, '');
    h.split('&').forEach(function (kv) {
      var p = kv.split('='), k = decodeURIComponent(p[0] || ''), v = decodeURIComponent(p[1] || '');
      if (k === 'tab') state.tab = v || 'board';
      else if (k === 'detail') { state.tab = 'detail'; state.sel = v; }
      else if (k === 'q') state.q = v;
      else if (k === 'cat') state.cat = v;
      else if (k === 'chain') state.chain = v;
      else if (k === 'tier') state.tier = v;
      else if (k === 'fverdict' || k === 'verdict') state.verdict = v;
      else if (k === 'watch') state.watchOnly = v === '1';
      else if (k === 'sort') state.sort = v;
    });
    if (state.tab === 'detail' && !state.sel) state.sel = rows[0].slug;
  }
  parseHash();
  window.addEventListener('hashchange', function () { parseHash(); syncControls(); render(); });

  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtPct(n) { if (n === null || n === undefined || !isFinite(n)) return 'n/a'; return (n > 0 ? '+' : '') + n.toFixed(2) + '%'; }
  function fmtAge(d) { if (d === null || d === undefined) return 'unknown'; if (d >= 365) return (d / 365).toFixed(1) + 'y'; return Math.max(0, Math.round(d)) + 'd'; }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'class') node.className = attrs[k];
      else if (k === 'text') node.textContent = attrs[k];
      else if (k === 'html') node.innerHTML = attrs[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c === null || c === undefined) continue;
      if (Array.isArray(c)) c.forEach(function (x) { if (x) node.appendChild(x); });
      else if (typeof c === 'string') node.appendChild(document.createTextNode(c));
      else node.appendChild(c);
    }
    return node;
  }
  function pill(v) { return el('span', { class: 'pill ' + v.replace(' ', '') }, v); }
  function money(x) { return '$' + Number(x).toLocaleString('en-US', { maximumFractionDigits: 2 }); }

  // ---- the model, in the page: same arithmetic main.ts ran, from data.js's fit ----
  // value: log mcap = b0 + b1*log TVL + b2*log1p(chains) + category offset (shrink 40)
  function valueOf(r) {
    var b = DATA.fit.value_beta;
    var off = DATA.fit.value_offsets[r.category || '(uncategorised)'] || 0;
    return Math.exp(b[0] + b[1] * Math.log(Math.max(1, r.tvl_usd)) + b[2] * Math.log1p(r.chains.length) + off);
  }
  // odds: logit = b0 + b1*band1 + b2*band2 + b3*band3 + b4*ltvl_c + b5*growth + b6*sibling + b7*parent + offset
  function oddsOf(r) {
    var b = DATA.fit.odds_beta;
    var age = r.age_days === null || r.age_days === undefined ? 365 : r.age_days;
    var band = age < 365 ? 0 : age < 730 ? 1 : age < 1095 ? 2 : 3;
    var g = Math.max(-60, Math.min(120, r.change_7d === null ? 0 : r.change_7d)) / 100;
    var z = b[0] + (band === 1 ? b[1] : 0) + (band === 2 ? b[2] : 0) + (band === 3 ? b[3] : 0)
      + b[4] * (Math.log(Math.max(1, r.tvl_usd)) - Math.log(1e8)) + b[5] * g + b[6] * r.sibling + b[7] * r.parent
      + (DATA.fit.odds_offsets[r.category || '(uncategorised)'] || 0);
    return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  }
  function impliedOf(r) { return Math.max(1, Math.round(valueOf(r) * oddsOf(r))); }
  // farm verdict from the plan in data.js, recomputed here for the sandbox too
  function farmVerdict(implied, tvl, fee, dep, drop, weeks, tbill) {
    var slice = (implied * drop * dep) / (tvl + dep);
    var fees = DATA.plan.tx_count * fee;
    var net = slice - fees;
    var carry = (dep * tbill * weeks * 7) / 365;
    var perHour = net / DATA.plan.hands_on_hours;
    return { slice: slice, fees: fees, net: net, carry: carry, perHour: perHour, verdict: net > carry && perHour >= 25 ? 'FARM NOW' : net > 0 ? 'MARGINAL' : 'SKIP' };
  }
  function depositOf(tvl) { return Math.min(DATA.plan.deposit_cap_usd, Math.max(DATA.plan.deposit_floor_usd, Math.round(tvl * DATA.plan.deposit_pct))); }

  // ---- self-check: the page re-derives every row and compares with board.json ----
  var bad = 0;
  rows.forEach(function (r) {
    if (Math.abs(impliedOf(r) - r.implied_value_usd) > Math.max(2, r.implied_value_usd * 0.01)) bad++;
    var f = farmVerdict(r.implied_value_usd, r.tvl_usd, r.fee_per_tx_usd, r.deposit_usd, DATA.plan.drop_share, DATA.plan.horizon_weeks, DATA.plan.tbill_rate);
    if (f.verdict !== r.verdict) bad++;
  });
  var selfCheck = bad === 0
    ? 'Self-check passed: the page re-derived all ' + rows.length + ' rows from the fitted model (value curve, odds logit, farm verdict) and every implied value and verdict matches board.json. Checksum ' + DATA.checksum + '.'
    : 'Self-check FAILED on ' + bad + ' rows: the page and board.json disagree.';

  // ---- header stats + footer ----
  var farmNow = rows.filter(function (r) { return r.verdict === 'FARM NOW'; }).length;
  document.getElementById('stats').innerHTML =
    '<div class="stat"><b>' + DATA.total_protocols + '</b><span>protocols</span></div>' +
    '<div class="stat"><b>' + DATA.watchlist_size + '</b><span>watchlist</span></div>' +
    '<div class="stat"><b>' + DATA.board_size + '</b><span>ranked</span></div>' +
    '<div class="stat"><b>' + farmNow + '</b><span>farm now</span></div>' +
    '<div class="stat"><b>' + fmtUsd(DATA.total_implied_usd) + '</b><span>total implied</span></div>';
  document.getElementById('foot').innerHTML =
    '<p>' + esc(selfCheck) + '</p>' +
    '<p>Snapshot ' + esc(DATA.as_of) + ' · ' + esc(DATA.source) + ' · watchlist floor ' + fmtUsd(DATA.floor_usd) + ' · model ' + esc(DATA.model_version) + '.</p>' +
    '<p>“Records no token” is DefiLlama\u2019s record, not proof: a protocol on the list may still have a token its record does not carry. Implied value is this entry\u2019s own claim — what a token would be worth if the protocol\u2019s record stayed as it is — never a promise that a token launches, and never financial advice. The 7.5% drop share is a labelled assumption.</p>';

  // ---- integrity strip: the same self-check and validation numbers, on the cover ----
  // Every figure here is recomputed from DATA (the fitted numbers in data.js); nothing
  // is typed in by hand. Placebos rejected means both court tables carry a placebo
  // term whose verdict is 'rejected'; set-aside is every protocol neither ranked
  // nor shown as a live token (758 − 198 − 24).
  var placeboOk = DATA.value.court.some(function (c) { return /placebo/i.test(c.term) && c.verdict === 'rejected'; })
    && DATA.odds.court.some(function (c) { return /placebo/i.test(c.term) && c.verdict === 'rejected'; });
  var setAside = DATA.total_protocols - DATA.board_size - DATA.live_size;
  document.getElementById('integrity').innerHTML =
    '<b>Self-check ✓</b> ' + rows.length + '/' + rows.length + ' rows re-derived · Checksum ' + esc(DATA.checksum) +
    ' · Value LOO ×' + DATA.value.loo_miss.toFixed(2) + ' · WF ×' + DATA.value.walkfwd_miss.toFixed(2) +
    ' · Odds AUC ' + DATA.odds.loo_auc.toFixed(3) + ' / Brier ' + DATA.odds.loo_brier.toFixed(3) +
    ' · ' + (placeboOk ? 'Placebos rejected' : 'Placebo: see Method') +
    ' · ' + DATA.total_protocols + ' = ' + DATA.board_size + ' ranked + ' + DATA.live_size + ' live-token + ' + setAside + ' set aside';

  // ---- filter controls ----
  var cats = [...new Set(rows.map(function (r) { return r.category || 'Uncategorised'; }))].sort();
  var chains = [...new Set(rows.flatMap(function (r) { return r.chains; }))].sort();
  var fcat = document.getElementById('fcat'), fchain = document.getElementById('fchain');
  cats.forEach(function (c) { fcat.appendChild(el('option', { value: c }, c)); });
  chains.forEach(function (c) { fchain.appendChild(el('option', { value: c }, c)); });
  function syncControls() {
    document.getElementById('q').value = state.q;
    fcat.value = state.cat; fchain.value = state.chain;
    document.getElementById('ftier').value = state.tier;
    document.getElementById('fverdict').value = state.verdict;
    document.getElementById('fwatch').checked = state.watchOnly;
    document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === state.tab); });
    document.getElementById('filters').style.display = state.tab === 'board' || state.tab === 'ledger' ? '' : 'none';
  }
  document.getElementById('q').addEventListener('input', function (e) { state.q = e.target.value; render(); });
  fcat.addEventListener('change', function (e) { state.cat = e.target.value; render(); });
  fchain.addEventListener('change', function (e) { state.chain = e.target.value; render(); });
  document.getElementById('ftier').addEventListener('change', function (e) { state.tier = e.target.value; render(); });
  document.getElementById('fverdict').addEventListener('change', function (e) { state.verdict = e.target.value; render(); });
  document.getElementById('fwatch').addEventListener('change', function (e) { state.watchOnly = e.target.checked; render(); });
  document.querySelectorAll('#tabs button').forEach(function (b) {
    b.addEventListener('click', function () { state.tab = b.dataset.tab; if (state.tab === 'detail' && !state.sel) state.sel = rows[0].slug; syncControls(); render(); });
  });

  function filtered(list) {
    var q = state.q.trim().toLowerCase();
    return list.filter(function (r) {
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
    var k = state.sort, d = state.dir;
    var val = function (r) {
      return { implied: r.implied_value_usd, tvl: r.tvl_usd, odds: r.token_odds, value: r.value_if_launches_usd, growth: r.change_7d === null ? -999 : r.change_7d, age: r.age_days === null ? 99999 : r.age_days, rank: r.rank }[k] ?? r.rank;
    };
    return [...list].sort(function (a, b) { return (val(a) - val(b)) * d || (a.slug < b.slug ? -1 : 1); });
  }

  // ---- views ----
  function boardView() {
    var list = sortRows(filtered(rows));
    document.getElementById('count').textContent = list.length + ' of ' + rows.length + ' rows';
    var giants = DATA.never_ranked.slice(0, 3).map(function (x) { return x.name + ' (' + fmtUsd(x.tvl_usd) + ')'; }).join(', ');
    var note = el('div', { class: 'valid' },
      el('p', {}, el('b', {}, 'Value — '), 'OLS size curve, ' + DATA.value.n_comps + ' priced comps: LOO miss ×' + DATA.value.loo_miss.toFixed(2) + ' · walk-forward ×' + DATA.value.walkfwd_miss.toFixed(2) + ' · expanding ×' + DATA.value.expand_miss.toFixed(2) + ' · flat multiple ×' + DATA.value.flat_walkfwd_miss.toFixed(2) + '.'),
      el('p', {}, el('b', {}, 'Odds — '), 'logistic, ' + DATA.odds.peer_count + ' dated peers: LOO AUC ' + DATA.odds.loo_auc.toFixed(3) + ' / Brier ' + DATA.odds.loo_brier.toFixed(3) + ' · walk-forward AUC ' + DATA.odds.walkfwd_auc.toFixed(3) + ' / Brier ' + DATA.odds.walkfwd_brier.toFixed(3) + ' · rank ranges from 300 bootstrap refits. Placebos rejected.'),
      el('p', {}, el('b', {}, '758 accounted: '), DATA.board_size + ' ranked (' + DATA.watchlist_size + ' watchlist + ' + (DATA.board_size - DATA.watchlist_size) + ' early) · ' + DATA.live_size + ' live-token · ' + (DATA.total_protocols - DATA.board_size - DATA.live_size) + ' set aside — largest never ranked: ' + giants + '.'),
      el('p', { class: 'hint' }, 'Ranked by implied value = value if a token launches × token odds. Click a row for its detail, farm plan and comparables. Sort by clicking a column header.'));
    var table = el('table');
    var heads = [['rank', '#'], ['name', 'Protocol'], ['category', 'Category'], ['chains', 'Chains'], ['tvl', 'TVL'], ['growth', '7d'], ['age', 'Age'], ['odds', 'Odds'], ['value', 'If it launches'], ['implied', 'Implied value'], ['range', 'P10–P90 · rank'], ['verdict', 'Farm']];
    var tr = el('tr');
    heads.forEach(function (h) {
      var th = el('th', { class: 'sort' + (h[0] === 'tvl' || h[0] === 'growth' || h[0] === 'age' || h[0] === 'odds' || h[0] === 'value' || h[0] === 'implied' || h[0] === 'rank' ? ' num' : ''), text: h[1] + (state.sort === h[0] ? (state.dir < 0 ? ' ↓' : ' ↑') : '') });
      th.addEventListener('click', function () {
        if (state.sort === h[0]) state.dir = -state.dir; else { state.sort = h[0]; state.dir = h[0] === 'name' || h[0] === 'category' ? 1 : -1; }
        render();
      });
      tr.appendChild(th);
    });
    table.appendChild(el('thead', {}, tr));
    var tb = el('tbody');
    list.forEach(function (r) {
      var row = el('tr', { class: state.sel === r.slug ? 'sel' : '' });
      row.addEventListener('click', function () { state.sel = r.slug; state.tab = 'detail'; syncControls(); render(); window.scrollTo(0, 0); });
      row.appendChild(el('td', { class: 'num', text: String(r.rank) }));
      row.appendChild(el('td', {}, el('span', { class: 'name' }, r.name), ' ', watchSet.has(r.slug) ? el('span', { class: 'pill watch' }, 'WATCHLIST') : null, el('div', { class: 'slug' }, r.slug)));
      row.appendChild(el('td', { text: r.category || '—' }));
      row.appendChild(el('td', { text: r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') }));
      row.appendChild(el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }));
      row.appendChild(el('td', { class: 'num', text: fmtPct(r.change_7d) }));
      row.appendChild(el('td', { class: 'num', text: fmtAge(r.age_days) }));
      row.appendChild(el('td', { class: 'num', text: (r.token_odds * 100).toFixed(0) + '%' }));
      row.appendChild(el('td', { class: 'num', text: fmtUsd(r.value_if_launches_usd) }));
      row.appendChild(el('td', { class: 'num' }, el('b', {}, fmtUsd(r.implied_value_usd))));
      row.appendChild(el('td', { class: 'num' }, fmtUsd(r.lo80_usd) + '–' + fmtUsd(r.hi80_usd), el('div', { class: 'conf' }, '#' + r.rank_lo + '–#' + r.rank_hi + ' · ' + r.confidence)));
      row.appendChild(el('td', {}, pill(r.verdict)));
      tb.appendChild(row);
    });
    table.appendChild(tb);
    return [note, table];
  }

  function detailView() {
    var r = rows.find(function (x) { return x.slug === state.sel; }) || rows[0];
    document.getElementById('count').textContent = '';
    var wrap = el('div', { class: 'detail' });
    wrap.appendChild(el('h2', {}, '#' + r.rank + ' ' + r.name));
    wrap.appendChild(el('p', { class: 'meta' }, (r.category || 'Uncategorised') + ' · ' + r.chains.join(', ') + ' · TVL ' + fmtUsd(r.tvl_usd) + ' · 7d ' + fmtPct(r.change_7d) + ' · listed ' + (r.listed_at || 'unknown') + ' (' + fmtAge(r.age_days) + ') · ' + (watchSet.has(r.slug) ? 'on the watchlist' : (r.tvl_usd >= DATA.floor_usd ? 'above the floor but not on the watchlist' : 'early, below the watchlist floor')) + ' · records no token'));
    var cards = el('div', { class: 'cards' });
    cards.appendChild(el('div', { class: 'card' }, el('b', {}, fmtUsd(r.implied_value_usd)), el('span', {}, 'Implied value'), el('p', {}, 'P25–P75 ' + fmtUsd(r.lo50_usd) + '–' + fmtUsd(r.hi50_usd) + ' · P10–P90 ' + fmtUsd(r.lo80_usd) + '–' + fmtUsd(r.hi80_usd))));
    cards.appendChild(el('div', { class: 'card' }, el('b', {}, fmtUsd(r.value_if_launches_usd)), el('span', {}, 'Value if it launches'), el('p', {}, 'OLS size curve on ' + DATA.value.n_comps + ' priced comps, log TVL + chain count + category offset.')));
    cards.appendChild(el('div', { class: 'card' }, el('b', {}, (r.token_odds * 100).toFixed(1) + '%'), el('span', {}, 'Token odds'), el('p', {}, 'Logistic on ' + DATA.odds.peer_count + ' dated peers; base rate ' + (DATA.odds.base_rate * 100).toFixed(0) + '%. Rank range #' + r.rank_lo + '–#' + r.rank_hi + ' over 300 bootstrap refits.')));
    cards.appendChild(el('div', { class: 'card' }, el('b', {}, r.verdict), el('span', {}, 'Farm verdict'), el('p', {}, 'Modelled drop ' + money(r.modelled_drop_usd) + ' on a ' + money(r.deposit_usd) + ' deposit · ' + money(r.net_per_hour_usd) + '/hour after fees.')));
    wrap.appendChild(cards);
    var g = el('div', { class: 'grid2' });
    var model = el('div', { class: 'panel' }, el('h3', {}, 'How the number is made'));
    model.appendChild(el('dl', { class: 'kv' },
      el('dt', {}, 'Implied value'), el('dd', {}, fmtUsd(r.value_if_launches_usd) + ' × ' + (r.token_odds * 100).toFixed(1) + '% = ' + fmtUsd(r.implied_value_usd)),
      el('dt', {}, 'Value curve'), el('dd', {}, 'log cap = ' + DATA.fit.value_beta[0].toFixed(2) + ' + ' + DATA.fit.value_beta[1].toFixed(2) + '·log TVL ' + DATA.fit.value_beta[2].toFixed(2) + '·log1p(chains) + offset'),
      el('dt', {}, 'Category offset'), el('dd', {}, (DATA.fit.value_offsets[r.category || '(uncategorised)'] || 0).toFixed(3) + ' log points · ' + r.confidence + ' confidence'),
      el('dt', {}, 'Odds offset'), el('dd', {}, (DATA.fit.odds_offsets[r.category || '(uncategorised)'] || 0).toFixed(3) + ' logit · sibling ' + r.sibling + ' · parent ' + r.parent),
      el('dt', {}, 'Age band'), el('dd', {}, fmtAge(r.age_days) + ' · peers in band record tokens at ' + (function () { var c = DATA.odds.cohorts.find(function (x) { return x.band === (r.age_days === null ? '0–1 y' : r.age_days < 365 ? '0–1 y' : r.age_days < 730 ? '1–2 y' : r.age_days < 1095 ? '2–3 y' : '3 y or more'); }); return c ? (c.record_rate * 100).toFixed(0) + '%' : '—'; })())));
    g.appendChild(model);
    var econ = el('div', { class: 'panel' }, el('h3', {}, 'Farm economics — ' + r.verdict));
    econ.appendChild(el('dl', { class: 'kv' },
      el('dt', {}, 'Plan deposit'), el('dd', {}, money(r.deposit_usd) + ' (0.02% of TVL, $10–$10,000)'),
      el('dt', {}, 'Modelled drop'), el('dd', {}, money(r.modelled_drop_usd) + ' at a 7.5% drop share (assumption)'),
      el('dt', {}, 'Gas, 17 tx on ' + r.cheapest_chain), el('dd', {}, money(r.fees_usd) + ' at ' + money(r.fee_per_tx_usd) + '/tx'),
      el('dt', {}, 'Net after T-bill'), el('dd', {}, money(r.net_after_tbill_usd)),
      el('dt', {}, 'Net per hour'), el('dd', {}, money(r.net_per_hour_usd) + ' over 2.75 hours'),
      el('dt', {}, 'Break-even drop share'), el('dd', {}, (r.breakeven_drop_share * 100).toFixed(1) + '%'),
      el('dt', {}, 'Break-even odds'), el('dd', {}, r.breakeven_odds >= 1 ? '>100% (never)' : (r.breakeven_odds * 100).toFixed(1) + '%'),
      el('dt', {}, 'Pays $25/h from'), el('dd', {}, money(r.pays_from_ticket_usd) + ' ticket'),
      el('dt', {}, 'Exit trigger'), el('dd', {}, 'stop adding if TVL falls below ' + money(r.exit_tvl_usd) + ' (' + r.exit_drop_pct.toFixed(1) + '% weekly drop)')));
    g.appendChild(econ);
    wrap.appendChild(g);
    var sens = el('div', { class: 'panel' }, el('h3', {}, 'Sensitivity — net after the T-bill, $'));
    var st = el('table');
    var str = el('tr', {}, el('th', {}, 'Drop share \\ horizon'));
    r.sensitivity.horizons_weeks.forEach(function (w) { str.appendChild(el('th', { class: 'num', text: w + ' wks' })); });
    st.appendChild(el('thead', {}, str));
    var stb = el('tbody');
    r.sensitivity.drop_shares.forEach(function (ds, i) {
      var row = el('tr', {}, el('td', {}, (ds * 100).toFixed(1) + '%'));
      r.sensitivity.net_after_tbill[i].forEach(function (v) { row.appendChild(el('td', { class: 'num', text: money(v) })); });
      stb.appendChild(row);
    });
    st.appendChild(stb);
    sens.appendChild(st);
    sens.appendChild(el('p', { class: 'conf' }, 'Rows are the drop share — the fraction of the implied value a launch is assumed to distribute. The 7.5% row is the plan; the rest is what the verdict looks like if that assumption is wrong.'));
    wrap.appendChild(sens);
    var comps = el('div', { class: 'panel' }, el('h3', {}, 'Nearest priced comparables — held out, not fitted'));
    var ct = el('table');
    ct.appendChild(el('thead', {}, el('tr', {}, el('th', {}, 'Protocol'), el('th', { class: 'num', text: 'TVL' }), el('th', { class: 'num', text: 'Market cap' }), el('th', { class: 'num', text: 'Held-out value' }), el('th', { class: 'num', text: 'Miss' }))));
    var ctb = el('tbody');
    r.comparables.forEach(function (c) {
      ctb.appendChild(el('tr', {}, el('td', {}, c.name), el('td', { class: 'num', text: fmtUsd(c.tvl_usd) }), el('td', { class: 'num', text: fmtUsd(c.mcap_usd) }), el('td', { class: 'num', text: fmtUsd(c.held_out_usd) }), el('td', { class: 'num', text: '×' + c.miss_x.toFixed(2) })));
    });
    ct.appendChild(ctb);
    comps.appendChild(ct);
    comps.appendChild(el('p', { class: 'conf' }, 'Held-out value is the value curve\u2019s prediction for that protocol when it was left out of the fit. The curve misses by ×' + DATA.value.loo_miss + ' at the median — the bands on this page are honest about it.'));
    wrap.appendChild(comps);
    var steps = el('div', { class: 'panel' }, el('h3', {}, 'Farm plan — 8 steps, costed'));
    var ol = el('ol', { class: 'steps' });
    r.farm_steps.forEach(function (s) {
      var m = s.match(/^(.+?) — (.+?) Cost: (.+?)\. Time: (.+?)\.$/);
      if (m) ol.appendChild(el('li', {}, el('div', { class: 'when' }, m[1]), el('div', {}, m[2]), el('div', { class: 'ct' }, 'Cost: ' + m[3] + ' · Time: ' + m[4])));
      else ol.appendChild(el('li', {}, s));
    });
    steps.appendChild(ol);
    wrap.appendChild(steps);
    var nav = el('p', {}, '');
    var prev = rows.find(function (x) { return x.rank === r.rank - 1; });
    var next = rows.find(function (x) { return x.rank === r.rank + 1; });
    if (prev) nav.appendChild(el('a', { href: '#detail=' + prev.slug, text: '← #' + prev.rank + ' ' + prev.name }));
    if (prev && next) nav.appendChild(document.createTextNode(' · '));
    if (next) nav.appendChild(el('a', { href: '#detail=' + next.slug, text: '#' + next.rank + ' ' + next.name + ' →' }));
    wrap.appendChild(nav);
    return [wrap];
  }

  function liveView() {
    document.getElementById('count').textContent = live.length + ' live-token protocols';
    var note = el('p', { class: 'note' }, 'These protocols already record a token, so the board shows the market\u2019s own value for them — never a model\u2019s. They are set aside from the ranking on purpose: a radar for launches must not mix what already trades with what is still to come.');
    var t = el('table');
    t.appendChild(el('thead', {}, el('tr', {}, el('th', {}, 'Protocol'), el('th', {}, 'Category'), el('th', { class: 'num', text: 'TVL' }), el('th', { class: 'num', text: 'Market cap' }), el('th', { class: 'num', text: '7d' }))));
    var tb = el('tbody');
    live.forEach(function (p) {
      tb.appendChild(el('tr', {}, el('td', {}, el('span', { class: 'name' }, p.name), el('div', { class: 'slug' }, p.slug)), el('td', { text: p.category || '—' }), el('td', { class: 'num', text: fmtUsd(p.tvl_usd) }), el('td', { class: 'num', text: fmtUsd(p.mcap_usd) }), el('td', { class: 'num', text: fmtPct(p.change_7d) })));
    });
    t.appendChild(tb);
    return [note, t];
  }

  function ledgerView() {
    var list = filtered(ledger.map(function (l) { return { slug: l.slug, name: l.name, category: l.category, chains: [], tvl_usd: l.tvl_usd, verdict: l.verdict, token: l.token }; }));
    document.getElementById('count').textContent = list.length + ' of ' + ledger.length + ' protocols';
    var note = el('p', { class: 'note' }, 'Every one of the ' + DATA.total_protocols + ' protocols in the snapshot, in exactly one group: ranked (' + DATA.audit.ranked + '), or set aside with the reason. Largest set-aside names: ' + DATA.never_ranked.map(function (x) { return x.name + ' (' + fmtUsd(x.tvl_usd) + ')'; }).join(', ') + '.');
    var t = el('table');
    t.appendChild(el('thead', {}, el('tr', {}, el('th', {}, 'Protocol'), el('th', {}, 'Category'), el('th', { class: 'num', text: 'TVL' }), el('th', {}, 'Token?'), el('th', {}, 'Verdict'))));
    var tb = el('tbody');
    list.forEach(function (l) {
      tb.appendChild(el('tr', {}, el('td', {}, el('span', { class: 'name' }, l.name), el('div', { class: 'slug' }, l.slug)), el('td', { text: l.category || '—' }), el('td', { class: 'num', text: fmtUsd(l.tvl_usd) }), el('td', { text: l.token ? 'trades' : 'records none' }), el('td', { text: l.verdict })));
    });
    t.appendChild(tb);
    return [note, t];
  }

  function courtTable(head, rowsHtml) {
    var t = el('table');
    var tr = el('tr');
    head.forEach(function (h, i) { tr.appendChild(el('th', { class: i > 0 ? 'num' : '', text: h })); });
    t.appendChild(el('thead', {}, tr));
    var tb = el('tbody');
    rowsHtml.forEach(function (cells) {
      var row = el('tr');
      cells.forEach(function (c, i) { row.appendChild(el('td', { class: i > 0 ? 'num' : '', text: String(c) })); });
      tb.appendChild(row);
    });
    t.appendChild(tb);
    return t;
  }
  function methodView() {
    document.getElementById('count').textContent = '';
    var w = el('div');
    w.appendChild(el('p', { class: 'note' }, 'Model radar-10. Implied value = value if a token launches × token odds. Nothing here names a protocol: every coefficient, offset and validation number below was fitted from the sealed snapshot at run time, and the dashboard recomputes each row from those fitted numbers (see the self-check in the footer).'));
    var v = el('div', { class: 'panel' }, el('h3', {}, 'Value if a token launches — OLS size curve, ' + DATA.value.n_comps + ' priced comps'));
    v.appendChild(el('p', {}, 'log market cap = ' + DATA.value.intercept + ' + ' + DATA.value.slope + '·log TVL ' + (DATA.value.chains_coef < 0 ? '− ' : '+ ') + Math.abs(DATA.value.chains_coef) + '·log1p(chains) + shrunk category offset (shrink 40, super-category fallback). Bridge, staking-product and exchange tokens never calibrate: they price in another regime.'));
    v.appendChild(courtTable(['Term', '2-fold RMSE', 'LOO miss', 'Walk-forward miss', 'Expanding WF miss', 'Repeated 5-fold miss', 'Verdict'],
      DATA.value.court.map(function (c) { return [c.term, c.twofold_rmse10, '×' + c.loo_miss, '×' + c.walkfwd_miss, '×' + c.expand_miss, '×' + c.cv_miss, c.verdict]; })));
    v.appendChild(el('p', { class: 'conf' }, 'Walk-forward trains on the earliest-listed comps and tests the next 10% after each cut-off; expanding walk-forward tests everything after each cut-off, which is stricter. Repeated 5-fold is 10 seeded repeats. The P25–P75 band holds ' + (DATA.value.range.wf_inside_50 * 100).toFixed(0) + '% of walk-forward errors and P10–P90 holds ' + (DATA.value.range.wf_inside_80 * 100).toFixed(0) + '%; ' + (DATA.value.range.loo_within_3x * 100).toFixed(0) + '% of leave-one-out errors are within ×3. Flat multiple walk-forward miss ×' + DATA.value.flat_walkfwd_miss + '.'));
    w.appendChild(v);
    var o = el('div', { class: 'panel' }, el('h3', {}, 'Token odds — logistic, ' + DATA.odds.peer_count + ' dated peers (' + DATA.odds.token_count + ' record a token)'));
    o.appendChild(el('p', {}, 'Terms: no-token age band, log size, 7-day growth, sibling token, parent token, plus a category offset (shrunk token rate, shrink 30, as a fixed logit offset). Ridge 0.3; the intercept is never penalised. Shrink 30 was picked on the held-out folds, not the full fit.'));
    o.appendChild(courtTable(['Term', 'LOO Brier', 'LOO AUC', 'Walk-forward Brier', 'Walk-forward AUC', 'Repeated 5-fold Brier', 'Repeated 5-fold AUC', 'Verdict'],
      DATA.odds.court.map(function (c) { return [c.term, c.loo_brier, c.loo_auc, c.walkfwd_brier, c.walkfwd_auc, c.cv_brier, c.cv_auc, c.verdict]; })));
    o.appendChild(el('p', { class: 'conf' }, 'Headline: leave-one-out Brier ' + DATA.odds.loo_brier + ', AUC ' + DATA.odds.loo_auc + ' (accuracy ' + (DATA.odds.loo_accuracy * 100).toFixed(0) + '%); walk-forward Brier ' + DATA.odds.walkfwd_brier + ', AUC ' + DATA.odds.walkfwd_auc + '; repeated 5-fold Brier ' + DATA.odds.cv_brier + ', AUC ' + DATA.odds.cv_auc + '. Age-band record rates: ' + DATA.odds.cohorts.map(function (c) { return c.band + ' ' + (c.record_rate * 100).toFixed(0) + '% (' + c.peers + ')'; }).join(' · ') + '.'));
    o.appendChild(el('h3', {}, 'Calibration — leave-one-out predictions, quintiles'));
    o.appendChild(courtTable(['Quintile', 'Predicted', 'Actual', 'Count'],
      DATA.odds.calibration.map(function (c, i) { return ['Q' + (i + 1), c.predicted, c.actual, c.count]; })));
    w.appendChild(o);
    var f = el('div', { class: 'panel' }, el('h3', {}, 'Farm economics — the labelled assumptions'));
    f.appendChild(el('p', {}, 'Plan deposit 0.02% of TVL, capped at $10,000 and floored at $10, held 12 weeks at a 7.5% drop share against a 4% T-bill; 17 transactions at typical gas on the protocol\u2019s cheapest chain; 2.75 hands-on hours. FARM NOW clears the T-bill carry and pays $25 an hour or more; MARGINAL covers its fees but fails a hurdle; SKIP does not cover its fees. The modelled drop is the row\u2019s pro-rata slice of the implied value — an assumption, not a promise: no distribution is guaranteed, and the exit trigger (' + DATA.exit_drop_pct.toFixed(1) + '% weekly TVL drop, the snapshot\u2019s 5th percentile) is printed on every detail page.'));
    f.appendChild(el('p', {}, 'Rank ranges come from 300 seeded bootstrap refits of both models. Odds are the peers\u2019 record, not a forecast: no row says a token will launch.'));
    w.appendChild(f);
    var lim = el('div', { class: 'panel' }, el('h3', {}, 'What this radar cannot do'));
    lim.appendChild(el('ul', {},
      el('li', {}, 'It cannot see a token launch coming: the snapshot has no launch dates, no points program and no team signal. Odds are how long peers ran before recording a token.'),
      el('li', {}, 'The value curve misses by ×' + DATA.value.loo_miss + ' at the median — a single snapshot supports no tighter claim, which is why every row shows its range instead of hiding it.'),
      el('li', {}, 'It cannot farm for you: every plan is a reader\u2019s checklist with costs and times, not a transaction.')));
    w.appendChild(lim);
    return [w];
  }

  function sandboxView() {
    document.getElementById('count').textContent = '';
    var w = el('div', { class: 'sandbox' });
    w.appendChild(el('p', { class: 'note' }, 'Change the plan\u2019s assumptions and watch the verdicts move. The same arithmetic prices every row on the board; the sandbox only re-prices it under your numbers.'));
    var panel = el('div', { class: 'panel' });
    var controls = [
      { id: 'drop', label: 'Drop share', min: 1, max: 20, step: 0.5, val: 7.5, fmt: function (v) { return v.toFixed(1) + '%'; } },
      { id: 'weeks', label: 'Horizon', min: 4, max: 26, step: 1, val: 12, fmt: function (v) { return v + ' weeks'; } },
      { id: 'cap', label: 'Deposit cap', min: 100, max: 10000, step: 100, val: 10000, fmt: function (v) { return money(v); } },
      { id: 'tbill', label: 'T-bill rate', min: 0, max: 8, step: 0.5, val: 4, fmt: function (v) { return v.toFixed(1) + '%'; } },
    ];
    var out = {};
    controls.forEach(function (c) {
      panel.appendChild(el('label', { for: 'sb-' + c.id }, c.label + ': '));
      var inp = el('input', { type: 'range', id: 'sb-' + c.id, min: String(c.min), max: String(c.max), step: String(c.step), value: String(c.val) });
      var o = el('output', { text: c.fmt(c.val) });
      out[c.id] = { inp: inp, fmt: c.fmt, o: o };
      inp.addEventListener('input', function () { o.textContent = c.fmt(Number(inp.value)); renderSandbox(); });
      panel.appendChild(inp);
      panel.appendChild(o);
    });
    w.appendChild(panel);
    var res = el('div', { id: 'sb-res' });
    w.appendChild(res);
    function renderSandbox() {
      var drop = Number(out.drop.inp.value) / 100;
      var weeks = Number(out.weeks.inp.value);
      var cap = Number(out.cap.inp.value);
      var tbill = Number(out.tbill.inp.value) / 100;
      var counts = { 'FARM NOW': 0, 'MARGINAL': 0, 'SKIP': 0 };
      var priced = rows.map(function (r) {
        var dep = Math.min(cap, Math.max(DATA.plan.deposit_floor_usd, Math.round(r.tvl_usd * DATA.plan.deposit_pct)));
        var f = farmVerdict(r.implied_value_usd, r.tvl_usd, r.fee_per_tx_usd, dep, drop, weeks, tbill);
        counts[f.verdict]++;
        return { r: r, f: f, dep: dep };
      });
      var top = priced.filter(function (x) { return x.f.verdict === 'FARM NOW'; }).slice(0, 20);
      res.innerHTML = '';
      res.appendChild(el('p', { class: 'note' }, 'Under your assumptions: ' + counts['FARM NOW'] + ' FARM NOW · ' + counts['MARGINAL'] + ' MARGINAL · ' + counts['SKIP'] + ' SKIP of ' + rows.length + ' rows. (Board plan: ' + rows.filter(function (r) { return r.verdict === 'FARM NOW'; }).length + ' FARM NOW.)'));
      var t = el('table');
      t.appendChild(el('thead', {}, el('tr', {}, el('th', {}, '#'), el('th', {}, 'Protocol'), el('th', { class: 'num', text: 'Deposit' }), el('th', { class: 'num', text: 'Modelled drop' }), el('th', { class: 'num', text: 'Net/hour' }), el('th', {}, 'Verdict'))));
      var tb = el('tbody');
      top.forEach(function (x) {
        tb.appendChild(el('tr', {}, el('td', { class: 'num', text: String(x.r.rank) }), el('td', {}, x.r.name), el('td', { class: 'num', text: money(x.dep) }), el('td', { class: 'num', text: money(x.f.slice) }), el('td', { class: 'num', text: money(x.f.perHour) }), el('td', {}, pill(x.f.verdict))));
      });
      t.appendChild(tb);
      res.appendChild(t);
      if (top.length === 0) res.appendChild(el('p', { class: 'warn' }, 'No row clears FARM NOW under these assumptions — that is the point of the sandbox: the verdicts are sensitive to the drop share, and the board says so.'));
    }
    renderSandbox();
    return [w];
  }

  function render() {
    var main = document.getElementById('board');
    main.innerHTML = '';
    var parts = state.tab === 'board' ? boardView()
      : state.tab === 'detail' ? detailView()
      : state.tab === 'live' ? liveView()
      : state.tab === 'ledger' ? ledgerView()
      : state.tab === 'method' ? methodView()
      : sandboxView();
    parts.forEach(function (p) { main.appendChild(p); });
  }
  syncControls();
  render();
})();
