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
  if (v.category >= Category.Straight) {
    if (!hasOwnHand(hole, board)) return 'weak';
    if (v.category === Category.Flush) {
      // Four of the suit on the board: any one card of that suit makes a flush, so only a high one is strong.
      for (const s of SUITS) {
        if (board.filter((c) => suitOf(c) === s).length < 4) continue;
        const mine = hole.filter((c) => suitOf(c) === s).map(rankValue);
        if (mine.length && Math.max(...mine) < 12) return 'medium';
      }
    }
    if (v.category === Category.Straight) {
      // A straight that uses only one of your cards (four to it on the board) is easily beaten or split.
      const b = maskOf(board);
      if (hole.some((h) => hasStraight(b | bit(rankValue(h))))) return 'medium';
    }
    return 'strong';
  }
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
 * Preflop strength: each class's chance to win against one random hand, all in before
 * the flop (Monte Carlo, 12,000 deals per class; generated once, seed 99). Used to order
 * hands when a bot tightens against a bigger raise, and for "better than X% of hands".
 */
const EQ_RAW = '22:0.505,33:0.543,44:0.57,55:0.611,66:0.631,77:0.665,88:0.685,99:0.714,AA:0.848,AKs:0.666,AQs:0.652,AJs:0.647,ATs:0.639,A9s:0.623,A8s:0.618,A7s:0.616,A6s:0.596,A5s:0.594,A4s:0.595,A3s:0.576,A2s:0.568,AKo:0.657,KK:0.827,KQs:0.636,KJs:0.628,KTs:0.618,K9s:0.599,K8s:0.58,K7s:0.574,K6s:0.565,K5s:0.557,K4s:0.551,K3s:0.543,K2s:0.531,AQo:0.643,KQo:0.616,QQ:0.8,QJs:0.609,QTs:0.586,Q9s:0.583,Q8s:0.558,Q7s:0.539,Q6s:0.534,Q5s:0.529,Q4s:0.522,Q3s:0.513,Q2s:0.506,AJo:0.627,KJo:0.61,QJo:0.587,JJ:0.768,JTs:0.572,J9s:0.558,J8s:0.538,J7s:0.517,J6s:0.513,J5s:0.5,J4s:0.488,J3s:0.486,J2s:0.472,ATo:0.626,KTo:0.596,QTo:0.576,JTo:0.55,TT:0.749,T9s:0.532,T8s:0.521,T7s:0.498,T6s:0.49,T5s:0.474,T4s:0.46,T3s:0.458,T2s:0.455,A9o:0.607,K9o:0.58,Q9o:0.555,J9o:0.536,T9o:0.52,98s:0.501,97s:0.485,96s:0.478,95s:0.466,94s:0.441,93s:0.436,92s:0.422,A8o:0.597,K8o:0.558,Q8o:0.536,J8o:0.513,T8o:0.492,98o:0.471,87s:0.485,86s:0.465,85s:0.451,84s:0.423,83s:0.405,82s:0.403,A7o:0.589,K7o:0.559,Q7o:0.518,J7o:0.498,T7o:0.479,97o:0.471,87o:0.453,76s:0.458,75s:0.437,74s:0.417,73s:0.406,72s:0.381,A6o:0.577,K6o:0.542,Q6o:0.513,J6o:0.476,T6o:0.457,96o:0.437,86o:0.435,76o:0.424,65s:0.429,64s:0.409,63s:0.396,62s:0.381,A5o:0.582,K5o:0.537,Q5o:0.511,J5o:0.469,T5o:0.437,95o:0.43,85o:0.419,75o:0.403,65o:0.397,54s:0.417,53s:0.402,52s:0.378,A4o:0.568,K4o:0.514,Q4o:0.497,J4o:0.469,T4o:0.444,94o:0.406,84o:0.397,74o:0.388,64o:0.375,54o:0.38,43s:0.379,42s:0.373,A3o:0.556,K3o:0.512,Q3o:0.479,J3o:0.456,T3o:0.429,93o:0.403,83o:0.371,73o:0.365,63o:0.374,53o:0.36,43o:0.346,32s:0.36,A2o:0.548,K2o:0.512,Q2o:0.472,J2o:0.448,T2o:0.416,92o:0.395,82o:0.37,72o:0.346,62o:0.338,52o:0.338,42o:0.33,32o:0.329';
export const EQ_VS_RANDOM: ReadonlyMap<HandClass, number> = new Map(EQ_RAW.split(',').map((kv) => { const [k, v] = kv.split(':'); return [k, Number(v)] as [HandClass, number]; }));
export const STRENGTH_ORDER: HandClass[] = [...ALL_CLASSES].sort((a, b) => EQ_VS_RANDOM.get(b)! - EQ_VS_RANDOM.get(a)!);
export const STRENGTH_RANK = new Map(STRENGTH_ORDER.map((h, i) => [h, i]));
/** Share of all starting hands at least this good (0 = best). */
export function topShare(hc: HandClass): number {
  let combos = 0;
  for (const h of STRENGTH_ORDER) { if (h === hc) break; combos += h.length === 2 ? 6 : h[2] === 's' ? 4 : 12; }
  return combos / 1326;
}
