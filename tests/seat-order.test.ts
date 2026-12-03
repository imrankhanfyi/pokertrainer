import { describe, expect, it } from 'vitest';
import { seededRng } from '../src/engine/cards';
import { analyse } from '../src/engine/play/coach';
import { chooseBotAction, skillFor } from '../src/engine/play/bots';
import { actingAfter, myOrderFact, seatLabel, seatLongLabel, seatOrder } from '../src/engine/play/seatOrder';
import { applyAction, legalActions, nextButton, startHand } from '../src/engine/play/table';
import type { Action, HandState } from '../src/engine/play/types';
import type { CoachCard } from '../src/engine/play/coachCard';
import { NAMES, act, rigged } from './playHelpers';

const SK = skillFor(3);
const num = (s: HandState, seat: number) => { const o = seatOrder(s, seat); return o.kind === 'num' ? `${o.n}/${o.of}` : o.kind; };

describe('seat order number', () => {
  it('preflop: every seat, UTG 1/6 … BB 6/6 (button = seat 0)', () => {
    const s = rigged(0, {}, '');
    expect([3, 4, 5, 0, 1, 2].map((seat) => num(s, seat))).toEqual(['1/6', '2/6', '3/6', '4/6', '5/6', '6/6']);
    expect(seatLabel(s, 5)).toBe('CO · 3/6');
    expect(seatLongLabel(s, 5)).toBe('Cutoff · 3/6');
    expect(myOrderFact(s, 0)).toBe('4/6 before the flop');
  });

  it('preflop folds do not change the preflop number', () => {
    let s = rigged(0, {}, '');
    s = act(s, 3, { kind: 'fold' });
    expect(num(s, 5)).toBe('3/6');
    expect(seatLabel(s, 3)).toBe('UTG');
  });

  it('after the flop: counts only the players in at the start of the street', () => {
    const s = (() => {
      let x = rigged(0, {}, '');
      x = act(x, 3, { kind: 'raise', to: 6 });
      x = act(x, 4, { kind: 'fold' }); x = act(x, 5, { kind: 'fold' });
      x = act(x, 0, { kind: 'call' }); x = act(x, 1, { kind: 'fold' }); x = act(x, 2, { kind: 'fold' });
      return x;
    })();
    expect(s.street).toBe('flop');
    expect(num(s, 3)).toBe('1/2');
    expect(num(s, 0)).toBe('2/2');
    expect(seatOrder(s, 4)).toEqual({ kind: 'folded' });
    expect(seatLabel(s, 4)).toBe('HJ');
    expect(myOrderFact(s, 0)).toBe('4/6 before the flop; 2/2 on the flop');
  });

  it('is fixed while players fold during the street', () => {
    let s = rigged(0, {}, '');
    s = act(s, 3, { kind: 'raise', to: 6 });
    s = act(s, 4, { kind: 'call' }); s = act(s, 5, { kind: 'fold' });
    s = act(s, 0, { kind: 'call' }); s = act(s, 1, { kind: 'fold' }); s = act(s, 2, { kind: 'fold' });
    expect(s.street).toBe('flop');
    expect([3, 4, 0].map((seat) => num(s, seat))).toEqual(['1/3', '2/3', '3/3']);
    s = act(s, 3, { kind: 'bet', to: 10 });
    expect(actingAfter(s, 3)).toBe(2);
    s = act(s, 4, { kind: 'fold' });
    // HJ folded mid-street: the others keep 1/3 and 3/3; only "players still to act" shrinks.
    expect(num(s, 3)).toBe('1/3');
    expect(num(s, 0)).toBe('3/3');
    expect(seatOrder(s, 4)).toEqual({ kind: 'folded' });
    expect(actingAfter(s, 3)).toBe(1);
  });

  it('an all-in player shows "all in" and is not counted', () => {
    let s = rigged(0, {}, '', [200, 200, 200, 200, 6, 200]);
    s = act(s, 3, { kind: 'raise', to: 6 });
    s = act(s, 4, { kind: 'call' }); s = act(s, 5, { kind: 'fold' });
    s = act(s, 0, { kind: 'call' }); s = act(s, 1, { kind: 'fold' }); s = act(s, 2, { kind: 'fold' });
    expect(s.street).toBe('flop');
    expect(seatOrder(s, 4)).toEqual({ kind: 'allin' });
    expect(seatLabel(s, 4)).toBe('HJ · all in');
    expect([3, 0].map((seat) => num(s, seat))).toEqual(['1/2', '2/2']);
    expect(actingAfter(s, 3)).toBe(1);
  });
});

