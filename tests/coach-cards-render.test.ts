import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { seededRng } from '../src/engine/cards';
import { applyAction, legalActions, nextButton, startHand } from '../src/engine/play/table';
import { chooseBotAction, skillFor } from '../src/engine/play/bots';
import { analyse } from '../src/engine/play/coach';
import type { CoachCard } from '../src/engine/play/coachCard';
import type { Action } from '../src/engine/play/types';
import { CoachCardView, SitStrip } from '../src/ui/CoachCardView';
import { CoachSheet } from '../src/ui/CoachFlag';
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
  it('WP6.1: at most one equation line shows per section; the rest sits behind "Show the working"', () => {
    let anyWork = false;
    for (const [path, card] of cards) {
      const html = renderToStaticMarkup(createElement(CoachCardView, { card }));
      const visible = html.replace(/<details class="cc-work">[\s\S]*?<\/details>/g, '');
      const sections = (html.match(/<section/g) ?? []).length;
      expect((visible.match(/class="math"/g) ?? []).length, path).toBeLessThanOrEqual(sections);
      if (html.includes('Show the working')) anyWork = true;
    }
    expect(anyWork).toBe(true);
  });
  it('WP6.2: a "best" row that ties your choice says close', () => {
    const card = { ...cards.values().next().value!, sections: [{ heading: 'h', caption: 'c', visual: { kind: 'worth' as const, rows: [
      { label: 'Check', value: 3, text: '+3', mine: true }, { label: 'Bet 4', value: 3, text: '+3', best: true }, { label: 'Bet 8', value: 1, text: '+1' }] } }] };
    const html = renderToStaticMarkup(createElement(CoachCardView, { card }));
    expect(html).toContain('best · close');
    const clear = { ...card, sections: [{ ...card.sections[0], visual: { kind: 'worth' as const, rows: [{ label: 'Check', value: 3, text: '+3', mine: true }, { label: 'Bet 4', value: 5, text: '+5', best: true }] } }] };
    expect(renderToStaticMarkup(createElement(CoachCardView, { card: clear }))).not.toContain('close');
  });
  it('WP6.3: no card says "<chips> bet" or "<chips> raise" as a noun', () => {
    for (const [path, card] of cards) {
      const text = renderToStaticMarkup(createElement(CoachCardView, { card })).replace(/<[^>]*>/g, ' ');
      expect(text, path).not.toMatch(/\d[\d,]* (bet|raise)s?\b/);
    }
  });
  it('WP6.5: the chart heading shows the chart, and the Right play box does not repeat the rule', () => {
    const hc = [...cards.values()].filter((c) => c.sections.some((s) => s.visual?.kind === 'chart'));
    expect(hc.length).toBeGreaterThan(0);
    for (const card of hc) {
      const html = renderToStaticMarkup(createElement(CoachCardView, { card }));
      expect(html).toContain('grid13');
      const cap = card.sections.find((s) => s.visual?.kind === 'chart')!.caption;
      expect(card.right.includes(cap)).toBe(false);
    }
  });
  it('WP6.7: the sheet header carries your cards, the board and the pot', () => {
    const card = [...cards.values()].find((c) => c.sit.board.length >= 3 && c.sit.pot !== undefined)!;
    expect(card).toBeTruthy();
    const html = renderToStaticMarkup(createElement(CoachSheet, { head: 'x', strip: createElement(SitStrip, { card }), onClose: () => {}, children: 'body' }));
    const head = html.slice(html.indexOf('cc-sheet-head'), html.indexOf('cc-sheet-body'));
    expect(head).toContain('cc-strip');
    expect((head.match(/class="pcard/g) ?? []).length).toBe(2 + card.sit.board.length);
    expect(head).toMatch(/Pot \d/);
  });
  it('WP6.4: the tag names what happened and what the hand is', () => {
    for (const [path, card] of cards) {
      if (card.template === 'draw' || card.template === 'made') {
        const w = path.split('/')[1];
        expect(card.chip, path).toMatch(w.startsWith('called') ? /Calling/ : w.startsWith('folded') ? /Folding/ : /Raising/);
      }
    }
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
