/**
 * Fast hand reading shared by the bots, the range tracker and the coach.
 * Everything here is cheap enough to run on all 1,326 starting hands per action.
 */
import { type Card, type HandClass, SUITS, ALL_CLASSES, rankValue, suitOf } from '../cards';
import { evaluate, Category } from '../evaluator';

export type Kind = 'strong' | 'medium' | 'draw' | 'weak';

const bit = (r: number) => (r === 14 ? (1 << 14) | (1 << 1) : 1 << r);
const maskOf = (cards: readonly Card[]) => cards.reduce((m, c) => m | bit(rankValue(c)), 0);
function hasStraight(mask: number): boolean {
  for (let lo = 1; lo <= 10; lo++) {
    const need = 0b11111 << lo;
    if ((mask & need) === need) return true;
  }
  return false;
}

/** Ranks (2..14) that would give `hole`+`board` a straight it doesn't already have, using a hole card. */
export function straightOutRanks(hole: readonly Card[], board: readonly Card[]): number[] {
  const all = maskOf([...hole, ...board]), b = maskOf(board);
  if (hasStraight(all)) return [];
  const out: number[] = [];
  for (let r = 2; r <= 14; r++) if (hasStraight(all | bit(r)) && !hasStraight(b | bit(r))) out.push(r);
  return out;
}

/** Four to a flush with at least one hole card of that suit (and a card still to come). */
export function flushDrawSuit(hole: readonly Card[], board: readonly Card[]): string | null {
  if (board.length >= 5) return null;
  for (const s of SUITS) {
    if (!hole.some((h) => suitOf(h) === s)) continue;
    const n = [...hole, ...board].filter((c) => suitOf(c) === s).length;
    if (n === 4) return s;
  }
  return null;
}

export interface DrawInfo { flush: boolean; straightRanks: number; name: string }
export function drawInfo(hole: readonly Card[], board: readonly Card[]): DrawInfo {
  if (board.length >= 5) return { flush: false, straightRanks: 0, name: '' };
  const flush = !!flushDrawSuit(hole, board);
  const sr = straightOutRanks(hole, board).length;
  const parts = [flush && 'flush draw', sr >= 2 ? 'open-ended straight draw' : sr === 1 ? 'gutshot straight draw' : ''].filter(Boolean);
  return { flush, straightRanks: sr, name: parts.join(' + ') };
}

/** True when the player's own cards play: a pocket pair, a hole card pairing the board, or a straight/flush that isn't just the board. */
export function hasOwnHand(hole: readonly Card[], board: readonly Card[]): boolean {
  const hr = hole.map(rankValue);
  if (hr[0] === hr[1]) return true;
  const br = board.map(rankValue);
  if (hr.some((r) => br.includes(r))) return true;
  if (board.length < 3) return false;
  const v = evaluate([...hole, ...board]);
  if (v.category < Category.Straight) return false;
  return board.length < 5 || v.score > evaluate(board).score;
}

/**
 * The bots' (and the coach's) four-way read of a hand on a board:
 *   strong – two pair or better using your cards, an overpair, or top pair with a good kicker (T+)
 *   medium – top pair weak kicker, second pair, a pocket pair between the top two board cards, or a pair plus a draw
 *   draw   – flush draw or open-ended straight draw without a pair
 *   weak   – everything else (small pairs, gutshots, nothing)
 */
export function classify(hole: readonly Card[], board: readonly Card[]): Kind {
  const v = evaluate([...hole, ...board]);
  const br = board.map(rankValue).sort((a, b) => b - a);
  const distinct = [...new Set(br)];
  const top = distinct[0], second = distinct[1] ?? 0;
  const hr = hole.map(rankValue);
  const pocket = hr[0] === hr[1];
  const matches = [...new Set(hr.filter((r) => br.includes(r)))];
  if (v.category >= Category.Straight) return hasOwnHand(hole, board) ? 'strong' : 'weak';
  if (v.category >= Category.Trips) return matches.length || pocket ? 'strong' : 'weak';
  if (v.category === Category.TwoPair && matches.length === 2) return 'strong';
  const d = drawInfo(hole, board);
  const bigDraw = d.flush || d.straightRanks >= 2;
  if (pocket) {
    if (hr[0] > top) return 'strong';
    if (hr[0] > second) return 'medium';
    return bigDraw ? 'medium' : 'weak';
  }
  if (matches.length) {
    const m = Math.max(...matches);
    if (m === top) return (hr.find((r) => r !== m) ?? 0) >= 10 ? 'strong' : 'medium';
    if (m === second) return 'medium';
    return bigDraw ? 'medium' : 'weak';
  }
  return bigDraw ? 'draw' : 'weak';
}

// ---------- combos ----------
export type Combo = [Card, Card];

export function combosOf(hc: HandClass): Combo[] {
  const a = hc[0], b = hc[1], out: Combo[] = [];
  const S = [...SUITS];
  if (hc.length === 2) { for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) out.push([`${a}${S[i]}` as Card, `${a}${S[j]}` as Card]); }
  else if (hc[2] === 's') for (const s of S) out.push([`${a}${s}` as Card, `${b}${s}` as Card]);
  else for (const s1 of S) for (const s2 of S) if (s1 !== s2) out.push([`${a}${s1}` as Card, `${b}${s2}` as Card]);
  return out;
}

export const ALL_COMBOS: { c: Combo; hc: HandClass }[] = ALL_CLASSES.flatMap((hc) => combosOf(hc).map((c) => ({ c, hc })));

/**
 * Preflop strength order of the 169 classes (best first). A fixed, hand-made-free order:
 * a Chen-style score, which tracks "equity vs a random hand" closely enough to decide
 * which hands a player keeps when a raise gets bigger.
 */
function chen(hc: HandClass): number {
  const pts = (r: number) => (r === 14 ? 10 : r === 13 ? 8 : r === 12 ? 7 : r === 11 ? 6 : r / 2);
  const r1 = rankValue(hc[0] as Card), r2 = rankValue(hc[1] as Card);
  if (hc.length === 2) return Math.max(5, pts(r1) * 2) + r1 / 100;
  let s = pts(r1);
  if (hc[2] === 's') s += 2;
  const gap = r1 - r2 - 1;
  s -= gap === 0 ? 0 : gap === 1 ? 1 : gap === 2 ? 2 : gap === 3 ? 4 : 5;
  if (gap <= 1 && r1 < 12) s += 1;
  return s + r1 / 100 + r2 / 1000;
}
export const STRENGTH_ORDER: HandClass[] = [...ALL_CLASSES].sort((a, b) => chen(b) - chen(a));
export const STRENGTH_RANK = new Map(STRENGTH_ORDER.map((h, i) => [h, i]));
/** Share of all starting hands at least this good (0 = best). */
export function topShare(hc: HandClass): number {
  let combos = 0;
  for (const h of STRENGTH_ORDER) { if (h === hc) break; combos += h.length === 2 ? 6 : h[2] === 's' ? 4 : 12; }
  return combos / 1326;
}
