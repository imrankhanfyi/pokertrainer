/**
 * Play mode – pure 6-handed No-Limit Hold'em hand engine.
 *
 * All functions are immutable: applyAction returns a new HandState. Seat 0 is the hero.
 */
import { type Card, FULL_DECK, type Rng, shuffled } from '../cards';
import { CATEGORY_NAME, evaluate } from '../evaluator';
import type { Pos } from '../../data/positions';
import type { Action, HandResult, HandState, Legal, PlayerState, PotResult } from './types';

export const SEATS = 6;

const POS_FROM_BUTTON: Pos[] = ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'];

/** Seat → position for a given button seat. */
export function positionsFor6(button: number): Pos[] {
  const out: Pos[] = [];
  for (let seat = 0; seat < SEATS; seat++) out[seat] = POS_FROM_BUTTON[(((seat - button) % SEATS) + SEATS) % SEATS];
  return out;
}

export const nextButton = (button: number): number => (button + 1) % SEATS;

/** All chips committed this hand. */
export const potTotal = (s: HandState): number => s.players.reduce((n, p) => n + p.handIn, 0);

/** Chips `seat` must add to call, capped at their stack. */
export function toCallFor(s: HandState, seat: number): number {
  const p = s.players[seat];
  return Math.max(0, Math.min(s.currentBet - p.streetIn, p.stack));
}

function clone(s: HandState): HandState {
  return {
    ...s,
    blinds: { ...s.blinds },
    players: s.players.map((p) => ({ ...p, hole: [p.hole[0], p.hole[1]] as [Card, Card] })),
    board: s.board.slice(),
    deck: s.deck.slice(),
    log: s.log.slice(),
  };
}

function logAction(
  s: HandState, seat: number, kind: 'post' | Action['kind'], added: number, toCallBefore: number, potBefore: number,
): void {
  const p = s.players[seat];
  s.log.push({
    seat, pos: s.pos[seat], street: s.street, kind, added, to: p.streetIn,
    potBefore, toCallBefore, board: s.board.slice(), allIn: p.allIn,
  });
}

/** Put `added` more chips in from the stack (caller has already capped it). */
function commit(p: PlayerState, added: number): void {
  p.stack -= added;
  p.streetIn += added;
  p.handIn += added;
  if (p.stack === 0) p.allIn = true;
}

function postBlind(s: HandState, seat: number, amount: number): void {
  const p = s.players[seat];
  const potBefore = potTotal(s);
  const added = Math.min(amount, p.stack);
  commit(p, added);
  logAction(s, seat, 'post', added, 0, potBefore);
}

/**
 * Start a hand. `opts.deck` (optional, mainly for tests) is a full ordered deck used instead of a
 * shuffle: deal order is two passes starting left of the button, then the board follows from the top.
 */
export function startHand(opts: {
  handNo: number; button: number; blinds: { sb: number; bb: number }; stacks: number[]; names: string[]; rng: Rng; deck?: Card[];
}): HandState {
  const { handNo, button, blinds, stacks, names } = opts;
  if (stacks.length !== SEATS || names.length !== SEATS) throw new Error('startHand needs 6 stacks and 6 names');
  if (stacks.some((x) => !(x > 0))) throw new Error('every stack must be > 0 at hand start');
  const deck = opts.deck ? opts.deck.slice() : shuffled(FULL_DECK, opts.rng);
  const holes: Card[][] = Array.from({ length: SEATS }, () => []);
  let idx = 0;
  for (let pass = 0; pass < 2; pass++) for (let i = 1; i <= SEATS; i++) holes[(button + i) % SEATS].push(deck[idx++]);
  const players: PlayerState[] = stacks.map((stack, seat) => ({
    seat, name: names[seat], isHero: seat === 0, stack,
    hole: [holes[seat][0], holes[seat][1]] as [Card, Card],
    folded: false, allIn: false, streetIn: 0, handIn: 0, acted: false,
  }));
  const s: HandState = {
    handNo, blinds: { ...blinds }, button, players, pos: positionsFor6(button), street: 'preflop',
    board: [], deck: deck.slice(idx), currentBet: 0, lastRaise: blinds.bb, toAct: null, log: [], result: null,
  };
  const sbSeat = (button + 1) % SEATS;
  const bbSeat = (button + 2) % SEATS;
  postBlind(s, sbSeat, blinds.sb);
  postBlind(s, bbSeat, blinds.bb);
  s.currentBet = blinds.bb;
  s.lastRaise = blinds.bb;
  advance(s, bbSeat);
  return s;
}

export function legalActions(s: HandState): Legal {
  if (s.toAct === null) throw new Error('hand is over: nobody to act');
  const p = s.players[s.toAct];
  const raw = s.currentBet - p.streetIn;
  const maxTo = p.streetIn + p.stack;
  return {
    canFold: true,
    canCheck: raw <= 0,
    toCall: Math.max(0, Math.min(raw, p.stack)),
    // Having already acted and still owing chips means only short all-in raises came since: call or fold only.
    canBetOrRaise: p.stack > raw && !(p.acted && raw > 0),
    raiseKind: s.currentBet === 0 ? 'bet' : 'raise',
    minTo: Math.min(s.currentBet + s.lastRaise, maxTo),
    maxTo,
  };
}

