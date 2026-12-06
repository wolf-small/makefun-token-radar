// Token Launch Radar v3 — banded peer-comps model.
//
// Every figure below derives from the sealed snapshot alone (TVL, 7-day TVL
// change, listing date, chains, category, token fields). No protocol name is
// special-cased. The model answers one question: if a protocol that records
// no token kept its record as it is, what would a token be worth at the
// valuation its tokenized peers trade at — and what should a reader do to
// farm it meanwhile?
//
// v3 method, in order:
//   1. Token status is exhaustive: TRADING (gecko id + symbol + mcap > 0),
//      NO-TOKEN-RECORDED (all three null), PARTIAL (anything else, including
//      mcap recorded as 0). Only TRADING protocols price the board; only
//      NO-TOKEN-RECORDED protocols can sit on it; PARTIAL records are listed
//      separately and never priced or farmed as pre-token.
//   2. Peer comps group tokenized peers by category x TVL band, with a
//      fallback ladder (cell -> category -> band -> global) when a cell is
//      thin. Raw mcap/TVL ratios are winsorized twice: first to the global
//      p10/p90, then inside each cell to its p25/p75 when the cell holds at
//      least 6 peers. Outliers (ratio above 5, below 0.005, or beyond the
//      log-space Tukey far-out fence of their category) are excluded from
//      every cell and listed in an outlier ledger with the reason.
//   3. A cell's ratio blends its winsorized geometric mean with its median
//      (equal weight in log space) and shrinks toward the global winsorized
//      geometric mean with weight n/(n+4), so a one-peer cell can never set
//      a price on its own. The used ratio is clamped to [0.03, 1.50].
//   4. Implied value = TVL x used ratio x growth x maturity x breadth.
//      Growth damps the 7-day change (x0.35, clamped); maturity rises with
//      days tracked without a token toward 1; breadth adds 2% per extra
//      chain, capped at +10%.
//   5. Farm plans use five TVL tiers, each with a one-line rationale, and
//      six concrete steps per protocol with a cost and a time on every step.

export interface Protocol {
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
  protocols: Protocol[];
  watchlist: string[];
}

export type TokenStatus = 'trading' | 'none_recorded' | 'partial';

export interface PeerCell {
  key: string;
  category: string;
  band: string;
  peers: number;
  median_ratio: number;
  p25_ratio: number;
  p75_ratio: number;
  iqr_ratio: number;
  geo_ratio: number;
  used_ratio: number;
  raw_min: number;
  raw_max: number;
  outliers_excluded: number;
}

export interface Outlier {
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
  reason: string;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  token_status: 'none_recorded';
  implied_value_usd: number;
  peer_ratio: number;
  peer_cell: string;
  peer_n: number;
  peer_median: number;
  peer_p25: number;
  peer_p75: number;
  peer_band_n: number;
  peer_band_ratio: number | null;
  peer_fallback: string;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
  flags: string[];
  farm_tier: string;
  farm_capital_usd: number;
  tier_rationale: string;
  farm_steps: string[];
}

export interface FarmTier {
  tier: string;
  label: string;
  tvl_range: string;
  capital_usd: number;
  rationale: string;
}

export interface StatusLedger {
  total: number;
  trading: number;
  none_recorded: number;
  partial: number;
  partial_symbol_only: number;
  partial_ids_no_mcap: number;
  partial_zero_mcap: number;
  partial_other: number;
  board_excluded: number;
  excluded_by_reason: Record<string, number>;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  global_median_ratio: number;
  global_geo_ratio: number;
  winsor_low: number;
  winsor_high: number;
  peer_count: number;
  peers_used: number;
  outlier_count: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  ledger: StatusLedger;
  cells: PeerCell[];
  category_cells: PeerCell[];
  outliers: Outlier[];
  tiers: FarmTier[];
  rows: BoardRow[];
  partial_sample: { slug: string; name: string; missing: string }[];
  excluded_sample: { slug: string; name: string; reason: string }[];
}

