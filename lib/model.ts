// Token launch radar — valuation model (v2).
//
// Question answered: "if this protocol issued a token today and its record
// stayed as it is, what would that token plausibly be worth?" The answer is
// a model claim built only from the sealed snapshot's own figures. Nothing
// here predicts that a token will be issued, or when.
//
// Method, in one line per ingredient:
//   peerRatio    geometric median market-cap / TVL of tokenized protocols in
//                the same category. Ratios span four orders of magnitude in
//                this snapshot, so each ratio is winsorized at the global
//                5th/95th percentiles and the median is taken in log space;
//                small peer sets are shrunk toward the global median, then
//                clamped to a sane band. The interquartile range of each
//                category's peers is published beside the median so a
//                reader can see how tight the comp set is.
//   growthMult   seven-day TVL change, clamped, weighted at 0.35.
//   maturityMult time tracked with no token recorded, saturating at 3 years.
//   breadthMult  small bonus per extra chain the TVL is spread across.
//   implied      TVL x peerRatio x growthMult x maturityMult x breadthMult.
//
// Token status is read from the snapshot's two token fields and stated
// plainly on every row: "none_recorded" (both gecko_id and symbol null —
// the only status ranked), "partial_record" (exactly one of the two set —
// the snapshot's record is incomplete, so the protocol is neither ranked
// nor treated as priced), and "trading" (both set). Peers for the ratio
// must record a token (partial or trading) and carry a market cap.
//
// A protocol is rankable when the snapshot records no token for it (both
// gecko_id and symbol are null) and it passes the same product test the
// house watchlist uses — no wrapped/staked/bridged products, no exchange
// names, no versioned pools — but with no size floor, so the board reaches
// below the watchlist floor to the early protocols a radar exists to find.
// Protocols whose token already trades are never ranked; they are reported
// separately at the market's own value.
//
// Farm plans are sized in five TVL tiers ($25 micro under $10M TVL up to
// $250 at $5B+): smaller protocols get a longer hold window and an explicit
// risk step, because a young protocol can fail or never issue a token.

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
  p25_ratio: number | null;
  p75_ratio: number | null;
  used_ratio: number;
}

export type TokenStatus = 'none_recorded' | 'partial_record' | 'trading';
export type FarmTier = 'micro' | 'small' | 'mid' | 'large' | 'mega';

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
  token_status: TokenStatus;
  implied_value_usd: number;
  peer_ratio: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
  farm_tier: FarmTier;
  farm_capital_usd: number;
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
  token_status: TokenStatus;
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
  partial_record_size: number;
  comps: CompRow[];
  rows: BoardRow[];
  live: LiveRow[];
}

export const MODEL_VERSION = 'radar-v2 winsorized peer-comps';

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