export function applyAction(state: HandState, a: Action): HandState {
  if (state.toAct === null) throw new Error('hand is over: cannot act');
  const legal = legalActions(state);
  const s = clone(state);
  const seat = state.toAct;
  const p = s.players[seat];
  const potBefore = potTotal(s);
  const raw = s.currentBet - p.streetIn;
  let kind: Action['kind'] = a.kind;
  let added = 0;

  switch (a.kind) {
    case 'fold':
      p.folded = true;
      p.acted = true;
      break;
    case 'check':
      if (!legal.canCheck) throw new Error('cannot check: facing a bet');
      p.acted = true;
      break;
    case 'call':
      if (raw <= 0) throw new Error('nothing to call');
      added = Math.min(raw, p.stack);
      commit(p, added);
      p.acted = true;
      break;
    case 'bet':
    case 'raise': {
      if (!legal.canBetOrRaise) throw new Error('cannot bet or raise here');
      const to = a.to;
      if (to === undefined || !Number.isInteger(to)) throw new Error('bet/raise needs an integer `to`');
      if (to > legal.maxTo) throw new Error(`raise to ${to} exceeds stack (max ${legal.maxTo})`);
      if (to < legal.minTo && to !== legal.maxTo) throw new Error(`raise to ${to} below minimum ${legal.minTo}`);
      if (to <= s.currentBet) throw new Error('raise must exceed the current bet');
      kind = legal.raiseKind;
      added = to - p.streetIn;
      const fullRaise = to - s.currentBet >= s.lastRaise;
      commit(p, added);
      p.acted = true;
      if (fullRaise) {
        s.lastRaise = to - s.currentBet;
        for (const o of s.players) if (o.seat !== seat && !o.folded && !o.allIn) o.acted = false;
      }
      s.currentBet = to;
      break;
    }
    default:
      throw new Error('unknown action');
  }

  logAction(s, seat, kind, added, legal.toCall, potBefore);
  advance(s, seat);
  return s;
}

/** Find who acts next, closing streets (and the hand) as needed. Mutates `s`. */
function advance(s: HandState, from: number): void {
  for (;;) {
    const live = s.players.filter((p) => !p.folded);
    if (live.length === 1) return finish(s);
    const actives = live.filter((p) => !p.allIn).length;
    for (let i = 1; i <= SEATS; i++) {
      const seat = (from + i) % SEATS;
      const p = s.players[seat];
      if (!p.folded && !p.allIn && (p.streetIn < s.currentBet || (!p.acted && actives > 1))) {
        s.toAct = seat;
        return;
      }
    }
    if (s.street === 'river') return finish(s);
    nextStreet(s);
    from = s.button;
  }
}

function nextStreet(s: HandState): void {
  for (const p of s.players) { p.streetIn = 0; p.acted = false; }
  if (s.street === 'preflop') { s.street = 'flop'; s.board.push(...s.deck.splice(0, 3)); }
  else if (s.street === 'flop') { s.street = 'turn'; s.board.push(...s.deck.splice(0, 1)); }
  else if (s.street === 'turn') { s.street = 'river'; s.board.push(...s.deck.splice(0, 1)); }
  s.currentBet = 0;
  s.lastRaise = s.blinds.bb;
}

const sameSeats = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Build side pots, award them, set result and stacks. Mutates `s`. */
function finish(s: HandState): void {
  const n = s.players.length;
  const live = s.players.filter((p) => !p.folded);
  const contrib = s.players.map((p) => p.handIn);
  const received: number[] = new Array(n).fill(0);

  // Uncalled bet: the top contributor gets back whatever nobody else matched.
  let top = 0;
  for (let i = 1; i < n; i++) if (contrib[i] > contrib[top]) top = i;
  let second = 0;
  for (let i = 0; i < n; i++) if (i !== top) second = Math.max(second, contrib[i]);
  if (contrib[top] > second) {
    received[top] += contrib[top] - second;
    contrib[top] = second;
  }

  // Layered pots.
  const levels = [...new Set(contrib.filter((c) => c > 0))].sort((x, y) => x - y);
  const raw: { amount: number; eligible: number[] }[] = [];
  let prev = 0;
  for (const level of levels) {
    let amount = 0;
    for (let i = 0; i < n; i++) amount += Math.min(contrib[i], level) - Math.min(contrib[i], prev);
    let eligible = s.players.filter((p) => !p.folded && contrib[p.seat] >= level).map((p) => p.seat);
    prev = level;
    const last = raw[raw.length - 1];
    if (eligible.length === 0) {
      if (last) { last.amount += amount; continue; }
      eligible = live.map((p) => p.seat);
    }
    if (last && sameSeats(last.eligible, eligible)) last.amount += amount;
    else raw.push({ amount, eligible });
  }

  const showdown = live.length > 1;
  const score = new Map<number, number>();
  const cat = new Map<number, string>();
  if (showdown) {
    for (const p of live) {
      const v = evaluate([...p.hole, ...s.board]);
      score.set(p.seat, v.score);
      cat.set(p.seat, CATEGORY_NAME[v.category]);
    }
  }

  const pots: PotResult[] = raw.map(({ amount, eligible }) => {
    let winners = eligible;
    if (eligible.length > 1) {
      const best = Math.max(...eligible.map((e) => score.get(e) ?? -1));
      winners = eligible.filter((e) => (score.get(e) ?? -1) === best);
    }
    winners = winners.slice().sort((x, y) => ((x - s.button - 1 + n) % n) - ((y - s.button - 1 + n) % n));
    const share = Math.floor(amount / winners.length);
    const odd = amount - share * winners.length;
    winners.forEach((w, i) => { received[w] += share + (i < odd ? 1 : 0); });
    return { amount, eligible, winners };
  });

  const net = s.players.map((p, i) => received[i] - p.handIn);
  for (const p of s.players) p.stack += received[p.seat];
  const result: HandResult = {
    net, pots, showdown,
    shown: showdown ? live.map((p) => ({ seat: p.seat, handName: cat.get(p.seat)! })) : [],
  };
  s.result = result;
  s.toAct = null;
}
