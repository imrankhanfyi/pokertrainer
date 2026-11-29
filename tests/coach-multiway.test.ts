/**
 * 2026-11-29 follow-up to WP7 (docs/coach-fixes-spec.md §2 WP8): the joint chance against several
 * players, the half-or-double rule for preflop sizes, and the "how the coach reads them" wording.
 */
import { describe, expect, it } from 'vitest';
import { remainingDeck, type Card } from '../src/engine/cards';
import { eqToRiver, jointOf, runShares, scoreCards } from '../src/engine/play/equity';
import { checkWorth } from '../src/engine/play/coachCards';
import { analyse } from '../src/engine/play/coach';
import { skillFor } from '../src/engine/play/bots';
import type { Action } from '../src/engine/play/types';
import { act, heroCallsUtgOpen, rigged } from './playHelpers';

const c2 = (s: string) => s.split(' ') as [Card, Card];

describe('your chance against two players at once', () => {
  it('matches a brute-force count on the turn, and beats multiplying the single chances', () => {
    const hero = c2('Ah Kh'), board = ['2h', '7h', 'Qc', '9s'] as Card[];
    const opps = [c2('Qd Jd'), c2('9d 9c')];
    const dead = [...hero, ...board];
    const req = eqToRiver(hero, board, remainingDeck(dead), opps.map((c) => [{ c, w: 1 }]));
    const joint = jointOf(req.map((q) => runShares(q)));
    let won = 0, n = 0;
    for (const r of remainingDeck([...dead, ...opps.flat()])) {
      const b = [...board, r], hs = scoreCards([...hero, ...b]);
      const vs = opps.map((o) => scoreCards([...o, ...b]));
      if (vs.every((v) => v < hs)) won++;
      n++;
    }
    expect(joint).toBeCloseTo(won / n, 2);
    expect(joint).toBeGreaterThan(req[0].eq * req[1].eq + 0.05);
  });

  it('with one player it is the plain chance', () => {
    const hero = c2('Ah Kh'), board = ['2h', '7h', 'Qc'] as Card[];
    const req = eqToRiver(hero, board, remainingDeck([...hero, ...board]), [[{ c: c2('Qd Jd'), w: 1 }, { c: c2('9d 9c'), w: 2 }]]);
    expect(jointOf([runShares(req[0])])).toBeCloseTo(req[0].eq, 1);
  });

  it('Check on the card is worth the joint chance × the pot', () => {
    expect(checkWorth([0.5, 0.5], 40, 0.3).value).toBe(12);
    expect(checkWorth([0.5], 40).value).toBe(20);
  });
});

describe('preflop size: a mistake only under half or over double the standard', () => {
  const SK = skillFor(1);
  const R = (to: number): Action => ({ kind: 'raise', to });
  // Button seat 4: hero (seat 0) is the big blind; UTG raises to 6, HJ calls, the rest fold → standard 6×4 + 6 = 30.
  const spot = () => {
    let s = rigged(4, { 0: 'Ad Kh' }, '');
    for (const [seat, a] of [[1, R(6)], [2, { kind: 'call' }], [3, { kind: 'fold' }], [4, { kind: 'fold' }], [5, { kind: 'fold' }]] as [number, Action][]) s = act(s, seat, a);
    expect(s.toAct).toBe(0);
    return analyse(s, SK);
  };
  it('A♦K♥ re-raising to 12 (standard 30) still pauses, and says why in plain terms', () => {
    const g = spot().grade(R(12));
    expect(g.size?.verdict).toBe('mistake');
    expect(g.size?.text).toMatch(/65% against one random hand/);
    expect(g.size?.text).toMatch(/needs to win only 19% of the time to call \(at 30: 36%\)/);
  });
  it('re-raising to 16 or 60 is a close call, not a mistake', () => {
    expect(spot().grade(R(16)).size?.verdict).toBe('ok');
    expect(spot().grade(R(60)).size?.verdict).toBe('ok');
    expect(spot().grade(R(64)).size?.verdict).toBe('mistake');
  });
});

describe('the card says how the coach reads a player', () => {
  it('“What … likely has” explains it never sees their cards', () => {
    let s = heroCallsUtgOpen('Td 9d', 'Kh Ks', '2h 2c 3h Qd 4s');
    for (let i = 0; i < 2; i++) { s = act(s, 3, { kind: 'check' }); s = act(s, 0, { kind: 'check' }); }
    s = act(s, 3, { kind: 'bet', to: 12 });
    const card = analyse(s, skillFor(0)).grade({ kind: 'call' }).card!;
    const sec = card.sections.find((x) => /likely has/.test(x.heading))!;
    expect(sec.caption).toMatch(/can't see/);
    expect(sec.why!.some((b) => b.kind === 'p' && /How the coach reads/.test(b.text))).toBe(true);
  });
});
