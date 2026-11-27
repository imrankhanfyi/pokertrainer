/**
 * Fast equity for the coach.
 *
 * `fastScore` is a bitmask 7-card evaluator that returns exactly the same score as
 * `evaluate()` in ../evaluator (tests/coach-cards.test.ts checks this on random hands),
 * about 10× faster. It is used where the coach needs many showdowns.
 *
 * `eqVsClasses` gives the hero's all-in equity against each villain hand class, before
 * the flop. Every combo of a class is a suit-relabelling of every other, so the value
 * for (hero combo, villain class) is the same for any hero combo of one class: the cache
 * is keyed by (hero class, villain class).
 *
 * Accuracy: EQ_DEALS boards per hero, shared by every villain class; for each class a
 * random unblocked combo is drawn per board and the board is skipped if they collide
 * (rejection keeps the sample unbiased). About 81% of boards survive, so each class gets
 * ~9,700 showdowns: a 95% interval of ±1 point at worst (p = 0.5).
 */
import { type Card, type HandClass, RANKS, SUITS, classOf, seededRng } from '../cards';
import { type Combo, combosOf } from './handread';

// ------------------------------------------------------------------ fast evaluator
const cardIndex = (c: Card) => RANKS.indexOf(c[0] as never) * 4 + SUITS.indexOf(c[1] as never);
export const toIdx = (cs: readonly Card[]): number[] => cs.map(cardIndex);

/** Straight top (rank value 5..14) for a 13-bit rank mask (bit i = rank value i+2), or 0. */
const STRAIGHT_TOP = new Uint8Array(8192);
for (let m = 0; m < 8192; m++) {
  let top = 0;
  for (let hi = 12; hi >= 4; hi--) {
    const need = 0b11111 << (hi - 4);
    if ((m & need) === need) { top = hi + 2; break; }
  }
  if (!top && (m & 0b1000000001111) === 0b1000000001111) top = 5;
  STRAIGHT_TOP[m] = top;
}

const counts = new Uint8Array(13);
const suitMask = new Uint16Array(4);
const suitCount = new Uint8Array(4);

/** Same scale as evaluate(): category, then five kickers, base 15. */
function pack(cat: number, k0 = 0, k1 = 0, k2 = 0, k3 = 0, k4 = 0): number {
  return ((((cat * 15 + k0) * 15 + k1) * 15 + k2) * 15 + k3) * 15 + k4;
}

/** Score of 5–7 cards given as indexes (rank*4 + suit). Higher is better; equal = split. */
export function fastScore(cards: ArrayLike<number>, n = cards.length): number {
  counts.fill(0); suitMask.fill(0); suitCount.fill(0);
  let rankMask = 0;
  for (let i = 0; i < n; i++) {
    const c = cards[i], r = c >> 2, s = c & 3;
    counts[r]++; suitMask[s] |= 1 << r; suitCount[s]++; rankMask |= 1 << r;
  }
  let flush = -1;
  for (let s = 0; s < 4; s++) if (suitCount[s] >= 5) flush = s;
  if (flush >= 0) {
    const sf = STRAIGHT_TOP[suitMask[flush]];
    if (sf) return pack(8, sf);
  }
  let quad = -1, trip1 = -1, trip2 = -1, pair1 = -1, pair2 = -1, pair3 = -1;
  for (let r = 12; r >= 0; r--) {
    const k = counts[r];
    if (k === 4) quad = r;
    else if (k === 3) { if (trip1 < 0) trip1 = r; else if (trip2 < 0) trip2 = r; }
    else if (k === 2) { if (pair1 < 0) pair1 = r; else if (pair2 < 0) pair2 = r; else if (pair3 < 0) pair3 = r; }
  }
  const top = (excl1: number, excl2: number, k: number): number[] => {
    const out: number[] = [];
    for (let r = 12; r >= 0 && out.length < k; r--) if (counts[r] && r !== excl1 && r !== excl2) out.push(r + 2);
    return out;
  };
  if (quad >= 0) { const k = top(quad, -1, 1); return pack(7, quad + 2, k[0] ?? 0); }
  if (trip1 >= 0) {
    const p = Math.max(trip2, pair1);
    if (p >= 0) return pack(6, trip1 + 2, p + 2);
  }
  if (flush >= 0) {
    const m = suitMask[flush], ks: number[] = [];
    for (let r = 12; r >= 0 && ks.length < 5; r--) if (m & (1 << r)) ks.push(r + 2);
    return pack(5, ks[0], ks[1], ks[2], ks[3], ks[4]);
  }
  const st = STRAIGHT_TOP[rankMask];
  if (st) return pack(4, st);
  if (trip1 >= 0) { const k = top(trip1, -1, 2); return pack(3, trip1 + 2, k[0] ?? 0, k[1] ?? 0); }
  if (pair2 >= 0) { const k = top(pair1, pair2, 1); return pack(2, pair1 + 2, pair2 + 2, k[0] ?? 0); }
  if (pair1 >= 0) { const k = top(pair1, -1, 3); return pack(1, pair1 + 2, k[0] ?? 0, k[1] ?? 0, k[2] ?? 0); }
  const k = top(-1, -1, 5);
  return pack(0, k[0] ?? 0, k[1] ?? 0, k[2] ?? 0, k[3] ?? 0, k[4] ?? 0);
}