// ------------------------------------------------------------------ status

/** The one token-status rule. A record is TRADING only with all three token
 *  fields present and a positive market cap; NO-TOKEN-RECORDED only with all
 *  three null; every mixed record (including mcap recorded as 0) is PARTIAL. */
export function classifyToken(p: Protocol): TokenStatus {
  const hasIds = p.gecko_id !== null && p.symbol !== null;
  if (hasIds && p.mcap_usd !== null && p.mcap_usd > 0) return 'trading';
  if (p.gecko_id === null && p.symbol === null && p.mcap_usd === null) return 'none_recorded';
  return 'partial';
}

/** Which token fields a PARTIAL record is missing, for the status ledger. */
export function partialMissing(p: Protocol): string {
  const missing: string[] = [];
  if (p.gecko_id === null) missing.push('no gecko id');
  if (p.symbol === null) missing.push('no symbol');
  if (p.mcap_usd === null) missing.push('no market cap');
  if (p.mcap_usd === 0) missing.push('market cap recorded as 0');
  return missing.length > 0 ? missing.join(', ') : 'incomplete token record';
}

const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** Why a no-token protocol is kept off the board, or null when it belongs on
 *  it. Mirrors the house watchlist exclusions: a wrapped, staked or bridged
 *  product of a token that already trades is not a launch still to come. */
export function boardExclusion(p: Protocol): string | null {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) {
    return `category ${p.category}: a bridged, staked or exchange product of a token that already trades`;
  }
  if (VERSION_SUFFIX.test(p.name)) return 'name ends in a version marker: a later version of a protocol whose token trades';
  if (WRAPPED_WORD.test(p.name)) return 'name carries wrapped/staked/staking: a product of a token that already trades';
  for (const ex of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(ex)) return `name begins with ${ex}: an exchange product, not a protocol awaiting its own launch`;
  }
  return null;
}

// ------------------------------------------------------------------ stats

const round4 = (x: number): number => Math.round(x * 10000) / 10000;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** Linear-interpolated percentile of an ascending-sorted array. */
export function percentile(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0]!;
  const pos = q * (sortedAsc.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedAsc[lo]!;
  return sortedAsc[lo]! + (sortedAsc[hi]! - sortedAsc[lo]!) * (pos - lo);
}

export function medianOf(values: number[]): number {
  return percentile([...values].sort((a, b) => a - b), 0.5);
}

export function geoMean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += Math.log(Math.max(v, 1e-9));
  return Math.exp(sum / values.length);
}

/** TVL band label; the second axis of every peer cell. */
export function tvlBand(tvl: number): string {
  if (tvl < 25_000_000) return 'under $25M';
  if (tvl < 100_000_000) return '$25M-$100M';
  if (tvl < 500_000_000) return '$100M-$500M';
  if (tvl < 2_000_000_000) return '$500M-$2B';
  return '$2B and up';
}

interface PeerPoint {
  slug: string;
  name: string;
  category: string;
  band: string;
  tvl: number;
  mcap: number;
  ratio: number;
}

/** Flag a tokenized peer as an outlier: an absolute fence (mcap above 5x TVL
 *  or below 0.005x TVL is not a TVL comparable) plus, inside categories with
 *  at least 6 peers, the Tukey far-out fence (3x IQR) on log10 ratios. */
function outlierReason(point: PeerPoint, categoryLogs: Map<string, number[]>): string | null {
  if (point.ratio > 5) return `mcap is ${point.ratio.toFixed(1)}x TVL, above the 5x absolute fence`;
  if (point.ratio < 0.005) return `mcap is ${point.ratio.toFixed(4)}x TVL, below the 0.005x absolute fence`;
  const logs = categoryLogs.get(point.category) ?? [];
  if (logs.length >= 6) {
    const sorted = [...logs].sort((a, b) => a - b);
    const q1 = percentile(sorted, 0.25);
    const q3 = percentile(sorted, 0.75);
    const iqr = q3 - q1;
    const x = Math.log10(point.ratio);
    if (iqr > 0 && (x > q3 + 3 * iqr || x < q1 - 3 * iqr)) {
      return 'beyond the log-space Tukey far-out fence (3x IQR) of its category';
    }
  }
  return null;
}

