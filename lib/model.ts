// Token Radar — the valuation model: a sealed DefiLlama snapshot in,
// one ranked board out.
//
// The board covers every slug on the snapshot's watchlist (the floor,
// never the ceiling) and adds pre-token protocols below the floor, ranked
// by implied value. A protocol is pre-token when its record carries no
// token at all: no market cap, no CoinGecko id, no symbol. Live-token
// protocols are kept apart as the market's own comparables, never mixed
// into the ranked board.
//
// Implied value is priced from the market, not from a fixed multiple:
//
//   comp multiple  = the median mcap / TVL of the tokenised protocols in
//                    the same category (clamped to 0.08–1.20; a category
//                    with too few comparables falls back to the global
//                    median, then to 0.30). A sector's own market prices
//                    its own launches.
//   growth         = clamp(change_7d, -40, 150) per cent
//   growth factor  = 1 + (growth / 100) * 0.7
//   age factor     = 0.75 + 0.45 * (1 - exp(-age_days / 540))
//                    (age unknown: 240 days). A protocol that has run
//                    longer with no token has more pent-up launch value,
//                    but the factor saturates: age alone never doubles it.
//   chain factor   = 1 + 0.05 * min(chains - 1, 4)
//   implied        = round(tvl * comp multiple * growth * age * chains)
//
// No protocol name is ever special-cased: the same function scores every
// row, and the dashboard recomputes each row from the same figures so the
// page and board.json agree.

export interface SnapshotProtocol {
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
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  comp_floor: number;
  comp_cap: number;
  comp_fallback: number;
  age_floor: number;
  age_range: number;
  age_scale_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_max_extra: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.7,
  growth_floor: -40,
  growth_cap: 150,
  comp_floor: 0.08,
  comp_cap: 1.2,
  comp_fallback: 0.3,
  age_floor: 0.75,
  age_range: 0.45,
  age_scale_days: 540,
  unknown_age_days: 240,
  chain_step: 0.05,
  chain_max_extra: 4,
};

export const MODEL_VERSION = 'comps-1';

export const BOARD_ROWS = 220;
export const LIVE_ROWS = 20;

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token' | 'live-token';
  age_days: number | null;
  implied_value_usd: number;
  on_watchlist: boolean;
  model: {
    comp_multiple: number;
    comp_category: string | null;
    growth_pct: number;
    growth_factor: number;
    age_factor: number;
    chain_factor: number;
    age_days: number | null;
  };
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
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  comp_multiple: number;
  growth_factor: number;
  age_factor: number;
  chain_factor: number;
  farm_steps: string[];
  on_watchlist: boolean;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseIsoDate(dateStr: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (m === null) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return ms;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null || typeof listedAt !== 'string') return null;
  const a = parseIsoDate(asOf);
  const b = parseIsoDate(listedAt);
  if (a === null || b === null) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clampRatio(ratio: number, model: ModelConstants): number {
  return Math.min(model.comp_cap, Math.max(model.comp_floor, ratio));
}

/**
 * The comparables table: for each category, the median mcap/TVL of its
 * tokenised protocols, plus the global median as the fallback. A category
 * needs at least 3 comparables to price on its own.
 */
export function compMultiples(protocols: SnapshotProtocol[], model: ModelConstants): { byCategory: Map<string, number>; global: number } {
  const byCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || !Number.isFinite(p.mcap_usd) || p.mcap_usd <= 0) continue;
    if (!Number.isFinite(p.tvl_usd) || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    if (p.category !== null && p.category !== '') {
      const list = byCategory.get(p.category) ?? [];
      list.push(ratio);
      byCategory.set(p.category, list);
    }
  }
  const global = clampRatio(median(all) ?? model.comp_fallback, model);
  const priced = new Map<string, number>();
  for (const [category, ratios] of byCategory) {
    if (ratios.length >= 3) {
      const m = median(ratios);
      if (m !== null) priced.set(category, clampRatio(m, model));
    }
  }
  return { byCategory: priced, global };
}

export function compFor(p: SnapshotProtocol, comps: { byCategory: Map<string, number>; global: number }): { multiple: number; category: string | null } {
  if (p.category !== null) {
    const m = comps.byCategory.get(p.category);
    if (m !== undefined) return { multiple: m, category: p.category };
  }
  return { multiple: comps.global, category: null };
}