/** fastScore for Card strings (convenience; slower than passing indexes). */
export const scoreCards = (cs: readonly Card[]) => fastScore(toIdx(cs));

// ------------------------------------------------------------------ preflop equity vs hand classes
export const EQ_DEALS = 12000;
const eqCache = new Map<string, number>();
/** For tests: start cold. */
export function clearEquityCache() { eqCache.clear(); }

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * The hero's equity (win + half of ties, all five cards dealt) against each class, as a Map.
 * Classes with no combo left after the hero's own cards are left out.
 */
export function eqVsClasses(hero: Combo, classes: Iterable<HandClass>): Map<HandClass, number> {
  const hc = classOf(hero[0], hero[1]);
  const out = new Map<HandClass, number>();
  const missing: HandClass[] = [];
  const heroIdx = toIdx(hero);
  const combosLeft = new Map<HandClass, number[][]>();
  for (const v of new Set(classes)) {
    const key = `${hc}|${v}`;
    const hit = eqCache.get(key);
    if (hit != null) { out.set(v, hit); continue; }
    const cs = combosOf(v).filter((c) => !hero.includes(c[0]) && !hero.includes(c[1])).map(toIdx);
    if (!cs.length) continue;
    combosLeft.set(v, cs);
    missing.push(v);
  }
  if (!missing.length) return out;

  const deck: number[] = [];
  for (let i = 0; i < 52; i++) if (i !== heroIdx[0] && i !== heroIdx[1]) deck.push(i);
  const boardRng = seededRng(hashStr(hc));
  const pickRng = missing.map((v) => seededRng(hashStr(`${hc}|${v}`)));
  const win = new Float64Array(missing.length), n = new Uint32Array(missing.length);
  const h7 = new Int32Array(7), v7 = new Int32Array(7);
  h7[0] = heroIdx[0]; h7[1] = heroIdx[1];
  const onBoard = new Uint8Array(52);
  for (let d = 0; d < EQ_DEALS; d++) {
    // Partial Fisher–Yates: the first 5 cards of `deck` become the board.
    for (let i = 0; i < 5; i++) {
      const j = i + Math.floor(boardRng() * (deck.length - i));
      const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    for (let i = 0; i < 5; i++) { h7[2 + i] = deck[i]; v7[2 + i] = deck[i]; onBoard[deck[i]] = 1; }
    const hs = fastScore(h7, 7);
    for (let k = 0; k < missing.length; k++) {
      const cs = combosLeft.get(missing[k])!;
      const c = cs[Math.floor(pickRng[k]() * cs.length)];
      if (onBoard[c[0]] || onBoard[c[1]]) continue;
      v7[0] = c[0]; v7[1] = c[1];
      const vs = fastScore(v7, 7);
      win[k] += hs > vs ? 1 : hs === vs ? 0.5 : 0;
      n[k]++;
    }
    for (let i = 0; i < 5; i++) onBoard[deck[i]] = 0;
  }
  missing.forEach((v, k) => {
    const e = n[k] ? win[k] / n[k] : 0;
    eqCache.set(`${hc}|${v}`, e);
    out.set(v, e);
  });
  return out;
}
