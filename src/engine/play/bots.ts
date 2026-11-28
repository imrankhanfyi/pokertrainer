/**
 * Bot opponents. Every decision is a probability distribution over
 * fold / passive (check or call) / aggressive (bet or raise), so the coach can
 * replay the hand and rebuild exactly which hands a bot could hold (range.ts).
 *
 * Style (from the user's description of their local app): logical, raise 3–4bb
 * preflop, very occasionally 10bb with a monster, rarely all-in; tougher at
 * higher stakes. Lower levels call too much and bluff less; higher levels fold
 * correctly and bet more.
 */
import { type Card, type HandClass, type Rng, classOf } from '../cards';
import { getChart } from '../preflop';
import type { Pos } from '../../data/positions';
import { type Combo, type Kind, classify, drawInfo, STRENGTH_ORDER } from './handread';
import type { Action, HandState, Legal, LoggedAction, Street } from './types';

// ---------------------------------------------------------------- skill
export interface BotSkill {
  level: number;
  /** Extra share of hands opened/limped beyond the chart. */
  loose: number;
  /** Chance a "loose extra" hand limps instead of folding. */
  limp: number;
  /** Extra calling (calling-station-ness), 0..0.6: wider calls of raises preflop, stickier pairs and draws. */
  station: number;
  /** Extra chance to call one bet postflop with nothing (no pair, no draw), 0..0.5. */
  sticky: number;
  /** Multiplier on bluffs and semi-bluffs. */
  aggression: number;
  /** Chance of a 10bb open with AA/KK. */
  bigRaise: number;
}
type Knobs = Omit<BotSkill, 'level'>;
/**
 * Levels 0–1 are loose-passive calling stations (play many hands, call a lot, rarely bluff);
 * level 7 is the tough end. Levels 2–6 interpolate from level 1 to level 7 along a square-root
 * curve, so the change is mostly at the bottom and the middle levels stay close to the earlier
 * straight-line tuning ("bots stay as they are, except the lowest levels").
 */
const SKILL_AT: { 0: Knobs; 1: Knobs; 7: Knobs } = {
  0: { loose: 0.4, limp: 0.9, station: 0.5, sticky: 0.25, aggression: 0.4, bigRaise: 0.25 },
  1: { loose: 0.3, limp: 0.8, station: 0.45, sticky: 0.2, aggression: 0.5, bigRaise: 0.22 },
  7: { loose: 0, limp: 0, station: 0.05, sticky: 0, aggression: 1.25, bigRaise: 0.03 },
};
export function skillFor(level: number): BotSkill {
  const L = Math.max(0, Math.min(7, level));
  const [a, b, t] = L <= 1 ? [SKILL_AT[0], SKILL_AT[1], L] : [SKILL_AT[1], SKILL_AT[7], Math.sqrt((L - 1) / 6)];
  const k = (key: keyof Knobs) => a[key] + (b[key] - a[key]) * t;
  return { level, loose: k('loose'), limp: k('limp'), station: k('station'), sticky: k('sticky'), aggression: k('aggression'), bigRaise: k('bigRaise') };
}

// ---------------------------------------------------------------- context
export interface Ctx {
  street: Street;
  board: Card[];
  pos: Pos;
  bb: number;
  potBefore: number;
  toCall: number;
  /** Chips this player already had in front of them this street. */
  streetIn: number;
  /** Highest street total this street, in chips. */
  currentBet: number;
  /** Preflop: voluntary raises before this decision; limpers before the first raise. */
  raises: number;
  limpers: number;
  /** Callers of the last raise (preflop), for 3-bet sizing. */
  callersOfRaise: number;
  /** This seat made the last preflop raise (c-bet logic). */
  aggressor: boolean;
  /** This seat's previous raise this street, in chips (for "facing a 3-bet" sizing). */
  myLastTo: number;
  /** Bets/raises already made on this street. */
  betsThisStreet: number;
  /** Other players still in the hand. */
  opponents: number;
  /**
   * False when this seat may only call or fold (its call is all-in, or it already acted and only
   * short all-in raises came since). A bot that wanted to raise then calls, so replay credits a
   * logged call with the raise share too. Undefined means raising was legal. For a logged action
   * (ctxForLogged) it is exact for calls, the only action it changes; a fold's stack isn't in the log.
   */
  canRaise?: boolean;
}

