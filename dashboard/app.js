// Token Radar's dashboard. It reads window.RADAR (written beside
// dashboard/ by main.ts) and renders the ranked board, a filterable table
// and a per-protocol detail view with the model's own inputs and the
// protocol's farm plan. No network: every byte it shows is in data.js.
//
// The page recomputes each row's implied value from the same figures
// board.json carries (TVL x comp multiple x growth x age x chains), so
// the page's arithmetic and the board's data visibly agree.
(function () {
  'use strict';
  var DATA = window.RADAR;
  var app = document.getElementById('app');
  if (!DATA || !app) return;
  app.setAttribute('aria-busy', 'false');

  var SORTS = { implied: 1, tvl: 1, growth: 1, age: 1 };
  var params = new URLSearchParams(window.location.search);
  var rawSort = params.get('sort') || 'implied';
  var state = {
    q: params.get('q') || '',
    category: params.get('category') || 'all',
    tab: params.get('tab') === 'live' ? 'live' : 'pre-token',
    sort: SORTS[rawSort] ? rawSort : 'implied',
    dir: params.get('dir') === 'asc' ? 'asc' : 'desc',
    liveSort: 'mcap',
    liveDir: 'desc',
    watchOnly: params.get('watchlist') === '1',
    selected: params.get('detail') || null,
  };
  // The watchlist is a property of the row, not of its position: rows are
  // sorted by implied value, so the first N rows are not the watchlist.
  var WATCH = {};
  DATA.rows.forEach(function (r) { if (r.on_watchlist) WATCH[r.slug] = true; });
  var boardArea = null;

  function syncUrl() {
    if (!window.history || !window.history.replaceState) return;
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.category && state.category !== 'all') p.set('category', state.category);
    if (state.tab !== 'pre-token') p.set('tab', state.tab);
    if (state.sort !== 'implied') p.set('sort', state.sort);
    if (state.dir !== 'desc') p.set('dir', state.dir);
    if (state.watchOnly) p.set('watchlist', '1');
    if (state.selected) p.set('detail', state.selected);
    var qs = p.toString();
    var next = window.location.pathname + (qs ? '?' + qs : '') + window.location.hash;
    try { window.history.replaceState(null, '', next); } catch (e) {}
  }

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.round(days) + 'd';
  }
  function impliedOf(row) {
    return Math.max(1, Math.round(row.tvl_usd * row.comp_multiple * row.growth_factor * row.age_factor * row.chain_factor));
  }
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
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function categories(list) {
    var seen = {};
    (list || DATA.rows).forEach(function (r) { if (r.category) seen[r.category] = true; });
    return Object.keys(seen).sort();
  }

  function matchesFilter(r, checkWatch) {
    if (checkWatch && state.watchOnly && !WATCH[r.slug]) return false;
    if (state.category !== 'all' && r.category !== state.category) return false;
    if (state.q) {
      var q = state.q.toLowerCase();
      if ((r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
    }
    return true;
  }

  // Unknown values always sort last, never ahead of real numbers.
  function cmpNum(av, bv, dir) {
    var aNull = av === null || av === undefined || !isFinite(av);
    var bNull = bv === null || bv === undefined || !isFinite(bv);
    if (aNull && bNull) return 0;
    if (aNull) return 1;
    if (bNull) return -1;
    return dir === 'asc' ? av - bv : bv - av;
  }

  function filteredRows() {
    var rows = DATA.rows.filter(function (r) { return matchesFilter(r, true); });
    var key = state.sort;
    var dir = state.dir;
    rows.sort(function (a, b) {
      var d = 0;
      if (key === 'tvl') d = cmpNum(a.tvl_usd, b.tvl_usd, dir);
      else if (key === 'growth') d = cmpNum(a.change_7d, b.change_7d, dir);
      else if (key === 'age') d = cmpNum(a.age_days, b.age_days, dir);
      else d = cmpNum(a.implied_value_usd, b.implied_value_usd, dir);
      return d || (a.rank - b.rank);
    });
    return rows;
  }

  function liveRows() {
    var rows = DATA.live.filter(function (r) { return matchesFilter(r, false); });
    var key = state.liveSort;
    var dir = state.liveDir;
    rows.sort(function (a, b) {
      if (key === 'tvl') return cmpNum(a.tvl_usd, b.tvl_usd, dir);
      if (key === 'growth') return cmpNum(a.change_7d, b.change_7d, dir);
      if (key === 'ratio') {
        var ar = a.mcap_usd && a.tvl_usd ? a.mcap_usd / a.tvl_usd : null;
        var br = b.mcap_usd && b.tvl_usd ? b.mcap_usd / b.tvl_usd : null;
        return cmpNum(ar, br, dir);
      }
      return cmpNum(a.mcap_usd || 0, b.mcap_usd || 0, dir);
    });
    return rows;
  }

  function clampPct(val, min, max) {
    if (max <= min) return 0;
    return Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
  }

  function renderFactorBars(row) {
    var m = DATA.model || {};
    var compCap = m.comp_cap || 1.2;
    var gw = m.growth_weight || 0.7;
    var gMin = 1 + ((m.growth_floor !== undefined ? m.growth_floor : -40) / 100) * gw;
    var gMax = 1 + ((m.growth_cap !== undefined ? m.growth_cap : 150) / 100) * gw;
    var aMin = m.age_floor !== undefined ? m.age_floor : 0.75;
    var aMax = aMin + (m.age_range !== undefined ? m.age_range : 0.45);
    var cMax = 1 + (m.chain_step || 0.05) * (m.chain_max_extra || 4);
    var chainsN = (row.chains || []).length;
    var items = [
      { label: 'Comp multiple', val: row.comp_multiple, min: 0, max: compCap, tone: 'comp', tick: null, note: (m.comp_floor || 0.08).toFixed(2) + '\u2013' + compCap.toFixed(2) + 'x' },
      { label: 'Growth factor', val: row.growth_factor, min: gMin, max: gMax, tone: row.growth_factor >= 1 ? 'pos' : 'neg', tick: clampPct(1, gMin, gMax), note: fmtPct(row.change_7d) },
      { label: 'Age factor', val: row.age_factor, min: aMin, max: aMax, tone: row.age_factor >= 1 ? 'pos' : 'neg', tick: clampPct(1, aMin, aMax), note: fmtAge(row.age_days) },
      { label: 'Chain factor', val: row.chain_factor, min: 1, max: cMax, tone: row.chain_factor > 1 ? 'neu' : 'comp', tick: null, note: chainsN + (chainsN === 1 ? ' chain' : ' chains') },
    ];
    var wrap = el('div', { class: 'factors' });
    items.forEach(function (it) {
      var w = clampPct(it.val, it.min, it.max);
      var track = el('div', { class: 'factor-track' },
        el('div', { class: 'factor-fill ' + it.tone, style: 'width:' + w.toFixed(1) + '%' }),
        it.tick !== null ? el('div', { class: 'factor-tick', style: 'left:' + it.tick.toFixed(1) + '%', title: '1.00x neutral' }) : null);
      wrap.appendChild(el('div', { class: 'factor' },
        el('span', { class: 'factor-name', text: it.label }),
        track,
        el('span', { class: 'factor-val' }, it.val.toFixed(2) + 'x', el('span', { text: '(' + it.note + ')' }))));
    });
    return wrap;
  }

  function renderDetail(row) {
    var wrap = el('section', { class: 'detail' });
    var close = el('button', { class: 'close', text: 'Close', onclick: function () { state.selected = null; render(); } });
    wrap.appendChild(close);
    wrap.appendChild(el('h2', {}, row.name));
    wrap.appendChild(el('p', { class: 'sub' }, (row.category || 'Uncategorised') + '  ·  ' + row.chains.join(', ') + '  ·  Listed ' + (row.listed_at || 'unknown') + '  ·  ' + (WATCH[row.slug] ? 'On the watchlist' : 'Below the watchlist floor')));
    var grid = el('div', { class: 'grid' });
    var cells = [
      ['Implied value', fmtUsd(row.implied_value_usd)],
      ['TVL', fmtUsd(row.tvl_usd)],
      ['7-day TVL change', fmtPct(row.change_7d)],
      ['Age with no token', fmtAge(row.age_days)],
      ['Comp multiple', row.comp_multiple.toFixed(2) + 'x'],
      ['Recomputed check', fmtUsd(impliedOf(row))],
    ];
    cells.forEach(function (c) { grid.appendChild(el('div', { class: 'cell' }, el('b', {}, c[1]), el('span', {}, c[0]))); });
    wrap.appendChild(grid);
    wrap.appendChild(el('h3', {}, 'How the value is priced'));
    wrap.appendChild(el('p', {}, 'Implied value = TVL x comp multiple x growth factor x age factor x chain factor. The comp multiple is the median market-cap / TVL of the tokenised protocols in this protocol\u2019s own category ('
      + row.comp_multiple.toFixed(2) + 'x here); growth factor ' + row.growth_factor.toFixed(2) + ', age factor ' + row.age_factor.toFixed(2) + ', chain factor ' + row.chain_factor.toFixed(2)
      + '. It is the entry\u2019s own claim from the snapshot\u2019s figures, never a prediction that a token will be issued. The protocol records no token in the snapshot; that is not proof it has none.'));
    wrap.appendChild(renderFactorBars(row));
    wrap.appendChild(el('h3', {}, 'Farm plan — what to do before any launch'));
    var ol = el('ol', {});
    (row.farm_steps || []).forEach(function (s) { ol.appendChild(el('li', {}, s)); });
    wrap.appendChild(ol);
    return wrap;
  }

  function sortTh(label, key, activeKey, activeDir, onSort) {
    var active = activeKey === key;
    var attrs = { class: 'num' + (active ? ' sorted' : ''), onclick: function () { onSort(key); } };
    if (active) attrs['aria-sort'] = activeDir === 'asc' ? 'ascending' : 'descending';
    return el('th', attrs, label, active ? el('span', { class: 'sort-ind', text: activeDir === 'asc' ? ' \u25B2' : ' \u25BC' }) : null);
  }

  function setSort(key) {
    if (state.sort === key) state.dir = state.dir === 'desc' ? 'asc' : 'desc';
    else { state.sort = key; state.dir = 'desc'; }
    render();
  }

  function setLiveSort(key) {
    if (state.liveSort === key) state.liveDir = state.liveDir === 'desc' ? 'asc' : 'desc';
    else { state.liveSort = key; state.liveDir = 'desc'; }
    fillBoardArea();
  }

  function renderTable(rows) {
    var table = el('table', {});
    var head = el('tr', {},
      el('th', { class: 'num', text: '#', onclick: function () { setSort('implied'); } }),
      el('th', { text: 'Protocol' }),
      el('th', { text: 'Category' }),
      sortTh('TVL', 'tvl', state.sort, state.dir, setSort),
      sortTh('7d', 'growth', state.sort, state.dir, setSort),
      sortTh('Age', 'age', state.sort, state.dir, setSort),
      el('th', { class: 'num', text: 'Comp x' }),
      sortTh('Implied value', 'implied', state.sort, state.dir, setSort));
    table.appendChild(el('thead', {}, head));
    var body = el('tbody', {});
    if (rows.length === 0) {
      body.appendChild(el('tr', {}, el('td', { colspan: '8', class: 'empty', text: 'No protocols match this filter.' })));
    }
    rows.forEach(function (r) {
      var change = el('span', { class: (r.change_7d || 0) >= 0 ? 'up' : 'down', text: fmtPct(r.change_7d) });
      var nameCell = el('td', {}, el('span', { class: 'name', text: r.name }), el('span', { class: 'slug', text: r.slug }));
      if (WATCH[r.slug]) nameCell.appendChild(el('span', { class: 'tag watch', text: ' WATCHLIST' }));
      var tr = el('tr', { class: state.selected === r.slug ? 'selected' : '', onclick: function () { state.selected = r.slug; render(); } },
        el('td', { class: 'num', text: String(r.rank) }),
        nameCell,
        el('td', {}, el('span', { class: 'tag', text: r.category || '—' })),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num' }, change),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: r.comp_multiple.toFixed(2) + 'x' }),
        el('td', { class: 'num' }, el('b', {}, fmtUsd(r.implied_value_usd))));
      body.appendChild(tr);
    });
    table.appendChild(body);
    return table;
  }

  function renderLive(rows) {
    var table = el('table', {});
    table.appendChild(el('thead', {}, el('tr', {},
      el('th', { text: 'Protocol' }),
      el('th', { text: 'Category' }),
      sortTh('TVL', 'tvl', state.liveSort, state.liveDir, setLiveSort),
      sortTh('Market cap', 'mcap', state.liveSort, state.liveDir, setLiveSort),
      sortTh('Mcap / TVL', 'ratio', state.liveSort, state.liveDir, setLiveSort),
      sortTh('7d', 'growth', state.liveSort, state.liveDir, setLiveSort))));
    var body = el('tbody', {});
    if (rows.length === 0) {
      body.appendChild(el('tr', {}, el('td', { colspan: '6', class: 'empty', text: 'No comparables match this filter.' })));
    }
    rows.forEach(function (r) {
      body.appendChild(el('tr', {},
        el('td', {}, el('span', { class: 'name', text: r.name }), el('span', { class: 'slug', text: r.slug })),
        el('td', {}, el('span', { class: 'tag', text: r.category || '—' })),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: r.mcap_usd && r.tvl_usd ? (r.mcap_usd / r.tvl_usd).toFixed(2) + 'x' : 'n/a' }),
        el('td', { class: 'num' }, el('span', { class: (r.change_7d || 0) >= 0 ? 'up' : 'down', text: fmtPct(r.change_7d) }))));
    });
    table.appendChild(body);
    return table;
  }

  function render() {
    app.innerHTML = '';
    var top = DATA.rows[0];
    var header = el('header', {},
      el('h1', { html: 'Token <span>Radar</span>' }),
      el('p', { class: 'sub', text: 'Protocols whose token does not exist yet, ranked by what that token would be worth if the protocol\u2019s record stayed as it is — priced from the market, not from a fixed multiple. Snapshot ' + DATA.as_of + ', DefiLlama, ' + DATA.rows.length + ' ranked rows.' }));
    app.appendChild(header);
    var stats = el('div', { class: 'stats' });
    [['Top implied value', fmtUsd(top ? top.implied_value_usd : 0)],
     ['Ranked rows', String(DATA.board_size)],
     ['Watchlist covered', DATA.rows.filter(function (r) { return r.on_watchlist; }).length + ' / ' + DATA.watchlist_size],
     ['Early rows below the floor', String(DATA.early_size)],
     ['Live comparables', String(DATA.live_size)]].forEach(function (s) {
      stats.appendChild(el('div', { class: 'stat' }, el('b', {}, s[1]), el('span', {}, s[0])));
    });
    app.appendChild(stats);
    app.appendChild(el('div', { class: 'model', html: '<b>Model comps-1:</b> implied value = TVL x <code>comp multiple</code> x growth x age x chains. The comp multiple is the median mcap/TVL of the tokenised protocols in the same category (global median when a category has fewer than 3 comparables). Growth is the 7-day TVL change, clamped; age saturates over 540 days; each extra chain adds 5%. No protocol name is special-cased.' }));
    if (state.selected) {
      var picked = DATA.rows.filter(function (r) { return r.slug === state.selected; })[0];
      if (picked) app.appendChild(renderDetail(picked));
    }
    var tabs = el('div', { class: 'tabs' });
    tabs.appendChild(el('button', { class: state.tab === 'pre-token' ? 'active' : '', text: 'Pre-token board (' + DATA.board_size + ')', onclick: function () { state.tab = 'pre-token'; render(); } }));
    tabs.appendChild(el('button', { class: state.tab === 'live' ? 'active' : '', text: 'Live-token comparables (' + DATA.live_size + ')', onclick: function () { state.tab = 'live'; render(); } }));
    app.appendChild(tabs);
    var isLive = state.tab === 'live';
    if (isLive) {
      app.appendChild(el('p', { class: 'sub', text: 'Protocols whose token already trades, by market cap. These are the comparables that price the board — the market\u2019s own values, never a model\u2019s.' }));
    }
    var controls = el('div', { class: 'controls' });
    var search = el('input', { type: 'search', placeholder: 'Search name or slug\u2026', value: state.q });
    search.addEventListener('input', function (e) { state.q = e.target.value; renderTableOnly(); });
    controls.appendChild(search);
    var cats = categories(isLive ? DATA.live : DATA.rows);
    if (state.category !== 'all' && cats.indexOf(state.category) < 0) cats = cats.concat([state.category]).sort();
    var select = el('select', {});
    select.appendChild(el('option', { value: 'all', text: 'All categories' }));
    cats.forEach(function (c) { select.appendChild(el('option', { value: c, text: c })); });
    select.value = state.category;
    select.addEventListener('change', function (e) { state.category = e.target.value; render(); });
    controls.appendChild(select);
    if (!isLive) {
      var sort = el('select', {});
      [['implied', 'Sort: implied value'], ['tvl', 'Sort: TVL'], ['growth', 'Sort: 7-day growth'], ['age', 'Sort: age']].forEach(function (o) { sort.appendChild(el('option', { value: o[0], text: o[1] })); });
      sort.value = state.sort;
      sort.addEventListener('change', function (e) { state.sort = e.target.value; state.dir = 'desc'; render(); });
      controls.appendChild(sort);
      var label = el('label', {}, el('input', { type: 'checkbox', checked: state.watchOnly ? true : null, onchange: function (e) { state.watchOnly = e.target.checked; render(); } }), document.createTextNode('Watchlist only'));
      controls.appendChild(label);
    }
    app.appendChild(controls);
    boardArea = el('div', {});
    app.appendChild(boardArea);
    fillBoardArea();
    syncUrl();
    app.appendChild(el('footer', {}, 'Source: ' + DATA.source + '. A protocol that records no token may still have one its DefiLlama record does not carry. Implied values are this entry\u2019s own claim from the snapshot\u2019s figures, not a prediction that a token will be issued, and not financial advice.'));
  }

  function fillBoardArea() {
    if (!boardArea) return;
    boardArea.innerHTML = '';
    if (state.tab === 'live') {
      var live = liveRows();
      boardArea.appendChild(el('p', { class: 'count', text: live.length + ' of ' + DATA.live_size + ' comparables.' }));
      boardArea.appendChild(renderLive(live));
    } else {
      var rows = filteredRows();
      boardArea.appendChild(el('p', { class: 'count', text: rows.length + ' of ' + DATA.board_size + ' rows \u2014 click a row for its detail and farm plan.' }));
      boardArea.appendChild(renderTable(rows));
    }
  }

  function renderTableOnly() {
    // Only the count and table are swapped while typing: the search input
    // stays put, so focus and caret never move.
    fillBoardArea();
    syncUrl();
  }

  render();
})();
