/**
 * The Play coach's preflop charts (data: src/data/ranges/playDefence.ts) – looked up by a string
 * key so a coach card can carry the chart it graded with (cards are plain JSON) and the chart
 * picture shows exactly that chart. Drills keep using home6 through src/engine/preflop.ts.
 *
 * Keys: 'open/SB', 'limp1/BTN', 'limpN/CO', 'limp/BB', 'limp/BB-SB',
 * 'raise/BB/BTN/c0' (hero/opener/extra callers, capped at 2), 'raise/limped/c0', 'raise/big',
 * 'cold3bet', '4bet', 'cold4bet'.
 */
import type { HandClass } from '../cards';
import { ALL_CLASSES } from '../cards';
import { type Chart, chartAction, comparableNeighbours, type PreAction } from '../preflop';
import { parseRange } from '../../data/ranges/notation';
import type { Situation } from '../../data/ranges';
import type { Pos } from '../../data/positions';
import {
  type DefSeat, MULTIWAY_CALL, type OpenSeat, type OpenerSeat, PLAY_4BET, PLAY_BB_LIMPERS, PLAY_BB_VS_SB_LIMP, PLAY_COLD_3BET, PLAY_COLD_4BET,
  PLAY_LIMP_MULTI, PLAY_LIMP_ONE, PLAY_LIMP_RAISED, PLAY_OPEN, PLAY_VS_BIG_RAISE, PLAY_VS_RAISE, type PlayRangeSpec, isOpener,
} from '../../data/ranges/playDefence';

export type PlaySituation = Situation | 'cold3bet' | '4bet' | 'cold4bet';

export interface PlayChart extends Chart {
  key: string;
  situation: PlaySituation;
  good: Partial<Record<PreAction, Set<HandClass>>>;
  ok: Partial<Record<PreAction, Set<HandClass>>>;
  neighbours: boolean;
  /** Facing one raise (call and re-raise are interchangeable close calls at the chart's edge). */
  vsRaise: boolean;
}

const ORDER: Pos[] = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
const minus = (a: Set<HandClass>, b: Set<HandClass>) => new Set([...a].filter((h) => !b.has(h)));
const union = (...xs: Set<HandClass>[]) => new Set(xs.flatMap((x) => [...x]));

function specFor(key: string): { spec: PlayRangeSpec; situation: PlaySituation; callers: number; vsRaise: boolean } | null {
  const [kind, a, b, c] = key.split('/');
  if (kind === 'open') { const sp = PLAY_OPEN[a as OpenSeat]; return sp ? { spec: sp, situation: 'open', callers: 0, vsRaise: false } : null; }
  if (kind === 'limp1') { const sp = PLAY_LIMP_ONE[a as OpenSeat]; return sp ? { spec: sp, situation: 'limpers', callers: 0, vsRaise: false } : null; }
  if (kind === 'limpN') { const sp = PLAY_LIMP_MULTI[a as OpenSeat]; return sp ? { spec: sp, situation: 'limpers', callers: 0, vsRaise: false } : null; }
  if (kind === 'limp') return { spec: a === 'BB-SB' ? PLAY_BB_VS_SB_LIMP : PLAY_BB_LIMPERS, situation: 'limpers', callers: 0, vsRaise: false };
  if (kind === 'raise') {
    if (a === 'big') return { spec: PLAY_VS_BIG_RAISE, situation: 'raise', callers: 0, vsRaise: false };
    const callers = Number((a === 'limped' ? b : c)?.slice(1) ?? 0) || 0;
    if (a === 'limped') return { spec: PLAY_LIMP_RAISED, situation: 'raise', callers, vsRaise: true };
    const sp = PLAY_VS_RAISE[a as DefSeat]?.[b as OpenerSeat];
    return sp ? { spec: sp, situation: 'raise', callers, vsRaise: true } : null;
  }
  if (kind === 'cold3bet') return { spec: PLAY_COLD_3BET, situation: 'cold3bet', callers: 0, vsRaise: false };
  if (kind === '4bet') return { spec: PLAY_4BET, situation: '4bet', callers: 0, vsRaise: false };
  if (kind === 'cold4bet') return { spec: PLAY_COLD_4BET, situation: 'cold4bet', callers: 0, vsRaise: false };
  return null;
}

const cache = new Map<string, PlayChart | null>();
export function getPlayChart(key: string): PlayChart | null {
  if (cache.has(key)) return cache.get(key)!;
  const f = specFor(key);
  let out: PlayChart | null = null;
  if (f) {
    const { spec, situation, callers, vsRaise } = f;
    const raise = parseRange(spec.raise);
    let call = minus(parseRange(spec.call ?? ''), raise);
    // Extra callers of the open: speculative hands get pot odds and implied odds (A19).
    if (callers >= 1) call = union(call, minus(parseRange(MULTIWAY_CALL[0]), raise));
    if (callers >= 2) call = union(call, minus(parseRange(MULTIWAY_CALL[1]), raise));
    const sets = (m: PlayRangeSpec['good']) => Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, parseRange(v as string)])) as PlayChart['ok'];
    const ok = sets(spec.ok);
    // Facing one raise: re-raising a hand you'd call, or calling a hand you'd re-raise, is a close call.
    if (vsRaise) { ok.raise = union(ok.raise ?? new Set(), call); ok.call = union(ok.call ?? new Set(), raise); }
    out = { key, situation, raise, call, default: spec.default ?? 'fold', note: spec.note, good: sets(spec.good), ok, neighbours: spec.neighbours !== false, vsRaise };
  }
  cache.set(key, out);
  return out;
}