/**
 * Could the seat acting at `log[index]` bet or raise? Mirrors `legalActions` in table.ts from the
 * log alone: replays the street's current bet, last full raise and who has acted.
 */
export function raiseLegalAt(log: LoggedAction[], index: number, seat: number, street: Street, toCall: number, allInCall: boolean, bb: number): boolean {
  if (toCall <= 0) return true;
  if (allInCall) return false;
  let currentBet = street === 'preflop' ? bb : 0;
  let lastRaise = bb;
  let acted = new Set<number>();
  for (let j = 0; j < index; j++) {
    const a = log[j];
    if (a.street !== street || a.kind === 'post') continue;
    if (a.kind === 'bet' || a.kind === 'raise') {
      if (a.to - currentBet >= lastRaise) { lastRaise = a.to - currentBet; acted = new Set(); }
      currentBet = a.to;
    }
    acted.add(a.seat);
  }
  return !acted.has(seat);
}

/** Context for the action at `log[index]` (already logged) or, with index = log.length, for the seat about to act. */
export function ctxAt(log: LoggedAction[], index: number, cur: { seat: number; pos: Pos; street: Street; board: Card[]; potBefore: number; toCall: number; streetIn: number }, bb: number): Ctx {
  const before = log.slice(0, index);
  const folded = new Set(before.filter((a) => a.kind === 'fold').map((a) => a.seat));
  const pre = before.filter((a) => a.street === 'preflop' && a.kind !== 'post');
  let raises = 0, limpers = 0, callersOfRaise = 0, lastRaiser = -1;
  for (const a of pre) {
    if (a.kind === 'raise') { raises++; lastRaiser = a.seat; callersOfRaise = 0; }
    else if (a.kind === 'call') { if (raises === 0) limpers++; else callersOfRaise++; }
  }
  const thisStreet = before.filter((a) => a.street === cur.street && a.kind !== 'post');
  const betsThisStreet = thisStreet.filter((a) => a.kind === 'bet' || a.kind === 'raise').length + (cur.street === 'preflop' ? 1 : 0);
  const mine = thisStreet.filter((a) => a.seat === cur.seat && (a.kind === 'bet' || a.kind === 'raise'));
  const currentBet = cur.streetIn + cur.toCall;
  return {
    street: cur.street, board: cur.board, pos: cur.pos, bb,
    potBefore: cur.potBefore, toCall: cur.toCall, streetIn: cur.streetIn, currentBet,
    raises: cur.street === 'preflop' ? raises : raises,
    limpers, callersOfRaise,
    aggressor: lastRaiser === cur.seat,
    myLastTo: mine.length ? mine[mine.length - 1].to : 0,
    betsThisStreet,
    opponents: 5 - folded.size,
  };
}

export function ctxForLogged(log: LoggedAction[], index: number, bb: number): Ctx {
  const a = log[index];
  const ctx = ctxAt(log, index, { seat: a.seat, pos: a.pos, street: a.street, board: a.board, potBefore: a.potBefore, toCall: a.toCallBefore, streetIn: a.to - a.added }, bb);
  // An all-in call means the stack was no more than the bet faced (the table's `stack > raw` rule).
  if (!raiseLegalAt(log, index, a.seat, a.street, a.toCallBefore, a.kind === 'call' && a.allIn, bb)) ctx.canRaise = false;
  return ctx;
}

export function ctxForDecision(s: HandState, seat: number): Ctx {
  const p = s.players[seat];
  const pot = s.players.reduce((t, x) => t + x.handIn, 0);
  const ctx = ctxAt(s.log, s.log.length, { seat, pos: s.pos[seat], street: s.street, board: s.board, potBefore: pot, toCall: Math.min(p.stack, s.currentBet - p.streetIn), streetIn: p.streetIn }, s.blinds.bb);
  const raw = s.currentBet - p.streetIn;
  if (!(p.stack > raw && !(p.acted && raw > 0))) ctx.canRaise = false;
  return ctx;
}

