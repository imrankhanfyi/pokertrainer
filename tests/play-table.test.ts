import { describe, expect, it } from 'vitest';
import { type Card, FULL_DECK, parseCards, seededRng } from '../src/engine/cards';
import type { Action, HandState } from '../src/engine/play/types';
import { applyAction, legalActions, nextButton, positionsFor6, potTotal, startHand, toCallFor } from '../src/engine/play/table';

const NAMES = ['Hero', 'A', 'B', 'C', 'D', 'E'];
const BLINDS = { sb: 1, bb: 2 };

/** Ordered deck: hole cards dealt in two passes left of the button, then the board. */
function rig(button: number, holes: Record<number, string>, board: string): Card[] {
  const h: Record<number, Card[]> = {};
  const used = new Set<Card>(parseCards(board));
  for (const [seat, cs] of Object.entries(holes)) { h[+seat] = parseCards(cs); h[+seat].forEach((c) => used.add(c)); }
  const filler = FULL_DECK.filter((c) => !used.has(c));
  for (let seat = 0; seat < 6; seat++) if (!h[seat]) h[seat] = [filler.pop()!, filler.pop()!];
  const first: Card[] = [];
  const second: Card[] = [];
  for (let i = 1; i <= 6; i++) { const seat = (button + i) % 6; first.push(h[seat][0]); second.push(h[seat][1]); }
  return [...first, ...second, ...parseCards(board), ...filler];
}

function start(opts: { button?: number; stacks?: number[]; deck?: Card[] } = {}): HandState {
  return startHand({
    handNo: 1, button: opts.button ?? 0, blinds: BLINDS, stacks: opts.stacks ?? [100, 100, 100, 100, 100, 100],
    names: NAMES, rng: seededRng(1), deck: opts.deck,
  });
}

const act = (s: HandState, kind: Action['kind'], to?: number) => applyAction(s, { kind, to });
const seq = (s: HandState, ...steps: [Action['kind'], number?][]) => steps.reduce((st, [k, to]) => act(st, k, to), s);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('positions', () => {
  it('maps seats for button 0 and 4', () => {
    expect(positionsFor6(0)).toEqual(['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO']);
    expect(positionsFor6(4)).toEqual(['BB', 'UTG', 'HJ', 'CO', 'BTN', 'SB']);
    expect(nextButton(5)).toBe(0);
  });
});

describe('blinds and action order', () => {
  it('posts blinds, UTG first, BB option after limps, flop starts left of button', () => {
    let s = start();
    expect(s.log.map((l) => [l.seat, l.kind, l.added])).toEqual([[1, 'post', 1], [2, 'post', 2]]);
    expect(s.players[1].stack).toBe(99);
    expect(s.players[2].stack).toBe(98);
    expect(s.toAct).toBe(3);
    s = seq(s, ['call'], ['call'], ['call'], ['call'], ['call']); // 3,4,5,0 limp; SB completes
    expect(s.street).toBe('preflop');
    expect(s.toAct).toBe(2);
    const L = legalActions(s);
    expect(L.canCheck).toBe(true);
    expect(L.canBetOrRaise).toBe(true);
    s = act(s, 'check');
    expect(s.street).toBe('flop');
    expect(s.board).toHaveLength(3);
    expect(s.toAct).toBe(1);
    expect(potTotal(s)).toBe(12);
  });

  it('first actor after SB folds is BB', () => {
    let s = start();
    s = seq(s, ['call'], ['call'], ['call'], ['call'], ['fold'], ['check']);
    expect(s.street).toBe('flop');
    expect(s.toAct).toBe(2);
  });
});