/** Summarise one group of peer points into a cell: winsorize inside the
 *  group (p25/p75 when n >= 6), blend geometric mean with median in log
 *  space, shrink toward the global geometric mean with weight n/(n+4). */
function summariseCell(
  key: string,
  category: string,
  band: string,
  points: PeerPoint[],
  globalGeo: number,
  outliersExcluded: number,
): PeerCell {
  const raw = points.map((p) => p.ratio).sort((a, b) => a - b);
  const med = percentile(raw, 0.5);
  const p25 = percentile(raw, 0.25);
  const p75 = percentile(raw, 0.75);
  let wins = raw;
  if (raw.length >= 6) wins = raw.map((r) => clamp(r, p25, p75));
  const geo = geoMean(wins);
  const blend = Math.exp((Math.log(Math.max(geo, 1e-9)) + Math.log(Math.max(med, 1e-9))) / 2);
  const w = points.length / (points.length + 4);
  const used = clamp(Math.exp(w * Math.log(Math.max(blend, 1e-9)) + (1 - w) * Math.log(Math.max(globalGeo, 1e-9))), 0.03, 1.5);
  return {
    key,
    category,
    band,
    peers: points.length,
    median_ratio: round4(med),
    p25_ratio: round4(p25),
    p75_ratio: round4(p75),
    iqr_ratio: round4(p75 - p25),
    geo_ratio: round4(geo),
    used_ratio: round4(used),
    raw_min: round4(raw[0] ?? 0),
    raw_max: round4(raw[raw.length - 1] ?? 0),
    outliers_excluded: outliersExcluded,
  };
}

// ------------------------------------------------------------------ value

const DAY_MS = 86_400_000;

/** Whole days from the listing date to the snapshot date; null when either
 *  date is missing or unparseable. Uses only snapshot dates, never today. */
