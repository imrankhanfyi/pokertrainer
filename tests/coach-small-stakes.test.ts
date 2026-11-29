/**
 * WP7 – the price matters (docs/coach-fixes-spec.md §2 WP7): the user's phone screenshots of
 * 2026-11-28, where a cheap call or fold paused the hand like a big one.
 * Seats: with the button on seat b, SB = b+1, BB = b+2, UTG = b+3, HJ = b+4, CO = b+5 (mod 6).
 * The hero is always seat 0. Blinds 1/2, stacks 200. Bots are Cookie Jar (level 0).
 */
import { describe, expect, it } from 'vitest';
import { act, heroCallsUtgOpen, rigged } from './playHelpers';
import { analyse } from '../src/engine/play/coach';
import { skillFor } from '../src/engine/play/bots';
import type { Action, HandState } from '../src/engine/play/types';

const SK = skillFor(0);
const F: Action = { kind: 'fold' }, C: Action = { kind: 'call' }, X: Action = { kind: 'check' };
const R = (to: number): Action => ({ kind: 'raise', to });

function play(button: number, hero: string, acts: [number, Action][], board = ''): HandState {
  let s = rigged(button, { 0: hero }, board);
  for (const [seat, a] of acts) s = act(s, seat, a);
  expect(s.toAct).toBe(0);
  return s;
}
const verdict = (s: HandState, a: Action) => analyse(s, SK).grade(a).verdict;

describe('cheap choices before the flop are close calls (screenshots)', () => {
  it('CO K♠7♠ limping behind one limper for 2 – not a mistake', () => {
    const s = play(1, 'Ks 7s', [[4, C], [5, F]]);
    expect(s.pos[0]).toBe('CO');
    expect(verdict(s, C)).toBe('ok');
  });

  it('BTN 2♠2♥ folding to a raise to 6 and a caller – not a mistake (calling is still the pick)', () => {
    const s = play(0, '2s 2h', [[3, F], [4, R(6)], [5, C]]);
    expect(s.pos[0]).toBe('BTN');
    expect(verdict(s, C)).toBe('good');
    expect(verdict(s, F)).toBe('ok');
  });

  it('SB K♣Q♦ re-raising a HJ raise to 8 – not a mistake (KQo sits next to AQo, which re-raises)', () => {
    const s = play(5, 'Kc Qd', [[2, F], [3, R(8)], [4, F], [5, F]]);
    expect(s.pos[0]).toBe('SB');
    expect(verdict(s, R(28))).toBe('ok');
  });

  it('CO K♦T♦ re-raising a HJ raise to 6 – not a mistake (next to KJs and ATs, which play)', () => {
    const s = play(1, 'Td Kd', [[4, F], [5, R(6)]]);
    expect(verdict(s, R(18))).toBe('ok');
  });

  it('SB completing for 1 with junk when folded to – not a mistake', () => {
    const s = play(5, '7c 2d', [[2, F], [3, F], [4, F], [5, F]]);
    expect(verdict(s, C)).not.toBe('mistake');
  });
});

describe('real mistakes still pause the hand', () => {
  it('BB folding when you can check free', () => {
    const s = play(4, '7c 2d', [[1, C], [2, F], [3, F], [4, F], [5, C]]);
    expect(s.pos[0]).toBe('BB');
    expect(verdict(s, F)).toBe('mistake');
  });

  it('limping aces first in, or folding them to a limp for 2', () => {
    expect(verdict(play(3, 'Ah As', []), C)).toBe('mistake');
    expect(verdict(play(1, 'Ah As', [[4, C], [5, F]]), F)).toBe('mistake');
  });

  it('72o: opening to 3 big blinds, or calling a 10 big blind raise', () => {
    expect(verdict(play(3, '7c 2d', []), R(6))).toBe('mistake');
    expect(verdict(play(0, '7c 2d', [[3, R(20)], [4, F], [5, F]]), C)).toBe('mistake');
  });

  it('calling a big river bet with ten-high', () => {
    let s = heroCallsUtgOpen('Td 9d', 'Kh Ks', '2h 2c 3h Qd 4s');
    for (let i = 0; i < 2; i++) { s = act(s, 3, X); s = act(s, 0, X); }
    s = act(s, 3, { kind: 'bet', to: 12 });
    expect(verdict(s, C)).toBe('mistake');
  });
});

describe('after the flop: the line is 3 big blinds or 10% of the pot', () => {
  it('4♦3♠ betting ⅔ pot on 6♣9♣5♣ in a 3-way limped pot of 7 – a close call, and the reason names the draw', () => {
    const s = play(4, '4d 3s', [[1, C], [2, F], [3, C], [4, F], [5, F], [0, X]], '6c 9c 5c');
    expect(s.street).toBe('flop');
    const g = analyse(s, SK).grade({ kind: 'bet', to: 5 });
    expect(g.verdict).not.toBe('mistake');
    expect(g.why).not.toMatch(/a bluff needs/);
  });
});