function modelFactors(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  comps: { byCategory: Map<string, number>; global: number },
): { compMultiple: number; compCategory: string | null; growthPct: number; growthFactor: number; ageFactor: number; chainFactor: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const { multiple, category } = compFor(protocol, comps);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthFactor = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const ageFactor = model.age_floor + model.age_range * (1 - Math.exp(-Math.max(0, ageForModel) / model.age_scale_days));
  const chainFactor = 1 + model.chain_step * Math.min(Math.max(protocol.chains.length - 1, 0), model.chain_max_extra);
  return { compMultiple: multiple, compCategory: category, growthPct, growthFactor, ageFactor, chainFactor, age };
}

export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  comps: { byCategory: Map<string, number>; global: number },
): { implied: number; compMultiple: number; compCategory: string | null; growthPct: number; growthFactor: number; ageFactor: number; chainFactor: number; age: number | null } {
  if (!Number.isFinite(protocol.tvl_usd) || protocol.tvl_usd <= 0) {
    throw new SnapshotError(`protocol ${protocol.slug} has non-positive TVL ${protocol.tvl_usd}`);
  }
  const factors = modelFactors(protocol, asOf, model, comps);
  const implied = Math.max(1, Math.round(protocol.tvl_usd * factors.compMultiple * factors.growthFactor * factors.ageFactor * factors.chainFactor));
  return { implied, ...factors };
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && Number.isFinite(p.tvl_usd) && p.tvl_usd > 0 && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const comps = compMultiples(snapshot.protocols, model);
  const watchSet = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // Early radar: pre-token protocols below the floor, ranked by the same
  // implied value, until the board is full. A watchlist row never drops out.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ p, value: impliedValue(p, snapshot.as_of, model, comps).implied }))
    .sort((a, b) => b.value - a.value || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0))
    .slice(0, Math.max(0, BOARD_ROWS - chosen.size));
  for (const item of early) chosen.set(item.p.slug, item.p);

  const scored = [...chosen.values()].map((p) => {
    const preToken = isPreToken(p);
    const tokenStatus: BoardRow['token_status'] = preToken ? 'pre-token' : 'live-token';
    if (!preToken && p.mcap_usd !== null && Number.isFinite(p.mcap_usd) && p.mcap_usd > 0) {
      const factors = modelFactors(p, snapshot.as_of, model, comps);
      return { p, tokenStatus, v: { ...factors, implied: Math.max(1, Math.round(p.mcap_usd)) } };
    }
    const v = impliedValue(p, snapshot.as_of, model, comps);
    return { p, tokenStatus, v };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: s.tokenStatus,
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    on_watchlist: watchSet.has(s.p.slug),
    model: {
      // Full precision, not rounded: the dashboard recomputes the implied
      // value from these same factors, so its check must match exactly.
      comp_multiple: s.v.compMultiple,
      comp_category: s.v.compCategory,
      growth_pct: s.v.growthPct,
      growth_factor: s.v.growthFactor,
      age_factor: s.v.ageFactor,
      chain_factor: s.v.chainFactor,
      age_days: s.v.age,
    },
    farm_steps: farmSteps(s.p, s.v.age).map(stepText),
  }));
}

export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and check the protocol's own page each week.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 200;
  if (p.tvl_usd >= 1_000_000_000) return 120;
  if (p.tvl_usd >= 100_000_000) return 80;
  return 40;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 90;
  if (age < 365) return 60;
  return 30;
}

