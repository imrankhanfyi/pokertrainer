/**
 * The coach: "inside the expert's head".
 *
 * analyse(state) runs when the hero is about to act. It returns
 *   - `read`:  the facts an expert sizes up first (shown before you act, unless you play blind)
 *   - `think`: the reasoning that leads to the verdict (shown after you act)
 *   - `options` with a verdict each, and `grade(action)` for what you actually did.
 *
 * The engine does all the arithmetic; the words only explain it. Ranges come from
 * replaying the bots' own policy (range.ts) – the coach never peeks at their cards.
 * Simplifications are stated in the text the student sees (one card at a time,
 * a stated rule for later bets, and "rough" for bet-or-check values).
 */
import { type Card, type HandClass, classOf, describeClass, remainingDeck, showCard } from '../cards';
import { evaluate, CATEGORY_NAME, Category } from '../evaluator';
import { preflopAnswer, type PreAction } from '../preflop';
import { SIZING, type Situation } from '../../data/ranges';
import { POS_NAME, type ChartPos, type Pos } from '../../data/positions';
import type { Question, WorkingStep, WorkingVisual } from '../scenarios/types';
import { type BotSkill, type Ctx, continueMap, ctxForDecision, policy } from './bots';
import { type Combo, type Kind, classify, combosOf, drawInfo, hasOwnHand, topShare } from './handread';
import { type Range, live, makeup, rangeOf } from './range';
import { legalActions, potTotal } from './table';
import { preflopWhy } from './preflopWhy';
import { type CoachCard, chips } from './coachCard';
import { type MathResult, pctOf, productLine, sumLine, tens, timesIn10 } from './cardMath';
import { type CallerClass, type CardBase, bbPriceMath, betCheckCard, betSizeCard, callerMix, drawCard, foldMath, handChoiceCard, madeCard, preflopSizeCard, raiseSizeCard, rankPlural, showHole } from './coachCards';
import { eqVsClasses, fastScore, toIdx } from './equity';
import type { Action, HandState, Street } from './types';

export type Verdict = 'good' | 'ok' | 'mistake';
export type Leak = 'preflop-hand' | 'preflop-size' | 'call-draw' | 'call-made' | 'bet-check' | 'bet-size';
export const LEAK_LABEL: Record<Leak, string> = {
  'preflop-hand': 'Which hands to play',
  'preflop-size': 'Preflop raise size',
  'call-draw': 'Calling with a draw (outs vs odds)',
  'call-made': 'Calling with a made hand',
  'bet-check': 'Bet or check',
  'bet-size': 'Bet size after the flop',
};

export interface CoachOption { id: 'fold' | 'check' | 'call' | 'raise' | 'bet'; label: string; verdict: Verdict; why: string; /** Chips, for bet/raise options. */ to?: number; /** Rough value in chips (bet-or-check spots), drawn as a bar. */ worth?: number }
/**
 * `leak` is the decision itself (play the hand? call? bet or check?). `size`, when present,
 * grades the amount separately – record it under 'preflop-size' (preflop) or 'bet-size' (after the flop).
 */
export interface Grade {
  verdict: Verdict; headline: string; why: string; leak: Leak;
  size?: { verdict: Verdict; text: string; /** Shown by default; '' hides the note (the size is fine and the options already show it). */ brief?: string; /** Which way the size is off, when it isn't good. */ dir?: 'too-big' | 'too-small' };
  /** One picture under the verdict. */ visual?: WorkingVisual;
  /** The mistake card: set whenever `verdict` or `size.verdict` is 'mistake'. When both are, this is the decision card and `card.size` holds the size card. */
  card?: CoachCard;
}
export const sizeLeak = (street: Street): Leak => (street === 'preflop' ? 'preflop-size' : 'bet-size');

export interface Analysis {
  kind: 'preflop' | 'facing-bet' | 'checked-to';
  street: Street;
  title: string;
  read: WorkingStep[];
  think: WorkingStep[];
  options: CoachOption[];
  /** The option an expert picks, in one line ("Fold", "Call", "Bet ½ pot"). */
  bestLine: string;
  chart?: { situation: Situation; pos: ChartPos };
  grade: (a: Action) => Grade;
}

const HERO = 0;
const pc = (x: number) => `${Math.round(x * 100)}%`;
const r1 = (x: number) => Math.round(x * 10) / 10;
const ord = ['①', '②', '③', '④', '⑤', '⑥', '⑦'];

// ------------------------------------------------------------------ helpers
function handLabel(hole: Combo, board: Card[]): string {
  if (board.length === 0) return describeClass(classOf(hole[0], hole[1]));
  const v = evaluate([...hole, ...board]);
  const own = hasOwnHand(hole, board);
  const d = drawInfo(hole, board);
  const draw = d.name ? ` + ${d.name}` : '';
  if (!own) return d.name ? `${d.name} – nothing made yet` : `nothing yet (${showCard(hole[0])} ${showCard(hole[1])} high)`;
  const br = [...new Set(board.map((c) => rank(c)))].sort((a, b) => b - a);
  const hr = hole.map(rank);
  const ownMatches = new Set(hr.filter((r) => br.includes(r)));
  const singleOwnPair = (hr[0] === hr[1] && ownMatches.size === 0) || (hr[0] !== hr[1] && ownMatches.size === 1);
  const pairedBoard = br.length < board.length;
  if (v.category === Category.Pair || (v.category === Category.TwoPair && singleOwnPair && pairedBoard)) {
    const also = v.category === Category.TwoPair ? ' (the board is paired too)' : '';
    return pairLabel() + also + draw;
  }
  return `${CATEGORY_NAME[v.category].toLowerCase()}${draw}`;
  function pairLabel(): string {
    if (hr[0] === hr[1]) return hr[0] > br[0] ? 'an overpair' : hr[0] > (br[1] ?? 0) ? 'a pocket pair below the top card' : hr[0] > (br[br.length - 1] ?? 0) ? 'an underpair (below two board cards)' : 'a small pocket pair';
    const m = Math.max(...hr.filter((r) => br.includes(r)));
    const kick = Math.max(...hr.filter((r) => r !== m), 0);
    if (m === br[0]) return `top pair${kick ? `, ${RANK_WORD[kick]} kicker` : ''}`;
    if (m === br[1]) return 'second pair';
    return 'a small pair';
  }
}
const rank = (c: Card) => '23456789TJQKA'.indexOf(c[0]) + 2;
const RANK_WORD: Record<number, string> = { 14: 'ace', 13: 'king', 12: 'queen', 11: 'jack', 10: 'ten', 9: 'nine', 8: 'eight', 7: 'seven', 6: 'six', 5: 'five', 4: 'four', 3: 'three', 2: 'two' };

/** Hero vs one combo on a finished board: 1 win, 0.5 tie, 0 loss. */
function showdown(hero: Combo, v: Combo, board: Card[]): number {
  const a = evaluate([...hero, ...board]).score, b = evaluate([...v, ...board]).score;
  return a > b ? 1 : a === b ? 0.5 : 0;
}

interface CardShare { card: Card; share: number; payW: number }
/**
 * One card ahead: for each unseen card, the weighted share of the range the hero beats.
 * Cards that leave the hero with nothing of their own count as 0 – with nothing, you
 * can't call the next bet. (On the river, plain showdown is used instead.)
 */
function oneCardAhead(hero: Combo, board: Card[], r: Range, payCall?: (c: Combo, nb: Card[]) => number): { eq: number; per: CardShare[] } {
  const deck = remainingDeck([...hero, ...board]);
  let num = 0, den = 0;
  const per = deck.map((card) => {
    const nb = [...board, card];
    const hv = evaluate([...hero, ...nb]).score;
    const own = hasOwnHand(hero, nb);
    let wn = 0, wd = 0, payW = 0;
    for (const { c, w } of live(r)) {
      if (c[0] === card || c[1] === card) continue;
      wd += w;
      if (!own) continue;
      const vv = evaluate([...c, ...nb]).score;
      const res = hv > vv ? 1 : hv === vv ? 0.5 : 0;
      wn += w * res;
      if (res === 1 && payCall) payW += w * payCall(c, nb);
    }
    num += wn; den += wd;
    return { card, share: wd ? wn / wd : 0, payW: wd ? payW / wd : 0 };
  });
  return { eq: den ? num / den : 0, per };
}

function equityNow(hero: Combo, board: Card[], r: Range): number {
  let num = 0, den = 0;
  for (const { c, w } of live(r)) { num += w * showdown(hero, c, board); den += w; }
  return den ? num / den : 0;
}

