// Token Launch Radar v3 dashboard. Renders window.RADAR (written by main.ts
// into ../data.js) with no network: board, detail, filters, peer comps and
// ledgers all read the one data object. URL parameters (category, chain, q,
// sort, flag, watch, detail, view) preset the same state a reader sets by
// hand, so every screenshot is a state this page really reaches.

const D = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Compact dollar figure: $2.31B, $478.5M, $8.4M, $950K. */
function fmtUsd(n) {
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
  return '$' + n;
}

/** Signed 7-day change with one decimal; an em dash when unreported. */
function fmtPct(x) {
  if (x === null || x === undefined) return '<span class="num">—</span>';
  const cls = x >= 0 ? 'up' : 'down';
  return '<span class="num ' + cls + '">' + (x >= 0 ? '+' : '') + x.toFixed(1) + '%</span>';
}

/** Age tracked as 1.5y, 12mo or 45d; "unknown" when no listing date. */
function fmtAge(days) {
  if (days === null || days === undefined) return 'unknown';
  if (days >= 365) return (days / 365).toFixed(1) + 'y';
  if (days >= 30) return Math.round(days / 30) + 'mo';
  return days + 'd';
}

/** Human label for a row flag code. */
function flagLabel(f) {
  return {
    'thin-cell': 'THIN CELL', 'wide-iqr': 'WIDE IQR', 'young': 'YOUNG',
    'no-listing-date': 'NO LISTING DATE', 'no-growth-data': 'NO 7-DAY DATA',
    'sharp-move': 'SHARP MOVE', 'single-chain': 'SINGLE CHAIN',
  }[f] || f.toUpperCase();
}

/** Header provenance: snapshot date, source, model and the status counts. */
function renderProvenance() {
  const L = D.ledger;
  $('prov').innerHTML =
    'Snapshot as of <strong>' + esc(D.as_of) + '</strong><br>' +
    'Source: ' + esc(D.source) + '<br>' +
    'Model: <strong>' + esc(D.model_version) + '</strong> · global median mcap/TVL <strong>' + D.global_median_ratio.toFixed(3) +
    '</strong> over ' + D.peers_used + ' tokenized peers (' + D.outlier_count + ' outliers excluded)<br>' +
    L.total + ' protocols = ' + L.trading + ' trading + ' + L.none_recorded + ' records no token + ' + L.partial +
    ' partial records (neither priced nor ranked)';
}

/** The five headline counts above the board. */
function renderKpis() {
  const top = D.rows[0];
  const cards = [
    [String(D.board_size), 'Protocols ranked'],
    [String(D.watchlist_size), 'On the house watchlist'],
    [String(D.early_size), 'Early finds below the floor'],
    [String(D.outlier_count), 'Peer outliers excluded'],
    [top ? fmtUsd(top.implied_value_usd) : '—', 'Largest implied value'],
  ];
  $('kpis').innerHTML = cards.map((c) => '<div class="kpi"><div class="n">' + esc(c[0]) + '</div><div class="l">' + esc(c[1]) + '</div></div>').join('');
}

/** The five farm tiers with the rationale for each capital size. */
function renderTiers() {
  const rows = D.tiers.map((t) =>
    '<tr><td><strong>' + esc(t.label) + '</strong></td><td>' + esc(t.tvl_range) + '</td><td class="num">$' + t.capital_usd +
    '</td><td>' + esc(t.rationale) + '</td></tr>').join('');
  $('tiers').innerHTML = '<h3>Farm tiers — why each position size</h3>' +
    '<table class="tier-table"><thead><tr><th>Tier</th><th>Protocol size</th><th>Position</th><th>Rationale</th></tr></thead><tbody>' + rows + '</tbody></table>';
}

/** Fill the category and chain dropdowns from the board itself. */
function fillFilters() {
  const cats = [...new Set(D.rows.map((r) => r.category))].sort();
  const chains = [...new Set(D.rows.flatMap((r) => r.chains))].sort();
  $('cat').innerHTML = '<option value="">All categories</option>' + cats.map((c) => '<option>' + esc(c) + '</option>').join('');
  $('chain').innerHTML = '<option value="">All chains</option>' + chains.map((c) => '<option>' + esc(c) + '</option>').join('');
}