// ---------------------------------------------------------------- policy
export interface Dist { fold: number; passive: number; aggressive: number; /** Share of `aggressive` that is the big (10bb) open. */ big: number }
const D = (fold: number, passive: number, aggressive: number, big = 0): Dist => {
  fold = Math.max(0, fold); passive = Math.max(0, passive); aggressive = Math.max(0, aggressive);
  const t = fold + passive + aggressive || 1;
  return { fold: fold / t, passive: passive / t, aggressive: aggressive / t, big };
};

const STD_OPEN_BB = 3.5;
/** How a player's continuing range scales with the raise they face (1 = the chart's normal range). Shown to the student. */
export const continueFactor = (raiseBb: number, stdBb = STD_OPEN_BB) => Math.min(2, Math.pow(stdBb / Math.max(raiseBb, 1), 1.3));

const comboCount = (hc: HandClass) => (hc.length === 2 ? 6 : hc[2] === 's' ? 4 : 12);
const contCache = new Map<string, Map<HandClass, number>>();
/**
 * Continue probabilities facing one raise of `raiseBb`: the chart's raise+call hands,
 * ordered strongest first, keep the top `factor` share (or add the next-best hands when the raise is small).
 * Returns hc → continue probability (boundary class partial).
 */
export function continueMap(pos: Pos, raiseBb: number, station: number): Map<HandClass, number> {
  const key = `${pos}|${Math.round(raiseBb * 4)}|${Math.round(station * 100)}`;
  const hit = contCache.get(key);
  if (hit) return hit;
  const ch = getChart('home6', 'raise', pos === 'UTG' ? 'HJ' : (pos as never));
  const out = new Map<HandClass, number>();
  if (ch) {
    const base = new Set([...ch.raise, ...ch.call]);
    const n0 = [...base].reduce((a, h) => a + comboCount(h), 0);
    const target = Math.min(1326, n0 * continueFactor(raiseBb) * (1 + station));
    const ordered = [...STRENGTH_ORDER.filter((h) => base.has(h)), ...STRENGTH_ORDER.filter((h) => !base.has(h))];
    let n = 0;
    for (const h of ordered) {
      if (n >= target) break;
      const c = comboCount(h);
      out.set(h, Math.min(1, (target - n) / c));
      n += c;
    }
  }
  contCache.set(key, out);
  return out;
}

const extrasCache = new Map<string, Set<HandClass>>();
/** The `n` strongest hands (by STRENGTH_ORDER) that the chart doesn't play: the hands just below its edge. */
export function looseExtras(situation: string, pos: Pos, ch: { raise: Set<HandClass>; call: Set<HandClass> }, n: number): Set<HandClass> {
  const key = `${situation}|${pos}|${n}`;
  let hit = extrasCache.get(key);
  if (!hit) {
    hit = new Set(STRENGTH_ORDER.filter((h) => !ch.raise.has(h) && !ch.call.has(h)).slice(0, n));
    extrasCache.set(key, hit);
  }
  return hit;
}

const PREMIUM = new Set(['AA', 'KK']);
const STRONG_3B = new Set(['QQ', 'AKs', 'AKo']);
const CALL_3B = new Set(['JJ', 'TT', 'AQs']);
const STATION_3B = new Set(['99', 'AJs', 'KQs', 'AQo']);

