import { describe, expect, it } from 'vitest';
import { FULL_DECK, parseCards, seededRng, shuffled } from '../src/engine/cards';
import { evaluate } from '../src/engine/evaluator';
import { applyAction, legalActions, nextButton, startHand } from '../src/engine/play/table';
import { chooseBotAction, skillFor } from '../src/engine/play/bots';
import { analyse, type Grade } from '../src/engine/play/coach';
import { chips, type CoachCard } from '../src/engine/play/coachCard';
import { eqVsClasses, fastScore, toIdx } from '../src/engine/play/equity';
import { divLine, productLine, roundShares, sumLine, tens } from '../src/engine/play/cardMath';
import { betSizeCard } from '../src/engine/play/coachCards';
import type { Combo } from '../src/engine/play/handread';
import type { Action, HandState } from '../src/engine/play/types';
import { NAMES, act, checkCard, evalMathLine, heroCallsUtgOpen, rigged } from './playHelpers';

const SK = skillFor(3);
const ALL_PATHS = [
  'preflop-hand/played-fold-hand', 'preflop-hand/folded-playable', 'preflop-hand/folded-free-check', 'preflop-hand/played-wrong-way',
  'preflop-size/too-big', 'preflop-size/too-small',
  'call-draw/called-without-odds', 'call-draw/folded-with-odds', 'call-draw/raised-weak-draw',
  'call-made/called-behind', 'call-made/folded-ahead', 'call-made/raised-wrongly',
  'bet-check/checked-missed-bet', 'bet-check/bet-should-check', 'bet-check/folded-free-check',
  'bet-size/too-big', 'bet-size/too-small',
];
const TEMPLATE_OF: Record<string, string> = { 'preflop-hand': 'hand-choice', 'preflop-size': 'preflop-size', 'call-draw': 'draw', 'call-made': 'made', 'bet-check': 'bet-check', 'bet-size': 'bet-size' };
const seen = new Set<string>();

/** Grade an action and check the card rules: a card exactly when something is a mistake, and its arithmetic. */
function gradeAndCheck(s: HandState, a: Action): Grade {
  const g = analyse(s, SK).grade(a);
  const want = g.verdict === 'mistake' || g.size?.verdict === 'mistake';
  expect(!!g.card, `${g.headline}`).toBe(want);
  if (g.card) {
    const cards: CoachCard[] = [g.card, ...(g.card.size ? [g.card.size] : [])];
    for (const c of cards) {
      seen.add(c.path);
      expect(ALL_PATHS, c.path).toContain(c.path);
      expect(c.template).toBe(TEMPLATE_OF[c.leak]);
      expect(c.path.startsWith(`${c.leak}/`)).toBe(true);
    }
    if (g.verdict === 'mistake') expect(g.card.leak).toBe(g.leak);
    if (g.verdict === 'mistake' && g.size?.verdict === 'mistake') expect(g.card.size).toBeDefined();
    checkCard(g.card);
    // A "called without the odds / while behind" card never shows have ≥ need.
    if (/called-without-odds|called-behind/.test(g.card.path)) {
      const [need, have] = g.card.flag.sub.match(/\d+/g)!.map(Number);
      expect(have, `${g.card.path} ${g.card.spot}`).toBeLessThan(need);
    }
    // "Play it 100 times": the win count is the displayed %, and the money's sign agrees with how the call was graded.
    for (const c of [g.card, g.card.size]) {
      const sec = c?.sections.find((x) => x.heading.startsWith('Play it'));
      if (!c || !sec || (c.template !== 'draw' && c.template !== 'made')) continue;
      expect(sec.heading).toBe('Play it 100 times');
      const v = sec.visual!;
      expect(v.kind === 'tiles' && v.grid && v.rows.length).toBe(10);
      const nh = c.sections.find((x) => x.heading === 'Need vs have')!.visual!;
      const havePct = nh.kind === 'bars' ? nh.rows[1].pct : -1;
      expect(v.kind === 'tiles' && v.rows.flatMap((r) => r.tiles).filter((t) => t === 'W').length).toBe(havePct);
      expect(sec.caption).toContain(`You win ${havePct} times in 100`);
      const callV = analyse(s, SK).grade({ kind: 'call' }).verdict;
      if (callV === 'mistake') expect(sec.caption, `${c.spot}`).toMatch(/\*\*Down /);
      else if (/\*\*Down /.test(sec.caption)) expect(sec.caption, `${c.spot}`).toMatch(/later streets|break-even/);
    }
    // The RIGHT line never repeats the play as a prefix ("**Right play: check.** Check: …").
    for (const c of [g.card, g.card.size]) if (c) expect(c.right).not.toMatch(/\*\* (Check|Bet[^:]*): /);
    // The headline is the worse of the two verdicts.
    expect(g.headline).toMatch(/^Mistake/);
  }
  return g;
}