export function ageDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${listedAt}T00:00:00Z`);
  const b = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((b - a) / DAY_MS));
}

/** Damped 7-day momentum: a quarter-weight pass-through of the reported
 *  change, clamped so one hot week cannot dominate the valuation. */
export function growthFactor(change7d: number | null): number {
  if (change7d === null) return 1;
  return round4(1 + (clamp(change7d, -50, 100) / 100) * 0.35);
}

/** Maturity rises from 0.70 toward 1 as a protocol runs longer with no
 *  token recorded: survival without a launch is evidence the launch, when
 *  it comes, prices a proven record. Unknown age stays neutral at 0.85. */
export function maturityFactor(age: number | null): number {
  if (age === null) return 0.85;
  return round4(0.7 + 0.3 * (age / (age + 180)));
}

/** Chain breadth: +2% per additional chain, capped at +10%. */
export function breadthFactor(chainCount: number): number {
  return round4(1 + 0.02 * Math.min(Math.max(chainCount - 1, 0), 5));
}

// ------------------------------------------------------------------ farm

export const FARM_TIERS: FarmTier[] = [
  {
    tier: 'scout', label: 'Scout', tvl_range: 'under $25M TVL', capital_usd: 25,
    rationale: 'Smallest TVL: a $25 position is enough to qualify while early wallets are still scarce, and the cap limits loss if the protocol stalls.',
  },
  {
    tier: 'builder', label: 'Builder', tvl_range: '$25M-$100M TVL', capital_usd: 50,
    rationale: 'Below the house floor but with proven traction: $50 keeps the wallet in early cohorts before points programs usually widen.',
  },
  {
    tier: 'core', label: 'Core', tvl_range: '$100M-$500M TVL', capital_usd: 100,
    rationale: 'Established size: programs at this scale typically reward sustained balances, so $100 held for weeks beats a one-off deposit.',
  },
  {
    tier: 'anchor', label: 'Anchor', tvl_range: '$500M-$2B TVL', capital_usd: 150,
    rationale: 'Large TVL dilutes each wallet: $150 is the smallest balance likely to clear minimum thresholds without overcommitting.',
  },
  {
    tier: 'whale-watch', label: 'Whale-watch', tvl_range: '$2B and up TVL', capital_usd: 250,
    rationale: 'Mega-TVL: only a meaningful balance registers at all, so $250 is a capped lottery ticket, never a core position.',
  },
];

/** The farm tier for a TVL, with its capital and one-line rationale. */
export function farmTierFor(tvl: number): FarmTier {
  if (tvl < 25_000_000) return FARM_TIERS[0]!;
  if (tvl < 100_000_000) return FARM_TIERS[1]!;
  if (tvl < 500_000_000) return FARM_TIERS[2]!;
  if (tvl < 2_000_000_000) return FARM_TIERS[3]!;
  return FARM_TIERS[4]!;
}

/** The category-specific core action a farmer repeats: what "using" the
 *  protocol concretely means, in the protocol's own terms. */
function coreAction(category: string, name: string, chain: string, capital: number): string {
  const c = category.toLowerCase();
  if (c.includes('dex') || c.includes('liquidity manager')) {
    return `Swap about $${capital} on ${name} on ${chain} and add the proceeds as a small liquidity position, keeping the LP receipt in the wallet. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
  }
  if (c.includes('lending') || c.includes('cdp')) {
    return `Supply $${capital} on ${name} on ${chain} and borrow a small amount against it, then repay within the week so the account shows both sides of the market. Cost: $${capital} capital plus about $5 of gas. Time: 20 minutes to set up.`;
  }
  if (c.includes('derivative') || c.includes('option') || c.includes('basis')) {
    return `Open a small $${capital}-margin position on ${name} on ${chain}, hold it at least a day, then close it cleanly; repeat with the same size, never larger. Cost: $${capital} margin plus about $4 of fees. Time: 15 minutes per round.`;
  }
  if (c.includes('prediction')) {
    return `Place a $${capital} position on a liquid market on ${name} on ${chain} and hold it to resolution instead of flipping it. Cost: $${capital} capital plus about $2 of fees. Time: 10 minutes to set up.`;
  }
  if (c.includes('rwa')) {
    return `Acquire about $${capital} of the tokenized asset ${name} offers on ${chain} and hold it in the farming wallet. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
  }
  if (c === 'chain') {
    return `Bridge about $${capital} to ${name} and make a handful of ordinary transactions there (a swap, a transfer, a contract call) across separate days. Cost: $${capital} capital plus about $5 of bridge and gas fees. Time: 20 minutes to set up.`;
  }
  if (c.includes('staking')) {
    return `Stake $${capital} through ${name} on ${chain} and keep the staking receipt in the farming wallet. Cost: $${capital} capital plus about $3 of gas. Time: 10 minutes to set up.`;
  }
  if (c.includes('stablecoin')) {
    return `Mint or buy about $${capital} of the stablecoin ${name} issues on ${chain} and hold it, using it for one payment or swap a week. Cost: $${capital} capital plus about $3 of gas. Time: 10 minutes to set up.`;
  }
  return `Deposit $${capital} into a ${name} vault or strategy on ${chain} and hold the receipt shares in the farming wallet. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
}

/** Six concrete farm steps for one protocol: setup, the category's core
 *  action, weekly repetition, a holding window scaled to age, claim hygiene,
 *  and a journal. Every step states its cost and its time. */