function preflopDist(ctx: Ctx, hc: HandClass, sk: BotSkill): Dist {
  const pos = ctx.pos;
  const raiseBb = ctx.currentBet / ctx.bb;
  if (ctx.raises === 0) {
    if (pos === 'BB') {
      const ch = getChart('home6', 'limpers', 'BB')!;
      return ch.raise.has(hc) ? D(0, 0, 1) : D(0, 1, 0);
    }
    const situation = ctx.limpers > 0 ? 'limpers' : 'open';
    const ch = getChart('home6', situation, pos as never);
    if (!ch) return D(1, 0, 0);
    if (ch.raise.has(hc)) return D(0, 0, 1, situation === 'open' && PREMIUM.has(hc) ? sk.bigRaise : 0);
    if (ch.call.has(hc)) return D(0, 1, 0);
    // A looser player also plays the next-best hands beyond the chart, mostly by limping.
    if (looseExtras(situation, pos, ch, Math.round(sk.loose * 169)).has(hc)) return D(1 - sk.limp, sk.limp * 0.8, sk.limp * 0.2);
    return D(1, 0, 0);
  }
  if (ctx.raises === 1) {
    const m = continueMap(pos, raiseBb, sk.station);
    const p = m.get(hc) ?? 0;
    if (p === 0) return D(1, 0, 0);
    const ch = getChart('home6', 'raise', pos === 'UTG' ? 'HJ' : (pos as never));
    const threeBet = ch?.raise.has(hc) ? 1 : 0;
    return threeBet ? D(1 - p, 0, p) : D(1 - p, p, 0);
  }
  // Facing a 3-bet or more.
  const deep = ctx.raises >= 3;
  if (PREMIUM.has(hc)) return D(0, 0.2, 0.8);
  if (STRONG_3B.has(hc)) return deep ? D(0.2, 0.8, 0) : D(0, 0.7, 0.3);
  const ratio = ctx.myLastTo ? ctx.currentBet / ctx.myLastTo : ctx.currentBet / (3 * ctx.bb);
  if (!deep && CALL_3B.has(hc)) return ratio <= 3.5 ? D(0.15, 0.85, 0) : D(0.7, 0.3, 0);
  if (!deep && STATION_3B.has(hc)) return D(1 - sk.station * 1.5, sk.station * 1.5, 0);
  return D(1, 0, 0);
}

const BET_TABLE: Record<Street, Record<Kind, [number, number]>> = {
  // [as the preflop raiser, otherwise]
  preflop: { strong: [0, 0], medium: [0, 0], draw: [0, 0], weak: [0, 0] },
  flop: { strong: [0.85, 0.85], medium: [0.6, 0.3], draw: [0.5, 0.35], weak: [0.45, 0.12] },
  turn: { strong: [0.8, 0.8], medium: [0.4, 0.2], draw: [0.35, 0.25], weak: [0.2, 0.08] },
  river: { strong: [0.8, 0.8], medium: [0.25, 0.15], draw: [0.12, 0.06], weak: [0.12, 0.06] },
};

/** A bot's read of its own hand (draws count as nothing on the river). */
export function botKind(hole: Combo, board: Card[]): Kind {
  const k = classify(hole, board);
  return board.length >= 5 && k === 'draw' ? 'weak' : k;
}

function postflopDist(ctx: Ctx, hole: Combo, sk: BotSkill): Dist {
  const kind = botKind(hole, ctx.board);
  const multi = ctx.opponents >= 2;
  if (ctx.toCall <= 0) {
    let p = BET_TABLE[ctx.street][kind][ctx.aggressor ? 0 : 1];
    if (kind === 'weak' || kind === 'draw') p = Math.min(0.9, p * sk.aggression * (multi ? 0.5 : 1));
    return D(0, 1 - p, p);
  }
  const need = ctx.toCall / (ctx.potBefore + ctx.toCall);
  const facingRaise = ctx.betsThisStreet >= 2;
  switch (kind) {
    case 'strong':
      return facingRaise ? D(0.05, 0.8, 0.15) : D(0, 0.75, ctx.street === 'river' ? 0.2 : 0.25);
    case 'medium':
      if (facingRaise) return D(0.6 - sk.station, 0.4 + sk.station, 0);
      {
        // A pair calls less as the bet grows: ~80% vs a third-pot bet, ~60% vs pot, ~45% vs 1.5× pot.
        const call = Math.min(0.95, Math.max(0.1, 1.1 - 1.6 * need + sk.station * 0.5));
        return D(1 - call, call, 0);
      }
    case 'draw': {
      const d = drawInfo(hole, ctx.board);
      const big = d.flush && d.straightRanks >= 1;
      const threshold = (ctx.street === 'flop' ? 0.32 : 0.2) + 0.06 + (big ? 0.1 : 0);
      const semi = ctx.street === 'flop' && !facingRaise ? 0.1 * sk.aggression : 0;
      const call = need <= threshold ? 0.8 : Math.max(0.05, 0.8 - (need - threshold) * 4) + sk.station * 0.5;
      return D(Math.max(0, 1 - call - semi), Math.min(1, call), semi);
    }
    default: {
      const call = facingRaise ? sk.station * 0.3 : Math.min(0.9, sk.station * Math.max(0.2, 1.3 - 2 * need) + sk.sticky * Math.max(0.3, 1.3 - 2 * need));
      const bluff = facingRaise ? 0 : 0.03 * sk.aggression;
      return D(1 - call - bluff, call, bluff);
    }
  }
}