/** Read the current filter controls into one state object. */
function currentFilters() {
  return {
    q: $('q').value.trim().toLowerCase(),
    cat: $('cat').value,
    chain: $('chain').value,
    sort: $('sort').value,
    flag: $('flag').value,
    watch: $('watch').checked,
  };
}

/** Apply search, category, chain, flag and watchlist filters, then sort. */
function applyFilters(rows, f) {
  let out = rows.filter((r) => {
    if (f.cat && r.category !== f.cat) return false;
    if (f.chain && !r.chains.includes(f.chain)) return false;
    if (f.flag && !r.flags.includes(f.flag)) return false;
    if (f.watch && !r.on_watchlist) return false;
    if (f.q) {
      const hay = (r.name + ' ' + r.slug + ' ' + r.chains.join(' ')).toLowerCase();
      if (!hay.includes(f.q)) return false;
    }
    return true;
  });
  const by = {
    rank: (a, b) => a.rank - b.rank,
    tvl: (a, b) => b.tvl_usd - a.tvl_usd,
    growth: (a, b) => (b.change_7d ?? -1e9) - (a.change_7d ?? -1e9),
    age: (a, b) => (b.age_days ?? -1) - (a.age_days ?? -1),
    ratio: (a, b) => b.implied_value_usd / b.tvl_usd - a.implied_value_usd / a.tvl_usd,
  }[f.sort] || ((a, b) => a.rank - b.rank);
  return out.sort(by);
}

let selectedSlug = null;

/** Render the board rows for the current filters; clicking a row selects it. */
function renderBoard() {
  const rows = applyFilters([...D.rows], currentFilters());
  $('count').innerHTML = 'Showing <strong>' + rows.length + '</strong> of ' + D.board_size + ' ranked protocols';
  $('tbody').innerHTML = rows.map((r) => {
    const badge = r.on_watchlist ? '<span class="badge watch">WATCHLIST</span>' : '<span class="badge early">EARLY</span>';
    const flags = r.flags.map((f) => '<span class="badge flag">' + esc(flagLabel(f)) + '</span>').join('');
    const chains = r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) + ' more' : '');
    return '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === selectedSlug ? ' class="selected"' : '') + '>' +
      '<td class="rank">#' + r.rank + '</td>' +
      '<td><span class="pname">' + esc(r.name) + '</span>' + badge + '<div class="pslug">' + esc(r.slug) + '</div><div class="pchains">' + esc(chains) + '</div>' + flags + '</td>' +
      '<td>' + esc(r.category) + '</td>' +
      '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
      '<td>' + fmtPct(r.change_7d) + '</td>' +
      '<td class="num">' + fmtAge(r.age_days) + '</td>' +
      '<td class="num">' + r.peer_median.toFixed(3) + ' (' + r.peer_p25.toFixed(3) + '–' + r.peer_p75.toFixed(3) + ')<div class="pslug">n=' + r.peer_n + '</div></td>' +
      '<td class="num implied">' + fmtUsd(r.implied_value_usd) + '</td>' +
      '<td class="num">' + (r.implied_value_usd / r.tvl_usd).toFixed(3) + '</td></tr>';
  }).join('');
  for (const tr of document.querySelectorAll('#tbody tr')) {
    tr.addEventListener('click', () => selectRow(tr.getAttribute('data-slug')));
  }
}

