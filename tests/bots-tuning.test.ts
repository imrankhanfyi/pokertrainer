import { describe, expect, it } from 'vitest';
import { type Card, type HandClass, seededRng } from '../src/engine/cards';
import { getChart } from '../src/engine/preflop';
import { startHand, applyAction, legalActions, nextButton } from '../src/engine/play/table';
import { type Ctx, chooseBotAction, ctxForDecision, ctxForLogged, looseExtras, policy, probOfLogged, skillFor } from '../src/engine/play/bots';
import { rangeOf } from '../src/engine/play/range';
import { ALL_COMBOS, STRENGTH_RANK } from '../src/engine/play/handread';
import type { Pos } from '../src/data/positions';

const NAMES = ['a', 'b', 'c', 'd', 'e', 'f'];
const OPEN_POS = ['UTG', 'HJ', 'CO', 'BTN', 'SB'] as const;

function openCtx(pos: Pos): Ctx {
  return {
    street: 'preflop', board: [], pos, bb: 2, potBefore: 3, toCall: pos === 'SB' ? 1 : 2, streetIn: pos === 'SB' ? 1 : 0,
    currentBet: 2, raises: 0, limpers: 0, callersOfRaise: 0, aggressor: false, myLastTo: 0, betsThisStreet: 1, opponents: 5,
  };
}

describe('loose extras come from just below the chart edge', () => {
  it('every extra hand is stronger than every non-chart hand left out', () => {
    for (const pos of OPEN_POS) {
      const ch = getChart('home6', 'open', pos)!;
      const n = Math.round(skillFor(0).loose * 169);
      const extras = looseExtras('open', pos, ch, n);
      expect(extras.size).toBe(n);
      const worstExtra = Math.max(...[...extras].map((h) => STRENGTH_RANK.get(h)!));
      for (const [h, r] of STRENGTH_RANK) {
        if (ch.raise.has(h) || ch.call.has(h) || extras.has(h)) continue;
        expect(r, `${pos}: ${h} left out but an extra ranks ${worstExtra}`).toBeGreaterThan(worstExtra);
      }
    }
  });

  it('a level-0 bot plays near-chart hands like ATo/KJo before junk like J3o or 72o', () => {
    const sk = skillFor(0);
    const ch = getChart('home6', 'open', 'UTG')!;
    let tested = 0;
    for (const hc of ['ATo', 'KJo', '55'] as HandClass[]) {
      if (ch.raise.has(hc) || ch.call.has(hc)) continue;
      expect(policy(openCtx('UTG'), ['As', 'Kd'] as [Card, Card], sk, hc).fold, hc).toBeLessThan(1);
      tested++;
    }
    expect(tested).toBeGreaterThan(0);
    for (const hc of ['J3o', '72o', 'T2s'] as HandClass[]) expect(policy(openCtx('UTG'), ['As', 'Kd'] as [Card, Card], sk, hc).fold, hc).toBe(1);
  });
});

describe('skill levels', () => {
  it('level 7 is unchanged', () => {
    const s = skillFor(7);
    expect(s).toMatchObject({ level: 7, loose: 0, limp: 0, sticky: 0, aggression: 1.25, bigRaise: 0.03 });
    expect(s.station).toBeCloseTo(0.05, 12);
  });

  it('levels run from calling station (0) to tough (7) without reversing', () => {
    for (let l = 1; l <= 7; l++) {
      const a = skillFor(l - 1), b = skillFor(l);
      expect(b.loose).toBeLessThanOrEqual(a.loose);
      expect(b.limp).toBeLessThanOrEqual(a.limp);
      expect(b.station).toBeLessThanOrEqual(a.station);
      expect(b.sticky).toBeLessThanOrEqual(a.sticky);
      expect(b.aggression).toBeGreaterThanOrEqual(a.aggression);
    }
    expect(skillFor(0).station).toBeLessThanOrEqual(0.6); // formulas in bots.ts assume station ≤ 0.6
  });
});