function actionFor(
  p: SnapshotProtocol,
  capital: number,
  chain: string,
  secondChain: string | null,
  hold: number,
  age: number | null,
): { primary: FarmStep; secondary: FarmStep; weekly: FarmStep; points: FarmStep } {
  const c = (p.category ?? '').toLowerCase();
  const cat = p.category ?? 'DeFi';
  const name = p.name;
  const tranche = Math.max(10, Math.round(capital / 4));
  const tvlTier =
    p.tvl_usd >= 5_000_000_000 ? '$5B+ TVL' : p.tvl_usd >= 1_000_000_000 ? '$1B+ TVL' : p.tvl_usd >= 100_000_000 ? '$100M+ TVL' : 'sub-$100M TVL';
  const ageNote = age === null ? 'unrecorded age' : `${age} days old`;
  const primaryGas = capital >= 120 ? 6 : 3;
  const secondaryGas = capital >= 120 ? 4 : 2;
  const ctx = `${cat}, ${tvlTier}, ${ageNote}`;

  type Key = 'lend' | 'dex' | 'yield' | 'bridge' | 'staking' | 'deriv' | 'rwa' | 'stable' | 'prediction' | 'curator' | 'insurance' | 'other';
  const key: Key =
    c.includes('lend') || c.includes('cdp') || c.includes('collateral') ? 'lend' :
    c.includes('dex') ? 'dex' :
    c.includes('yield') || c.includes('aggregator') || c.includes('farm') || c.includes('liquidity manager') ? 'yield' :
    c.includes('bridge') ? 'bridge' :
    c.includes('staking') || c.includes('restak') ? 'staking' :
    c.includes('derivative') || c.includes('perpetual') || c.includes('basis') ? 'deriv' :
    c.includes('rwa') ? 'rwa' :
    c.includes('stable') ? 'stable' :
    c.includes('prediction') ? 'prediction' :
    c.includes('curator') || c.includes('allocator') ? 'curator' :
    c.includes('insurance') ? 'insurance' :
    'other';

  const specs: Record<Key, { primary: FarmStep; secondary: FarmStep; weekly: FarmStep; points: FarmStep }> = {
    lend: {
      primary: {
        text: `Lend $${capital} in stablecoins on ${name} (${chain}) and leave the collateral supplied.`,
        cost: `$${capital} of capital and roughly $${primaryGas} of gas`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Open a $${tranche} stablecoin borrow or second ${cat} supply leg on ${secondChain} (${tvlTier}, ${ageNote}).`
          : `Borrow $${tranche} conservatively against your ${chain} collateral and re-supply it into a second market (${ctx}).`,
        cost: `$${tranche} secondary borrow/supply plus about $${secondaryGas} of gas`,
        time: '15 minutes',
      },
      weekly: {
        text: `Keep the ${cat} loan healthy for ${hold} days on ${chain}, topping up or repaying $5 once a week.`,
        cost: `$${capital} stays locked plus about $1/week in gas`,
        time: `${hold} days (10 minutes/week)`,
      },
      points: {
        text: `Check ${name}'s supply-and-borrow points multiplier and health alerts weekly; claim only via official links.`,
        cost: 'free to check; $1-$2 gas only on official claims',
        time: '10 minutes a week',
      },
    },
    dex: {
      primary: {
        text: `Swap through ${name} on ${chain} and add $${capital} to its deepest pool.`,
        cost: `$${capital} of LP capital and roughly $${primaryGas} of gas`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Route a $${tranche} swap on ${secondChain} and open a second ${cat} LP position there (${tvlTier}, ${ageNote}).`
          : `Split $${tranche} into a second ${cat} pair on ${chain} and place one limit or range order (${ctx}).`,
        cost: `$${tranche} shifted plus about $${secondaryGas} in swap fees and gas`,
        time: '12 minutes',
      },
      weekly: {
        text: `Hold ${cat} LP for ${hold} days on ${chain}, rebalancing out-of-range liquidity or making a $15 swap weekly.`,
        cost: `$${capital} in LP exposure plus about $1/week in swap fees`,
        time: `${hold} days (10 minutes/week)`,
      },
      points: {
        text: `Review fee-tier LP points, swap volume leaderboards and gauge rewards on ${name}'s official app each week.`,
        cost: 'free to inspect; $1-$2 gas when claiming fees',
        time: '10 minutes a week',
      },
    },
    yield: {
      primary: {
        text: `Deposit $${capital} into ${name}'s vault on ${chain} and hold the vault token.`,
        cost: `$${capital} of capital and roughly $${primaryGas} of gas`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Deploy $${tranche} into an alternate ${cat} vault on ${secondChain} and run one manual harvest (${tvlTier}, ${ageNote}).`
          : `Move $${tranche} into a second ${cat} strategy on ${chain} and trigger one manual compound (${ctx}).`,
        cost: `$${tranche} allocated plus about $${secondaryGas} of gas`,
        time: '15 minutes',
      },
      weekly: {
        text: `Leave the ${cat} deposit compounding for ${hold} days on ${chain}, rotating or harvesting once a week.`,
        cost: `$${capital} stays deposited plus about $1/week in gas`,
        time: `${hold} days (10 minutes/week)`,
      },
      points: {
        text: `Track vault reward boosters, partner points and boost multipliers on ${name}'s official dashboard weekly.`,
        cost: 'free to check; $1 gas when claiming rewards',
        time: '10 minutes a week',
      },
    },
    bridge: {
      primary: {
        text: `Move $${capital} across ${name} to ${chain}, then put the bridged funds to work in its app.`,
        cost: `$${capital} of capital and roughly $${primaryGas} in bridge and gas fees`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Bridge $${tranche} from ${secondChain} back to ${chain} on ${name} so both routes record ${cat} volume (${tvlTier}, ${ageNote}).`
          : `Send a follow-up $${tranche} ${cat} transfer on ${chain} using a different token route (${ctx}).`,
        cost: `about $${secondaryGas} in bridge fees; $${tranche} returns to wallet`,
        time: '15 minutes',
      },
      weekly: {
        text: `Spread weekly $20 ${cat} transfers across ${chain}${secondChain ? ` and ${secondChain}` : ''} over ${hold} days for multi-epoch coverage.`,
        cost: `about $1.50/week in bridge fees; $${capital} rotates`,
        time: `${hold} days (10 minutes/week)`,
      },
      points: {
        text: `Audit your bridged-volume tally, chain-route quests and official claim announcements on ${name}'s portal weekly.`,
        cost: 'free to check; never pay third-party claimers',
        time: '8 minutes a week',
      },
    },
    staking: {
      primary: {
        text: `Stake or restake $${capital} worth of assets via ${name} on ${chain} and keep the receipt token.`,
        cost: `$${capital} of capital and roughly $${primaryGas} of gas`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Bridge or delegate $${tranche} of your ${cat} receipt token to an operator on ${secondChain} (${tvlTier}, ${ageNote}).`
          : `Put $${tranche} of your ${cat} receipt token into an eligible pool or collateral slot on ${chain} (${ctx}).`,
        cost: `about $${secondaryGas} of gas; $${tranche} remains staked`,
        time: '15 minutes',
      },
      weekly: {
        text: `Keep the ${cat} stake active for ${hold} days on ${chain}, claiming or restaking accrued yield once a week.`,
        cost: `$${capital} stays staked plus about $1/week in gas`,
        time: `${hold} days (10 minutes/week)`,
      },
      points: {
        text: `Confirm staking points accrual, validator fee changes and restaking partner boosts on ${name}'s portal weekly.`,
        cost: 'free to monitor; $1-$2 gas on reward claims',
        time: '8 minutes a week',
      },
    },
    deriv: {
      primary: {
        text: `Open a $${capital} hedged position on ${name} (${chain}) with low leverage and keep it small.`,
        cost: `$${capital} of margin and roughly $${primaryGas} of gas and fees`,
        time: '25 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Post $${tranche} of margin on ${secondChain} for a counter-leg order in ${name}'s ${cat} market (${tvlTier}, ${ageNote}).`
          : `Add $${tranche} to an opposite-side or funding-rate ${cat} order on ${chain} to stay delta-neutral (${ctx}).`,
        cost: `$${tranche} extra margin and about $${secondaryGas} in taker fees`,
        time: '15 minutes',
      },
      weekly: {
        text: `Maintain open ${cat} interest for ${hold} days on ${chain}, rolling expiries or adjusting hedges once a week.`,
        cost: `$${capital} margin locked plus $1-$2/week in funding and fees`,
        time: `${hold} days (15 minutes/week)`,
      },
      points: {
        text: `Review trading-volume tiers, maker/taker rebates and epoch points snapshots on ${name}'s official portal weekly.`,
        cost: 'free to check; $1 gas for rebate claims',
        time: '10 minutes a week',
      },
    },
    rwa: {
      primary: {
        text: `Buy $${capital} of ${name}'s tokenised asset on ${chain} and hold it in the farming wallet.`,
        cost: `$${capital} of capital and roughly $${primaryGas} of gas`,
        time: '25 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Mirror $${tranche} of the ${cat} token on ${secondChain} and complete any secondary whitelist check (${tvlTier}, ${ageNote}).`
          : `Deploy $${tranche} of the ${cat} token into an eligible wrapper or liquidity pool on ${chain} (${ctx}).`,
        cost: `$${tranche} extra allocation and about $${secondaryGas} of gas`,
        time: '20 minutes',
      },
      weekly: {
        text: `Hold the ${cat} position for ${hold} days on ${chain}, verifying yield distributions and snapshot eligibility weekly.`,
        cost: `$${capital} stays in the asset; about $0.50/week gas`,
        time: `${hold} days (5 minutes/week)`,
      },
      points: {
        text: `Check KYC-gated points notices, yield distribution epochs and official redemption links on ${name}'s portal weekly.`,
        cost: 'free to verify; zero third-party claim fees',
        time: '5 minutes a week',
      },
    },
    stable: {
      primary: {
        text: `Mint $${capital} of stablecoins through ${name} on ${chain} and keep them supplied.`,
        cost: `$${capital} of collateral and roughly $${primaryGas} of gas`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Move $${tranche} of the minted ${cat} asset onto ${secondChain} and deposit into its savings module (${tvlTier}, ${ageNote}).`
          : `Stake $${tranche} of the minted ${cat} asset in its stability or savings pool on ${chain} (${ctx}).`,
        cost: `about $${secondaryGas} of gas; $${tranche} stays in stablecoins`,
        time: '12 minutes',
      },
      weekly: {
        text: `Keep the ${cat} mint and savings deposit open for ${hold} days on ${chain}, checking peg and collateral ratio weekly.`,
        cost: `$${capital} stays in stablecoins plus $0.50/week gas`,
        time: `${hold} days (5 minutes/week)`,
      },
      points: {
        text: `Monitor stability-pool rewards, peg-incentive emissions and governance quests on ${name}'s own page weekly.`,
        cost: 'free to check; about $1 gas when claiming',
        time: '8 minutes a week',
      },
    },
    prediction: {
      primary: {
        text: `Take a $${capital} position in a live market on ${name} (${chain}) and settle it.`,
        cost: `$${capital} of bankroll and roughly $${primaryGas} of gas`,
        time: '15 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Place a $${tranche} hedge across a second ${cat} market on ${secondChain} (${tvlTier}, ${ageNote}).`
          : `Open a $${tranche} limit order in a second active ${cat} market on ${chain} (${ctx}).`,
        cost: `$${tranche} staked in a second market plus $1 of gas`,
        time: '10 minutes',
      },
      weekly: {
        text: `Place at least one $10 ${cat} position each week over ${hold} days on ${chain} and redeem settled markets promptly.`,
        cost: `$${capital} rotating bankroll plus $1/week in gas`,
        time: `${hold} days (15 minutes/week)`,
      },
      points: {
        text: `Review resolved-market points, volume streaks and official season leaderboards on ${name}'s app each week.`,
        cost: 'free to check; $1 gas to redeem winnings',
        time: '8 minutes a week',
      },
    },
    curator: {
      primary: {
        text: `Allocate $${capital} to a ${name} curator vault on ${chain} and keep the shares.`,
        cost: `$${capital} of capital and roughly $${primaryGas} of gas`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Allocate $${tranche} to a curated ${cat} vault on ${secondChain} with a different risk tier (${tvlTier}, ${ageNote}).`
          : `Spread $${tranche} into a second ${cat} vault on ${chain} with a distinct collateral cap (${ctx}).`,
        cost: `$${tranche} allocated and about $${secondaryGas} of gas`,
        time: '15 minutes',
      },
      weekly: {
        text: `Hold the ${cat} vault shares for ${hold} days on ${chain}, reviewing curator caps and APY shifts every week.`,
        cost: `$${capital} stays in curator vaults; under $1/week gas`,
        time: `${hold} days (10 minutes/week)`,
      },
      points: {
        text: `Check underlying points pass-through, curator fee splits and vault reward claims on ${name}'s official page weekly.`,
        cost: 'free to review; $1-$2 gas per vault claim',
        time: '10 minutes a week',
      },
    },
    insurance: {
      primary: {
        text: `Take $${capital} of cover on ${name} (${chain}) and keep the policy active.`,
        cost: `$${capital} of capital or cover and roughly $${primaryGas} of gas`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Underwrite or buy $${tranche} of secondary ${cat} cover on ${secondChain} (${tvlTier}, ${ageNote}).`
          : `Provide $${tranche} to an underwriting pool alongside your ${cat} policy on ${chain} (${ctx}).`,
        cost: `$${tranche} capital or premium plus $${secondaryGas} of gas`,
        time: '15 minutes',
      },
      weekly: {
        text: `Keep cover or underwriting active for ${hold} days on ${chain} and renew expiring ${cat} epochs each week.`,
        cost: `$${capital} stays committed plus $1/week in renewal gas`,
        time: `${hold} days (10 minutes/week)`,
      },
      points: {
        text: `Verify underwriting reward epochs, claim-assessment quests and official incentive notices on ${name}'s portal weekly.`,
        cost: 'free to check; $1 gas on incentive claims',
        time: '8 minutes a week',
      },
    },
    other: {
      primary: {
        text: `Put $${capital} to work in ${name}'s ${cat} app on ${chain} through its main feature and leave it active.`,
        cost: `$${capital} of capital and roughly $${primaryGas} of gas`,
        time: '20 minutes to set up',
      },
      secondary: {
        text: secondChain
          ? `Run a second $${tranche} ${cat} interaction on ${secondChain} so both chains record usage (${tvlTier}, ${ageNote}).`
          : `Complete a second $${tranche} ${cat} action on ${chain} using a secondary module or pair (${ctx}).`,
        cost: `$${tranche} extra usage and about $${secondaryGas} of gas`,
        time: '12 minutes',
      },
      weekly: {
        text: `Stay active in ${name}'s ${cat} flows for ${hold} days on ${chain}, logging at least one fresh action each week.`,
        cost: `$${capital} stays deployed plus about $1/week in gas`,
        time: `${hold} days (10 minutes/week)`,
      },
      points: {
        text: `Check ${name}'s official points, quest or epoch tracker weekly and verify every claim URL against its main site.`,
        cost: 'free to check; never pay anyone to claim',
        time: '10 minutes a week',
      },
    },
  };

  return specs[key];
}

