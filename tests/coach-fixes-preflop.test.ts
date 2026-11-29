/**
 * WP4 – preflop coach fixes (docs/coach-fixes-spec.md §2 WP4, acceptance probes P7–P13).
 * Seats: with the button on seat b, SB = b+1, BB = b+2, UTG = b+3, HJ = b+4, CO = b+5 (mod 6).
 * The hero is always seat 0. Blinds 1/2, stacks 200 (100 big blinds) unless stated.
 */
import { describe, expect, it } from 'vitest';
import { act, rigged } from './playHelpers';
import { analyse } from '../src/engine/play/coach';
import { skillFor } from '../src/engine/play/bots';
import { legalActions } from '../src/engine/play/table';
import { getPlayChart, playShare } from '../src/engine/play/playCharts';
import { preflopAnswer } from '../src/engine/preflop';
import { parseRange } from '../src/data/ranges/notation';
import { PLAY_LIMP_ONE, PLAY_OPEN } from '../src/data/ranges/playDefence';
import type { Action, HandState } from '../src/engine/play/types';

const SK = skillFor(3);
const F: Action = { kind: 'fold' }, C: Action = { kind: 'call' };
const R = (to: number): Action => ({ kind: 'raise', to });

function play(button: number, hero: string, acts: [number, Action][], stacks?: number[]): HandState {
  let s = rigged(button, { 0: hero }, '', stacks);
  for (const [seat, a] of acts) s = act(s, seat, a);
  expect(s.toAct).toBe(0);
  return s;
}
const verdict = (s: HandState, a: Action) => analyse(s, SK).grade(a).verdict;

describe('acceptance probes P7–P13', () => {
  it('P7: BB A8o vs a BTN 3bb open, folded to the BTN – call is good', () => {
    const s = play(4, 'Ad 8c', [[1, F], [2, F], [3, F], [4, R(6)], [5, F]]);
    expect(s.pos[0]).toBe('BB');
    expect(verdict(s, C)).toBe('good');
  });

  it('P8: BB 72o vs an UTG open – fold is good', () => {
    const s = play(4, '7c 2d', [[1, R(6)], [2, F], [3, F], [4, F], [5, F]]);
    expect(verdict(s, F)).toBe('good');
  });

  it('P9: SB K9o completing behind one limper, SB Q8o completing when folded to – neither is a mistake', () => {
    const limp = play(5, 'Kd 9c', [[2, C], [3, F], [4, F], [5, F]]);
    expect(limp.pos[0]).toBe('SB');
    expect(verdict(limp, C)).not.toBe('mistake');
    const folded = play(5, 'Qd 8c', [[2, F], [3, F], [4, F], [5, F]]);
    expect(verdict(folded, C)).not.toBe('mistake');
  });

  it('P10: hero raised, a bot 4-bets, JJ – fold is good, call is a mistake', () => {
    // Hero opens UTG, HJ 3-bets, CO 4-bets.
    const a = play(3, 'Jd Jc', [[0, R(6)], [1, R(18)], [2, R(42)], [3, F], [4, F], [5, F]]);
    expect(verdict(a, F)).toBe('good');
    expect(verdict(a, C)).toBe('mistake');
    // CO opens, hero 3-bets on the button, CO 4-bets.
    const b = play(0, 'Jd Jc', [[3, F], [4, F], [5, R(6)], [0, R(18)], [1, F], [2, F], [5, R(42)]]);
    expect(verdict(b, F)).toBe('good');
    expect(verdict(b, C)).toBe('mistake');
  });

  it('P11: AA calling an all-in when raising is not legal – call is good', () => {
    const s = play(1, 'Ad Ac', [[4, F], [5, F], [0, R(6)], [1, R(200)], [2, F], [3, F]]);
    expect(legalActions(s).canBetOrRaise).toBe(false);
    const an = analyse(s, SK);
    expect(an.grade(C).verdict).toBe('good');
    expect(an.bestLine).toMatch(/^Call/);
  });

  it('P12: hero CO, UTG opens, HJ 3-bets to 5x, AQs – fold is good', () => {
    const s = play(1, 'Ad Qd', [[4, R(6)], [5, R(30)]]);
    expect(s.pos[0]).toBe('CO');
    const g = analyse(s, SK).grade(F);
    expect(g.verdict).toBe('good');
    expect(analyse(s, SK).grade(C).why).not.toMatch(/This one is \d/);
  });

  it('P13: BTN, one UTG limper, KJo iso-raise – good', () => {
    const s = play(0, 'Kd Jc', [[3, C], [4, F], [5, F]]);
    const an = analyse(s, SK);
    const raise = an.options.find((o) => o.id === 'raise')!;
    expect(an.grade(R(raise.to!)).verdict).toBe('good');
  });
});