describe('the "Your seat" line on every card template', () => {
  it('a preflop card after a raise says someone raised', () => {
    let s = rigged(0, { 0: 'As Ad' }, '');
    s = act(s, 3, { kind: 'raise', to: 6 });
    s = act(s, 4, { kind: 'fold' }); s = act(s, 5, { kind: 'fold' });
    const c = analyse(s, SK).grade({ kind: 'fold' }).card!;
    expect(c.template).toBe('hand-choice');
    expect(c.seat?.facts).toBe('Button · 4/6 before the flop – 2 players act after you; after the flop you act last.');
    expect(c.seat?.meaning).toMatch(/^Someone raised before you/);
  });

  it('a preflop card with nobody raised gives the more-players-behind sentence', () => {
    let s = rigged(0, { 0: '7s 2d' }, '');
    s = act(s, 3, { kind: 'fold' }); s = act(s, 4, { kind: 'fold' }); s = act(s, 5, { kind: 'fold' });
    const c = analyse(s, SK).grade({ kind: 'raise', to: 6 }).card!;
    expect(c.seat?.facts).toMatch(/^Button · 1\/6 before the flop|^Button · 4\/6 before the flop/);
    expect(c.seat?.meaning).toMatch(/^The more players still to act after you/);
  });

  it('all six templates carry the seat line, with the sentence that matches the case (random hands)', () => {
    const rng = seededRng(777);
    const byTemplate = new Map<string, number>();
    let stacks = Array(6).fill(200);
    let button = 0;
    const check = (s: HandState, c: CoachCard) => {
      byTemplate.set(c.template, (byTemplate.get(c.template) ?? 0) + 1);
      expect(c.seat, `${c.path} ${c.spot}`).toBeDefined();
      const o = seatOrder(s, 0);
      expect(o.kind).toBe('num');
      if (o.kind !== 'num') return;
      expect(c.seat!.facts).toContain(`${o.n}/${o.of}`);
      expect(c.seat!.facts).toMatch(s.street === 'preflop' ? /before the flop/ : new RegExp(`on the ${s.street}`));
      const after = actingAfter(s, 0);
      const m = c.seat!.meaning;
      if (c.template === 'hand-choice' || c.template === 'preflop-size') {
        const raised = s.log.some((a) => a.street === 'preflop' && a.kind === 'raise');
        expect(m).toMatch(raised ? /^Someone raised before you/ : /^The more players still to act/);
      } else if (c.template === 'draw' || c.template === 'made') {
        if (after > 0) expect(m).toMatch(/still acts? after you – a call isn’t the last word/); else expect(m).toBeUndefined();
      } else if (c.template === 'bet-check') {
        if (after === 0) expect(m).toMatch(/^Nobody acts after you, so checking ends the betting/);
        else if (c.spot.includes('first to act')) expect(m).toMatch(/^Checking hands the choice to the/);
        else expect(m).toBeUndefined();
      } else {
        // bet-size: built from the facing-bet or the checked-to base.
        expect(m === undefined || /./.test(m)).toBe(true);
      }
    };
    // A preflop size card (the hand is right, the raise size is off): Hero under the gun with QQ raises to 20.
    const sz = analyse(rigged(3, { 0: 'Qc Qd' }, ''), SK).grade({ kind: 'raise', to: 20 }).card!;
    expect(sz.template).toBe('preflop-size');
    check(rigged(3, { 0: 'Qc Qd' }, ''), sz);
    for (let h = 0; h < 150; h++) {
      stacks = stacks.map((x) => (x < 80 ? 200 : x));
      let s = startHand({ handNo: h, button, blinds: { sb: 1, bb: 2 }, stacks, names: NAMES, rng });
      while (s.toAct !== null) {
        const seat = s.toAct;
        const legal = legalActions(s);
        const a = chooseBotAction(s, seat, legal, seat === 0 ? skillFor(0) : SK, rng);
        if (seat === 0) {
          const tries: Action[] = [a, { kind: 'fold' }, { kind: legal.toCall ? 'call' : 'check' }];
          if (s.street !== 'preflop' && legal.canBetOrRaise) tries.push({ kind: legal.toCall ? 'raise' : 'bet', to: legal.maxTo });
          for (const t of tries) {
            const g = analyse(s, SK).grade(t);
            for (const c of [g.card, g.card?.size]) if (c) check(s, c);
          }
        }
        s = applyAction(s, a);
      }
      stacks = s.players.map((p) => p.stack);
      button = nextButton(button);
    }
    expect([...byTemplate.keys()].sort()).toEqual(['bet-check', 'bet-size', 'draw', 'hand-choice', 'made', 'preflop-size']);
  }, 60_000);
});