function makeupLine(r: Range, board: Card[], who: string): string {
  const m = makeup(r, board);
  const parts = [
    m.strong > 0.005 && `strong hands ${pc(m.strong)}`,
    m.medium > 0.005 && `a pair ${pc(m.medium)}`,
    m.draw > 0.005 && `draws ${pc(m.draw)}`,
    m.weak > 0.005 && `little or nothing ${pc(m.weak)}`,
  ].filter(Boolean);
  return `Given how ${who} has played this hand, they're holding: ${parts.join(' · ')}.`;
}

/** What a range holds right now, as bars. */
function makeupVisual(r: Range, board: Card[]): WorkingVisual {
  const m = makeup(r, board);
  const rows = [
    { label: 'Strong hands', pct: Math.round(m.strong * 100) },
    { label: 'A pair', pct: Math.round(m.medium * 100) },
    { label: 'Draws', pct: Math.round(m.draw * 100) },
    { label: 'Little or nothing', pct: Math.round(m.weak * 100) },
  ];
  return { kind: 'ladder', rows };
}

function botName(s: HandState, seat: number) { return s.players[seat].name; }

function synthCtx(base: { street: Street; board: Card[]; pos: Pos; bb: number }, potBefore: number, toCall: number, opponents: number, aggressor: boolean, betsThisStreet: number): Ctx {
  return { ...base, potBefore, toCall, streetIn: 0, currentBet: toCall, raises: 0, limpers: 0, callersOfRaise: 0, aggressor, myLastTo: 0, betsThisStreet, opponents };
}

function nextStreet(st: Street): Street { return st === 'flop' ? 'turn' : 'river'; }

/** The last bot to bet or raise on this street. */
function bettorSeat(s: HandState): number {
  for (let i = s.log.length - 1; i >= 0; i--) {
    const a = s.log[i];
    if (a.street !== s.street) break;
    if ((a.kind === 'bet' || a.kind === 'raise') && a.seat !== HERO) return a.seat;
  }
  return -1;
}
function preflopAggressor(s: HandState): number {
  let seat = -1;
  for (const a of s.log) if (a.street === 'preflop' && a.kind === 'raise') seat = a.seat;
  return seat;
}

// ------------------------------------------------------------------ entry point
export function analyse(s: HandState, sk: BotSkill): Analysis {
  if (s.toAct !== HERO) throw new Error('analyse: not the hero to act');
  if (s.street === 'preflop') return preflop(s, sk);
  const legal = legalActions(s);
  return legal.toCall > 0 ? facingBet(s, sk) : checkedTo(s, sk);
}