describe('WP4 items beyond the probes', () => {
  it('A1: defence ranges hit the spec targets (share of 1,326 hands played)', () => {
    const share = (k: string) => Math.round(playShare(getPlayChart(k)!) * 1000) / 10;
    const got = {
      'BB vs UTG': share('raise/BB/UTG/c0'), 'BB vs HJ': share('raise/BB/HJ/c0'), 'BB vs CO': share('raise/BB/CO/c0'),
      'BB vs BTN': share('raise/BB/BTN/c0'), 'BB vs SB': share('raise/BB/SB/c0'),
      'BTN vs UTG': share('raise/BTN/UTG/c0'), 'BTN vs HJ': share('raise/BTN/HJ/c0'), 'BTN vs CO': share('raise/BTN/CO/c0'),
      'SB vs UTG': share('raise/SB/UTG/c0'), 'SB vs HJ': share('raise/SB/HJ/c0'), 'SB vs CO': share('raise/SB/CO/c0'), 'SB vs BTN': share('raise/SB/BTN/c0'),
    };
    console.log('defence shares (%):', JSON.stringify(got));
    const near = (x: number, target: number, tol: number) => expect(Math.abs(x - target)).toBeLessThanOrEqual(tol);
    near(got['BB vs UTG'], 20, 2); near(got['BB vs HJ'], 28, 2); near(got['BB vs CO'], 35, 2);
    near(got['BB vs BTN'], 45, 3); near(got['BB vs SB'], 45, 3); near(got['BTN vs CO'], 20, 2);
    for (const k of ['SB vs CO', 'SB vs BTN'] as const) { expect(got[k]).toBeGreaterThanOrEqual(11.5); expect(got[k]).toBeLessThanOrEqual(15.5); }
    // Opener-aware: wider against later openers.
    expect(got['BB vs UTG']).toBeLessThan(got['BB vs HJ']); expect(got['BB vs HJ']).toBeLessThan(got['BB vs CO']); expect(got['BB vs CO']).toBeLessThan(got['BB vs BTN']);
    expect(got['BTN vs UTG']).toBeLessThan(got['BTN vs CO']); expect(got['SB vs UTG']).toBeLessThan(got['SB vs BTN']);
    // Small blind: mostly re-raise or fold.
    for (const o of ['CO', 'BTN']) { const c = getPlayChart(`raise/SB/${o}/c0`)!; expect(playShare(c, 'raise')).toBeGreaterThan(playShare(c) / 2); }
  });

  it('A1: off-chart 3-bets of reasonable hands grade ok, junk 3-bets stay mistakes', () => {
    // BB K9s vs a BTN open: the chart calls; re-raising is a close call.
    const s = play(4, 'Kd 9d', [[1, F], [2, F], [3, F], [4, R(6)], [5, F]]);
    expect(verdict(s, C)).toBe('good');
    expect(verdict(s, R(24))).toBe('ok');
    // BTN KJs vs a CO open: playable (red team: was a fold).
    const b = play(0, 'Kd Jd', [[3, F], [4, F], [5, R(6)]]);
    expect(verdict(b, F)).not.toBe('good');
    expect(verdict(b, R(18))).not.toBe('mistake');
    const junk = play(4, '7c 2d', [[1, F], [2, F], [3, F], [4, R(6)], [5, F]]);
    expect(verdict(junk, R(24))).toBe('mistake');
    // The explanation names the opener's seat.
    expect(analyse(s, SK).grade(F).why).toMatch(/from the button/);
  });

  it('A2: small blind folded to – raise the raise range, fold junk; behind limpers complete most playable hands', () => {
    expect(verdict(play(5, 'Ad Kc', [[2, F], [3, F], [4, F], [5, F]]), R(6))).toBe('good');
    expect(verdict(play(5, '7c 2d', [[2, F], [3, F], [4, F], [5, F]]), F)).toBe('good');
    expect(verdict(play(5, 'Td 6d', [[2, C], [3, C], [4, F], [5, F]]), C)).toBe('good');
  });

  it('A3: the one-limper iso range contains the open range from every seat', () => {
    for (const seat of ['HJ', 'CO', 'BTN', 'SB'] as const) {
      const iso = parseRange(PLAY_LIMP_ONE[seat].raise);
      for (const h of parseRange(PLAY_OPEN[seat].raise)) expect(iso.has(h), `${seat} ${h}`).toBe(true);
    }
    // KJo / ATo / 77 iso on the button over one limper were mistakes before.
    for (const h of ['Ad Tc', '7d 7c']) {
      const s = play(0, h, [[3, C], [4, F], [5, F]]);
      expect(verdict(s, R(analyse(s, SK).options.find((o) => o.id === 'raise')!.to!))).toBe('good');
    }
  });

  it('A4: big blind over a small-blind limp – raising a value/iso hand is good, checking is good', () => {
    const s = play(4, 'Kd Tc', [[1, F], [2, F], [3, F], [4, F], [5, C]]);
    expect(legalActions(s).toCall).toBe(0);
    expect(verdict(s, R(8))).toBe('good');
    expect(verdict(s, { kind: 'check' })).toBe('good');
    const junk = play(4, '7c 2d', [[1, F], [2, F], [3, F], [4, F], [5, C]]);
    expect(verdict(junk, { kind: 'check' })).toBe('good');
  });

  it('A13: AA/KK and QQ/AK continue against a 4-bet', () => {
    const acts: [number, Action][] = [[3, F], [4, F], [5, R(6)], [0, R(18)], [1, F], [2, F], [5, R(42)]];
    expect(verdict(play(0, 'Qd Qc', acts), C)).toBe('good');
    expect(verdict(play(0, 'Ad Kc', acts), C)).toBe('good');
    expect(verdict(play(0, 'Kd Kc', acts), R(200))).toBe('good');
  });

  it('A14: cold vs a 3-bet – JJ and AQs fold, QQ calls; no ratio against a raise you never made', () => {
    const acts: [number, Action][] = [[4, R(6)], [5, R(18)]];
    for (const h of ['Jd Jc', 'Ad Qd']) expect(verdict(play(1, h, acts), F)).toBe('good');
    expect(verdict(play(1, 'Qd Qc', acts), C)).toBe('good');
    const why = analyse(play(1, 'Jd Jc', acts), SK).grade(C).why;
    expect(why).not.toMatch(/×/);
  });

  it('A16: a call that puts you all-in is graded call vs fold only', () => {
    // Hero in the big blind with 40 chips; CO raises to 6, the small blind jams for 60.
    const s = play(4, 'Kd Kc', [[1, F], [2, F], [3, R(6)], [4, F], [5, R(60)]], [40, 200, 200, 200, 200, 60]);
    expect(legalActions(s).toCall).toBe(38);
    expect(legalActions(s).canBetOrRaise).toBe(false);
    const an = analyse(s, SK);
    expect(an.options.map((o) => o.id)).not.toContain('raise');
    expect(an.grade(C).verdict).toBe('good');
  });

  it('A18: jamming 30 big blinds effective is fine', () => {
    const s = play(3, 'Qd Qc', [], [60, 200, 200, 200, 200, 200]);
    expect(analyse(s, SK).grade(R(60)).size?.verdict).not.toBe('mistake');
  });

  it('A19: 76s on the button vs an open and two callers is not a mistake', () => {
    const s = play(0, '7d 6d', [[3, R(6)], [4, C], [5, C]]);
    expect(verdict(s, C)).not.toBe('mistake');
    // Without callers it is a fold.
    expect(verdict(play(0, '7d 6d', [[3, R(6)], [4, F], [5, F]]), C)).not.toBe('good');
  });

  it('a normal raise over two limpers (6bb) is not treated as a big raise', () => {
    // UTG and HJ limp, CO raises to 12 (4bb + 1 per limper), hero on the button.
    const s = play(0, 'Kd Qc', [[3, C], [4, C], [5, R(12)]]);
    const an = analyse(s, SK);
    expect(an.chart?.play).not.toBe('raise/big');
    expect(an.grade(F).why).not.toMatch(/big raise/);
    // A 10bb open is.
    expect(analyse(play(0, 'Kd Qc', [[3, R(20)], [4, F], [5, F]]), SK).chart?.play).toBe('raise/big');
  });

  it('text: no "rarely raise with junk" / "raisers usually have it" in Play explanations', () => {
    const s = play(0, 'Kd 9d', [[3, F], [4, F], [5, R(6)]]);
    const an = analyse(s, SK);
    const all = JSON.stringify([an.think, an.grade(C), an.grade(F)]);
    expect(all).not.toMatch(/rarely raise with junk|raisers usually have it/i);
  });

  it('the coach card shows the Play chart it graded with', () => {
    // AQo re-raises against a button open; folding it is a real mistake (A8o is only a call, and folding a call for 2 big blinds is now a close call).
    const s = play(4, 'Ad Qc', [[1, F], [2, F], [3, F], [4, R(6)], [5, F]]);
    const card = analyse(s, SK).grade(F).card!;
    const chart = card.sections.find((x) => x.visual?.kind === 'chart')!.visual as { kind: 'chart'; chart: { play?: string } };
    expect(chart.chart.play).toBe('raise/BB/BTN/c0');
  });
});

