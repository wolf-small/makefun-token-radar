'use strict';

// Token Launch Radar page logic. Reads window.RADAR from ../data.js (written
// by main.ts from the same board as board.json), renders the ranked board,
// filters and sorts it in the browser, and shows one protocol's model
// breakdown plus farm plan in the detail panel. No network, no framework.

var radar = window.RADAR || null;

var state = {
  query: '',
  category: 'all',
  chain: 'all',
  sort: 'rank',
  watchOnly: false,
  selectedSlug: null,
};

function el(id) {
  return document.getElementById(id);
}

function fmtUsd(value) {
  if (value === null || value === undefined) return '—';
  var abs = Math.abs(value);
  if (abs >= 1e9) return '$' + (value / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return '$' + (value / 1e6).toFixed(1) + 'M';
  if (abs >= 1e3) return '$' + (value / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(value).toLocaleString('en-US');
}

function fmtPct(value) {
  if (value === null || value === undefined) return '—';
  var sign = value > 0 ? '+' : '';
  return sign + value.toFixed(1) + '%';
}

function fmtAge(days) {
  if (days === null || days === undefined) return '—';
  if (days >= 365) return (days / 365).toFixed(1) + 'y';
  if (days >= 30) return Math.round(days / 30) + 'mo';
  return days + 'd';
}

function esc(text) {
  return String(text === null || text === undefined ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function uniqueSorted(values) {
  var seen = {};
  var out = [];
  values.forEach(function (v) {
    if (v && !seen[v]) {
      seen[v] = true;
      out.push(v);
    }
  });
  return out.sort();
}

function applyQueryParams() {
  var params = new URLSearchParams(window.location.search);
  if (params.get('q')) state.query = params.get('q');
  if (params.get('cat')) state.category = params.get('cat');
  if (params.get('chain')) state.chain = params.get('chain');
  if (params.get('sort')) state.sort = params.get('sort');
  if (params.get('watch') === '1') state.watchOnly = true;
  if (params.get('detail')) state.selectedSlug = params.get('detail');
  if (window.location.hash && window.location.hash.indexOf('#detail=') === 0) {
    state.selectedSlug = decodeURIComponent(window.location.hash.slice('#detail='.length));
  }
  if (params.get('comps') === '1') {
    var details = document.querySelector('.comps-details');
    if (details) details.open = true;
  }
}

function renderHeader() {
  var card = el('snapshotCard');
  card.innerHTML =
    '<div>Snapshot as of <strong>' + esc(radar.as_of) + '</strong></div>' +
    '<div>Source: ' + esc(radar.source) + '</div>' +
    '<div>Model: <strong>' + esc(radar.model_version) + '</strong> · global median mcap/TVL <strong>' +
    radar.global_median_ratio.toFixed(3) + '</strong> over ' + radar.peer_count + ' tokenized peers</div>' +
    '<div>' + radar.partial_record_size + ' protocols carry a partial token record (one of two fields set) — neither ranked nor priced</div>';

  var topImplied = radar.rows.length > 0 ? radar.rows[0].implied_value_usd : 0;
  var stats = [
    [String(radar.board_size), 'protocols ranked'],
    [String(radar.watchlist_size), 'on the house watchlist'],
    [String(radar.early_size), 'early finds below the floor'],
    [String(radar.live_size), 'live tokens set aside'],
    [fmtUsd(topImplied), 'largest implied value'],
  ];
  el('statStrip').innerHTML = stats
    .map(function (s) {
      return '<div class="stat"><div class="stat-value">' + esc(s[0]) + '</div><div class="stat-label">' + esc(s[1]) + '</div></div>';
    })
    .join('');
}

function renderComps() {
  var rows = radar.comps
    .map(function (c) {
      var iqr = c.p25_ratio === null || c.p75_ratio === null ? '—' : c.p25_ratio.toFixed(3) + ' – ' + c.p75_ratio.toFixed(3);
      return (
        '<tr><td>' + esc(c.category) + '</td><td class="num">' + c.peers + '</td><td class="num">' +
        (c.median_ratio === null ? '—' : c.median_ratio.toFixed(3)) + '</td><td class="num">' +
        iqr + '</td><td class="num">' +
        c.used_ratio.toFixed(3) + '</td></tr>'
      );
    })
    .join('');
  el('compsTable').innerHTML =
    '<table class="comps-table"><thead><tr><th>Category</th><th class="num">Tokenized peers</th>' +
    '<th class="num">Geometric median mcap / TVL</th><th class="num">Peer interquartile range</th><th class="num">Ratio used (shrunk, clamped)</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table>' +
    '<p class="model-note">Categories with no tokenized peer use the global median (' +
    radar.global_median_ratio.toFixed(3) + '). Every ratio is winsorized at the global 5th/95th percentiles before the median; shrinkage: (n × median + 3 × global) / (n + 3). A wide interquartile range means the category&rsquo;s peers disagree — treat that ratio as softer.</p>';
}

function fillSelect(selectEl, values, allLabel, current) {
  var html = '<option value="all">' + esc(allLabel) + '</option>';
  values.forEach(function (v) {
    html += '<option value="' + esc(v) + '"' + (v === current ? ' selected' : '') + '>' + esc(v) + '</option>';
  });
  selectEl.innerHTML = html;
  selectEl.value = values.indexOf(current) >= 0 ? current : 'all';
}

function filteredRows() {
  var q = state.query.trim().toLowerCase();
  var rows = radar.rows.filter(function (row) {
    if (state.watchOnly && !row.on_watchlist) return false;
    if (state.category !== 'all' && (row.category || 'Uncategorized') !== state.category) return false;
    if (state.chain !== 'all' && row.chains.indexOf(state.chain) < 0) return false;
    if (q) {
      var hay = (row.name + ' ' + row.slug + ' ' + row.chains.join(' ') + ' ' + (row.category || '')).toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  });
  var by = {
    rank: function (a, b) { return a.rank - b.rank; },
    tvl: function (a, b) { return b.tvl_usd - a.tvl_usd || a.rank - b.rank; },
    growth: function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0) || a.rank - b.rank; },
    age: function (a, b) { return (b.age_days || 0) - (a.age_days || 0) || a.rank - b.rank; },
    name: function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; },
  };
  return rows.sort(by[state.sort] || by.rank);
}

function renderBoard() {
  var rows = filteredRows();
  var body = el('boardBody');
  el('resultCount').innerHTML =
    'Showing <strong>' + rows.length + '</strong> of ' + radar.board_size + ' ranked protocols';
  el('emptyNote').hidden = rows.length > 0;
  body.innerHTML = rows
    .map(function (row) {
      var badge = row.on_watchlist
        ? '<span class="badge badge-watch">Watchlist</span>'
        : '<span class="badge badge-early">Early</span>';
      var growthCls = row.change_7d === null ? '' : row.change_7d >= 0 ? 'pos' : 'neg';
      var ratio = row.tvl_usd > 0 ? (row.implied_value_usd / row.tvl_usd).toFixed(3) : '—';
      var chainText = row.chains.slice(0, 3).join(', ') + (row.chains.length > 3 ? ' +' + (row.chains.length - 3) + ' more' : '');
      return (
        '<tr data-slug="' + esc(row.slug) + '"' + (row.slug === state.selectedSlug ? ' class="selected"' : '') + '>' +
        '<td class="rank-cell">#' + row.rank + '</td>' +
        '<td><span class="proto-name">' + esc(row.name) + '</span>' + badge +
        '<span class="proto-slug">' + esc(row.slug) + '</span>' +
        '<span class="proto-chains">' + esc(chainText) + '</span></td>' +
        '<td>' + esc(row.category || 'Uncategorized') + '</td>' +
        '<td class="num">' + fmtUsd(row.tvl_usd) + '</td>' +
        '<td class="num ' + growthCls + '">' + fmtPct(row.change_7d) + '</td>' +
        '<td class="num">' + fmtAge(row.age_days) + '</td>' +
        '<td class="num implied-cell">' + fmtUsd(row.implied_value_usd) + '</td>' +
        '<td class="num">' + ratio + '</td></tr>'
      );
    })
    .join('');

  var trs = body.querySelectorAll('tr[data-slug]');
  trs.forEach(function (tr) {
    tr.addEventListener('click', function () {
      state.selectedSlug = tr.getAttribute('data-slug');
      renderBoard();
      renderDetail();
    });
  });
}

function renderDetail() {
  var panel = el('detailPanel');
  var row = null;
  radar.rows.forEach(function (r) {
    if (r.slug === state.selectedSlug) row = r;
  });
  if (!row) row = radar.rows[0];
  if (!row) {
    panel.innerHTML = '<p class="detail-meta">No protocol to show.</p>';
    return;
  }
  state.selectedSlug = row.slug;
  var steps = row.farm_steps
    .map(function (s) {
      return '<li>' + esc(s) + '</li>';
    })
    .join('');
  var comp = null;
  radar.comps.forEach(function (c) {
    if (c.category === (row.category || 'Uncategorized')) comp = c;
  });
  var peerContext = comp
    ? comp.peers + (comp.peers === 1 ? ' tokenized peer' : ' tokenized peers') + ' · median ' + comp.median_ratio.toFixed(3) +
      ' · interquartile ' + comp.p25_ratio.toFixed(3) + ' – ' + comp.p75_ratio.toFixed(3)
    : 'no tokenized peer in this category — global median used';
  var statusText = {
    none_recorded: 'records no token in this snapshot',
    partial_record: 'partial token record (one of two fields set)',
    trading: 'token already trading',
  }[row.token_status] || row.token_status;
  panel.innerHTML =
    '<h2>' + esc(row.name) + '</h2>' +
    '<p class="detail-slug">#' + row.rank + ' · ' + esc(row.slug) + ' · ' + esc(row.category || 'Uncategorized') +
    (row.on_watchlist ? ' · house watchlist' : ' · early find below the $50M floor') + '</p>' +
    '<div class="detail-implied"><div class="big">' + fmtUsd(row.implied_value_usd) + '</div>' +
    '<div class="small">implied token value if the record stayed as it is — a model claim, not a prediction</div></div>' +
    '<table class="breakdown">' +
    '<tr><td>TVL</td><td>' + fmtUsd(row.tvl_usd) + '</td></tr>' +
    '<tr><td><span class="factor">×</span> category peer ratio</td><td>' + row.peer_ratio.toFixed(3) + '</td></tr>' +
    '<tr><td><span class="factor">×</span> growth (' + fmtPct(row.change_7d) + ' in 7 days)</td><td>' + row.growth_multiplier.toFixed(3) + '</td></tr>' +
    '<tr><td><span class="factor">×</span> maturity (' + fmtAge(row.age_days) + ' tracked)</td><td>' + row.maturity_multiplier.toFixed(3) + '</td></tr>' +
    '<tr><td><span class="factor">×</span> chain breadth (' + row.chains.length + (row.chains.length === 1 ? ' chain' : ' chains') + ')</td><td>' + row.breadth_multiplier.toFixed(3) + '</td></tr>' +
    '<tr><td>Implied / TVL</td><td>' + (row.tvl_usd > 0 ? (row.implied_value_usd / row.tvl_usd).toFixed(3) : '—') + '</td></tr>' +
    '</table>' +
    '<div class="detail-meta">' +
    '<div>Chains: ' + esc(row.chains.join(', ') || '—') + '</div>' +
    '<div>Tracked since: ' + esc(row.listed_at || 'not reported') + '</div>' +
    '<div>Peer context: ' + esc(peerContext) + '</div>' +
    '<div>Token status: ' + esc(statusText) + '</div></div>' +
    '<h3>How to farm it — ' + esc(row.farm_tier) + ' tier, $' + row.farm_capital_usd + ' position</h3><ol class="farm-steps">' + steps + '</ol>' +
    '<p class="detail-meta">Steps are built from this protocol’s category, chains, TVL and age. Check the protocol’s own page before depositing — points programs change without notice.</p>';
}

function renderLive() {
  el('liveBody').innerHTML = radar.live
    .map(function (row) {
      var growthCls = row.change_7d === null ? '' : row.change_7d >= 0 ? 'pos' : 'neg';
      var badge = row.token_status === 'partial_record'
        ? '<span class="badge badge-partial">Partial record</span>'
        : '';
      return (
        '<tr><td><span class="proto-name">' + esc(row.name) + '</span>' + badge +
        '<span class="proto-slug">' + esc(row.slug) + '</span></td>' +
        '<td>' + esc(row.category || 'Uncategorized') + '</td>' +
        '<td class="num">' + fmtUsd(row.tvl_usd) + '</td>' +
        '<td class="num">' + fmtUsd(row.mcap_usd) + '</td>' +
        '<td class="num">' + (row.mcap_tvl_ratio === null ? '—' : row.mcap_tvl_ratio.toFixed(3)) + '</td>' +
        '<td class="num ' + growthCls + '">' + fmtPct(row.change_7d) + '</td></tr>'
      );
    })
    .join('');
}

function wireControls() {
  el('searchBox').value = state.query;
  el('searchBox').addEventListener('input', function (e) {
    state.query = e.target.value;
    renderBoard();
  });
  el('categorySelect').addEventListener('change', function (e) {
    state.category = e.target.value;
    renderBoard();
  });
  el('chainSelect').addEventListener('change', function (e) {
    state.chain = e.target.value;
    renderBoard();
  });
  el('sortSelect').value = state.sort;
  el('sortSelect').addEventListener('change', function (e) {
    state.sort = e.target.value;
    renderBoard();
  });
  el('watchOnly').checked = state.watchOnly;
  el('watchOnly').addEventListener('change', function (e) {
    state.watchOnly = e.target.checked;
    renderBoard();
  });
  document.querySelectorAll('th[data-sort]').forEach(function (th) {
    th.addEventListener('click', function () {
      state.sort = th.getAttribute('data-sort');
      el('sortSelect').value = state.sort;
      renderBoard();
    });
  });
}

function boot() {
  if (!radar) {
    document.body.innerHTML =
      '<p style="padding:28px">Radar data (data.js) did not load. Run main.ts first, then open the built output/dashboard/index.html.</p>';
    return;
  }
  applyQueryParams();
  renderHeader();
  renderComps();
  fillSelect(
    el('categorySelect'),
    uniqueSorted(radar.rows.map(function (r) { return r.category || 'Uncategorized'; })),
    'All categories',
    state.category,
  );
  var allChains = [];
  radar.rows.forEach(function (r) {
    r.chains.forEach(function (c) { allChains.push(c); });
  });
  fillSelect(el('chainSelect'), uniqueSorted(allChains), 'All chains', state.chain);
  wireControls();
  if (!state.selectedSlug && radar.rows.length > 0) state.selectedSlug = radar.rows[0].slug;
  renderBoard();
  renderDetail();
  renderLive();
}

boot();