export interface PlaySpot {
  pos: Pos;
  raises: number;
  limpers: number;
  /** Seats (positions) of the limpers before any raise. */
  limperPos: Pos[];
  /** First preflop raiser's position, if any. */
  opener?: Pos;
  callersOfRaise: number;
  /** Hero already raised this street. */
  heroRaised: boolean;
  /** Hero already put chips in voluntarily (limped). */
  heroLimped: boolean;
  /** Current bet in big blinds. */
  currentBb: number;
}

/** The chart key for a spot; null when the old "facing a 3-bet after you raised" rule applies. */
export function playChartKey(x: PlaySpot): string | null {
  if (x.raises === 0) {
    if (x.pos === 'BB') return x.limperPos.length === 1 && x.limperPos[0] === 'SB' ? 'limp/BB-SB' : 'limp/BB';
    if (x.limpers === 0) return `open/${x.pos}`;
    return `${x.limpers === 1 ? 'limp1' : 'limpN'}/${x.pos}`;
  }
  if (x.raises === 1) {
    // A big open (6bb+, plus the 1bb per limper a normal raise over limpers adds).
    if (x.currentBb >= 6 + x.limpers) return 'raise/big';
    const c = `c${Math.min(2, x.callersOfRaise)}`;
    const opener = x.opener;
    const behind = opener && ORDER.indexOf(opener) > ORDER.indexOf(x.pos);
    if (!opener || x.heroLimped || behind || !isOpener(opener) || x.pos === 'UTG') return `raise/limped/${c}`;
    return getPlayChart(`raise/${x.pos}/${opener}/${c}`) ? `raise/${x.pos}/${opener}/${c}` : `raise/limped/${c}`;
  }
  if (x.raises === 2) return x.heroRaised ? null : 'cold3bet';
  return x.heroRaised ? '4bet' : 'cold4bet';
}

export interface PlayAnswer { action: PreAction; good: PreAction[]; ok: PreAction[] }

/** Grade every action for a hand: the chart's action and any `good` extras are good; `ok` extras and one-step chart neighbours are close calls. */
export function playAnswer(chart: PlayChart, hc: HandClass): PlayAnswer {
  const action = chartAction(chart, hc);
  const all: PreAction[] = ['fold', 'call', 'raise'];
  const good = all.filter((a) => a === action || chart.good[a]?.has(hc));
  const ok = all.filter((a) => !good.includes(a) && chart.ok[a]?.has(hc));
  if (chart.neighbours) {
    const freeCheck = chart.default === 'call';
    const ladder = all.filter((a) => ALL_CLASSES.some((h) => chartAction(chart, h) === a));
    const ns = comparableNeighbours(hc).map((h) => chartAction(chart, h)).filter((a) => a !== action);
    for (const a of ladder) {
      if (good.includes(a) || ok.includes(a)) continue;
      if (Math.abs(ladder.indexOf(a) - ladder.indexOf(action)) === 1 && ns.includes(a) && !(freeCheck && a === 'fold')) ok.push(a);
    }
    // Facing one raise, a folding hand next to hands that play may call or re-raise as a close call
    // (spec WP7): at the edge, solvers mix calls and re-raises – e.g. KTs next to KJs/ATs, KQo next to AQo.
    if (chart.vsRaise && action === 'fold' && ns.some((a) => a !== 'fold')) {
      for (const a of ['call', 'raise'] as PreAction[]) if (!good.includes(a) && !ok.includes(a)) ok.push(a);
    }
  }
  return { action, good, ok };
}

/**
 * Is a hand at the chart's edge for an action? Calling (or limping) counts when the hand or a comparable
 * neighbour plays at all; raising only when the hand or a neighbour raises; `foldNeighbour` when a neighbour folds.
 */
export function chartEdge(chart: Chart, hc: HandClass): { call: boolean; raise: boolean; foldNeighbour: boolean } {
  const acts = [chartAction(chart, hc), ...comparableNeighbours(hc).map((h) => chartAction(chart, h))];
  return { call: acts.some((a) => a !== 'fold'), raise: acts.includes('raise'), foldNeighbour: acts.slice(1).includes('fold') };
}

/** Share of all 1,326 starting hands a chart plays (call or raise), or only raises. */
export function playShare(chart: Chart, which: 'raise' | 'play' = 'play'): number {
  let n = 0;
  for (const hc of ALL_CLASSES) {
    const a = chartAction(chart, hc);
    if (a === 'raise' || (which === 'play' && a === 'call')) n += hc.length === 2 ? 6 : hc[2] === 's' ? 4 : 12;
  }
  return n / 1326;
}