function quantileOf(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function medianOf(values: number[]): number {
  return quantileOf([...values].sort((a, b) => a - b), 0.5);
}

// Geometric median: the median taken in log space. Market-cap / TVL ratios
// span four orders of magnitude here, so the arithmetic median of a small
// peer set can be dragged by one extreme comp; the log-space median treats
// a 10x comp and a 0.1x comp symmetrically.
function geoMedianOf(values: number[]): number {
  const logs = values.filter((v) => v > 0).map((v) => Math.log(v));
  if (logs.length === 0) return 0;
  return Math.exp(medianOf(logs));
}

function winsorize(values: number[], lo: number, hi: number): number[] {
  return values.map((v) => Math.min(hi, Math.max(lo, v)));
}

export function tokenStatus(p: Proto): TokenStatus {
  const hasGecko = p.gecko_id !== null;
  const hasSymbol = p.symbol !== null;
  if (!hasGecko && !hasSymbol) return 'none_recorded';
  if (hasGecko && hasSymbol) return 'trading';
  return 'partial_record';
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
  // A peer must record a token (gecko_id or symbol present — a protocol
  // with neither is exactly what the board ranks, so it cannot price
  // itself) and carry both a market cap and a TVL.
  const rawRatios: number[] = [];
  const perCategory = new Map<string, number[]>();
  for (const p of protocols) {
    if (recordsNoToken(p)) continue;
    if (p.mcap_usd === null || !(p.tvl_usd > 0)) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    rawRatios.push(ratio);
    const key = p.category ?? 'Uncategorized';
    const list = perCategory.get(key) ?? [];
    list.push(ratio);
    perCategory.set(key, list);
  }
  // Winsorize every ratio at the global 5th/95th percentiles before any
  // median is taken, so one 400x comp cannot move a small category.
  const sortedRaw = [...rawRatios].sort((a, b) => a - b);
  const winLo = sortedRaw.length > 0 ? quantileOf(sortedRaw, 0.05) : RATIO_MIN;
  const winHi = sortedRaw.length > 0 ? quantileOf(sortedRaw, 0.95) : RATIO_MAX;
  const allRatios = winsorize(rawRatios, winLo, winHi);
  const globalMedian = allRatios.length > 0 ? geoMedianOf(allRatios) : 0.2;
  const byCategory = new Map<string, CompRow>();
  for (const [category, ratios] of perCategory) {
    const wins = winsorize(ratios, winLo, winHi);
    const sorted = [...wins].sort((a, b) => a - b);
    const med = geoMedianOf(wins);
    const n = wins.length;
    const blended = (n * med + SHRINK_PRIOR * globalMedian) / (n + SHRINK_PRIOR);
    byCategory.set(category, {
      category,
      peers: n,
      median_ratio: round4(med),
      p25_ratio: round4(quantileOf(sorted, 0.25)),
      p75_ratio: round4(quantileOf(sorted, 0.75)),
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

// Five capital tiers by TVL. The plan's dollar figures scale with the
// protocol's size: a $25 micro position in a sub-$10M protocol buys the
// same early-user standing as $250 in a $5B one, and the smaller tiers
// carry the longer hold windows plus an explicit risk step.
export function farmTierOf(tvlUsd: number): { tier: FarmTier; capital: number } {
  if (tvlUsd >= 5_000_000_000) return { tier: 'mega', capital: 250 };
  if (tvlUsd >= 1_000_000_000) return { tier: 'large', capital: 150 };
  if (tvlUsd >= 100_000_000) return { tier: 'mid', capital: 100 };
  if (tvlUsd >= 10_000_000) return { tier: 'small', capital: 50 };
  return { tier: 'micro', capital: 25 };
}

function holdWindow(age: number | null, tier: FarmTier): number {
  let days: number;
  if (age === null) days = 30;
  else if (age < 180) days = 60;
  else if (age < 365) days = 45;
  else days = 30;
  if (tier === 'micro') days = Math.max(days, 60);
  else if (tier === 'small') days = Math.max(days, 45);
  return days;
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
  const { tier, capital } = farmTierOf(p.tvl_usd);
  const hold = holdWindow(age, tier);
  const steps = [
    `Start from a fresh wallet used only for farming, funded with about $${capital + 10} on ${chain}; keep the seed phrase offline. Cost: under $3 of gas for the first transfer. Time: 5 minutes.`,
    coreAction(p, capital, chain),
    `Repeat one qualifying action each week — ${weeklyAction(p)} — so the wallet stays active across snapshots. Cost: about $2 of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${hold} days; younger protocols get the longer window because early activity is usually weighted most. Cost: the $${capital} stays deployed. Time: ${hold} days.`,
    `Watch the protocol's own announcements for a points page or claim window, and only ever claim from links it publishes itself. Cost: nothing to check; never pay a fee to claim. Time: 10 minutes a week.`,
    `Log the wallet address, dates and transaction hashes in a farm journal so the position can be repeated or unwound cleanly. Cost: nothing but the log. Time: 5 minutes.`,
  ];
  if (tier === 'micro') {
    steps.push(
      `Size for failure: at under $10M TVL this is a micro-tier farm — the protocol may never issue a token, and $${capital} is the whole bet. Never top up past that, and treat any points as a bonus, not a promise. Cost: capped at $${capital}. Time: one decision, made once.`,
    );
  }
  return steps;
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
  return scored.map((entry, i) => {
    const { tier, capital } = farmTierOf(entry.p.tvl_usd);
    return {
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
      token_status: tokenStatus(entry.p),
      implied_value_usd: entry.score.implied,
      peer_ratio: round4(entry.score.peerRatio),
      growth_multiplier: round4(entry.score.growthMult),
      maturity_multiplier: round4(entry.score.maturityMult),
      breadth_multiplier: round4(entry.score.breadthMult),
      farm_tier: tier,
      farm_capital_usd: capital,
      farm_steps: farmPlan(entry.p, entry.score.age),
    };
  });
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
      token_status: tokenStatus(p),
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
    partial_record_size: snap.protocols.filter((p) => tokenStatus(p) === 'partial_record').length,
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