// ------------------------------------------------------------------ preflop
function preflop(s: HandState, sk: BotSkill): Analysis {
  const hero = s.players[HERO];
  const bb = s.blinds.bb;
  const pos = s.pos[HERO];
  const hc = classOf(hero.hole[0], hero.hole[1]);
  const ctx = ctxForDecision(s, HERO);
  const legal = legalActions(s);
  const order: Pos[] = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
  const behind = order.slice(order.indexOf(pos) + 1).filter((p) => {
    const seat = s.pos.indexOf(p);
    return !s.players[seat].folded;
  });
  const lastToAct = pos === 'BTN' ? 'you act last after the flop – the best seat' : pos === 'SB' || pos === 'BB' ? 'you act first after the flop' : 'players behind you act after you after the flop';

  let situation: Situation | '3bet';
  if (ctx.raises === 0) situation = pos === 'BB' || ctx.limpers > 0 ? 'limpers' : 'open';
  else situation = ctx.raises === 1 ? 'raise' : '3bet';

  // ---- what to do with the hand
  let action: PreAction, close: PreAction[] = [], chart: Analysis['chart'];
  let ruleText: string;
  let whySteps: WorkingStep[] = [];
  if (situation === '3bet') {
    const ratio = ctx.myLastTo ? ctx.currentBet / ctx.myLastTo : 3;
    if (hc === 'AA' || hc === 'KK') { action = 'raise'; close = ['call']; ruleText = 'AA and KK re-raise again: you want all the chips in.'; }
    else if (['QQ', 'AKs', 'AKo'].includes(hc)) { action = 'call'; close = ['raise']; ruleText = 'QQ and AK are strong enough to continue against a re-raise – usually by calling.'; }
    else if (['JJ', 'TT', 'AQs'].includes(hc)) { action = ratio <= 3.5 ? 'call' : 'fold'; close = [ratio <= 3.5 ? 'fold' : 'call']; ruleText = `JJ, TT and AQs are borderline against a re-raise: call a normal one (up to about 3½× your raise), fold to a big one. This one is ${r1(ratio)}×.`; }
    else { action = 'fold'; ruleText = 'Against a re-raise, home-game players almost always have QQ+ or AK. Hands below JJ/AQs are behind and fold.'; }
    whySteps = [{ brief: 'A re-raise usually means QQ, KK, AA or ace-king.', text: `**The re-raise:** a re-raise is the strongest signal before the flop. In home games it almost always means a big pair (QQ, KK, AA) or ace-king. Against those, only the very best hands are ahead – and middling pairs are mostly hoping to hit a set.` }];
  } else {
    const cp = pos as ChartPos;
    const chartPos: ChartPos = situation === 'raise' && cp === 'UTG' ? 'HJ' : cp;
    const ans = preflopAnswer('home6', situation, chartPos, hc);
    action = ans.action; close = ans.closeAlternatives;
    chart = { situation, pos: chartPos };
    const w = preflopWhy({ hc, pos, chartPos, situation, action, close, behind: behind.length, free: legal.toCall === 0, bb });
    ruleText = w.why;
    whySteps = w.steps;
  }

  // ---- raise sizing
  const callers = ctx.callersOfRaise;
  const ip = pos !== 'SB' && pos !== 'BB';
  let stdTo: number, sizeRule: string, stdMath: MathResult | undefined, rightNote: string;
  if (situation === 'open') {
    const k = pos === 'SB' ? SIZING.home6.openSB : SIZING.home6.open;
    stdTo = k * bb; stdMath = productLine([String(k), chips(bb)], 0, { label: 'standard' });
    sizeRule = `First in, the standard raise is ${chips(stdTo)} (${k} big blinds).`; rightNote = ` (${k} big blinds)`;
  } else if (situation === 'limpers') {
    stdTo = (SIZING.home6.isoBase + ctx.limpers) * bb;
    stdMath = sumLine([{ factors: [String(SIZING.home6.isoBase), chips(bb)] }, ...(ctx.limpers ? [{ factors: [String(ctx.limpers), chips(bb)] }] : [])], 0, { label: 'standard' });
    sizeRule = `Over limpers: ${SIZING.home6.isoBase} big blinds plus 1 more for each limper = ${chips(stdTo)}.`; rightNote = ` (${SIZING.home6.isoBase} big blinds + 1 per limper)`;
  } else if (situation === 'raise') {
    const k = ip ? 3 : 4;
    stdTo = ctx.currentBet * k + callers * ctx.currentBet;
    stdMath = sumLine([{ factors: [chips(ctx.currentBet), String(k)] }, ...(callers ? [{ factors: [String(callers), chips(ctx.currentBet)] }] : [])], 0, { label: 'standard' });
    sizeRule = `Re-raising: about ${k}× their raise${ip ? ' (you have position)' : ' (4× because you\'ll be out of position)'}${callers ? `, plus one more raise-size per caller` : ''} = ${chips(stdTo)}.`; rightNote = ` (about ${k}× their raise${callers ? ' plus one per caller' : ''})`;
  } else {
    stdTo = Math.round(ctx.currentBet * 2.3); stdMath = productLine([chips(ctx.currentBet), '2.3'], 0, { label: 'standard' });
    sizeRule = `Re-raising a re-raise: about 2.3× = ${chips(stdTo)} (or all-in if that's most of your stack).`; rightNote = ' (about 2.3× their re-raise)';
  }
  const clamped = Math.max(legal.minTo, Math.min(legal.maxTo, stdTo));
  if (clamped !== stdTo) stdMath = undefined;
  stdTo = clamped;

  // Who continues at a size. Modelled only when you raise first in (open or over limpers): every
  // other player still in faces one raise and continues per the bots' own continueMap.
  const firstIn = situation === 'open' || situation === 'limpers';
  const oppSeats = order.map((p) => s.pos.indexOf(p)).filter((seat) => seat !== HERO && !s.players[seat].folded);
  const seatNote = (seat: number) => (s.pos[seat] === 'SB' ? 'small blind' : s.pos[seat] === 'BB' ? `big blind, ${chips(bb)} already in` : undefined);
  /** Per-seat fold chance (share of the 1,225 hands the hero's cards leave that fold, as the bots do), and the callers' hand classes. */
  const foldsAt = (to: number) => {
    const raiseBb = to / bb;
    const folds: number[] = [];
    const pool = new Map<HandClass, number>();
    for (const seat of oppSeats) {
      const m = continueMap(s.pos[seat], raiseBb, sk.station);
      let n = 0;
      for (const [h, p] of m) {
        // Only combos the hero's own cards don't block: 1,225 two-card hands are left.
        const live = combosOf(h).filter((c) => !hero.hole.includes(c[0]) && !hero.hole.includes(c[1])).length;
        n += live * p;
        if (live) pool.set(h, (pool.get(h) ?? 0) + live * p);
      }
      folds.push(1 - n / 1225);
    }
    return { folds, pool };
  };
  const statsCache = new Map<number, ReturnType<typeof foldsAt> & { all: MathResult }>();
  const sizeStats = (to: number) => {
    let st = statsCache.get(to);
    if (!st) { const f = foldsAt(to); st = { ...f, all: foldMath(f.folds, to).all }; statsCache.set(to, st); }
    return st;
  };
  const callerClasses = (pool: Map<HandClass, number>): CallerClass[] => {
    const eq = eqVsClasses(hero.hole, pool.keys());
    return [...pool].filter(([h]) => eq.has(h)).map(([h, w]) => ({ hc: h, w, eq: eq.get(h)! }));
  };
  const mixAt = (to: number) => callerMix(callerClasses(sizeStats(to).pool), to);
  const bbSeat = s.pos.indexOf('BB');
  const bbPrice = bbSeat !== HERO && !s.players[bbSeat].folded ? { potNow: potTotal(s), heroIn: hero.streetIn } : undefined;

  const sizeDir = (to: number): 'too-big' | 'too-small' => (to < stdTo ? 'too-small' : 'too-big');
  const sizeGrade = (to: number): NonNullable<Grade['size']> => {
    const ratio = to / stdTo;
    const allIn = to >= legal.maxTo;
    if (allIn && hero.stack + hero.streetIn <= 25 * bb) return { verdict: 'ok', text: `All-in is fine with a short stack (${chips(hero.stack + hero.streetIn)}).`, brief: `All-in is fine with a short stack (${chips(hero.stack + hero.streetIn)}).` };
    const st = firstIn ? sizeStats(to) : null;
    const std = firstIn ? sizeStats(stdTo) : null;
    const foldTxt = (x: { all: MathResult }) => timesIn10(tens(x.all.printed));
    if (ratio >= 0.8 && ratio <= 1.4) {
      return { verdict: 'good', brief: `${chips(to)} – ${to === stdTo ? 'the standard size' : `close to the standard ${chips(stdTo)}`}.`, text: `${chips(to)} is ${to === stdTo ? 'the standard size' : `fine – close to the usual ${chips(stdTo)}`}. ${sizeRule}${st ? ` Everyone folds ${foldTxt(st)}.` : ''} Use the same size with every hand you raise, so nobody can read your cards from it.` };
    }
    const small = ratio < 0.8;
    const verdict: Verdict = ratio >= 0.65 && ratio <= 1.9 ? 'ok' : 'mistake';
    const dir = sizeDir(to);
    if (small) {
      const need = (t: number) => pctOf(bbPriceMath(t, bb, potTotal(s), hero.streetIn).need.printed);
      return { verdict, dir, brief: `${chips(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} small (standard ${chips(stdTo)}).${st ? ` Everyone folds only ${foldTxt(st)} (${foldTxt(std!)} at ${chips(stdTo)}), so more players call.` : ' It gives them a cheap call.'}`, text: `${chips(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} small. ${sizeRule}${st ? ` At ${chips(to)} the big blind only needs ${need(to)} to call (at ${chips(stdTo)}: ${need(stdTo)}), so more players call and you play bigger fields with a hand that wants to thin them out. Everyone folds only ${foldTxt(st)} (vs ${foldTxt(std!)}).` : ' A small re-raise gives them a cheap price to call and see a flop with you.'}` };
    }
    const mm = st ? mixAt(to) : null, ms = st ? mixAt(stdTo) : null;
    const callsPer = (x: { all: MathResult }) => `someone calls ${timesIn10(10 - tens(x.all.printed))}`;
    const winTxt = mm && mm.groups.length ? `; when they do, you win ${pctOf(mm.overall.printed)} (${pctOf(ms!.overall.printed)} at ${chips(stdTo)})` : '';
    return { verdict, dir, brief: `${chips(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} big (standard ${chips(stdTo)}).${st ? ` At ${chips(to)} ${callsPer(st)}${winTxt}.` : ' Only better hands call it.'}`, text: `${chips(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} big. ${sizeRule}${st ? ` You risk ${chips(to)} to win the ${chips(potTotal(s))} in the pot. At ${chips(to)} ${callsPer(st)} (at ${chips(stdTo)}: ${callsPer(std!).replace('someone calls ', '')}), and only with their best hands${winTxt}. ${topShare(hc) < 0.05 ? `With ${describeClass(hc)} that's the opposite of what you want – you scare off the hands that would pay you.` : `So you win small pots and play big ones against better hands.`}` : ' Bigger re-raises only get called by hands that beat you.'}` };
  };

  // ---- read (before acting): facts only
  const read: WorkingStep[] = [];
  read.push({ brief: `${POS_NAME[pos]} – ${behind.length ? `${behind.length} to act after you` : 'nobody acts after you'}.`, text: `${ord[0]} **Seat:** ${POS_NAME[pos]}. ${behind.length ? `${behind.length} player${behind.length > 1 ? 's' : ''} still to act after you` : 'Nobody acts after you'}; ${lastToAct}.` });
  const story = ctx.raises === 0
    ? (ctx.limpers ? `${ctx.limpers} player${ctx.limpers > 1 ? 's' : ''} just called the big blind (limped).` : pos === 'BB' ? 'Nobody raised – you can check for free.' : 'Everyone before you folded.')
    : `${ctx.raises === 1 ? 'Someone raised' : 'There\'s been a re-raise'} – it's ${chips(ctx.currentBet)} to play.`;
  read.push({ brief: story, text: `${ord[1]} **So far:** ${story}` });
  read.push({ brief: `${cap(describeClass(hc))} – better than ${Math.max(1, Math.round((1 - topShare(hc)) * 100))}% of hands.`, text: `${ord[2]} **Your hand:** ${describeClass(hc)} – better than about ${Math.max(1, Math.round((1 - topShare(hc)) * 100))}% of starting hands.` });
  if (legal.toCall > 0 && ctx.raises > 0) {
    const pot = potTotal(s);
    const need = legal.toCall / (pot + legal.toCall);
    read.push({ brief: `Calling costs ${chips(legal.toCall)} – ${pc(need)} of the final pot.`, text: `${ord[3]} **Price:** calling costs ${chips(legal.toCall)}; the pot would be ${chips(pot + legal.toCall)}. Your call is ${pc(need)} of it.`, visual: { kind: 'slice', mine: legal.toCall, others: [{ label: 'pot', bb: pot }], pct: Math.round(need * 100) } });
  }

  // ---- think (after acting)
  const think: WorkingStep[] = [...whySteps];
  if (action === 'raise' && legal.canBetOrRaise) think.push({ text: `**Size:** ${sizeRule}` });

  const callLabel = legal.toCall === 0 ? 'Check' : `Call ${chips(legal.toCall)}`;
  const vOf = (a: PreAction): Verdict => (a === action ? 'good' : close.includes(a) ? 'ok' : 'mistake');
  const options: CoachOption[] = [];
  if (legal.toCall > 0) options.push({ id: 'fold', label: 'Fold', verdict: vOf('fold'), why: '' });
  options.push({ id: legal.toCall > 0 ? 'call' : 'check', label: callLabel, verdict: vOf('call'), why: '' });
  if (legal.canBetOrRaise) options.push({ id: 'raise', label: `Raise to ${chips(stdTo)}`, verdict: vOf('raise'), why: '', to: stdTo });
  // Folding when you can check is never right.
  if (legal.toCall === 0) for (const o of options) if (o.id === 'check' && action === 'fold') o.verdict = 'good';
  const bestLine = action === 'raise' ? `Raise to ${chips(stdTo)}` : action === 'call' ? callLabel : legal.toCall === 0 ? 'Check' : 'Fold';

  const handTxt = showHole(hero.hole);
  const sitText = `${POS_NAME[pos]} · ${ctx.raises === 0 ? (ctx.limpers ? `${ctx.limpers} limper${ctx.limpers > 1 ? 's' : ''}` : legal.toCall === 0 ? 'nobody raised' : 'first to act') : `${chips(ctx.currentBet)} to play`} · blinds ${chips(s.blinds.sb)}/${chips(bb)}`;
  const spotOf = (did: string) => `${handTxt} ${pos}, ${ctx.raises === 0 ? (ctx.limpers ? `${ctx.limpers} limper${ctx.limpers > 1 ? 's' : ''}` : legal.toCall === 0 ? 'nobody raised' : 'first in') : `facing ${chips(ctx.currentBet)}`}, ${did}`;

  return {
    kind: 'preflop', street: 'preflop', title: 'Before the flop', read, think, options, bestLine, chart,
    grade: (a) => {
      const id = a.kind === 'bet' ? 'raise' : a.kind;
      const pa: PreAction = id === 'raise' ? 'raise' : id === 'call' || id === 'check' ? 'call' : 'fold';
      let verdict = vOf(pa);
      if (pa === 'fold' && legal.toCall === 0) verdict = 'mistake';
      if (pa === 'call' && legal.toCall === 0 && action === 'fold') verdict = 'good';
      const size = pa === 'raise' && a.to != null ? sizeGrade(a.to) : undefined;
      const did = pa === 'raise' ? `raised to ${chips(a.to ?? 0)}` : pa === 'call' ? (legal.toCall === 0 ? 'checked' : 'called') : 'folded';
      const sizeBad = size?.verdict === 'mistake' && verdict !== 'mistake';
      const headline = sizeBad
        ? `Mistake – you raised to ${chips(a.to ?? 0)}; the right size is ${chips(stdTo)}.`
        : verdict === 'good' ? `Good – you ${did}.` : verdict === 'ok' ? `Close call – you ${did}; ${bestLine.toLowerCase()} is slightly better.` : `Mistake – you ${did}; an expert would ${bestLine.toLowerCase()}.`;
      const g: Grade = { verdict, headline, why: ruleText.replace(/\*\*/g, ''), leak: 'preflop-hand', size };
      // ---- the mistake card
      const base: CardBase = { hole: hero.hole, board: [], sitText, spot: spotOf(did) };
      let main: CoachCard | undefined, sizeCard: CoachCard | undefined;
      if (verdict === 'mistake') {
        const what = pa === 'fold' ? (legal.toCall === 0 ? 'folded-free-check' : 'folded-playable') : action === 'fold' ? 'played-fold-hand' : 'played-wrong-way';
        main = handChoiceCard(base, { path: `preflop-hand/${what}`, hc, seat: POS_NAME[pos], did, bestLine, situation, chart, ruleText, steps: whySteps });
      }
      if (size?.verdict === 'mistake' && a.to != null && size.dir) {
        const to = a.to;
        const model = firstIn ? {
          seats: oppSeats.map((seat, i) => ({ name: botName(s, seat), note: seatNote(seat), foldStd: sizeStats(stdTo).folds[i], foldMine: sizeStats(to).folds[i] })),
          mine: callerClasses(sizeStats(to).pool), std: callerClasses(sizeStats(stdTo).pool), bbPrice,
        } : undefined;
        sizeCard = preflopSizeCard(base, { path: `preflop-size/${size.dir}`, dir: size.dir, hc, bb, to, stdTo, potBefore: potTotal(s), sizeRule, rightNote, model, stdMath, decisionRight: verdict !== 'mistake' });
      }
      if (main || sizeCard) g.card = main ? { ...main, size: sizeCard } : sizeCard;
      return g;
    },
  };
}