export function policy(ctx: Ctx, hole: Combo, sk: BotSkill, hc: HandClass = classOf(hole[0], hole[1])): Dist {
  return ctx.street === 'preflop' ? preflopDist(ctx, hc, sk) : postflopDist(ctx, hole, sk);
}

/** Probability that a player with `hole` takes the logged action (used to narrow their range). */
export function probOfLogged(ctx: Ctx, a: LoggedAction, hole: Combo, sk: BotSkill, hc?: HandClass): number {
  const d = policy(ctx, hole, sk, hc);
  if (a.kind === 'fold') return d.fold;
  if (a.kind === 'check') return d.passive;
  // A bot that can't raise turns its raise share into a call (chooseBotAction).
  if (a.kind === 'call') return ctx.canRaise === false ? d.passive + d.aggressive : d.passive;
  if (a.kind === 'bet' || a.kind === 'raise') {
    if (ctx.street === 'preflop' && ctx.raises === 0 && ctx.pos !== 'BB') {
      const big = a.to >= 7 * ctx.bb + ctx.limpers * ctx.bb;
      return d.aggressive * (big ? d.big : 1 - d.big);
    }
    return d.aggressive;
  }
  return 1;
}

// ---------------------------------------------------------------- sizing + choosing
const roundTo = (x: number, step: number) => Math.max(step, Math.round(x / step) * step);

export function raiseSize(ctx: Ctx, big: boolean, rng: Rng): number {
  const bb = ctx.bb;
  if (ctx.street === 'preflop') {
    if (ctx.raises === 0) {
      if (big) return 10 * bb;
      if (ctx.limpers > 0) return (4 + ctx.limpers) * bb;
      return (rng() < 0.6 ? 3 : 4) * bb;
    }
    if (ctx.raises === 1) {
      const ip = ctx.pos !== 'SB' && ctx.pos !== 'BB';
      return ctx.currentBet * (ip ? 3 : 4) + ctx.callersOfRaise * ctx.currentBet;
    }
    return Math.round(ctx.currentBet * 2.3);
  }
  const potAfterCall = ctx.potBefore + ctx.toCall;
  if (ctx.toCall > 0) return Math.max(3 * ctx.currentBet, ctx.currentBet + roundTo(potAfterCall * 0.5, Math.max(1, bb / 2))); // raise: about 3× the bet
  const frac = [0.5, 0.66, 0.75][Math.floor(rng() * 3)];
  return ctx.streetIn + roundTo(ctx.potBefore * frac, Math.max(1, bb / 2));
}

export function chooseBotAction(s: HandState, seat: number, legal: Legal, sk: BotSkill, rng: Rng): Action {
  const p = s.players[seat];
  const ctx = ctxForDecision(s, seat);
  const d = policy(ctx, p.hole, sk);
  const r = rng();
  const canFold = legal.toCall > 0;
  if (canFold && r < d.fold) return { kind: 'fold' };
  if (r < d.fold + d.passive || !legal.canBetOrRaise) {
    if (legal.toCall > 0) return { kind: 'call' };
    return { kind: 'check' };
  }
  const big = ctx.street === 'preflop' && ctx.raises === 0 && rng() < d.big;
  let to = raiseSize(ctx, big, rng);
  // Rarely all-in: only when the raise would commit most of the stack anyway.
  if (to > legal.maxTo * 0.6) to = legal.maxTo;
  to = Math.max(legal.minTo, Math.min(legal.maxTo, Math.round(to)));
  return { kind: legal.raiseKind, to };
}