export function farmStepsFor(p: Protocol, tier: FarmTier, age: number | null): string[] {
  const chain = p.chains[0] ?? 'Ethereum';
  const capital = tier.capital_usd;
  const holdDays = age !== null && age < 365 ? 45 : 30;
  return [
    `Start from a fresh wallet used only for farming, funded with about $${capital + 10} on ${chain}; keep the seed phrase offline and never reuse the wallet for trading. Cost: under $3 of gas for the first transfer. Time: 5 minutes.`,
    coreAction(p.category ?? '', p.name, chain, capital),
    `Repeat one qualifying action each week on ${p.name} — a small deposit, swap or vote — so the wallet stays active across any snapshot dates. Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${holdDays} days without withdrawing; younger protocols get the longer window because early activity is usually weighted most. Cost: the $${capital} stays deployed. Time: ${holdDays} days.`,
    `Watch ${p.name}'s own announcements for a points page or claim window, and only ever claim from links the protocol publishes itself. Cost: nothing to check; never pay a fee to claim. Time: 10 minutes a week.`,
    `Log the wallet address, dates and transaction hashes in a farm journal so the position can be repeated or unwound cleanly later. Cost: nothing but the log. Time: 5 minutes.`,
  ];
}

// ------------------------------------------------------------------ board

/** Build the full radar: status ledger, peer cells, outlier ledger and the
 *  ranked board. Pure and deterministic: same snapshot, same bytes. */
