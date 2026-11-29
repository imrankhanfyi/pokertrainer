/**
 * Coach fixes, postflop (docs/coach-fixes-spec.md WP3 + WP5): acceptance probes P1–P6 and P14,
 * plus targeted checks for A5 (who calls a bet), A8 (pair + draw), A11 (short stack), A12 (multiway
 * facing a bet) and A17 (all in).
 */
import { describe, expect, it } from 'vitest';
import { seededRng } from '../src/engine/cards';
import { applyAction, legalActions, nextButton, startHand } from '../src/engine/play/table';
import { chooseBotAction, skillFor } from '../src/engine/play/bots';
import { analyse, closeCall, whoCalls } from '../src/engine/play/coach';
import type { CoachCard } from '../src/engine/play/coachCard';
import type { Action, HandState } from '../src/engine/play/types';
import { NAMES, checkCard, rigged } from './playHelpers';

const SK = skillFor(3);
const run = (s: HandState, acts: Action[]) => acts.reduce((t, a) => applyAction(t, a), s);
// Hero on the button (button 0): UTG (3) opens to 6, hero calls; BB (2) folds or calls.
const PRE: Action[] = [{ kind: 'raise', to: 6 }, { kind: 'fold' }, { kind: 'fold' }, { kind: 'call' }, { kind: 'fold' }, { kind: 'fold' }];
const PRE3: Action[] = [{ kind: 'raise', to: 6 }, { kind: 'fold' }, { kind: 'fold' }, { kind: 'call' }, { kind: 'fold' }, { kind: 'call' }];

/** P1: hero in the small blind (button 5); the cutoff limps, hero completes, BB checks → pot 6, hero first to act, 3-way. */
const p1 = () => run(rigged(5, { 0: 'Ad 7d' }, 'Td Qd 3s 2c 5h'), [{ kind: 'fold' }, { kind: 'fold' }, { kind: 'call' }, { kind: 'fold' }, { kind: 'call' }, { kind: 'check' }]);
/** P2: 3-way (UTG and BB), checked to the hero. Pot 19. */
const p2 = () => run(rigged(0, { 0: '9s 8s' }, 'Ts 9d 3c 2h 5s'), [...PRE3, { kind: 'check' }, { kind: 'check' }]);
/** P3: hero has 34 behind; UTG shoves 194 into 15. */
const p3 = () => run(rigged(0, { 0: '6s 6h' }, 'Kc 9h 4d 2s 3c', [40, 200, 200, 200, 200, 200]), [...PRE, { kind: 'bet', to: 194 }]);
/** P4: BB bets 10, UTG calls, hero to act. */
const p4 = () => run(rigged(0, { 0: 'Js Ts' }, 'Qc Th 4d 8s 2c'), [...PRE3, { kind: 'bet', to: 10 }, { kind: 'call' }]);
/** P5: 25 bb (50 chip) shove on the flop; hero has exactly 50 behind. */
const p5 = () => run(rigged(0, { 0: 'Ah Kh' }, '9h 5h 2c 7s 3d', [56, 200, 200, 56, 200, 200]), [...PRE, { kind: 'bet', to: 50 }]);
/** P6: the nut flush draw facing a 10 bet into 15. */
const p6 = () => run(rigged(0, { 0: 'Ad 7d' }, 'Td Qd 3s 2c 5h'), [...PRE, { kind: 'bet', to: 10 }]);

