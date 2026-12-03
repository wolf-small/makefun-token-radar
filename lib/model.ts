// Token launch radar — valuation model.
//
// Question answered: "if this protocol issued a token today and its record
// stayed as it is, what would that token plausibly be worth?" The answer is
// a model claim built only from the sealed snapshot's own figures. Nothing
// here predicts that a token will be issued, or when.
//
// Method, in one line per ingredient:
//   peerRatio    median market-cap / TVL of tokenized protocols in the same
//                category, shrunk toward the global median when the peer
//                set is small, then clamped to a sane band.
//   growthMult   seven-day TVL change, clamped, weighted at 0.35.
//   maturityMult time tracked with no token recorded, saturating at 3 years.
//   breadthMult  small bonus per extra chain the TVL is spread across.
//   implied      TVL x peerRatio x growthMult x maturityMult x breadthMult.
//
// A protocol is rankable when the snapshot records no token for it (both
// gecko_id and symbol are null) and it passes the same product test the
// house watchlist uses — no wrapped/staked/bridged products, no exchange
// names, no versioned pools — but with no size floor, so the board reaches
// below the watchlist floor to the early protocols a radar exists to find.
// Protocols whose token already trades are never ranked; they are reported
// separately at the market's own value.

export interface Proto {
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

export interface Snap {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Proto[];
  watchlist: string[];
}

export interface CompRow {
  category: string;
  peers: number;
  median_ratio: number | null;
  used_ratio: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  on_watchlist: boolean;
  implied_value_usd: number;
  peer_ratio: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl_ratio: number | null;
}

export interface RadarPayload {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  global_median_ratio: number;
  peer_count: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  comps: CompRow[];
  rows: BoardRow[];
  live: LiveRow[];
}

export const MODEL_VERSION = 'radar-v1 peer-comps';

const RATIO_MIN = 0.02;
const RATIO_MAX = 1.5;
const SHRINK_PRIOR = 3;
const GROWTH_WEIGHT = 0.35;
const GROWTH_LO = -50;
const GROWTH_HI = 100;
const MATURITY_BASE = 0.7;
const MATURITY_SPAN = 0.3;
const MATURITY_DAYS = 1095;
const UNKNOWN_AGE_DAYS = 365;
const LIVE_LIMIT = 24;

const PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export class SnapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapError';
  }
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function parseSnap(text: string): Snap {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapError('snapshot.json is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapError('snapshot.json must be a JSON object');
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapError('snapshot.json is missing its as_of date');
  }
  if (typeof o.source !== 'string') throw new SnapError('snapshot.json is missing its source');
  if (typeof o.floor_usd !== 'number' || !(o.floor_usd > 0)) {
    throw new SnapError('snapshot.json is missing a positive floor_usd');
  }
  if (!Array.isArray(o.protocols)) throw new SnapError('snapshot.json is missing the protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapError('snapshot.json is missing the watchlist slug list');
  }
  const protocols: Proto[] = o.protocols.map((entry, i) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new SnapError(`protocol ${i} is not an object`);
    }
    const p = entry as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new SnapError(`protocol ${i} lacks slug, name or tvl_usd`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: numOrNull(p.change_7d),
      mcap_usd: numOrNull(p.mcap_usd),
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

const DAY_MS = 86_400_000;

export function ageInDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const from = Date.parse(`${listedAt}T00:00:00Z`);
  const to = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.max(0, Math.floor((to - from) / DAY_MS));
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export interface CompTable {
  globalMedian: number;
  peerCount: number;
  byCategory: Map<string, CompRow>;
  ratioFor: (category: string | null) => number;
}

export function buildComps(protocols: Proto[]): CompTable {
  const allRatios: number[] = [];
  const perCategory = new Map<string, number[]>();
  for (const p of protocols) {
    if (p.mcap_usd === null || !(p.tvl_usd > 0)) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    allRatios.push(ratio);
    const key = p.category ?? 'Uncategorized';
    const list = perCategory.get(key) ?? [];
    list.push(ratio);
    perCategory.set(key, list);
  }
  const globalMedian = allRatios.length > 0 ? medianOf(allRatios) : 0.2;
  const byCategory = new Map<string, CompRow>();
  for (const [category, ratios] of perCategory) {
    const med = medianOf(ratios);
    const n = ratios.length;
    const blended = (n * med + SHRINK_PRIOR * globalMedian) / (n + SHRINK_PRIOR);
    byCategory.set(category, {
      category,
      peers: n,
      median_ratio: round4(med),
      used_ratio: round4(clamp(blended, RATIO_MIN, RATIO_MAX)),
    });
  }
  const fallback = round4(clamp(globalMedian, RATIO_MIN, RATIO_MAX));
  return {
    globalMedian: round4(globalMedian),
    peerCount: allRatios.length,
    byCategory,
    ratioFor: (category) => byCategory.get(category ?? 'Uncategorized')?.used_ratio ?? fallback,
  };
}

export function recordsNoToken(p: Proto): boolean {
  return p.gecko_id === null && p.symbol === null;
}

export function isRankable(p: Proto): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (PRODUCT_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return false;
  return true;
}

export interface ScoreParts {
  implied: number;
  peerRatio: number;
  growthMult: number;
  maturityMult: number;
  breadthMult: number;
  age: number | null;
}

export function scoreProto(p: Proto, asOf: string, comps: CompTable): ScoreParts {
  const age = ageInDays(asOf, p.listed_at);
  const peerRatio = comps.ratioFor(p.category);
  const growthPct = clamp(p.change_7d ?? 0, GROWTH_LO, GROWTH_HI);
  const growthMult = 1 + (growthPct / 100) * GROWTH_WEIGHT;
  const ageForScore = clamp(age ?? UNKNOWN_AGE_DAYS, 0, MATURITY_DAYS);
  const maturityMult = MATURITY_BASE + (ageForScore / MATURITY_DAYS) * MATURITY_SPAN;
  const breadthMult = 1 + Math.min(Math.max(p.chains.length - 1, 0), 5) * 0.02;
  const implied = Math.max(1, Math.round(p.tvl_usd * peerRatio * growthMult * maturityMult * breadthMult));
  return { implied, peerRatio, growthMult, maturityMult, breadthMult, age };
}

function capitalTier(tvlUsd: number): number {
  if (tvlUsd >= 5_000_000_000) return 250;
  if (tvlUsd >= 1_000_000_000) return 150;
  if (tvlUsd >= 100_000_000) return 100;
  return 50;
}

function holdWindow(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function coreAction(p: Proto, capital: number, chain: string): string {
  const cat = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (cat.includes('lend') || cat.includes('cdp') || cat.includes('collateral')) {
    return `Supply $${capital} of USDC to ${name} on ${chain} and leave the position open. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
  }
  if (cat.includes('dex') || cat.includes('yield') || cat.includes('leveraged farm')) {
    return `Add $${capital} of liquidity to the deepest ${name} pool on ${chain} and keep the LP position. Cost: $${capital} capital plus about $5 of gas. Time: 15 minutes to set up.`;
  }
  if (cat.includes('perpetual') || cat.includes('derivative') || cat.includes('basis')) {
    return `Deposit $${capital} of USDC as margin on ${name} and open one small, hedged position. Cost: $${capital} margin plus about $3 of gas. Time: 20 minutes to set up.`;
  }
  if (cat.includes('curator') || cat.includes('allocator')) {
    return `Deposit $${capital} into a ${name} vault on ${chain} and hold the vault shares. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
  }
  if (cat.includes('stable')) {
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
  }
  if (cat.includes('rwa')) {
    return `Mint $${capital} of the ${name} yield asset on ${chain} and hold it in the farming wallet. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
  }
  if (cat.includes('prediction')) {
    return `Fund the wallet with $${capital} and take one small market position on ${name}. Cost: $${capital} capital plus about $3 of gas. Time: 20 minutes to set up.`;
  }
  if (cat.includes('insurance')) {
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active. Cost: $${capital} premium plus about $4 of gas. Time: 15 minutes to set up.`;
  }
  if (cat.includes('index')) {
    return `Buy $${capital} of the ${name} index product on ${chain} and hold the token. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
  }
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open. Cost: $${capital} capital plus about $4 of gas. Time: 15 minutes to set up.`;
}

function weeklyAction(p: Proto): string {
  const cat = (p.category ?? '').toLowerCase();
  if (cat.includes('lend') || cat.includes('cdp')) return 'a small extra supply or a tiny borrow-and-repay';
  if (cat.includes('dex') || cat.includes('yield')) return 'one swap through the pool or a small top-up of the LP position';
  if (cat.includes('perpetual') || cat.includes('derivative') || cat.includes('basis')) return 'one small trade opened and closed';
  if (cat.includes('prediction')) return 'one small position in a fresh market';
  return 'a small deposit, swap or governance vote';
}

export function farmPlan(p: Proto, age: number | null): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const capital = capitalTier(p.tvl_usd);
  const hold = holdWindow(age);
  return [
    `Start from a fresh wallet used only for farming, funded with about $${capital + 10} on ${chain}; keep the seed phrase offline. Cost: under $3 of gas for the first transfer. Time: 5 minutes.`,
    coreAction(p, capital, chain),
    `Repeat one qualifying action each week — ${weeklyAction(p)} — so the wallet stays active across snapshots. Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days; younger protocols get the longer window because early activity is usually weighted most. Cost: the $${capital} stays deployed. Time: ${hold} days.`,
    `Watch the protocol's own announcements for a points page or claim window, and only ever claim from links it publishes itself. Cost: nothing to check; never pay a fee to claim. Time: 10 minutes a week.`,
    `Log the wallet address, dates and transaction hashes in a farm journal so the position can be repeated or unwound cleanly. Cost: nothing but the log. Time: 5 minutes.`,
  ];
}

export function buildBoard(snap: Snap, comps: CompTable): BoardRow[] {
  const watch = new Set(snap.watchlist);
  const bySlug = new Map(snap.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, Proto>();
  for (const slug of snap.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snap.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => ({ p, score: scoreProto(p, snap.as_of, comps) }));
  scored.sort((a, b) => b.score.implied - a.score.implied || (a.p.slug < b.p.slug ? -1 : 1));
  return scored.map((entry, i) => ({
    rank: i + 1,
    slug: entry.p.slug,
    name: entry.p.name,
    category: entry.p.category,
    chains: entry.p.chains,
    tvl_usd: entry.p.tvl_usd,
    change_7d: entry.p.change_7d,
    listed_at: entry.p.listed_at,
    age_days: entry.score.age,
    on_watchlist: watch.has(entry.p.slug),
    implied_value_usd: entry.score.implied,
    peer_ratio: round4(entry.score.peerRatio),
    growth_multiplier: round4(entry.score.growthMult),
    maturity_multiplier: round4(entry.score.maturityMult),
    breadth_multiplier: round4(entry.score.breadthMult),
    farm_steps: farmPlan(entry.p, entry.score.age),
  }));
}

export function buildLive(snap: Snap): LiveRow[] {
  return snap.protocols
    .filter((p) => !recordsNoToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_LIMIT)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl_ratio: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

export function buildPayload(snap: Snap): { board: BoardRow[]; payload: RadarPayload } {
  const comps = buildComps(snap.protocols);
  const board = buildBoard(snap, comps);
  const live = buildLive(snap);
  const compRows = [...comps.byCategory.values()].sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  const payload: RadarPayload = {
    as_of: snap.as_of,
    source: snap.source,
    floor_usd: snap.floor_usd,
    model_version: MODEL_VERSION,
    global_median_ratio: comps.globalMedian,
    peer_count: comps.peerCount,
    watchlist_size: snap.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.on_watchlist).length,
    live_size: live.length,
    comps: compRows,
    rows: board,
    live,
  };
  return { board, payload };
}

export function boardProblem(board: BoardRow[], snap: Snap): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snap.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100) return `board holds only ${board.length} rows, the gate needs at least 100`;
  for (let i = 0; i < board.length; i++) {
    if (board[i]!.rank !== i + 1) return `row ${i} carries rank ${board[i]!.rank}, expected ${i + 1}`;
    if (i > 0 && board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `rank ${i + 1} is worth more than rank ${i}`;
    }
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'every row shares one implied value, so nothing is ranked';
  }
  for (const row of board) {
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `${row.slug} has a bad implied value ${row.implied_value_usd}`;
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `${row.slug} has ${row.farm_steps.length} farm steps`;
    }
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) {
        return `${row.slug} has a farm step of ${trimmed.length} characters`;
      }
    }
  }
  return null;
}

export function dataScript(payload: RadarPayload): string {
  return `window.RADAR=${JSON.stringify(payload)};\n`;
}