// ------------------------------------------------------------------ facing a bet
function facingBet(s: HandState, sk: BotSkill): Analysis {
  const hero = s.players[HERO];
  const bb = s.blinds.bb;
  const legal = legalActions(s);
  const bSeat = bettorSeat(s);
  const who = bSeat >= 0 ? botName(s, bSeat) : 'they';
  const r = rangeOf(s, bSeat >= 0 ? bSeat : 1, [...hero.hole, ...s.board], sk);
  const pot = potTotal(s);
  const C = legal.toCall;
  const finalPot = pot + C;
  const need = C / finalPot;
  const river = s.street === 'river';
  const own = hasOwnHand(hero.hole, s.board);
  const drawing = !own && !river;
  const others = s.players.filter((p) => p.seat !== HERO && p.seat !== bSeat && !p.folded).length;
  const base = { street: nextStreet(s.street), pos: s.pos[bSeat >= 0 ? bSeat : 1], bb };
  const opps = s.players.filter((p) => p.seat !== HERO && !p.folded).length;

  // The "later bet" rule: when you hit, you bet about 2/3 pot next street and they call per their own policy.
  const nextBet = (2 / 3) * finalPot;
  const payCall = (c: Combo, nb: Card[]) => {
    const d = policy(synthCtx({ ...base, board: nb }, finalPot + nextBet, nextBet, opps, false, 1), c, sk);
    return d.passive + d.aggressive;
  };
  const ahead = river ? null : oneCardAhead(hero.hole, s.board, r, drawing ? payCall : undefined);
  const eq = river ? equityNow(hero.hole, s.board, r) : ahead!.eq;
  const eqNow = equityNow(hero.hole, s.board, r);

  // Free card: on the flop, if you miss and they check the turn, you see the river for nothing.
  let checkNext = 0;
  if (drawing && s.street === 'flop') {
    let t = 0;
    for (const { c, w } of live(r)) { checkNext += w * policy(synthCtx({ ...base, board: s.board }, finalPot, 0, opps, true, 0), c, sk).passive; t += w; }
    checkNext = t ? checkNext / t : 0;
  }
  const evDirect = eq * pot - (1 - eq) * C;
  const free = drawing && s.street === 'flop' ? (1 - eq) * checkNext * eq * finalPot : 0;
  const implied = drawing && ahead ? (ahead.per.reduce((a, p) => a + p.payW, 0) / ahead.per.length) * nextBet : 0;
  const margin = 0.02 * finalPot;
  const strongMade = own && (river ? eq : eqNow) >= 0.7;

  // ---- a raise is only worth it if you're ahead of the hands that CALL it
  const stdRaise = Math.max(legal.minTo, Math.min(legal.maxTo, 3 * s.currentBet));
  let eqVsCallers = 0;
  if (legal.canBetOrRaise && bSeat >= 0) {
    const raiseBy = stdRaise - s.currentBet;
    const cctx = synthCtx({ street: s.street, board: s.board, pos: s.pos[bSeat], bb }, pot + raiseBy, raiseBy, opps, false, 2);
    let num = 0, den = 0;
    for (const { c, w } of live(r)) {
      const cont = 1 - policy(cctx, c, sk).fold;
      num += w * cont * showdown(hero.hole, c, s.board);
      den += w * cont;
    }
    eqVsCallers = den ? num / den : 0;
  }

  // ---- verdicts
  let callV: Verdict, foldV: Verdict, raiseV: Verdict, best: 'fold' | 'call' | 'raise', reason: string;
  const strongDraw = drawing && eq >= 0.28;
  if (strongMade && eqVsCallers >= 0.55) {
    best = 'raise'; raiseV = 'good'; callV = 'ok'; foldV = 'mistake';
    reason = `You're ahead of ${pc(river ? eq : eqNow)} of the hands ${who} bets here, and still ahead of ${pc(eqVsCallers)} of the hands that would call a raise – raise to get more chips in while you're ahead. Calling is fine too.`;
  } else if (strongMade) {
    best = 'call'; callV = 'good'; foldV = 'mistake'; raiseV = eqVsCallers >= 0.45 ? 'ok' : 'mistake';
    reason = `You're ahead of most of the hands ${who} bets (${pc(river ? eq : eqNow)}), but if you raise, they only continue with their best hands – and against those you win just ${pc(eqVsCallers)}. Call: keep the worse hands in, don't get re-raised by the better ones.`;
  } else if (evDirect >= margin) {
    best = 'call'; callV = 'good'; foldV = 'mistake'; raiseV = strongDraw || eqNow >= 0.55 ? 'ok' : 'mistake';
    reason = `You need ${pc(need)} and you have about ${pc(eq)}. The price is right – call.`;
  } else if (evDirect >= -margin && free + implied >= margin) {
    best = 'call'; callV = 'good'; foldV = 'ok'; raiseV = strongDraw ? 'ok' : 'mistake';
    reason = `You need ${pc(need)} and you have about ${pc(eq)} – about even on today's price, and the ${free > implied ? 'free cards you\'ll sometimes get' : 'extra chips you win when you hit'} tip it. Call.`;
  } else if (evDirect >= -margin) {
    best = 'call'; callV = 'ok'; foldV = 'ok'; raiseV = strongDraw ? 'ok' : 'mistake';
    reason = `You need ${pc(need)} and you have about ${pc(eq)} – too close to matter. Calling and folding are both fine.`;
  } else if (evDirect + free + implied >= margin) {
    best = 'call'; callV = 'good'; foldV = 'ok'; raiseV = strongDraw ? 'ok' : 'mistake';
    reason = `On today's price alone it's a fold (need ${pc(need)}, have ${pc(eq)}), but ${free > implied ? 'the free cards you\'ll often get' : 'the extra chips you win when you hit'} more than make up the gap. Call.`;
  } else if (evDirect + free + implied >= -margin) {
    best = 'call'; callV = 'ok'; foldV = 'ok'; raiseV = strongDraw ? 'ok' : 'mistake';
    reason = `On today's price alone it's a fold (need ${pc(need)}, have ${pc(eq)}), but ${free > implied ? 'the free cards you\'ll sometimes get' : 'the extra chips you win when you hit'} make up the gap. Calling is OK; folding is fine too.`;
  } else {
    best = 'fold'; foldV = 'good'; callV = 'mistake'; raiseV = 'mistake';
    reason = `You need ${pc(need)} and you have about ${pc(eq)}${drawing ? ', and what you win later doesn\'t close the gap' : ''}. Fold – calling here loses chips over time.`;
  }

  // ---- read (facts)
  const needHave: WorkingVisual = { kind: 'bars', need: Math.round(need * 100), have: Math.round(eq * 100), needLabel: `need ${pc(need)}`, haveLabel: `have ${pc(eq)}` };
  const read: WorkingStep[] = [];
  read.push({ brief: `Your hand: ${handLabel(hero.hole, s.board)}.`, text: `${ord[0]} **What you're holding:** ${handLabel(hero.hole, s.board)}.` });
  read.push({ brief: `What ${who} likely has, from how they've bet:`, text: makeupLine(r, s.board, who), visual: makeupVisual(r, s.board) });
  if (!river && ahead) {
    const full = ahead.per.filter((p) => p.share >= 0.8).map((p) => p.card);
    const part = ahead.per.filter((p) => p.share >= 0.2 && p.share < 0.8).map((p) => p.card);
    if (drawing || full.length + part.length <= 20) {
      read.push({
        brief: drawing ? `Your outs: ${full.length} cards win${part.length ? `, ${part.length} more sometimes` : ''}.` : `Next cards that keep you ahead: ${full.length}${part.length ? ` (+${part.length} sometimes)` : ''}.`,
        text: drawing ? `Your outs against those hands: **${full.length}** cards win almost every time${part.length ? `, ${part.length} more win sometimes` : ''}.` : `Cards that keep you ahead or put you ahead: ${full.length} almost always, ${part.length} sometimes.`,
        visual: { kind: 'cards', groups: [{ label: 'win almost always', cards: full }, ...(part.length ? [{ label: 'win sometimes', cards: part }] : [])].filter((g) => g.cards.length) },
      });
    }
  }
  read.push({
    brief: `Calling costs ${chips(C)}; the pot becomes ${chips(finalPot)}.`,
    text: `${ord[1]} **What it costs:** the pot is ${chips(pot)} with their bet in it. You pay ${chips(C)} to call, and the pot ends at ${chips(finalPot)}. Your ${chips(C)} is **${pc(need)}** of it, so you need to win ${pc(need)} of the time.`,
    visual: { kind: 'slice', mine: C, others: [{ label: 'pot with their bet', bb: pot }], pct: Math.round(need * 100) },
  });
  const deckN = ahead ? ahead.per.length : 0;
  read.push({
    brief: river ? `You need to win ${pc(need)}. You win about ${pc(eq)}.` : `You need to win ${pc(need)}. On the next card you win about ${pc(eq)}.`,
    text: river
      ? `${ord[2]} **How often you win:** against those hands you win about **${pc(eq)}** at showdown.`
      : `${ord[2]} **How often you win on the next card:** about **${pc(eq)}** (${deckN} unseen cards; cards that leave you with nothing count as losses, because you can't call the next bet with nothing).`,
    visual: needHave,
  });
  if (others > 0) read.push({ brief: `${others} more player${others > 1 ? 's' : ''} still in – a bit worse than these numbers.`, text: `(${others} other player${others > 1 ? 's are' : ' is'} still in – that makes calling a bit worse than these numbers show.)` });

  // ---- think
  const think: WorkingStep[] = [];
  if (eq >= 0.5) {
    think.push({ brief: 'You win more often than you lose – an easy continue on price.', text: `**Play it many times:** you win more often than you lose – on price alone this is an easy continue.` });
  } else if (eq <= 0.02) {
    think.push({ brief: 'You almost never win here – every call is money gone.', text: `**Play it many times:** you almost never win here – every call is money gone.` });
  } else {
    const N = Math.max(2, Math.round(1 / eq));
    const net = finalPot - N * C;
    think.push({
      brief: `Play it ${N} times: win once, lose ${N - 1} → ${net >= 0 ? 'up' : 'down'} ${chips(Math.abs(net))}.`,
      text: `**Play it ${N} times:** you win about once and lose ${N - 1} times. You pay ${chips(C)} × ${N} = ${chips(C * N)} and collect the ${chips(finalPot)} pot once. ${net >= 0 ? 'Up' : 'Down'} ${chips(Math.abs(net))}.`,
      visual: { kind: 'tiles', n: N, win: finalPot - C, lose: C },
    });
  }
  if (drawing) {
    const lines: string[] = [];
    if (s.street === 'flop') lines.push(`**Free cards:** if you miss the turn, ${who} checks about ${pc(checkNext)} of the time and you see the river for free – worth about +${chips(free)} per call.`);
    lines.push(`**Later bets:** when you hit and bet about ⅔ pot (${chips(nextBet)}) next street, ${who} calls with some of those hands – worth about +${chips(implied)} per call.`);
    if (evDirect < 0) lines.push(`To break even you'd need about +${chips(-evDirect)} on average from those – you get +${chips(free + implied)}.`);
    const extras = [s.street === 'flop' && `free cards +${chips(free)}`, `bets when you hit +${chips(implied)}`].filter(Boolean).join(', ');
    think.push({ brief: `Later in the hand: ${extras} per call${evDirect < 0 ? ` (you need +${chips(-evDirect)} to break even)` : ''}.`, text: lines.join(' ') });
  }

  const options: CoachOption[] = [
    { id: 'fold', label: 'Fold', verdict: foldV, why: '' },
    { id: 'call', label: `Call ${chips(C)}`, verdict: callV, why: '' },
  ];
  if (legal.canBetOrRaise) options.push({ id: 'raise', label: `Raise to ${chips(stdRaise)}`, verdict: raiseV, why: '', to: stdRaise });
  const bestLine = best === 'raise' ? `Raise to about ${chips(stdRaise)}` : best === 'call' ? `Call ${chips(C)}` : 'Fold';
  const leak: Leak = drawing ? 'call-draw' : 'call-made';
  const boardTxt = showHole(s.board);
  const betTxt = hero.streetIn === 0 ? `${who} bet ${chips(C)} into ${chips(pot - C)}` : `${chips(C)} to call into ${chips(pot)}`;
  const sitText = `${cap(s.street)} · ${betTxt} · blinds ${chips(s.blinds.sb)}/${chips(bb)}`;
  // The raise picture: who calls a raise to the standard size, by kind of hand, and your showdown chance against each.
  const raiseInfo = () => {
    if (!legal.canBetOrRaise || bSeat < 0) return undefined;
    const raiseBy = stdRaise - s.currentBet;
    const cctx = synthCtx({ street: s.street, board: s.board, pos: s.pos[bSeat], bb }, pot + raiseBy, raiseBy, opps, false, 2);
    return { to: stdRaise, groups: groupEq(hero.hole, s.board, r, true, (c) => 1 - policy(cctx, c, sk).fold) };
  };

  return {
    kind: 'facing-bet', street: s.street, title: `${cap(s.street)} – facing a bet`, read, think, options, bestLine,
    grade: (a) => {
      const id = a.kind === 'bet' ? 'raise' : a.kind === 'check' ? 'call' : a.kind;
      const verdict = id === 'fold' ? foldV : id === 'call' ? callV : raiseV;
      const did = id === 'raise' ? `raised to ${chips(a.to ?? 0)}` : id === 'call' ? 'called' : 'folded';
      let size: Grade['size'];
      if (id === 'raise' && a.to != null) {
        const ratio = a.to / (3 * s.currentBet);
        // All-in for less than a normal raise is all you have: never a size mistake.
        size = a.to >= legal.maxTo && ratio < 1 ? { verdict: 'ok', text: `All-in for ${chips(a.to)} – less than a normal raise, but it's all you have.` }
          : ratio >= 0.7 && ratio <= 1.5
          ? { verdict: 'good', text: `${chips(a.to)} is a normal raise – about 3× their bet.` }
          : { verdict: ratio >= 0.5 && ratio <= 2.2 ? 'ok' : 'mistake', dir: ratio < 0.7 ? 'too-small' : 'too-big', text: ratio < 0.7 ? `${chips(a.to)} is a small raise – it gives them a cheap price to call. About 3× their bet (${chips(3 * s.currentBet)}) is normal.` : `${chips(a.to)} is a big raise – only better hands continue against it. About 3× their bet (${chips(3 * s.currentBet)}) is normal.` };
      }
      const sizeBad = size?.verdict === 'mistake' && verdict !== 'mistake';
      const headline = sizeBad ? `Mistake – you ${did}; about ${chips(3 * s.currentBet)} (3× their bet) is the normal size.`
        : verdict === 'good' ? `Good – you ${did}.` : verdict === 'ok' ? `Fine – you ${did}.` : `Mistake – you ${did}; an expert would ${bestLine.toLowerCase()}.`;
      const g: Grade = { verdict, headline, why: reason.replace(/\*\*/g, ''), leak, size: size && { ...size, brief: size.text }, visual: needHave };
      const base: CardBase = { hole: hero.hole, board: s.board, sitText, spot: `${showHole(hero.hole)} on ${boardTxt}, ${betTxt}; you ${did}` };
      let main: CoachCard | undefined, sizeCard: CoachCard | undefined;
      if (verdict === 'mistake') {
        const price = { C, pot, finalPot };
        const call = { verdict: callV, laterHelps: drawing && evDirect < 0 && evDirect + free + implied >= 0 };
        const raise = id === 'raise' ? raiseInfo() : undefined;
        if (drawing) {
          const what = id === 'call' ? 'called-without-odds' : id === 'fold' ? 'folded-with-odds' : 'raised-weak-draw';
          const cards = ahead!.per.map((x) => ({ card: x.card, share: x.share, makes: makesLabel(hero.hole, s.board, x.card) }));
          main = drawCard(base, { path: `call-draw/${what}`, who, bestLine, ...price, call, cards, free: s.street === 'flop' ? { check: checkNext } : undefined, implied: { pay: ahead!.per.reduce((t, x) => t + x.payW, 0) / ahead!.per.length, nextBet }, raise });
        } else {
          const what = id === 'call' ? 'called-behind' : id === 'fold' ? 'folded-ahead' : 'raised-wrongly';
          main = madeCard(base, { path: `call-made/${what}`, who, bestLine, river, ...price, call, groups: groupEq(hero.hole, s.board, r, river), raise });
        }
      }
      if (size?.verdict === 'mistake' && size.dir && a.to != null) sizeCard = raiseSizeCard(base, { path: `bet-size/${size.dir}`, to: a.to, currentBet: s.currentBet, decisionRight: verdict !== 'mistake' });
      if (main || sizeCard) g.card = main ? { ...main, size: sizeCard } : sizeCard;
      return g;
    },
  };
}