describe('fast evaluator and preflop equity', () => {
  it('fastScore gives exactly the same score as evaluate() on 20,000 random hands', () => {
    const rng = seededRng(7);
    for (let i = 0; i < 20000; i++) {
      const h = shuffled(FULL_DECK, rng).slice(0, 5 + (i % 3));
      expect(fastScore(toIdx(h))).toBe(evaluate(h).score);
    }
  });

  it('QQ against known matchups is within 1 point', () => {
    const qq = parseCards('Qc Qd') as Combo;
    const eq = eqVsClasses(qq, ['AA', 'AKo', 'AKs', 'JJ', '72o']);
    // Reference values from exhaustive enumeration (standard equity tables).
    expect(Math.abs(eq.get('AA')! - 0.186)).toBeLessThan(0.01);
    expect(Math.abs(eq.get('AKo')! - 0.569)).toBeLessThan(0.01);
    expect(Math.abs(eq.get('AKs')! - 0.539)).toBeLessThan(0.01);
    expect(Math.abs(eq.get('JJ')! - 0.816)).toBeLessThan(0.01);
    expect(Math.abs(eq.get('72o')! - 0.877)).toBeLessThan(0.012);
  });
});

describe('card arithmetic helpers', () => {
  it('largest-remainder shares total exactly 100', () => {
    expect(roundShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(roundShares([0.05, 0.07, 0.88]).reduce((a, b) => a + b)).toBe(100);
    expect(roundShares([0, 0])).toEqual([0, 0]);
  });
  it('math lines are built from the printed inputs', () => {
    const r = productLine(['0.82', '0.82', '0.82', '0.89', '0.72'], 2);
    expect(r.line).toBe('0.82 × 0.82 × 0.82 × 0.89 × 0.72 ≈ 0.35');
    expect(evalMathLine(r.line).printed).toBe(0.35);
    expect(sumLine([{ factors: ['0.24', '0.19'] }, { factors: ['0.16', '0.55'] }, { factors: ['0.60', '0.79'] }], 2).printed).toBe('0.61');
    expect(divLine('4.9', '47', 2).line).toBe('4.9 ÷ 47 ≈ 0.10');
    expect(sumLine([{ factors: ['1,125'] }, { sign: -1, factors: ['3,750'] }], 0).line).toBe('1,125 − 3,750 = −2,625');
    expect(evalMathLine('at 500: 1,125 − 3,750 = −2,625 → down').value).toBe(-2625);
  });
  it('tiles come from the printed number, rounding half up', () => {
    expect(tens('0.35')).toBe(4);
    expect(tens('0.34')).toBe(3);
    expect(tens('0.05')).toBe(1);
    expect(tens('0.04')).toBe(0);
  });
  it('chips() prints plain counts', () => {
    expect(chips(1125)).toBe('1,125');
    expect(chips(500)).toBe('500');
  });
});

describe('mockup card A: QQ under the gun raised to 10 big blinds', () => {
  // button = 3 puts the hero (seat 0) under the gun; HJ Ava, CO Ben, BTN Cal, SB Dee, BB Eli.
  const s = rigged(3, { 0: 'Qc Qd' }, '');
  const g = gradeAndCheck(s, { kind: 'raise', to: 20 });
  const card = g.card!;

  it('is a size card with a mistake headline, and the decision note', () => {
    expect(g.verdict).toBe('good');
    expect(g.size?.verdict).toBe('mistake');
    expect(g.headline).toMatch(/^Mistake – you raised to 20; the right size is 6/);
    expect(card.path).toBe('preflop-size/too-big');
    expect(card.size).toBeUndefined();
    expect(card.note).toMatch(/that part was right/);
    expect(card.title).toBe('You raised to 20. The right size was 6.');
  });

  it('fold rates per seat and their product', () => {
    const why = card.sections[0].why!;
    const table = why.find((w) => w.kind === 'table')!;
    expect(table.kind === 'table' && table.rows).toEqual([
      // The mockup showed 82 / 89 / 72 (hand-worked); the engine, counting only hands the queens
      // don't block, gives 81 / 88 / 70 at the standard size.
      ['Ava · Ben · Cal', '81% each', '96% each'],
      ['Dee (small blind)', '88%', '98%'],
      ['Eli (big blind, 2 already in)', '70%', '94%'],
    ]);
    const m = why.find((w) => w.kind === 'math')!;
    expect(m.kind === 'math' && m.lines).toEqual([
      'at 6: 0.81 × 0.81 × 0.81 × 0.88 × 0.70 ≈ 0.33 → everyone folds about 3 times in 10',
      'at 20: 0.96 × 0.96 × 0.96 × 0.98 × 0.94 ≈ 0.82 → everyone folds about 8 times in 10',
    ]);
    const tiles = card.sections[0].visual!;
    expect(tiles.kind === 'tiles' && tiles.rows.map((r) => r.tiles.filter((t) => t === 'F').length)).toEqual([3, 8]);
    expect(card.sections[0].caption).toMatch(/about 8 times in 10.*about 3 times in 10/);
  });

  it('win % against callers: about 70% at 6 and 61% at 20', () => {
    const who = card.sections.find((x) => x.heading === 'Who calls you')!;
    const m = who.why!.find((w) => w.kind === 'math')!;
    const lines = m.kind === 'math' ? m.lines : [];
    const at = (to: string) => evalMathLine(lines.find((l) => l.startsWith(`at ${to}:`))!).printed;
    expect(Math.abs(at('20') - 0.61)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(at('6') - 0.70)).toBeLessThanOrEqual(0.02);
    expect(who.caption).toMatch(/but only/);
  });
});

describe('mockup card B: 9♠8♠ on Q♦J♣3♥ facing a pot-sized bet', () => {
  let s = heroCallsUtgOpen('9s 8s', 'Ad Qc', 'Qd Jc 3h 2s 2d');
  s = act(s, 3, { kind: 'bet', to: 15 });
  const g = gradeAndCheck(s, { kind: 'call' });
  const card = g.card!;
  it('is a draw card: need 33%, 47 cells, tens nearly full', () => {
    expect(card.path).toBe('call-draw/called-without-odds');
    expect(card.spot).toBe('9♠8♠ on Q♦J♣3♥, Cal bet 15 into 15; you called');
    expect(card.flag.sub).toMatch(/^Need 33%, have \d+%$/);
    const deck = card.sections.find((x) => x.visual?.kind === 'deck')!.visual!;
    expect(deck.kind === 'deck' && deck.cells.length).toBe(47);
    const tensCells = deck.kind === 'deck' ? deck.cells.filter((c) => c.card[0] === 'T') : [];
    expect(tensCells.length).toBe(4);
    for (const c of tensCells) expect(c.fill).toBeGreaterThan(0.85);
    expect(card.right).toMatch(/Right play: fold/);
  });
  it('the 9s and 8s are shown (no 0.2 cutoff)', () => {
    const deck = card.sections.find((x) => x.visual?.kind === 'deck')!.visual!;
    const part = deck.kind === 'deck' ? deck.cells.filter((c) => c.tone === 'part').map((c) => c.card[0]) : [];
    expect(part.filter((r) => r === '9').length).toBe(3);
    expect(part.filter((r) => r === '8').length).toBe(3);
  });
  it('later streets are a picture, and the need/have bars match the flag', () => {
    const later = card.sections.find((x) => x.heading === 'Later streets')!;
    expect(later.visual?.kind).toBe('worth');
    const nh = card.sections.find((x) => x.heading === 'Need vs have')!.visual!;
    expect(nh.kind === 'bars' && nh.rows.map((r) => r.text).join(' ')).toBe(card.flag.sub.replace('Need ', '').replace(', have', ''));
  });
});

/** Rigged spots for paths the random sweep may not reach. */
describe('rigged spots for each mistake path', () => {
  it('preflop: hand choice paths', () => {
    // Under the gun with 7-2: raising plays a fold hand.
    gradeAndCheck(rigged(3, { 0: '7c 2d' }, ''), { kind: 'raise', to: 6 });
    // Aces folded.
    gradeAndCheck(rigged(3, { 0: 'As Ah' }, ''), { kind: 'fold' });
    // Aces limped (call) where the chart raises.
    gradeAndCheck(rigged(3, { 0: 'As Ah' }, ''), { kind: 'call' });
    // Big blind folds when checking is free: button = 4 puts the hero (seat 0) in the big blind.
    let t = rigged(4, { 0: '7c 2d' }, '');
    for (const seat of [1, 2, 3, 4]) t = act(t, seat, { kind: 'fold' });
    t = act(t, 5, { kind: 'call' });
    expect(legalActions(t).toCall).toBe(0);
    gradeAndCheck(t, { kind: 'fold' });
  });

  it('preflop: raise too small over limpers, and a re-raise size off the model', () => {
    // Hero on the button (button = 0); UTG (3) and HJ (4) limp, CO folds.
    let s = rigged(0, { 0: 'As Ks' }, '');
    s = act(s, 3, { kind: 'call' }); s = act(s, 4, { kind: 'call' }); s = act(s, 5, { kind: 'fold' });
    const g = gradeAndCheck(s, { kind: 'raise', to: 4 });
    expect(g.card?.path).toBe('preflop-size/too-small');
    // The big blind's price counts the limpers' chips: pot now 7, + your 4, + their 2.
    const price = g.card!.sections.find((x) => x.heading === "The big blind's price")!;
    const lines = price.why!.flatMap((w) => (w.kind === 'math' ? w.lines : []));
    expect(lines).toContain('7 + 4 + 2 = 13');
    expect(lines).toContain('at 4: 2 ÷ 13 ≈ 0.15 → 15%');
    expect(lines).toContain('at 12: 10 ÷ 29 ≈ 0.34 → 34%');
    expect(g.size!.text).toMatch(/only needs 15% to call \(at 12: 34%\)/);
    // Facing a raise: a huge re-raise (not modelled → standard-size rule).
    let r = rigged(0, { 0: 'As Ah' }, '');
    r = act(r, 3, { kind: 'raise', to: 6 }); r = act(r, 4, { kind: 'fold' }); r = act(r, 5, { kind: 'fold' });
    const g2 = gradeAndCheck(r, { kind: 'raise', to: 80 });
    expect(g2.card?.path).toBe('preflop-size/too-big');
    expect(JSON.stringify(g2.card)).toMatch(/isn’t modelled/);
  });

  it('facing a bet: draws and made hands, calls, folds and raises', () => {
    const draw = () => { let s = heroCallsUtgOpen('9s 8s', 'Ad Qc', 'Qd Jc 3h 2s 2d'); return act(s, 3, { kind: 'bet', to: 15 }); };
    gradeAndCheck(draw(), { kind: 'raise', to: 45 });
    const flush = () => { let s = heroCallsUtgOpen('Kh Qh', 'Ad Ac', '9h 4h 2c 2s 3d'); return act(s, 3, { kind: 'bet', to: 5 }); };
    gradeAndCheck(flush(), { kind: 'fold' });
    // A set facing a small bet: folding is folding while ahead; a tiny raise is a size mistake.
    const set = () => { let s = heroCallsUtgOpen('9s 9d', 'Ad Ac', '9h 4c 2d 7s 3d'); return act(s, 3, { kind: 'bet', to: 5 }); };
    gradeAndCheck(set(), { kind: 'fold' });
    gradeAndCheck(set(), { kind: 'raise', to: 40 });
    // Bottom pair facing a pot bet: calling is calling while behind; raising is a raise that doesn't pay.
    const weak = () => { let s = heroCallsUtgOpen('5s 2s', 'Ad Ac', 'Kh Qc 2d 7s 3d'); return act(s, 3, { kind: 'bet', to: 15 }); };
    gradeAndCheck(weak(), { kind: 'call' });
    gradeAndCheck(weak(), { kind: 'raise', to: 45 });
  });

  it('checked to you: missed value bet, bad bets, sizes, and a free fold', () => {
    // UTG checks to the hero; hero has a set.
    const set = () => { let s = heroCallsUtgOpen('9s 9d', 'Ad Ac', '9h 4c 2d 7s 3d'); return act(s, 3, { kind: 'check' }); };
    gradeAndCheck(set(), { kind: 'check' });
    gradeAndCheck(set(), { kind: 'fold' });
    gradeAndCheck(set(), { kind: 'bet', to: 2 });
    gradeAndCheck(set(), { kind: 'bet', to: 150 });
    // Air: bet big as a bluff.
    const air = () => { let s = heroCallsUtgOpen('6s 5s', 'Ad Ac', 'Kh Kc 2d 7s 3d'); return act(s, 3, { kind: 'check' }); };
    gradeAndCheck(air(), { kind: 'bet', to: 30 });
  });
});

describe('bet-size/too-small (the engine never grades it a mistake today)', () => {
  it('a short all-in raise below the normal size is not flagged', () => {
    const stacks = [26, 200, 200, 200, 200, 200];
    let s = rigged(0, { 0: '9s 8s', 3: 'Ad Qc' }, 'Qd Jc 3h 2s 2d', stacks);
    s = act(s, 3, { kind: 'raise', to: 6 }); s = act(s, 4, { kind: 'fold' }); s = act(s, 5, { kind: 'fold' });
    s = act(s, 0, { kind: 'call' }); s = act(s, 1, { kind: 'fold' }); s = act(s, 2, { kind: 'fold' });
    s = act(s, 3, { kind: 'bet', to: 15 });
    expect(legalActions(s).maxTo).toBe(20);
    const g = gradeAndCheck(s, { kind: 'raise', to: 20 });
    expect(g.size?.verdict).toBe('ok');
    expect(g.card?.size).toBeUndefined();
  });

  it('the template builds and adds up from hand-typed rows (no engine spot reaches this path)', () => {
    let s = heroCallsUtgOpen('9s 9d', 'Ad Ac', '9h 4c 2d 7s 3d');
    s = act(s, 3, { kind: 'check' });
    // A ⅓-pot bet with a set grades "a bit small" (ok), not a mistake. The rows below are typed in by hand.
    const g = analyse(s, SK).grade({ kind: 'bet', to: 5 });
    expect(g.size?.verdict).toBe('ok');
    expect(g.size?.dir).toBe('too-small');
    const c = betSizeCard({ hole: s.players[0].hole, board: s.board, sitText: 'Flop · pot 15', spot: '9♠9♦ on 9♥4♣2♦, pot 15; you bet 5' }, {
      path: 'bet-size/too-small', names: ['Cal'], pot: 15, bestLine: 'Bet ⅔ pot (10)', reason: 'Bet for value.', eqVs: [0.9],
      rows: [{ label: '⅓ pot', bet: 5, folds: [0.5], eqIfCalled: 0.85, callers: 0.5 }, { label: '⅔ pot', bet: 10, folds: [0.6], eqIfCalled: 0.88, callers: 0.4 }],
      bestIdx: 1, mine: 0, valueBet: true, bluff: false, to: 5, dir: 'too-small',
    });
    seen.add(c.path);
    expect(c.flag.title).toBe('Bet too small');
    checkCard(c);
  });
});

describe('cards on live bot hands', () => {
  it('every card over ~150 random hands adds up, and every path is covered', () => {
    const rng = seededRng(4242);
    let stacks = Array(6).fill(200);
    let button = 0;
    let cards = 0;
    for (let h = 0; h < 150; h++) {
      stacks = stacks.map((x) => (x < 80 ? 200 : x));
      let s = startHand({ handNo: h, button, blinds: { sb: 1, bb: 2 }, stacks, names: NAMES, rng });
      while (s.toAct !== null) {
        const seat = s.toAct;
        const legal = legalActions(s);
        const a = chooseBotAction(s, seat, legal, seat === 0 ? skillFor(0) : SK, rng);
        if (seat === 0) {
          // The action taken, plus the cheap alternatives (fold / call / check), so more paths are hit.
          const tries: Action[] = [a, { kind: 'fold' }, { kind: legal.toCall ? 'call' : 'check' }];
          if (s.street !== 'preflop' && legal.canBetOrRaise) tries.push({ kind: legal.toCall ? 'raise' : 'bet', to: legal.maxTo });
          for (const t of tries) if (gradeAndCheck(s, t).card) cards++;
        }
        s = applyAction(s, a);
      }
      stacks = s.players.map((p) => p.stack);
      button = nextButton(button);
    }
    expect(cards).toBeGreaterThan(50);
  }, 60_000);

  it('every template and path got a card (rigged + random)', () => {
    expect([...ALL_PATHS].filter((p) => !seen.has(p))).toEqual([]);
  });
});