describe('raise sizing', () => {
  it('min-raise after a raise to 6 is 10; postflop bet min is bb', () => {
    let s = start();
    s = act(s, 'raise', 6);
    expect(legalActions(s).minTo).toBe(10);
    expect(legalActions(s).raiseKind).toBe('raise');
    expect(() => act(s, 'raise', 9)).toThrow();
    s = seq(s, ['fold'], ['fold'], ['fold'], ['fold'], ['call']);
    expect(s.street).toBe('flop');
    const L = legalActions(s);
    expect(L.raiseKind).toBe('bet');
    expect(L.minTo).toBe(2);
    expect(L.canCheck).toBe(true);
    expect(L.maxTo).toBe(94);
    s = act(s, 'bet', 10);
    expect(legalActions(s).minTo).toBe(20);
    expect(toCallFor(s, 3)).toBe(10);
  });

  it('is immutable', () => {
    const s = start();
    const t = act(s, 'call');
    expect(s.toAct).toBe(3);
    expect(s.log).toHaveLength(2);
    expect(s.players[3].stack).toBe(100);
    expect(t.players[3].stack).toBe(98);
  });

  it('throws on illegal actions', () => {
    const s = start();
    expect(() => act(s, 'check')).toThrow();
    expect(() => act(s, 'raise', 101)).toThrow();
    const done = seq(s, ['fold'], ['fold'], ['fold'], ['fold'], ['fold']);
    expect(() => legalActions(done)).toThrow();
    expect(() => act(done, 'check')).toThrow();
  });
});

describe('fold-out', () => {
  it('BB wins blinds when everyone folds', () => {
    const s = seq(start(), ['fold'], ['fold'], ['fold'], ['fold'], ['fold']);
    expect(s.toAct).toBeNull();
    const r = s.result!;
    expect(r.showdown).toBe(false);
    expect(r.shown).toEqual([]);
    expect(r.net).toEqual([0, -1, 1, 0, 0, 0]);
    expect(sum(r.net)).toBe(0);
    expect(s.players[2].stack).toBe(101);
    expect(sum(s.players.map((p) => p.stack))).toBe(600);
  });
});

describe('side pots', () => {
  it('three all-ins of 20/50/100 plus a 100 caller', () => {
    const deck = rig(0, { 1: 'Ah Ad', 2: 'Kh Kd', 0: 'Qh Qc', 3: '5h 6c' }, '2c 7d 9h Js 4d');
    let s = start({ stacks: [100, 20, 50, 100, 100, 100], deck });
    s = seq(s, ['raise', 100], ['fold'], ['fold'], ['call'], ['call'], ['call']);
    expect(s.toAct).toBeNull();
    expect(s.board).toHaveLength(5);
    const r = s.result!;
    expect(r.showdown).toBe(true);
    expect(r.pots.map((p) => [p.amount, p.eligible, p.winners])).toEqual([
      [80, [0, 1, 2, 3], [1]],
      [90, [0, 2, 3], [2]],
      [100, [0, 3], [0]],
    ]);
    expect(r.net).toEqual([0, 60, 40, -100, 0, 0]);
    expect(r.shown.map((x) => x.seat).sort()).toEqual([0, 1, 2, 3]);
    expect(r.shown.find((x) => x.seat === 1)!.handName).toBe('one pair');
    expect(s.players.map((p) => p.stack)).toEqual([100, 80, 90, 0, 100, 100]);
  });
});

describe('split pot', () => {
  it('odd chip goes to the first winner left of the button', () => {
    const deck = rig(0, { 2: '2c 3c', 3: '4d 5d' }, 'Ah Kh Qh Jh Th');
    let s = start({ deck });
    s = seq(s, ['raise', 5], ['fold'], ['fold'], ['fold'], ['fold'], ['call']);
    for (let i = 0; i < 6 && !s.result; i++) s = act(s, 'check');
    const r = s.result!;
    expect(r.showdown).toBe(true);
    expect(r.pots).toHaveLength(1);
    expect(r.pots[0].amount).toBe(11);
    expect(r.pots[0].winners).toEqual([2, 3]);
    expect(r.net).toEqual([0, -1, 1, 0, 0, 0]);
    expect(sum(r.net)).toBe(0);
  });
});