describe('policy and replay (seeded table)', () => {
  it('every distribution is valid, forced calls replay as call + raise share, the real hand is never ruled out', () => {
    const rng = seededRng(2024);
    let forced = 0, checked = 0;
    for (const level of [0, 1, 4, 7]) {
      const sk = skillFor(level);
      // Short stacks make all-in calls (raising illegal) common.
      let stacks = [200, 24, 200, 40, 120, 60];
      let button = 0;
      for (let h = 0; h < 60; h++) {
        stacks = stacks.map((x, i) => (x < 15 ? [200, 24, 200, 40, 120, 60][i] : x));
        let s = startHand({ handNo: h, button, blinds: { sb: 1, bb: 2 }, stacks, names: NAMES, rng });
        while (s.toAct !== null) {
          const seat = s.toAct;
          const legal = legalActions(s);
          const ctxD = ctxForDecision(s, seat);
          expect(ctxD.canRaise !== false).toBe(legal.canBetOrRaise);
          const d = policy(ctxD, s.players[seat].hole, sk);
          for (const v of [d.fold, d.passive, d.aggressive]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
          expect(d.fold + d.passive + d.aggressive).toBeCloseTo(1, 9);
          // A sample of other hands in the same spot.
          for (let k = 0; k < 20; k++) {
            const o = policy(ctxD, ALL_COMBOS[Math.floor(rng() * ALL_COMBOS.length)].c, sk);
            expect(Math.min(o.fold, o.passive, o.aggressive)).toBeGreaterThanOrEqual(0);
            expect(o.fold + o.passive + o.aggressive).toBeCloseTo(1, 9);
          }
          const a = chooseBotAction(s, seat, legal, sk, rng);
          s = applyAction(s, a);
          const idx = s.log.length - 1;
          const la = s.log[idx];
          const p = probOfLogged(ctxForLogged(s.log, idx, 2), la, s.players[seat].hole, sk);
          expect(p).toBeGreaterThan(0);
          if (la.kind === 'call') {
            expect(ctxForLogged(s.log, idx, 2).canRaise !== false).toBe(legal.canBetOrRaise);
            if (!legal.canBetOrRaise) { forced++; expect(p).toBeCloseTo(d.passive + d.aggressive, 12); }
            else expect(p).toBeCloseTo(d.passive, 12);
          }
          if (la.street !== 'preflop' && checked < 400) {
            const r = rangeOf(s, seat, la.board, sk);
            const hole = s.players[seat].hole;
            const i = ALL_COMBOS.findIndex(({ c }) => c.includes(hole[0]) && c.includes(hole[1]));
            expect(r.w[i]).toBeGreaterThan(0);
            checked++;
          }
        }
        stacks = s.players.map((x) => x.stack);
        button = nextButton(button);
      }
    }
    expect(forced).toBeGreaterThan(5);
  }, 60_000);

  it('level 0 plays more hands than level 7', () => {
    const vpip = (level: number) => {
      const rng = seededRng(5);
      const sk = skillFor(level);
      let n = 0, button = 0;
      const H = 300;
      for (let h = 0; h < H; h++) {
        let s = startHand({ handNo: h, button, blinds: { sb: 1, bb: 2 }, stacks: Array(6).fill(200), names: NAMES, rng });
        const v = new Set<number>();
        while (s.toAct !== null) {
          const a = chooseBotAction(s, s.toAct, legalActions(s), sk, rng);
          if (s.street === 'preflop' && (a.kind === 'call' || a.kind === 'raise')) v.add(s.toAct);
          s = applyAction(s, a);
        }
        n += v.size;
        button = nextButton(button);
      }
      return n / (H * 6);
    };
    const lo = vpip(0), hi = vpip(7);
    expect(lo).toBeGreaterThan(0.33);
    expect(lo).toBeLessThan(0.47);
    expect(hi).toBeLessThan(0.23);
  });
});
