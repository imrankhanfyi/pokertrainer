import { describe, expect, it } from 'vitest';
import { type Card, FULL_DECK, parseCards, seededRng } from '../src/engine/cards';
import { startHand, applyAction, legalActions, nextButton } from '../src/engine/play/table';
import { chooseBotAction, skillFor } from '../src/engine/play/bots';
import { analyse } from '../src/engine/play/coach';
import { rangeOf } from '../src/engine/play/range';
import { ALL_COMBOS } from '../src/engine/play/handread';
import type { Action, HandState } from '../src/engine/play/types';

const SK = skillFor(3);
const NAMES = ['You', 'Ava', 'Ben', 'Cal', 'Dee', 'Eli'];

/** Rigged hand: `holes[seat]` as "As Kd", then the board, then the rest of the deck. */
function rigged(button: number, holes: Record<number, string>, board: string, stacks = Array(6).fill(200)): HandState {
  const used = new Set<Card>();
  const want: Record<number, Card[]> = {};
  for (const [seat, h] of Object.entries(holes)) { want[+seat] = parseCards(h); want[+seat].forEach((c) => used.add(c)); }
  const b = parseCards(board);
  b.forEach((c) => used.add(c));
  const rest = FULL_DECK.filter((c) => !used.has(c));
  const deck: Card[] = [];
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i <= 6; i++) {
      const seat = (button + i) % 6;
      deck.push(want[seat] ? want[seat][pass] : rest.shift()!);
    }
  }
  deck.push(...b, ...rest);
  return startHand({ handNo: 1, button, blinds: { sb: 1, bb: 2 }, stacks, names: NAMES, rng: seededRng(1), deck });
}

function act(s: HandState, seat: number, a: Action): HandState {
  expect(s.toAct).toBe(seat);
  return applyAction(s, a);
}

// Hero (seat 0) on the button: UTG = 3, HJ = 4, CO = 5, SB = 1, BB = 2.
function heroCallsUtgOpen(heroCards: string, utgCards: string, board: string): HandState {
  let s = rigged(0, { 0: heroCards, 3: utgCards }, board);
  s = act(s, 3, { kind: 'raise', to: 6 });
  s = act(s, 4, { kind: 'fold' });
  s = act(s, 5, { kind: 'fold' });
  s = act(s, 0, { kind: 'call' });
  s = act(s, 1, { kind: 'fold' });
  s = act(s, 2, { kind: 'fold' });
  return s; // flop, UTG to act; pot 15
}

describe('coach: calling with a draw', () => {
  it('folds a gutshot against a pot-sized bet', () => {
    let s = heroCallsUtgOpen('9s 8s', 'Ad Qc', 'Qd Jc 3h 2s 2d');
    s = act(s, 3, { kind: 'bet', to: 15 });
    const an = analyse(s, SK);
    expect(an.kind).toBe('facing-bet');
    expect(an.grade({ kind: 'fold' }).verdict).toBe('good');
    expect(an.grade({ kind: 'call' }).verdict).toBe('mistake');
    expect(an.read.map((r) => r.text).join(' ')).toMatch(/33%/); // 15 of a 45 pot
  });

  it('calls a flush draw against a small bet', () => {
    let s = heroCallsUtgOpen('Kh Qh', 'Ad Ac', '9h 4h 2c 2s 3d');
    s = act(s, 3, { kind: 'bet', to: 5 });
    const an = analyse(s, SK);
    // Raising (a semi-bluff with fold equity) is now worth a bit more than calling, so calling is a close call, not the best.
    expect(an.grade({ kind: 'call' }).verdict).not.toBe('mistake');
    expect(an.grade({ kind: 'fold' }).verdict).toBe('mistake');
  });
});

describe('coach: preflop', () => {
  // button = 3 puts the hero (seat 0) under the gun, first to act.
  it('grades hand choice from the chart', () => {
    const aa = rigged(3, { 0: 'As Ah' }, '');
    const an = analyse(aa, SK);
    expect(an.grade({ kind: 'fold' }).verdict).toBe('mistake');
    expect(an.grade({ kind: 'raise', to: 6 }).verdict).toBe('good');
    const junk = rigged(3, { 0: '7c 2d' }, '');
    expect(analyse(junk, SK).grade({ kind: 'fold' }).verdict).toBe('good');
    expect(analyse(junk, SK).grade({ kind: 'raise', to: 6 }).verdict).toBe('mistake');
  });

  it('grades raise size: 3bb standard, 10bb too big, 2bb a bit small', () => {
    const an = analyse(rigged(3, { 0: 'As Ah' }, ''), SK);
    expect(an.grade({ kind: 'raise', to: 6 }).size?.verdict).toBe('good');
    const big = an.grade({ kind: 'raise', to: 20 }).size!;
    expect(big.verdict).toBe('mistake');
    expect(big.text).toMatch(/too big/);
    expect(an.grade({ kind: 'raise', to: 4 }).size?.verdict).not.toBe('good');
  });
});

describe('ranges', () => {
  it('an UTG open removes hands outside the opening chart', () => {
    let s = rigged(0, { 0: '9s 8s' }, '');
    s = act(s, 3, { kind: 'raise', to: 6 });
    const r = rangeOf(s, 3, s.players[0].hole, SK);
    const w = (hc: string) => ALL_COMBOS.reduce((a, x, i) => a + (x.hc === hc ? r.w[i] : 0), 0);
    expect(w('AA')).toBeGreaterThan(0);
    expect(w('72o')).toBe(0);
  });
});

describe('coach on live bot hands', () => {
  it('analyses every hero decision over 150 hands without errors, and grades every option', () => {
    const rng = seededRng(42);
    let stacks = Array(6).fill(200);
    let button = 0;
    let decisions = 0;
    for (let h = 0; h < 150; h++) {
      stacks = stacks.map((x) => (x < 80 ? 200 : x));
      let s = startHand({ handNo: h, button, blinds: { sb: 1, bb: 2 }, stacks, names: NAMES, rng });
      while (s.toAct !== null) {
        const seat = s.toAct;
        const legal = legalActions(s);
        const a = chooseBotAction(s, seat, legal, seat === 0 ? skillFor(0) : SK, rng);
        if (seat === 0) {
          const an = analyse(s, SK);
          expect(an.read.length).toBeGreaterThan(0);
          const g = an.grade(a);
          expect(['good', 'ok', 'mistake']).toContain(g.verdict);
          expect(g.headline.length).toBeGreaterThan(5);
          expect(an.options.some((o) => o.verdict === 'good' || o.verdict === 'ok')).toBe(true);
          decisions++;
        }
        s = applyAction(s, a);
      }
      stacks = s.players.map((p) => p.stack);
      button = nextButton(button);
    }
    expect(decisions).toBeGreaterThan(150);
  });
});
