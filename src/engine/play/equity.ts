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

// ------------------------------------------------------------------ after the flop: equity to the river
/** Showdowns per range the flop's to-the-river sample aims for (keeps analyse() quick on a phone). */
export const RIVER_BUDGET = 90000;

export interface RiverEq {
  /** Equity against the whole range: the mean of `card` (so it matches a deck grid drawn from `card`). On the river: plain showdown. */
  eq: number;
  /** Per combo (same order as the input list): win + half of ties, over the runouts it doesn't block. */
  combo: Float64Array;
  /** Showdowns counted per combo (for weighting groups the way `eq` is weighted). */
  count: Float64Array;
  /** Per next card (deck order): the range-weighted share you win with that card next, counting every river after it. Empty on the river. */
  card: number[];
  /** Runouts dealt (1 on the river). */
  runs: number;
  /** Result per runout per combo, at [run × combos + combo]: 0 lose, 1 tie, 2 win, 255 the runout uses one of the combo's cards. */
  res: Uint8Array;
  /** The combo weights the list came with. */
  w: Float64Array;
}

/** Per runout: your weighted share against one player's combos (weights default to the list's own); NaN if none fit the runout. */
export function runShares(q: RiverEq, w: ArrayLike<number> = q.w): Float64Array {
  const M = q.w.length, out = new Float64Array(q.runs);
  for (let r = 0; r < q.runs; r++) {
    let num = 0, den = 0;
    for (let i = 0; i < M; i++) { const x = q.res[r * M + i]; if (x === 255 || !w[i]) continue; num += w[i] * x; den += w[i]; }
    out[r] = den ? num / (2 * den) : NaN; // NaN: every combo clashes with this runout (jointOf skips it)
  }
  return out;
}

/**
 * Your chance against several players at once: on each runout, the product of your shares against each
 * of them, averaged over the runouts. Once the board is fixed the players' hands are (nearly) independent,
 * so this is close to exact; multiplying whole-hand chances instead undercounts, because a card that helps
 * you usually beats everyone together (calibration probe 2026-11-29: 2–5 points low with 2+ players).
 */
export function jointOf(shares: Float64Array[]): number {
  if (!shares.length) return 1;
  const R = shares[0].length;
  let t = 0, n = 0;
  for (let r = 0; r < R; r++) {
    let p = 1;
    for (const sh of shares) p *= sh[r];
    if (Number.isNaN(p)) continue;
    t += p; n++;
  }
  return n ? t / n : 0;
}

/**
 * Hero's equity to the river against weighted combo lists, all five cards dealt and no more betting.
 * Turn: every river (exact). Flop: every turn card with the same number K of rivers each, spread
 * evenly through the deck (K from RIVER_BUDGET, at least 5); equal rivers per turn card keep the
 * per-card average fair, so `eq` (the mean over turn cards) is what a deck grid of `card` shows.
 * Sampling error against full enumeration, measured on five flop spots: within 1 point at K ≥ 7,
 * within 2 points at K = 5 (the floor).
 */
export function eqToRiver(hero: Combo, board: readonly Card[], deck: readonly Card[], lists: { c: Combo; w: number }[][], budget = RIVER_BUDGET): RiverEq[] {
  const h = toIdx(hero), b = toIdx(board), d = toIdx(deck);
  const N = d.length, need = 5 - b.length;
  const v = new Int32Array(7);
  b.forEach((x, k) => { v[2 + k] = x; });
  const nb = 2 + b.length;
  if (need <= 0) {
    const hv = new Int32Array(7); hv[0] = h[0]; hv[1] = h[1]; b.forEach((x, k) => { hv[2 + k] = x; });
    const hs = fastScore(hv, nb);
    return lists.map((list) => {
      const combo = new Float64Array(list.length), count = new Float64Array(list.length), res = new Uint8Array(list.length);
      let num = 0, den = 0;
      list.forEach(({ c, w }, i) => {
        const ci = toIdx(c); v[0] = ci[0]; v[1] = ci[1];
        const vs = fastScore(v, nb);
        combo[i] = hs > vs ? 1 : hs === vs ? 0.5 : 0; count[i] = 1; res[i] = combo[i] * 2;
        num += w * combo[i]; den += w;
      });
      return { eq: den ? num / den : 0, combo, count, card: [], runs: 1, res, w: Float64Array.from(list, (x) => x.w) };
    });
  }
  // Runouts: [next card position in deck, river card index or -1].
  const pos: number[] = [], riv: number[] = [];
  if (need === 1) for (let i = 0; i < N; i++) { pos.push(i); riv.push(-1); }
  else {
    const M = Math.max(1, ...lists.map((l) => l.length));
    const K = Math.max(5, Math.min(N - 1, Math.floor(budget / (N * M))));
    const step = Math.max(1, Math.floor((N - 1) / K));
    for (let i = 0; i < N; i++) for (let m = 0; m < K; m++) { pos.push(i); riv.push(d[(i + 1 + m * step) % N]); }
  }
  const R = pos.length;
  const hs = new Int32Array(R);
  const hv = new Int32Array(7); hv[0] = h[0]; hv[1] = h[1]; b.forEach((x, k) => { hv[2 + k] = x; });
  for (let k = 0; k < R; k++) { hv[nb] = d[pos[k]]; if (riv[k] >= 0) hv[nb + 1] = riv[k]; hs[k] = fastScore(hv, nb + need); }
  return lists.map((list) => {
    const M = list.length;
    const combo = new Float64Array(M), count = new Float64Array(M), res = new Uint8Array(M * R).fill(255);
    const cn = new Float64Array(N), cd = new Float64Array(N);
    list.forEach(({ c, w }, i) => {
      const ci = toIdx(c); v[0] = ci[0]; v[1] = ci[1];
      let num = 0, n = 0;
      for (let k = 0; k < R; k++) {
        const t = d[pos[k]], r = riv[k];
        if (t === ci[0] || t === ci[1] || r === ci[0] || r === ci[1]) continue;
        v[nb] = t; if (r >= 0) v[nb + 1] = r;
        const vs = fastScore(v, nb + need);
        const out = hs[k] > vs ? 1 : hs[k] === vs ? 0.5 : 0;
        res[k * M + i] = out * 2;
        num += out; n++;
        cn[pos[k]] += w * out; cd[pos[k]] += w;
      }
      combo[i] = n ? num / n : 0; count[i] = n;
    });
    const card = Array.from(cn, (x, i) => (cd[i] ? x / cd[i] : 0));
    return { eq: card.reduce((a, x) => a + x, 0) / N, combo, count, card, runs: R, res, w: Float64Array.from(list, (x) => x.w) };
  });
}