const KIND_LABEL: Record<Kind, string> = { strong: 'Strong hands', medium: 'A pair', draw: 'Draws', weak: 'Little or nothing' };
/**
 * Your chance against each kind of hand in a range (fast evaluator). `showdownOnly`: with the
 * cards out now; otherwise one card ahead, where a card that leaves you with nothing is a loss
 * (the same rule as oneCardAhead). `weightOf` scales each combo, e.g. by its chance to call a raise.
 */
function groupEq(hero: Combo, board: Card[], r: Range, showdownOnly: boolean, weightOf?: (c: Combo) => number): { label: string; w: number; eq: number }[] {
  const kinds: Kind[] = ['strong', 'medium', 'draw', 'weak'];
  const num = { strong: 0, medium: 0, draw: 0, weak: 0 }, den = { strong: 0, medium: 0, draw: 0, weak: 0 }, wt = { strong: 0, medium: 0, draw: 0, weak: 0 };
  const b = toIdx(board), h = toIdx(hero);
  const cards = showdownOnly ? [] : remainingDeck([...hero, ...board]).map((card) => {
    const nb = [...board, card];
    return { i: toIdx([card])[0], own: hasOwnHand(hero, nb), hs: fastScore([...h, ...b, toIdx([card])[0]]) };
  });
  const hs0 = fastScore([...h, ...b]);
  const v = new Int32Array(b.length + 3);
  b.forEach((x, k) => { v[2 + k] = x; });
  for (const { c, w: w0 } of live(r)) {
    const w = w0 * (weightOf ? weightOf(c) : 1);
    if (w <= 0) continue;
    let k = classify(c, board);
    if (board.length >= 5 && k === 'draw') k = 'weak';
    const ci = toIdx(c);
    v[0] = ci[0]; v[1] = ci[1];
    wt[k] += w;
    if (showdownOnly || board.length >= 5) {
      const vs = fastScore(v, 2 + b.length);
      num[k] += w * (hs0 > vs ? 1 : hs0 === vs ? 0.5 : 0); den[k] += w;
      continue;
    }
    for (const x of cards) {
      if (x.i === ci[0] || x.i === ci[1]) continue;
      den[k] += w;
      if (!x.own) continue;
      v[2 + b.length] = x.i;
      const vs = fastScore(v, 3 + b.length);
      num[k] += w * (x.hs > vs ? 1 : x.hs === vs ? 0.5 : 0);
    }
  }
  // Weight by showdowns counted (as oneCardAhead does), so the groups add up to the same overall chance.
  return kinds.filter((k) => wt[k] > 0).map((k) => ({ label: KIND_LABEL[k], w: den[k], eq: den[k] ? num[k] / den[k] : 0 }));
}