describe('short all-in raise', () => {
  it('does not reopen betting for someone who already acted', () => {
    let s = start({ stacks: [100, 100, 100, 100, 14, 100] });
    s = seq(s, ['raise', 10], ['raise', 14]);
    // seat 5 has not acted: may raise (full raise = 14 + 8)
    const L5 = legalActions(s);
    expect(s.toAct).toBe(5);
    expect(L5.canBetOrRaise).toBe(true);
    expect(L5.minTo).toBe(22);
    s = seq(s, ['fold'], ['fold'], ['fold'], ['fold']);
    // seat 3 raised to 10 earlier and now faces only a short raise to 14
    expect(s.toAct).toBe(3);
    const L3 = legalActions(s);
    expect(L3.toCall).toBe(4);
    expect(L3.canBetOrRaise).toBe(false);
    expect(L3.canFold).toBe(true);
    expect(() => act(s, 'raise', 30)).toThrow();
    s = act(s, 'call'); // seat 4 is all-in, so the board runs out
    expect(s.result).not.toBeNull();
    expect(s.board).toHaveLength(5);
  });

  it('a full raise does reopen betting', () => {
    let s = start();
    s = seq(s, ['raise', 10], ['raise', 18], ['fold'], ['fold'], ['fold'], ['fold']);
    expect(s.toAct).toBe(3);
    expect(legalActions(s).canBetOrRaise).toBe(true);
    expect(legalActions(s).minTo).toBe(26);
  });
});

describe('uncalled bets', () => {
  it('returns an uncalled raise when everyone folds', () => {
    const s = seq(start(), ['raise', 50], ['fold'], ['fold'], ['fold'], ['fold'], ['fold']);
    expect(s.result!.net).toEqual([0, -1, -2, 3, 0, 0]);
    expect(s.players[3].stack).toBe(103);
  });

  it('returns the excess when a shorter stack calls all-in', () => {
    const deck = rig(0, { 3: 'Ah Ad', 2: '7c 2d' }, 'Ks 9h 4c 5d Jc');
    let s = start({ stacks: [100, 100, 30, 100, 100, 100], deck });
    s = seq(s, ['raise', 50], ['fold'], ['fold'], ['fold'], ['fold'], ['call']);
    const r = s.result!;
    expect(r.pots.reduce((n, p) => n + p.amount, 0)).toBe(61);
    expect(r.net).toEqual([0, -1, -30, 31, 0, 0]);
    expect(s.players[3].stack).toBe(131); // 100 + 31 net
  });

  it('postflop: uncalled bet-raise-all-in is returned', () => {
    let s = start();
    s = seq(s, ['raise', 20], ['fold'], ['fold'], ['fold'], ['fold'], ['call']);
    s = seq(s, ['bet', 10], ['raise', 80]);
    s = act(s, 'fold');
    expect(s.result!.net).toEqual([0, -1, -30, 31, 0, 0]);
  });
});

describe('chip conservation', () => {
  it('500 random hands conserve chips and terminate', () => {
    const rng = seededRng(2024);
    for (let h = 0; h < 500; h++) {
      const stacks = Array.from({ length: 6 }, () => 1 + Math.floor(rng() * 300));
      let s = startHand({ handNo: h, button: h % 6, blinds: BLINDS, stacks, names: NAMES, rng });
      let steps = 0;
      while (s.toAct !== null) {
        if (++steps > 400) throw new Error('hand did not terminate');
        const L = legalActions(s);
        const r = rng();
        let a: Action;
        const raise = (): Action => ({
          kind: L.raiseKind,
          to: rng() < 0.15 ? L.maxTo : L.minTo + Math.floor(rng() * (L.maxTo - L.minTo + 1)),
        });
        if (L.canCheck) a = L.canBetOrRaise && r < 0.35 ? raise() : { kind: 'check' };
        else if (r < 0.2) a = { kind: 'fold' };
        else if (L.canBetOrRaise && r < 0.5) a = raise();
        else a = { kind: 'call' };
        s = applyAction(s, a);
      }
      const res = s.result!;
      const finals = s.players.map((p) => p.stack);
      expect(sum(finals)).toBe(sum(stacks));
      expect(sum(res.net)).toBe(0);
      res.net.forEach((n, i) => expect(finals[i] - stacks[i]).toBe(n));
      expect(sum(res.pots.map((p) => p.amount))).toBeLessThanOrEqual(potTotal(s));
      expect(finals.every((x) => x >= 0)).toBe(true);
      expect(s.log.every((l) => l.board.length <= 5)).toBe(true);
    }
  });
});