/** Render one protocol's detail: decomposition, peer cell, flags, farm plan. */
function renderDetail(r) {
  if (!r) { $('detail').innerHTML = '<p class="note">Select a protocol on the board.</p>'; return; }
  const tier = D.tiers.find((t) => t.tier === r.farm_tier) || {};
  const steps = r.farm_steps.map((s) => '<li>' + esc(s) + '</li>').join('');
  const flags = r.flags.length ? r.flags.map((f) => '<span class="badge flag">' + esc(flagLabel(f)) + '</span>').join(' ') : 'none';
  $('detail').innerHTML =
    '<h2>' + esc(r.name) + '</h2>' +
    '<div class="meta">#' + r.rank + ' · ' + esc(r.slug) + ' · ' + esc(r.category) + ' · ' + (r.on_watchlist ? 'house watchlist' : 'early find below the $' + Math.round(D.floor_usd / 1e6) + 'M floor') + '</div>' +
    '<div class="big-value"><div class="v">' + fmtUsd(r.implied_value_usd) + '</div><div class="c">implied token value if the record stayed as it is — a model claim, not a prediction</div></div>' +
    '<table class="decomp">' +
    '<tr><td>TVL</td><td>' + fmtUsd(r.tvl_usd) + '</td></tr>' +
    '<tr><td>× peer ratio (' + esc(r.peer_cell) + ')</td><td>' + r.peer_ratio.toFixed(3) + '</td></tr>' +
    '<tr><td>× growth (' + (r.change_7d === null ? 'unreported' : r.change_7d.toFixed(1) + '% in 7 days') + ')</td><td>' + r.growth_multiplier.toFixed(3) + '</td></tr>' +
    '<tr><td>× maturity (' + fmtAge(r.age_days) + ' tracked)</td><td>' + r.maturity_multiplier.toFixed(3) + '</td></tr>' +
    '<tr><td>× chain breadth (' + r.chains.length + (r.chains.length === 1 ? ' chain' : ' chains') + ')</td><td>' + r.breadth_multiplier.toFixed(3) + '</td></tr>' +
    '<tr><td>Implied / TVL</td><td>' + (r.implied_value_usd / r.tvl_usd).toFixed(3) + '</td></tr></table>' +
    '<div class="kv">Peer cell: <strong>' + esc(r.peer_cell) + '</strong> via ' + esc(r.peer_fallback) + ' — ' + r.peer_n + ' tokenized peers, median ' + r.peer_median.toFixed(3) + ', interquartile ' + r.peer_p25.toFixed(3) + '–' + r.peer_p75.toFixed(3) + (r.peer_band_n ? ', blended with a TVL-band pool of ' + r.peer_band_n + ' peers at ' + r.peer_band_ratio.toFixed(3) : '') + ', used ' + r.peer_ratio.toFixed(3) + ' after winsorize and shrinkage.</div>' +
    '<div class="kv">Chains: ' + esc(r.chains.join(', ')) + '</div>' +
    '<div class="kv">Tracked since: ' + esc(r.listed_at || 'unreported') + ' · Token status: records no token in this snapshot</div>' +
    '<div class="kv">Flags: ' + flags + '</div>' +
    '<div class="farm"><h3>How to farm it — ' + esc(tier.label || r.farm_tier) + ' tier, $' + r.farm_capital_usd + ' position</h3>' +
    '<p class="why">' + esc(r.tier_rationale) + '</p><ol>' + steps + '</ol></div>';
}

/** Select a protocol by slug and refresh board highlight plus detail. */
function selectRow(slug) {
  selectedSlug = slug;
  renderBoard();
  renderDetail(D.rows.find((r) => r.slug === slug));
}

/** Category-level peer comps table with median, IQR and used ratio. */
function renderPeers() {
  const rows = D.category_cells.map((c) =>
    '<tr><td><strong>' + esc(c.category) + '</strong></td><td class="num">' + c.peers + '</td>' +
    '<td class="num">' + c.median_ratio.toFixed(3) + '</td><td class="num">' + c.p25_ratio.toFixed(3) + '–' + c.p75_ratio.toFixed(3) + '</td>' +
    '<td class="num">' + c.iqr_ratio.toFixed(3) + '</td><td class="num">' + c.geo_ratio.toFixed(3) + '</td>' +
    '<td class="num"><strong>' + c.used_ratio.toFixed(3) + '</strong></td><td class="num">' + c.outliers_excluded + '</td></tr>').join('');
  $('peer-table').innerHTML = '<table class="peer-table"><thead><tr><th>Category</th><th>Peers</th><th>Median</th><th>IQR (p25–p75)</th><th>IQR width</th><th>Geo mean</th><th>Used</th><th>Outliers out</th></tr></thead><tbody>' + rows + '</tbody></table>';
}