export function buildRadar(snapshot: Snapshot): RadarData {
  const watch = new Set(snapshot.watchlist);
  const trading: Protocol[] = [];
  const noneRecorded: Protocol[] = [];
  const partial: Protocol[] = [];
  for (const p of snapshot.protocols) {
    const s = classifyToken(p);
    if (s === 'trading') trading.push(p);
    else if (s === 'none_recorded') noneRecorded.push(p);
    else partial.push(p);
  }

  // Peer points and outlier screen.
  const points: PeerPoint[] = trading.map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category ?? 'Uncategorised',
    band: tvlBand(p.tvl_usd),
    tvl: p.tvl_usd,
    mcap: p.mcap_usd ?? 0,
    ratio: (p.mcap_usd ?? 0) / Math.max(p.tvl_usd, 1),
  }));
  const categoryLogs = new Map<string, number[]>();
  for (const pt of points) {
    const arr = categoryLogs.get(pt.category) ?? [];
    arr.push(Math.log10(Math.max(pt.ratio, 1e-9)));
    categoryLogs.set(pt.category, arr);
  }
  const outliers: Outlier[] = [];
  const cleanPoints: PeerPoint[] = [];
  for (const pt of points) {
    const reason = outlierReason(pt, categoryLogs);
    if (reason === null) cleanPoints.push(pt);
    else outliers.push({ slug: pt.slug, name: pt.name, category: pt.category, tvl_usd: pt.tvl, mcap_usd: pt.mcap, ratio: round4(pt.ratio), reason });
  }
  outliers.sort((a, b) => b.ratio - a.ratio || (a.slug < b.slug ? -1 : 1));

  // Global winsorize (p10/p90) before any cell statistic.
  const allRatios = cleanPoints.map((p) => p.ratio).sort((a, b) => a - b);
  const winsorLow = percentile(allRatios, 0.1);
  const winsorHigh = percentile(allRatios, 0.9);
  const winsPoints = cleanPoints.map((p) => ({ ...p, ratio: clamp(p.ratio, winsorLow, winsorHigh) }));
  const globalGeo = geoMean(winsPoints.map((p) => p.ratio));
  const globalMedian = percentile(allRatios, 0.5);

  const outlierByCategory = new Map<string, number>();
  for (const o of outliers) outlierByCategory.set(o.category, (outlierByCategory.get(o.category) ?? 0) + 1);

  // Cells: category x band, plus category-only and band-only fallbacks.
  const cellMap = new Map<string, PeerCell>();
  const groupBy = (keyOf: (p: PeerPoint) => string): Map<string, PeerPoint[]> => {
    const m = new Map<string, PeerPoint[]>();
    for (const p of winsPoints) {
      const k = keyOf(p);
      const arr = m.get(k) ?? [];
      arr.push(p);
      m.set(k, arr);
    }
    return m;
  };
  const bandCells = groupBy((p) => `${p.category} | ${p.band}`);
  for (const [key, pts] of bandCells) {
    cellMap.set(key, summariseCell(key, pts[0]!.category, pts[0]!.band, pts, globalGeo, outlierByCategory.get(pts[0]!.category) ?? 0));
  }
  const catGroups = groupBy((p) => p.category);
  const categoryCells: PeerCell[] = [];
  for (const [cat, pts] of catGroups) {
    const cell = summariseCell(cat, cat, 'all bands', pts, globalGeo, outlierByCategory.get(cat) ?? 0);
    categoryCells.push(cell);
    cellMap.set(`cat:${cat}`, cell);
  }
  categoryCells.sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  const bandGroups = groupBy((p) => p.band);
  for (const [band, pts] of bandGroups) {
    cellMap.set(`band:${band}`, summariseCell(band, 'all categories', band, pts, globalGeo, 0));
  }
  const globalCell = summariseCell('global', 'all categories', 'all bands', winsPoints, globalGeo, outliers.length);
  cellMap.set('global', globalCell);
  const cells = [...bandCells.keys()].map((k) => cellMap.get(k)!).sort((a, b) => b.peers - a.peers || (a.key < b.key ? -1 : 1));

  /** Peer pricing for one board protocol. A category x band cell with at
   *  least 3 peers prices alone. A thin cell blends the category ratio and
   *  the TVL-band ratio equally in log space — each already shrunk toward
   *  the global mean by its own n/(n+4), so neither thin signal dominates.
   *  With only one of the two available it prices alone; with neither, the
   *  global pool does. The level used is recorded on the row. */
  const peerFor = (p: Protocol): { cell: PeerCell; ratio: number; bandN: number; bandRatio: number | null; label: string; fallback: string } => {
    const cat = p.category ?? 'Uncategorised';
    const band = tvlBand(p.tvl_usd);
    const cell = cellMap.get(`${cat} | ${band}`);
    if (cell && cell.peers >= 3) {
      return { cell, ratio: cell.used_ratio, bandN: 0, bandRatio: null, label: cell.key, fallback: 'category x TVL band' };
    }
    const catCell = cellMap.get(`cat:${cat}`);
    const bandCell = cellMap.get(`band:${band}`);
    if (catCell && bandCell && bandCell.peers >= 5) {
      const blended = round4(clamp(Math.exp((Math.log(Math.max(catCell.used_ratio, 1e-9)) + Math.log(Math.max(bandCell.used_ratio, 1e-9))) / 2), 0.03, 1.5));
      return { cell: catCell, ratio: blended, bandN: bandCell.peers, bandRatio: bandCell.used_ratio, label: `${cat} | ${band} (blend)`, fallback: 'category + band blend (thin cell)' };
    }
    if (catCell) {
      return { cell: catCell, ratio: catCell.used_ratio, bandN: 0, bandRatio: null, label: cat, fallback: 'category (all bands)' };
    }
    if (bandCell && bandCell.peers >= 5) {
      return { cell: bandCell, ratio: bandCell.used_ratio, bandN: bandCell.peers, bandRatio: bandCell.used_ratio, label: band, fallback: 'TVL band (all categories)' };
    }
    return { cell: globalCell, ratio: globalCell.used_ratio, bandN: 0, bandRatio: null, label: 'global pool', fallback: 'global pool' };
  };

  // Board rows from the no-token pool, minus wrapped/staked/bridged products.
  const excluded: { slug: string; name: string; reason: string }[] = [];
  const excludedByReason: Record<string, number> = {};
  const rows: BoardRow[] = [];
  for (const p of noneRecorded) {
    const reason = boardExclusion(p);
    if (reason !== null) {
      excluded.push({ slug: p.slug, name: p.name, reason });
      const short = reason.split(':')[0]!;
      excludedByReason[short] = (excludedByReason[short] ?? 0) + 1;
      continue;
    }
    const peer = peerFor(p);
    const cell = peer.cell;
    const fallback = peer.fallback;
    const age = ageDays(p.listed_at, snapshot.as_of);
    const growth = growthFactor(p.change_7d);
    const maturity = maturityFactor(age);
    const breadth = breadthFactor(p.chains.length);
    const implied = Math.max(1, Math.round(p.tvl_usd * peer.ratio * growth * maturity * breadth));
    const flags: string[] = [];
    if (fallback === 'TVL band (all categories)' || fallback === 'global pool') flags.push('thin-cell');
    if (cell.median_ratio > 0 && cell.iqr_ratio / cell.median_ratio > 3) flags.push('wide-iqr');
    if (age !== null && age < 90) flags.push('young');
    if (age === null) flags.push('no-listing-date');
    if (p.change_7d === null) flags.push('no-growth-data');
    else if (Math.abs(p.change_7d) > 25) flags.push('sharp-move');
    if (p.chains.length <= 1) flags.push('single-chain');
    const tier = farmTierFor(p.tvl_usd);
    rows.push({
      rank: 0,
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Uncategorised',
      chains: [...p.chains],
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_days: age,
      on_watchlist: watch.has(p.slug),
      token_status: 'none_recorded',
      implied_value_usd: implied,
      peer_ratio: peer.ratio,
      peer_cell: peer.label,
      peer_n: cell.peers,
      peer_median: cell.median_ratio,
      peer_p25: cell.p25_ratio,
      peer_p75: cell.p75_ratio,
      peer_band_n: peer.bandN,
      peer_band_ratio: peer.bandRatio,
      peer_fallback: fallback,
      growth_multiplier: growth,
      maturity_multiplier: maturity,
      breadth_multiplier: breadth,
      flags,
      farm_tier: tier.tier,
      farm_capital_usd: tier.capital_usd,
      tier_rationale: tier.rationale,
      farm_steps: farmStepsFor(p, tier, age),
    });
  }
  rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  rows.forEach((r, i) => { r.rank = i + 1; });

  const partialSample = [...partial]
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, 12)
    .map((p) => ({ slug: p.slug, name: p.name, missing: partialMissing(p) }));
  const excludedSample = [...excluded]
    .sort((a, b) => (a.slug < b.slug ? -1 : 1))
    .slice(0, 12);

  const ledger: StatusLedger = {
    total: snapshot.protocols.length,
    trading: trading.length,
    none_recorded: noneRecorded.length,
    partial: partial.length,
    partial_symbol_only: partial.filter((p) => p.gecko_id === null && p.symbol !== null && p.mcap_usd === null).length,
    partial_ids_no_mcap: partial.filter((p) => p.gecko_id !== null && p.symbol !== null && p.mcap_usd === null).length,
    partial_zero_mcap: partial.filter((p) => p.mcap_usd === 0).length,
    partial_other: 0,
    board_excluded: excluded.length,
    excluded_by_reason: excludedByReason,
  };
  ledger.partial_other = ledger.partial - ledger.partial_symbol_only - ledger.partial_ids_no_mcap - ledger.partial_zero_mcap;

  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: 'radar-v3 banded peer-comps',
    global_median_ratio: round4(globalMedian),
    global_geo_ratio: round4(globalGeo),
    winsor_low: round4(winsorLow),
    winsor_high: round4(winsorHigh),
    peer_count: trading.length,
    peers_used: cleanPoints.length,
    outlier_count: outliers.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: rows.length,
    early_size: rows.filter((r) => !r.on_watchlist).length,
    ledger,
    cells,
    category_cells: categoryCells,
    outliers,
    tiers: FARM_TIERS,
    rows,
    partial_sample: partialSample,
    excluded_sample: excludedSample,
  };
}