describe('acceptance probes (spec §3)', () => {
  it('P1: A♦7♦ on T♦Q♦3♠, pot 6, first to act – a ½-pot bet is not a mistake (at every bot level)', () => {
    for (let level = 0; level <= 7; level++) {
      const s = p1();
      expect(s.toAct).toBe(0);
      expect(s.players.filter((p) => !p.folded).length).toBe(3);
      const an = analyse(s, skillFor(level));
      expect(an.kind).toBe('checked-to');
      const half = an.options.find((o) => o.label.startsWith('Bet ½ pot'))!;
      expect(half.to).toBe(3);
      expect(an.grade({ kind: 'bet', to: 3 }).verdict, `level ${level}`).not.toBe('mistake');
    }
  });

  it('P2: 9♠8♠ on T♠9♦3♣, 3-way, pot 19, checked to – betting is not a mistake', () => {
    const s = p2();
    const an = analyse(s, SK);
    expect(an.kind).toBe('checked-to');
    const bets = an.options.filter((o) => o.id === 'bet');
    expect(bets.length).toBe(4);
    for (const o of bets) expect(an.grade({ kind: 'bet', to: o.to }).verdict, o.label).not.toBe('mistake');
  });

  it('P3: 6♠6♥ with 34 behind on K♣9♥4♦ facing a 194 shove – fold good, call mistake', () => {
    const an = analyse(p3(), SK);
    expect(an.grade({ kind: 'fold' }).verdict).toBe('good');
    expect(an.grade({ kind: 'call' }).verdict).toBe('mistake');
  });

  it('P4: BB bets 10, UTG calls, J♠T♠ on Q♣T♥4♦ – calling is not good', () => {
    const an = analyse(p4(), SK);
    expect(an.grade({ kind: 'call' }).verdict).not.toBe('good');
  });

  it('P5: A♥K♥ on 9♥5♥2♣ facing a 25 bb shove – call good', () => {
    const s = p5();
    expect(legalActions(s).toCall).toBe(50);
    expect(analyse(s, SK).grade({ kind: 'call' }).verdict).toBe('good');
  });

  it('P6: the nut flush draw facing a flop bet – raising is not a mistake', () => {
    const an = analyse(p6(), SK);
    expect(an.grade({ kind: 'raise', to: 30 }).verdict).not.toBe('mistake');
  });
});

/** Every "worth" row a card prints: label, printed text, and whether it's yours / the best. */
function worthRows(card: CoachCard | undefined) {
  const out: { label: string; text: string; mine?: boolean; best?: boolean }[][] = [];
  for (const c of [card, card?.size]) for (const sec of c?.sections ?? []) if (sec.visual?.kind === 'worth' && sec.visual.rows.some((r) => r.best)) out.push(sec.visual.rows);
  return out;
}

describe('P14: two options that show the same rounded worth are never best vs mistake', () => {
  it('over ~150 live hands: every mistake prints a lower worth than the best option, and every printed tie is not a mistake', () => {
    const rng = seededRng(1414);
    let stacks = Array(6).fill(200), button = 0, ties = 0, mistakes = 0;
    for (let h = 0; h < 150; h++) {
      stacks = stacks.map((x) => (x < 80 ? 200 : x));
      let s = startHand({ handNo: h, button, blinds: { sb: 1, bb: 2 }, stacks, names: NAMES, rng });
      while (s.toAct !== null) {
        const seat = s.toAct, legal = legalActions(s);
        const a = chooseBotAction(s, seat, legal, seat === 0 ? skillFor(0) : SK, rng);
        if (seat === 0 && s.street !== 'preflop') {
          const an = analyse(s, SK);
          const tries: Action[] = legal.toCall ? [{ kind: 'fold' }, { kind: 'call' }] : [{ kind: 'check' }];
          for (const o of an.options) if (o.to != null) tries.push({ kind: legal.toCall ? 'raise' : 'bet', to: o.to });
          // Checked to you: the think line prints each option's worth ("⅔ pot (13): … worth about +17. … Check: worth about +11.").
          const shown = new Map<string, string>();
          if (an.kind === 'checked-to') {
            const t = an.think[0].text;
            for (const m of t.matchAll(/(⅓ pot|½ pot|⅔ pot|pot) \((\d[\d,]*)\):[^→]*→ worth about ([+−]?[\d,]+)/g)) shown.set(`bet ${m[2].replace(/,/g, '')}`, m[3]);
            shown.set('check', t.match(/Check: worth about ([+−]?[\d,]+)/)![1]);
          }
          const bestKey = an.bestLine === 'Check' ? 'check' : `bet ${an.bestLine.match(/\((\d[\d,]*)\)/)?.[1]?.replace(/,/g, '')}`;
          for (const t of tries) {
            const g = an.grade(t);
            if (g.verdict === 'mistake') {
              mistakes++;
              for (const rows of worthRows(g.card)) {
                const mine = rows.find((r) => r.mine), best = rows.find((r) => r.best);
                if (mine && best && mine !== best) expect(mine.text, `${g.card!.spot}`).not.toBe(best.text);
              }
              checkCard(g.card!);
            }
            const key = t.kind === 'check' ? 'check' : `bet ${t.to}`;
            if (an.kind === 'checked-to' && shown.has(key) && shown.has(bestKey) && key !== bestKey && shown.get(key) === shown.get(bestKey)) {
              ties++;
              expect(g.verdict, `${an.title}: ${key} shows ${shown.get(key)} like the best (${an.bestLine})`).not.toBe('mistake');
            }
          }
        }
        s = applyAction(s, a);
      }
      stacks = s.players.map((p) => p.stack);
      button = nextButton(button);
    }
    expect(mistakes).toBeGreaterThan(10);
    expect(ties).toBeGreaterThan(0);
  }, 60_000);
});