/**
 * A protocol's farm plan: six steps, each with its cost and time. Every
 * step is derived from the protocol's own record (category, chains, TVL,
 * age); no name is ever special-cased.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const secondChain = p.chains.length > 1 ? p.chains[1]! : null;
  const plan = actionFor(p, capital, chain, secondChain, hold, age);
  return [
    {
      text: `Set up a separate wallet for this farm only, fund it with $${capital} plus gas on ${chain}, and store its seed offline.`,
      cost: `about $${capital >= 120 ? 3 : 2} of gas to fund it`,
      time: '10 minutes',
    },
    plan.primary,
    plan.secondary,
    plan.weekly,
    plan.points,
    {
      text: `Log the wallet, ${chain}${secondChain ? `/${secondChain}` : ''} tx hashes and ${hold}-day unwind date to prove activity later.`,
      cost: 'nothing to log; about $2 gas when unwinding',
      time: '5 minutes',
    },
  ];
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    comp_multiple: row.model.comp_multiple,
    growth_factor: row.model.growth_factor,
    age_factor: row.model.age_factor,
    chain_factor: row.model.chain_factor,
    farm_steps: row.farm_steps,
    on_watchlist: row.on_watchlist,
  };
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || parseIsoDate(o.as_of) === null) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || p.slug.length === 0 || typeof p.name !== 'string' || p.name.length === 0 || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    const gecko_id = typeof p.gecko_id === 'string' && p.gecko_id.trim() !== '' && p.gecko_id.trim() !== '-' ? p.gecko_id : null;
    const symbol = typeof p.symbol === 'string' && p.symbol.trim() !== '' && p.symbol.trim() !== '-' ? p.symbol : null;
    const category = typeof p.category === 'string' && p.category.trim() !== '' ? p.category : null;
    return {
      slug: p.slug,
      name: p.name,
      category,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id,
      symbol,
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

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set<string>();
  for (const r of board) {
    if (slugs.has(r.slug)) return `duplicate slug ${r.slug} on the board`;
    slugs.add(r.slug);
  }
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100) return `the board holds ${board.length} rows, fewer than 100`;
  if (board.length > 4000) return `the board holds ${board.length} rows, more than 4000`;
  for (let i = 0; i < board.length; i++) if (board[i]!.rank !== i + 1) return `rank ${i + 1} is ${board[i]!.rank}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value`;
  }
  const bySlugMap = bySlug(snapshot.protocols);
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    const src = bySlugMap.get(r.slug);
    const hasToken = src !== undefined ? !isPreToken(src) : (r.mcap_usd !== null || r.gecko_id !== null || r.symbol !== null);
    if (hasToken && r.token_status === 'pre-token') return `${r.slug} claims token_status pre-token despite token fields`;
    if (!hasToken && r.token_status !== 'pre-token') return `${r.slug} has token_status ${r.token_status} without token fields`;
    if ((!hasToken || !r.on_watchlist) && (!Number.isFinite(r.tvl_usd) || r.tvl_usd <= 0)) return `${r.slug} has non-positive TVL ${r.tvl_usd}`;
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
