/** Shared helpers for Play-mode coach tests (not a test file itself). */
import { expect } from 'vitest';
import { type Card, FULL_DECK, parseCards, seededRng } from '../src/engine/cards';
import { applyAction, startHand } from '../src/engine/play/table';
import type { Action, HandState } from '../src/engine/play/types';
import type { CoachCard, WhyBlock } from '../src/engine/play/coachCard';

export const NAMES = ['You', 'Ava', 'Ben', 'Cal', 'Dee', 'Eli'];

/** Rigged hand: `holes[seat]` as "As Kd", then the board, then the rest of the deck. */
export function rigged(button: number, holes: Record<number, string>, board: string, stacks = Array(6).fill(200), blinds = { sb: 1, bb: 2 }): HandState {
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
  return startHand({ handNo: 1, button, blinds, stacks, names: NAMES, rng: seededRng(1), deck });
}

export function act(s: HandState, seat: number, a: Action): HandState {
  expect(s.toAct).toBe(seat);
  return applyAction(s, a);
}

/** Hero (seat 0) on the button: UTG = 3, HJ = 4, CO = 5, SB = 1, BB = 2. Flop, UTG to act; pot 15. */
export function heroCallsUtgOpen(heroCards: string, utgCards: string, board: string): HandState {
  let s = rigged(0, { 0: heroCards, 3: utgCards }, board);
  s = act(s, 3, { kind: 'raise', to: 6 });
  s = act(s, 4, { kind: 'fold' });
  s = act(s, 5, { kind: 'fold' });
  s = act(s, 0, { kind: 'call' });
  s = act(s, 1, { kind: 'fold' });
  s = act(s, 2, { kind: 'fold' });
  return s;
}

// ------------------------------------------------------------------ card arithmetic checks
const n = (t: string) => Number(t.replace(/,/g, '').replace(/−/g, '-'));
const decimals = (t: string) => (t.includes('.') ? t.split('.')[1].length : 0);

/**
 * Re-evaluate one math line: "[label: ]a × b + c × d − e ≈ r[ → tail]". Returns the computed
 * value, the printed result and the tolerance (half a unit of r's last digit).
 */
export function evalMathLine(line: string): { value: number; printed: number; tol: number } {
  const head = line.split(' → ')[0];
  const m = head.match(/^(.*) (?:=|≈) (−?[\d,]+(?:\.\d+)?)$/);
  if (!m) throw new Error(`math line not parseable: ${line}`);
  let expr = m[1];
  const colon = expr.lastIndexOf(': ');
  if (colon >= 0) expr = expr.slice(colon + 2);
  const toks = expr.trim().split(/\s+/);
  // Sum of products/quotients, left to right inside each term.
  let total = 0, term = NaN, sign = 1, op = '';
  for (const t of toks) {
    if (t === '+' || t === '−') { total += sign * term; sign = t === '+' ? 1 : -1; term = NaN; op = ''; continue; }
    if (t === '×' || t === '÷') { op = t; continue; }
    if (!/^−?[\d,]+(\.\d+)?$/.test(t)) throw new Error(`bad token "${t}" in: ${line}`);
    const v = n(t);
    term = Number.isNaN(term) ? v : op === '×' ? term * v : term / v;
  }
  total += sign * term;
  return { value: total, printed: n(m[2]), tol: 0.5 * 10 ** -decimals(m[2]) + 1e-9 };
}

/** Every arithmetic rule from the spec's Acceptance section, for one card (and its size card). */
export function checkCard(card: CoachCard): void {
  const where = `${card.path}: ${card.spot}`;
  expect(card.flag.title.length, where).toBeGreaterThan(3);
  expect(card.flag.title.length, where).toBeLessThanOrEqual(32);
  expect(card.flag.sub.length, where).toBeLessThanOrEqual(48);
  expect(card.title.length, where).toBeLessThanOrEqual(90);
  expect(card.right, where).toMatch(/\*\*Right (play|size)/);
  expect(card.spot.length, where).toBeGreaterThan(8);
  expect(card.sections.length, where).toBeGreaterThan(0);
  const whys: WhyBlock[] = [];
  for (const sec of card.sections) {
    expect(sec.caption.length, where).toBeGreaterThan(5);
    expect(sec.caption, where).not.toMatch(/undefined|NaN|\d+(\.\d+)?bb\b/);
    whys.push(...(sec.why ?? []));
    const v = sec.visual;
    if (!v) continue;
    if (v.kind === 'stack') for (const r of v.rows) expect(r.parts.reduce((a, p) => a + p.pct, 0), `${where} stack ${r.label}`).toBe(100);
    if (v.kind === 'tiles') for (const r of v.rows) expect(r.tiles.length, where).toBe(10);
    if (v.kind === 'deck') {
      expect(v.cells.length, where).toBe(52 - card.sit.hole.length - card.sit.board.length);
      for (const c of v.cells) { expect(c.fill).toBeGreaterThanOrEqual(0); expect(c.fill).toBeLessThanOrEqual(1); }
    }
    if (v.kind === 'bars') for (const r of v.rows) { expect(r.pct).toBeGreaterThanOrEqual(0); expect(r.pct).toBeLessThanOrEqual(100); }
    if (v.kind === 'ladder' && card.template === 'made') expect(v.rows.reduce((a, r) => a + r.pct, 0), where).toBe(100);
    if (v.kind === 'worth') for (const r of v.rows) expect(Number.isFinite(r.value), where).toBe(true);
  }
  for (const w of whys) {
    if (w.kind === 'table') {
      for (const col of w.shares ?? []) expect(w.rows.reduce((a, r) => a + n(r[col].replace('%', '')), 0), `${where} table col ${col}`).toBe(100);
      for (const r of w.rows) expect(r.length, where).toBe(w.head.length);
    }
    if (w.kind === 'math') {
      expect(w.lines.length, where).toBeGreaterThan(0);
      for (const line of w.lines) {
        const e = evalMathLine(line);
        expect(Math.abs(e.value - e.printed), `${where} math: ${line}`).toBeLessThanOrEqual(e.tol);
      }
    }
    if (w.kind === 'p' || w.kind === 'fine') expect(w.text, where).not.toMatch(/undefined|NaN/);
  }
  if (card.size) { expect(card.size.size, where).toBeUndefined(); checkCard(card.size); }
}