describe('home6 charts and drills unchanged', () => {
  it('home6 still grades the old way (drills read it)', () => {
    expect(preflopAnswer('home6', 'raise', 'BB', 'A8o').action).toBe('fold');
    expect(preflopAnswer('home6', 'raise', 'BTN', 'KJs').action).toBe('fold');
    expect(preflopAnswer('home6', 'open', 'SB', 'Q8o').action).toBe('fold');
    expect(preflopAnswer('home6', 'limpers', 'BTN', 'KJo').action).toBe('fold');
  });
});

describe('size is only graded when raising was right (user report 2026-11-28)', () => {
  it('BB A2o raising to 6 over 3 limpers: one mistake card (check), no "right size was 14" card', () => {
    const s = play(4, 'Ad 2h', [[1, F], [2, F], [3, C], [4, C], [5, C]]);
    expect(s.pos[0]).toBe('BB');
    const g = analyse(s, SK).grade(R(6));
    expect(g.verdict).toBe('mistake');
    expect(g.size).toBeUndefined();
    expect(g.card?.size).toBeUndefined();
    expect(g.card?.path.startsWith('preflop-size/')).toBe(false);
  });
  it('a right raise with a bad size still gets the size card', () => {
    const s = play(4, 'As Ah', [[1, F], [2, F], [3, C], [4, C], [5, C]]);
    const g = analyse(s, SK).grade(R(6));
    expect(g.verdict).not.toBe('mistake');
    expect(g.size?.verdict).toBe('mistake');
    expect(g.card?.path.startsWith('preflop-size/')).toBe(true);
  });
});
