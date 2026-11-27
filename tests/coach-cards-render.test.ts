import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { seededRng } from '../src/engine/cards';
import { applyAction, legalActions, nextButton, startHand } from '../src/engine/play/table';
import { chooseBotAction, skillFor } from '../src/engine/play/bots';
import { analyse } from '../src/engine/play/coach';
import type { CoachCard } from '../src/engine/play/coachCard';
import type { Action } from '../src/engine/play/types';
import { CoachCardView } from '../src/ui/CoachCardView';
import { NAMES, act, heroCallsUtgOpen, rigged } from './playHelpers';

const SK = skillFor(3);

/** One card per mistake path: the two mockup spots, an all-in, then random hands. */
function cardsByPath(): Map<string, CoachCard> {
  const out = new Map<string, CoachCard>();
  const add = (c?: CoachCard) => { if (c && !out.has(c.path)) out.set(c.path, c); };
  add(analyse(rigged(3, { 0: 'Qc Qd' }, ''), SK).grade({ kind: 'raise', to: 20 }).card);
  let s0 = heroCallsUtgOpen('9s 8s', 'Ad Qc', 'Qd Jc 3h 2s 2d'); s0 = act(s0, 3, { kind: 'bet', to: 15 });
  add(analyse(s0, SK).grade({ kind: 'call' }).card);
  const rng = seededRng(4242); let stacks = Array(6).fill(200); let button = 0;
  for (let h = 0; h < 300; h++) {
    stacks = stacks.map((x) => (x < 80 ? 200 : x));
    let s = startHand({ handNo: h, button, blinds: { sb: 1, bb: 2 }, stacks, names: NAMES, rng });
    while (s.toAct !== null) {
      const seat = s.toAct; const legal = legalActions(s);
      const a = chooseBotAction(s, seat, legal, seat === 0 ? skillFor(0) : SK, rng);
      if (seat === 0) {
        const tries: Action[] = [a, { kind: 'fold' }, { kind: legal.toCall ? 'call' : 'check' }];
        if (legal.canBetOrRaise) tries.push({ kind: legal.toCall ? 'raise' : 'bet', to: legal.maxTo });
        const an = analyse(s, SK);
        for (const t of tries) add(an.grade(t).card);
      }
      s = applyAction(s, a);
    }
    stacks = s.players.map((p) => p.stack); button = nextButton(button);
  }
  return out;
}

describe('coach cards render', () => {
  const cards = cardsByPath();
  it('draws a card for at least 14 mistake paths, including the postflop ones', () => {
    for (const p of ['call-draw/called-without-odds', 'call-made/called-behind', 'bet-check/checked-missed-bet', 'bet-size/too-big']) expect(cards.has(p)).toBe(true);
    expect(cards.size).toBeGreaterThanOrEqual(14);
  });
  it('every card renders without broken values', () => {
    for (const [path, card] of cards) {
      const html = renderToStaticMarkup(createElement(CoachCardView, { card }));
      expect(html.length, path).toBeGreaterThan(200);
      expect(html, path).not.toMatch(/NaN|undefined|\[object|Infinity/);
    }
  });
  it('the draw card draws all 47 cards and a 100-play grid', () => {
    const html = renderToStaticMarkup(createElement(CoachCardView, { card: cards.get('call-draw/called-without-odds')! }));
    expect(html).toMatch(/aria-label="47 cards, each filled/);
    // 47 deck cells plus the 3 legend swatches.
    expect((html.match(/class="cc-tile d-/g) ?? []).length).toBe(50);
    expect(html).toMatch(/Play it 100 times/);
  });
});

describe('near-certain folds', () => {
  it('an all-in never claims 100% folds when someone still calls', () => {
    let s = rigged(2, { 0: 'Qd Js' }, '');
    s = act(s, 5, { kind: 'fold' });
    const c = analyse(s, skillFor(0)).grade({ kind: 'raise', to: 200 }).card!;
    const sz = c.template === 'preflop-size' ? c : c.size!;
    const whys = sz.sections.flatMap((x) => x.why ?? []);
    const table = whys.find((w) => w.kind === 'table' && w.head[0] === 'Player');
    expect(JSON.stringify(table)).not.toMatch(/"100%/);
    const lines = whys.flatMap((w) => (w.kind === 'math' ? w.lines : []));
    expect(lines.join('\n')).not.toMatch(/= 1\.00/);
  });
});