/** What the next card makes for you, for the deck table: "a straight", "a pair of nines", or "" for nothing. */
function makesLabel(hole: Combo, board: Card[], card: Card): string {
  const nb = [...board, card];
  if (!hasOwnHand(hole, nb)) return '';
  const v = evaluate([...hole, ...nb]);
  if (v.category === Category.Pair) {
    const nr = nb.map((c) => c[0]);
    const pr = hole[0][0] === hole[1][0] ? hole[0][0] : hole.map((c) => c[0]).find((x) => nr.includes(x));
    return pr ? `a pair of ${rankPlural(pr)}` : 'a pair';
  }
  return CATEGORY_NAME[v.category];
}

const cap = (x: string) => x[0].toUpperCase() + x.slice(1);

// ------------------------------------------------------------------ checked to you (bet or check, and how much)
const FRACS = [1 / 3, 1 / 2, 2 / 3, 1] as const;
const FRAC_LABEL = ['⅓ pot', '½ pot', '⅔ pot', 'pot'];

function checkedTo(s: HandState, sk: BotSkill): Analysis {
  const hero = s.players[HERO];
  const bb = s.blinds.bb;
  const legal = legalActions(s);
  const pot = potTotal(s);
  const river = s.street === 'river';
  const dead = [...hero.hole, ...s.board];
  const oppSeats = s.players.filter((p) => p.seat !== HERO && !p.folded).map((p) => p.seat);
  const aggr = preflopAggressor(s);
  const ranges = oppSeats.map((seat) => rangeOf(s, seat, dead, sk));

  // Per opponent, per live combo: hero's equity (river: showdown; earlier: one card ahead per combo).
  const deck = river ? [] : remainingDeck(dead);
  const heroNext = deck.map((card) => ({ card, score: evaluate([...hero.hole, ...s.board, card]).score, own: hasOwnHand(hero.hole, [...s.board, card]) }));
  const eqOf = (c: Combo): number => {
    if (river) return showdown(hero.hole, c, s.board);
    let wn = 0, n = 0;
    for (const h of heroNext) {
      if (h.card === c[0] || h.card === c[1]) continue;
      n++;
      const vv = evaluate([...c, ...s.board, h.card]).score;
      const res = h.score > vv ? 1 : h.score === vv ? 0.5 : 0;
      // With nothing of your own you can't call a later bet, but it may check down: count half.
      wn += h.own ? res : res * 0.5;
    }
    return n ? wn / n : 0;
  };
  const per = ranges.map((r) => [...live(r)].map(({ c, w }) => ({ c, w, eq: eqOf(c) })));
  const eqVs = per.map((list) => { let a = 0, t = 0; for (const x of list) { a += x.w * x.eq; t += x.w; } return t ? a / t : 0; });
  const eqAll = eqVs.reduce((a, b) => a * b, 1);

  // EV of a bet of `bet` chips (one street, rough): fold → win pot; call → showdown share of the bigger pot; raise → we fold unless strong.
  const ctxBase = { street: s.street, board: s.board, bb };
  const sizeRow = (frac: number) => {
    const bet = Math.max(Math.min(legal.maxTo, Math.max(legal.minTo, Math.round((pot * frac) / (bb / 2)) * (bb / 2))), legal.minTo);
    let allFold = 1, eqIfCalled = 1, callers = 0;
    const folds: number[] = [];
    per.forEach((list, k) => {
      let f = 0, cont = 0, eqC = 0, t = 0;
      for (const x of list) {
        const d = policy(synthCtx({ ...ctxBase, pos: s.pos[oppSeats[k]] }, pot + bet, bet, oppSeats.length, oppSeats[k] === aggr, 1), x.c, sk);
        f += x.w * d.fold; cont += x.w * (1 - d.fold); eqC += x.w * (1 - d.fold) * x.eq; t += x.w;
      }
      const pf = t ? f / t : 1;
      folds.push(pf);
      allFold *= pf;
      callers += 1 - pf;
      eqIfCalled *= cont > 0 ? eqC / cont : eqVs[k];
    });
    const called = 1 - allFold;
    const ev = allFold * pot + called * (eqIfCalled * (pot + bet * (1 + Math.max(1, callers))) - bet);
    const bluffNeed = bet / (pot + bet);
    return { frac, bet, allFold, eqIfCalled, ev, bluffNeed, folds, callers };
  };
  const rows = FRACS.map(sizeRow).filter((row, i, all) => all.findIndex((x) => x.bet === row.bet) === i);
  const labelOf = (row: { frac: number }) => FRAC_LABEL[FRACS.indexOf(row.frac as never)];
  const half = rows.find((x) => x.frac === 1 / 2) ?? rows[0];
  const evCheck = eqAll * pot;
  const topRow = rows.reduce((a, b) => (b.ev > a.ev ? b : a));
  const margin = 0.03 * pot;
  const betBetter = topRow.ev > evCheck + margin;
  // Sizes within a small margin of the best are all "good". Among those, prefer ⅔ pot, then ½:
  // one steady size for value and bluffs alike, so your size never gives your hand away.
  const inBand = (row: (typeof rows)[number]) => row.ev >= topRow.ev - 2 * margin;
  const PREF = [2 / 3, 1 / 2, 1, 1 / 3];
  // Value bets: against players who call this much, bigger wins more – but any ½-pot-or-bigger
  // value bet is good, so the standard ⅔ is never marked down.
  const valueSpot = topRow.eqIfCalled >= 0.5;
  const valueGood = (row: (typeof rows)[number]) => valueSpot && row.frac >= 1 / 2 && row.ev > evCheck + margin;
  const rowVerdict = (row: (typeof rows)[number]): Verdict => {
    if (betBetter && valueGood(row)) return 'good';
    if (betBetter) return inBand(row) ? 'good' : row.ev >= evCheck ? 'ok' : 'mistake';
    return row.ev >= evCheck - margin ? 'ok' : 'mistake';
  };
  // The size we recommend: ⅔ pot (then ½) whenever it grades good – one steady size for value and bluffs.
  const bestRow = PREF.map((f) => rows.find((x) => x.frac === f)).find((x) => x && (inBand(x) || valueGood(x))) ?? topRow;
  // Passing up a bluff is fine for a learner; passing up value with a strong hand is the leak.
  const checkV: Verdict = !betBetter ? 'good' : bestRow.eqIfCalled < 0.5 || bestRow.ev - evCheck < 4 * margin ? 'ok' : 'mistake';

  const valueBet = bestRow.eqIfCalled >= 0.5;
  const protect = !valueBet && eqAll >= 0.5;
  const names = oppSeats.map((seat) => botName(s, seat)).join(' and ');
  // The reason and its picture are about one size: the one you bet, or the expert's pick if you checked.
  const bluffBars = (row: (typeof rows)[number]): WorkingVisual => ({ kind: 'bars', need: Math.round(row.bluffNeed * 100), have: Math.round(row.allFold * 100), needLabel: `need ${pc(row.bluffNeed)} folds`, haveLabel: `they fold ${pc(row.allFold)}` });
  const reasonFor = (row: (typeof rows)[number]): { why: string; visual?: WorkingVisual } => {
    const r = reasonCore(row);
    // When the bars show another size slightly ahead, say why the steady size is still the pick.
    if (betBetter && row === bestRow && bestRow !== topRow) r.why += ` ${labelOf(bestRow)} is the pick: sizes near the top work about as well, and a steady size doesn't give your hand away.`;
    return r;
  };
  const reasonCore = (row: (typeof rows)[number]): { why: string; visual?: WorkingVisual } => {
    if (betBetter && valueBet) return { why: `Bet for value: when ${names} call${oppSeats.length > 1 ? '' : 's'}, you still win about ${pc(row.eqIfCalled)} – worse hands are paying you. Any bet from ½ pot up is good.` };
    if (betBetter && protect) return { why: `Bet to protect your hand: you're ahead (${pc(eqAll)}), but many hands behind could catch up for free. A bet makes them fold or pay.` };
    if (betBetter) return { why: `Bet as a bluff: ${chips(row.bet)} needs them all to fold ${pc(row.bluffNeed)} of the time; they fold about ${pc(row.allFold)}. Checking is fine too.`, visual: bluffBars(row) };
    if (eqAll >= 0.45) return { why: `Check: you win a fair share at showdown (${pc(eqAll)}), but a bet mostly gets called by better hands and folds out worse ones.` };
    return { why: `Check: a bluff needs more folds than you'll get – ${chips(row.bet)} needs ${pc(row.bluffNeed)}, they fold about ${pc(row.allFold)}.`, visual: bluffBars(row) };
  };

  const read: WorkingStep[] = [];
  read.push({ brief: `Your hand: ${handLabel(hero.hole, s.board)}.`, text: `${ord[0]} **What you're holding:** ${handLabel(hero.hole, s.board)}.` });
  oppSeats.forEach((seat, k) => read.push({ brief: `${botName(s, seat)} likely has (you win about ${pc(eqVs[k])} against it):`, text: `${makeupLine(ranges[k], s.board, botName(s, seat))} Against those hands you win about **${pc(eqVs[k])}**${river ? '' : ' (looking one card ahead)'}.`, visual: makeupVisual(ranges[k], s.board) }));
  const firstToAct = !s.log.some((a) => a.street === s.street && a.kind !== 'post' && a.seat !== HERO);
  read.push({ brief: `Pot ${chips(pot)} – ${firstToAct ? (aggr === HERO ? 'first to act; you raised before the flop' : 'first to act') : "checked to you"}.`, text: `${ord[1]} **The pot:** ${chips(pot)}${firstToAct ? `, and you're first to act – ${aggr === HERO ? 'you raised before the flop, so a bet here is a "continuation bet"' : aggr >= 0 ? `a bet here is a "lead" into ${botName(s, aggr)}, who raised before the flop` : 'nobody raised before the flop'}` : ", and it's checked to you"}.`, visual: { kind: 'bars', need: 50, have: Math.round(eqAll * 100), needLabel: 'half', haveLabel: `your share ${pc(eqAll)}` } });

  const think: WorkingStep[] = [];
  think.push({ text: `**Each bet size (rough – this street only):** ${rows.map((row) => `${labelOf(row)} (${chips(row.bet)}): everyone folds ${pc(row.allFold)}; if called you win ${pc(row.eqIfCalled)} → worth about ${row.ev >= 0 ? '+' : ''}${chips(row.ev)}`).join('. ')}. Check: worth about +${chips(evCheck)}.` });

  const options: CoachOption[] = [{ id: 'check', label: 'Check', verdict: checkV, why: '', worth: evCheck }];
  if (legal.canBetOrRaise) rows.forEach((row) => options.push({ id: 'bet', label: `Bet ${labelOf(row)} (${chips(row.bet)})`, verdict: rowVerdict(row), why: '', to: row.bet, worth: row.ev }));
  const bestLine = betBetter ? `Bet ${labelOf(bestRow)} (${chips(bestRow.bet)})` : 'Check';

  return {
    kind: 'checked-to', street: s.street, title: `${cap(s.street)} – ${firstToAct ? 'first to act' : 'checked to you'}`, read, think, options, bestLine,
    grade: (a) => {
      type Row = (typeof rows)[number];
      const cardRow = (row: Row, label?: string) => ({ label: label ?? labelOf(row), bet: row.bet, folds: row.folds, eqIfCalled: row.eqIfCalled, callers: row.callers });
      const base = (did: string): CardBase => ({ hole: hero.hole, board: s.board, sitText: `${cap(s.street)} · pot ${chips(pot)} · ${firstToAct ? 'first to act' : 'checked to you'} · blinds ${chips(s.blinds.sb)}/${chips(bb)}`, spot: `${showHole(hero.hole)} on ${showHole(s.board)}, pot ${chips(pot)}, ${firstToAct ? 'first to act' : 'checked to you'}; you ${did}` });
      const input = (path: CoachCard['path'], mine: 'check' | 'fold' | Row, reason: string) => {
        const list = rows.map((row) => cardRow(row));
        let mineIdx: 'check' | 'fold' | number = typeof mine === 'string' ? mine : rows.indexOf(mine);
        if (typeof mine !== 'string' && mineIdx === -1) { list.push(cardRow(mine, `${Math.round((mine.bet / pot) * 100)}% pot`)); mineIdx = list.length - 1; }
        return { path, names: oppSeats.map((seat) => botName(s, seat)), pot, bestLine, reason, eqVs, rows: list, bestIdx: betBetter ? rows.indexOf(bestRow) : -1, mine: mineIdx, valueBet, bluff: betBetter && !valueBet && !protect };
      };
      if (a.kind === 'check' || a.kind === 'call') {
        const r0 = reasonFor(betBetter ? bestRow : half);
        const g: Grade = { verdict: checkV, headline: checkV === 'good' ? 'Good – you checked.' : checkV === 'ok' ? `Fine – you checked; ${bestLine.toLowerCase()} wins a little more.` : `Mistake – you checked; an expert would ${bestLine.toLowerCase()}.`, why: r0.why, visual: r0.visual, leak: 'bet-check' };
        if (checkV === 'mistake') g.card = betCheckCard(base('checked'), input('bet-check/checked-missed-bet', 'check', r0.why));
        return g;
      }
      if (a.kind === 'fold') {
        return { verdict: 'mistake', headline: 'Mistake – you folded when you could check for free.', why: 'Never fold when checking costs nothing.', leak: 'bet-check', card: betCheckCard(base('folded'), input('bet-check/folded-free-check', 'fold', 'Never fold when checking costs nothing.')) };
      }
      const to = a.to ?? 0;
      const frac = to / pot;
      const nearest = rows.reduce((x, y) => (Math.abs(y.frac - frac) < Math.abs(x.frac - frac) ? y : x));
      // Sizes well off the grid (under ¼ pot, over 1½ pot, all-in) are worked out at their own size.
      const row = frac > 1.5 || frac < 0.25 || to >= legal.maxTo ? sizeRow(Math.min(frac, legal.maxTo / pot)) : nearest;
      const v = rowVerdict(row);
      const betVerdict: Verdict = betBetter ? 'good' : v;
      const sizeV: Verdict = v;
      const sizeText = `Your ${chips(to)} (${pc(frac)} of the pot): everyone folds about ${pc(row.allFold)}; when called you win ${pc(row.eqIfCalled)}.${betBetter && !inBand(row) ? ` ${labelOf(bestRow)} (${chips(bestRow.bet)}) works out a bit better.` : ''}`;
      // A bad size lowers the bet-or-check verdict only to "fine" (the size is graded on its own), but the headline says the worse of the two.
      const verdict: Verdict = betBetter ? (sizeV === 'mistake' ? 'ok' : 'good') : betVerdict;
      const sizeMistake = betBetter && sizeV === 'mistake';
      const headline = sizeMistake ? `Mistake – you bet ${chips(to)}; ${bestLine.toLowerCase()} is the better size.`
        : verdict === 'good' ? `Good – you bet ${chips(to)}.` : verdict === 'ok' ? `Fine – you bet ${chips(to)}; ${bestLine.toLowerCase()} is a little better.` : `Mistake – you bet ${chips(to)}; an expert would ${bestLine.toLowerCase()}.`;
      const r0 = reasonFor(row);
      const sizeBrief = sizeV === 'good' ? '' : `${labelOf(bestRow)} (${chips(bestRow.bet)}) works out better than ${chips(to)}.`;
      const dir: 'too-big' | 'too-small' = to > bestRow.bet ? 'too-big' : 'too-small';
      const g: Grade = { verdict, headline, why: r0.why, visual: r0.visual, leak: 'bet-check', size: betBetter ? { verdict: sizeV, text: sizeText, brief: sizeBrief, dir: sizeV === 'good' ? undefined : dir } : undefined };
      if (verdict === 'mistake') g.card = betCheckCard(base(`bet ${chips(to)}`), input('bet-check/bet-should-check', row, r0.why));
      else if (sizeMistake) g.card = betSizeCard(base(`bet ${chips(to)}`), { ...input(`bet-size/${dir}`, row, r0.why), to, dir });
      return g;
    },
  };
}


// ------------------------------------------------------------------ "Explain more" (optional AI)
const plain = (t: string) => t.replace(/\*\*/g, '').replace(/[①②③④⑤⑥⑦]\s*/g, '').replace(/\n/g, ' ');

/**
 * The coach's analysis as a practice Question, so the existing "Explain more" sheet can
 * send it to the AI. The AI is told the app's verdict and asked to explain it, not overrule it.
 */
export function aiQuestion(an: Analysis, s: HandState, action: Action, g: Grade): { q: Question; yourAnswer: string; recommended: string; grade: 'right' | 'close' | 'mistake' } {
  const hero = s.players[HERO];
  const bb = s.blinds.bb;
  const yourAnswer = action.kind === 'fold' ? 'Fold' : action.kind === 'check' ? 'Check' : action.kind === 'call' ? `Call ${chips(legalActions(s).toCall)}` : `${action.kind === 'bet' ? 'Bet' : 'Raise to'} ${chips(action.to ?? 0)}`;
  const history = s.log.filter((a) => a.kind !== 'post').map((a) => `${a.seat === HERO ? 'me' : s.players[a.seat].name} (${a.pos}) ${a.street}: ${a.kind}${a.kind === 'bet' || a.kind === 'raise' ? ` to ${chips(a.to)}` : ''}`).join('; ');
  const facts: Record<string, string> = {
    game: '6-handed no-limit cash game against bots (Play mode). All amounts are plain chip counts.',
    blinds: `${chips(s.blinds.sb)}/${chips(bb)} (small blind/big blind, in chips)`,
    my_stack: chips(hero.stack),
    my_position: POS_NAME[s.pos[HERO]],
    my_cards: `${showCard(hero.hole[0])} ${showCard(hero.hole[1])}`,
    board: s.board.map(showCard).join(' ') || 'none yet (preflop)',
    street: s.street,
    pot: chips(potTotal(s)),
    action_so_far: history || 'none',
    coach_read: an.read.map((r) => plain(r.text)).join(' | '),
    ...(g.size ? { size_verdict: `${g.size.verdict}: ${plain(g.size.text)}` } : {}),
    ...(g.card ? { mistake_type: g.card.path, mistake_card: `${g.card.title} ${plain(g.card.right)}` } : {}),
  };
  const q: Question = {
    id: `play-${s.handNo}-${s.log.length}-${hero.hole.join('')}-${s.board.join('')}`,
    skill: 'fullhand',
    format: 'home6',
    prompt: an.title,
    choices: an.options.map((o, i) => ({ id: String(i), label: o.label })),
    correct: '0',
    close: g.verdict === 'ok',
    explanation: [plain(g.why), ...an.think.map((t) => plain(t.text))].join(' '),
    facts,
  };
  return { q, yourAnswer, recommended: an.bestLine, grade: g.verdict === 'good' ? 'right' : g.verdict === 'ok' ? 'close' : 'mistake' };
}