describe('targeted fixes', () => {
  it('A5: a bet’s chance when called is against the players who call, not the product over everyone', () => {
    // Two players, each folds half the time and calls half; you win 60% against each caller. Pot 10 + your 5.
    const r = whoCalls(15, [5, 5], [0.5, 0.5], [0.5, 0.5], [0.6, 0.6]);
    expect(r.called).toBeCloseTo(0.75, 9);
    // One caller (2 × 0.25): 0.6 of a 20 pot; both (0.25): 0.36 of a 25 pot.
    expect(r.eqIfCalled).toBeCloseTo((2 * 0.25 * 0.6 * 20 + 0.25 * 0.36 * 25) / (2 * 0.25 * 20 + 0.25 * 25), 9);
    expect(r.potIfCalled).toBeCloseTo((2 * 0.25 * 20 + 0.25 * 25) / 0.75, 9);
    expect(r.eqIfCalled).toBeGreaterThan(0.5); // the old product over everyone was 0.36
    // In the 3-way P2 spot, the card prints how the pot if called is built (more than one caller on average).
    const g = analyse(p2(), SK).grade({ kind: 'check' });
    expect(g.verdict).toBe('mistake');
    const lines = g.card!.sections.flatMap((x) => x.why ?? []).flatMap((w) => (w.kind === 'math' ? w.lines : []));
    const potIfCalled = lines.filter((l) => /pot if called: /.test(l));
    expect(potIfCalled.length).toBeGreaterThan(0);
    for (const l of potIfCalled) {
      const k = Number(l.match(/× (\d\.\d\d) /)![1]);
      expect(k).toBeGreaterThan(1);
      expect(k).toBeLessThan(2);
    }
    checkCard(g.card!);
  });

  it('A8: a pair plus a draw gets the same later-street credit as a naked draw', () => {
    // 9♠8♠ on J♠T♠8♣: a pair of eights plus a straight-flush draw, facing a pot-sized bet.
    const s = run(rigged(0, { 0: '9s 8s' }, 'Js Ts 8c 2d 3h'), [...PRE, { kind: 'bet', to: 15 }]);
    const an = analyse(s, SK);
    const text = an.think.map((t) => t.text).join(' ');
    expect(text).toMatch(/Free cards:/);
    expect(text).toMatch(/Later bets:/);
    expect(an.grade({ kind: 'fold' }).leak).toBe('call-draw');
  });

  it('A11: a short stack counts only the chips it can win, and gets no later-street credit', () => {
    const s = p3();
    const an = analyse(s, SK);
    const read = an.read.map((r) => r.text).join(' ');
    // Pot 15 before the flop bet, UTG shoves 194: hero can win 6 + 6 + 3 (blinds) + 34 = 49, ends at 83.
    expect(read).toMatch(/only 49 of the pot can be yours/);
    expect(read).toMatch(/the pot ends at 83/);
    expect(read).toMatch(/\*\*41%\*\*/);
    expect(an.think.map((t) => t.text).join(' ')).not.toMatch(/Free cards|Later bets/);
    const card = an.grade({ kind: 'call' }).card!;
    expect(card.path).toBe('call-made/called-behind');
    const lines = card.sections.flatMap((x) => x.why ?? []).flatMap((w) => (w.kind === 'math' ? w.lines : []));
    expect(lines).toContain('34 ÷ 83 ≈ 0.41 → 41%');
    expect(JSON.stringify(card)).toMatch(/don’t count/);
    expect(JSON.stringify(card)).toMatch(/by the river/);
    checkCard(card);
  });

  it('A12: facing a bet with another player in, your chance is against both of them', () => {
    const an = analyse(p4(), SK);
    const line = an.read.find((r) => /alone you'd win about/.test(r.text))!;
    const [alone, both] = [...line.text.matchAll(/(\d+)%/g)].map((m) => Number(m[1]));
    expect(both).toBeLessThan(alone);
    const bars = an.read.find((r) => r.visual?.kind === 'bars')!.visual!;
    expect(bars.kind === 'bars' && bars.have).toBe(both);
    // A raise card (raising is a mistake here) prints its worth from the arithmetic it shows.
    const g = an.grade({ kind: 'raise', to: 30 });
    expect(g.verdict).toBe('mistake');
    checkCard(g.card!);
  });

  it('A17: all in – equity to the river, no free-card or later-bet credit', () => {
    const an = analyse(p5(), SK);
    expect(an.read.map((r) => r.text).join(' ')).toMatch(/How often you win by the river/);
    expect(an.think.map((t) => t.text).join(' ')).not.toMatch(/Free cards|Later bets/);
    const g = an.grade({ kind: 'fold' });
    expect(g.verdict).toBe('mistake');
    const card = g.card!;
    expect(card.sections.some((x) => x.heading === 'Later streets')).toBe(false);
    expect(card.sections.find((x) => x.visual?.kind === 'deck')!.caption).toMatch(/counting every river/);
    // A♥K♥ with the nut flush draw and two overcards: about 65% by the river against the shoving range (one card ahead it was ~30%).
    const have = Number(card.flag.sub.match(/have (\d+)%/)![1]);
    expect(have).toBeGreaterThanOrEqual(55);
    checkCard(card);
  });

  it('A17: with everyone else all in, a raise plays like a call (same verdict, no "raise" reasoning)', () => {
    // Hero has 194 behind; UTG shoves its last 50. Raising is legal but nobody can call it.
    const s = run(rigged(0, { 0: 'Ah Kh' }, '9h 5h 2c 7s 3d', [200, 200, 200, 56, 200, 200]), [...PRE, { kind: 'bet', to: 50 }]);
    expect(legalActions(s).canBetOrRaise).toBe(true);
    const an = analyse(s, SK);
    expect(an.grade({ kind: 'raise', to: 150 }).verdict).toBe(an.grade({ kind: 'call' }).verdict);
    expect(an.think.map((t) => t.text).join(' ')).not.toMatch(/Raising to|Free cards|Later bets/);
    // A hand that should fold: the raise card explains it as a call.
    const w = run(rigged(0, { 0: '7c 6c' }, 'Ah Kd 2s 9h 3d', [200, 200, 200, 56, 200, 200]), [...PRE, { kind: 'bet', to: 50 }]);
    const g = analyse(w, SK).grade({ kind: 'raise', to: 150 });
    expect(g.verdict).toBe('mistake');
    expect(g.card!.right).toMatch(/plays like a call/);
    checkCard(g.card!);
  });

  it('WP3/WP7: the close-call threshold is 3 big blinds or 10% of the pot, whichever is more', () => {
    expect(closeCall(2, 6)).toBe(6);
    expect(closeCall(2, 49)).toBe(6);
    expect(closeCall(2, 90)).toBeCloseTo(9, 9);
    expect(closeCall(10000, 50000)).toBe(30000);
  });
});