/** The outlier ledger: every excluded peer with its fence and reason. */
function renderOutliers() {
  const rows = D.outliers.map((o) =>
    '<tr><td><strong>' + esc(o.name) + '</strong><div class="pslug">' + esc(o.slug) + ' · ' + esc(o.category) + '</div></td>' +
    '<td class="num">' + o.ratio.toFixed(2) + 'x</td><td class="reason">' + esc(o.reason) + '</td></tr>').join('');
  $('outliers').innerHTML = '<table class="ledger-table"><thead><tr><th>Peer</th><th>mcap / TVL</th><th>Why excluded</th></tr></thead><tbody>' + rows + '</tbody></table>';
}

/** Token-status ledger: the full accounting plus partial and excluded samples. */
function renderStatusLedger() {
  const L = D.ledger;
  const partial = D.partial_sample.map((p) => '<tr><td><strong>' + esc(p.name) + '</strong><div class="pslug">' + esc(p.slug) + '</div></td><td class="reason">' + esc(p.missing) + '</td></tr>').join('');
  const excluded = D.excluded_sample.map((p) => '<tr><td><strong>' + esc(p.name) + '</strong><div class="pslug">' + esc(p.slug) + '</div></td><td class="reason">' + esc(p.reason) + '</td></tr>').join('');
  const reasons = Object.entries(L.excluded_by_reason).map(([k, v]) => esc(k) + ': ' + v).join(' · ');
  $('status-ledger').innerHTML =
    '<p class="note">' + L.total + ' protocols = <strong>' + L.trading + ' trading</strong> (price the board) + <strong>' + L.none_recorded +
    ' records no token</strong> (' + D.board_size + ' ranked, ' + L.board_excluded + ' kept off as wrapped/staked/bridged products) + <strong>' + L.partial +
    ' partial</strong> (' + L.partial_symbol_only + ' symbol only, ' + L.partial_ids_no_mcap + ' ids without market cap, ' + L.partial_zero_mcap +
    ' market cap recorded as 0, ' + L.partial_other + ' other). Partial records are never priced and never ranked.</p>' +
    '<p class="note">Kept off the board — ' + reasons + '.</p>' +
    '<h3>Largest partial records (not ranked)</h3><table class="ledger-table"><tbody>' + partial + '</tbody></table>' +
    '<h3>Kept off the board (sample)</h3><table class="ledger-table"><tbody>' + excluded + '</tbody></table>';
}

/** Preset filters, selection and scroll from URL parameters. */
function initFromParams() {
  const q = new URLSearchParams(location.search);
  if (q.get('q')) $('q').value = q.get('q');
  if (q.get('category')) $('cat').value = q.get('category');
  if (q.get('chain')) $('chain').value = q.get('chain');
  if (q.get('sort')) $('sort').value = q.get('sort');
  if (q.get('flag')) $('flag').value = q.get('flag');
  if (q.get('watch') === '1') $('watch').checked = true;
  const detail = q.get('detail');
  selectRow(detail && D.rows.some((r) => r.slug === detail) ? detail : (D.rows[0] && D.rows[0].slug));
  const view = q.get('view');
  if (view === 'method') document.querySelector('.method').scrollIntoView();
  if (view === 'peers') document.querySelector('.peers').scrollIntoView();
}

/** Boot: render every section, wire controls, apply URL state. */
function boot() {
  renderProvenance();
  renderKpis();
  renderTiers();
  fillFilters();
  renderPeers();
  renderOutliers();
  renderStatusLedger();
  for (const id of ['q', 'cat', 'chain', 'sort', 'flag', 'watch']) {
    $(id).addEventListener('input', renderBoard);
    $(id).addEventListener('change', renderBoard);
  }
  initFromParams();
}

boot();
