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
 * Simplifications are stated in the text the student sees: a call is worked out one card at a
 * time plus a stated rule for later bets (free river, a bet when you hit); bets, raises and
 * all-in calls count every card to the river as if nobody bets again; worths are "rough".
 * A choice is a mistake only when it loses at least closeCall() against the best one (spec WP3);
 * before the flop a cheap off-chart choice is a close call too (spec WP7, cheapClose).
 */
import { type Card, type HandClass, classOf, describeClass, remainingDeck, showCard } from '../cards';
import { evaluate, CATEGORY_NAME, Category } from '../evaluator';
import { type PreAction } from '../preflop';
import { SIZING, type Situation } from '../../data/ranges';
import { POS_NAME, type ChartPos, type Pos } from '../../data/positions';
import type { Question, WorkingStep, WorkingVisual } from '../scenarios/types';
import { type BotSkill, type Ctx, continueMap, ctxForDecision, policy } from './bots';
import { type Combo, type Kind, classify, combosOf, drawInfo, hasOwnHand, topShare } from './handread';
import { type Range, live, makeup, rangeOf } from './range';
import { legalActions, potTotal } from './table';
import { preflopWhy } from './preflopWhy';
import { chartEdge, getPlayChart, playAnswer, playChartKey } from './playCharts';
import { type CoachCard, chips } from './coachCard';
import { type MathResult, pctOf, productLine, signed, sumLine, tens, timesIn10 } from './cardMath';
import { myOrderFact, seatCue } from './seatOrder';
import { type BetRow, type CallerClass, type CardBase, type RaiseInfo, bbPriceMath, betCheckCard, checkWorth, rowWorth, betSizeCard, callerMix, drawCard, foldMath, handChoiceCard, madeCard, preflopSizeCard, raiseSizeCard, rankPlural, showHole } from './coachCards';
import { type RiverEq, eqToRiver, eqVsClasses, fastScore, jointOf, runShares, toIdx } from './equity';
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
  /** The mistake card: set whenever `verdict` or `size.verdict` is 'mistake'. A size is only graded when the decision itself wasn't a mistake, so a card never says both "don't raise" and "raise bigger". */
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
  /** `play` is the Play-mode chart key (playCharts.ts) the verdict came from. */
  chart?: { situation: Situation; pos: ChartPos; play?: string };
  grade: (a: Action) => Grade;
}

const HERO = 0;
const pc = (x: number) => `${Math.round(x * 100)}%`;
const r1 = (x: number) => Math.round(x * 10) / 10;
/**
 * Close call vs mistake (spec WP3): a choice is a mistake only when it loses at least this much against
 * the best choice – 3 big blinds or 10% of the pot before the decision, whichever is more (WP3; raised
 * from 1 big blind on 2026-11-28 because the coach's own estimates aren't accurate to a couple of chips).
 */
export const closeCall = (bb: number, potBefore: number) => Math.max(3 * bb, 0.1 * potBefore);

/**
 * Who calls a bet or raise: every set of callers, each player deciding on their own (fold `f[i]`,
 * call `c[i]`; whatever is left raises). `pot` already holds your chips; a caller adds `callChips[i]`.
 * Returns the chance that somebody calls and nobody raises, your chance when called – against the
 * players who actually call, weighted by the pot each set of callers makes – and the average pot then.
 * Approximation: players decide independently. `eqC` is your chance against each caller alone, or a
 * function giving your chance against a set of callers (bit i = player i) – the joint chance, which
 * beats multiplying the single chances (equity.ts `jointOf`). With a plain array the single chances multiply.
 */
export function whoCalls(pot: number, callChips: number[], f: number[], c: number[], eqC: number[] | ((mask: number) => number)): { called: number; eqIfCalled: number; potIfCalled: number } {
  let called = 0, W = 0, Pexp = 0;
  for (let m = 1; m < 1 << f.length; m++) {
    let p = 1, e = 1, P = pot;
    f.forEach((fk, i) => { if (m & (1 << i)) { p *= c[i]; if (Array.isArray(eqC)) e *= eqC[i]; P += callChips[i]; } else p *= fk; });
    if (p <= 0) continue;
    if (!Array.isArray(eqC)) e = eqC(m);
    called += p; W += p * e * P; Pexp += p * P;
  }
  return { called, eqIfCalled: Pexp > 0 ? W / Pexp : 0, potIfCalled: called > 0 ? Pexp / called : pot + callChips.reduce((a, x) => Math.max(a, x), 0) };
}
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

type WList = { c: Combo; w: number }[];
interface CardShare { card: Card; share: number; /** Only on every PAY_STEP-th card (NaN elsewhere): the bot's call is slow to work out. */ payW: number }
const PAY_CARDS = 16;
/**
 * One card ahead: for each unseen card, the weighted share of the combos the hero beats.
 * Cards that leave the hero with nothing of their own count as 0 – with nothing, you
 * can't call the next bet. `eq` is the mean over cards, as the deck grid shows it.
 * `payCall` (share of the hands you beat that call a later bet) is sampled on 16 cards spread through the deck.
 */
function oneCardAhead(hero: Combo, board: Card[], list: WList, payCall?: (c: Combo, nb: Card[]) => number): { eq: number; per: CardShare[] } {
  const deck = remainingDeck([...hero, ...board]);
  const b = toIdx(board), nb = 2 + b.length;
  const hv = new Int32Array(7), v = new Int32Array(7);
  [hv[0], hv[1]] = toIdx(hero);
  b.forEach((x, k) => { hv[2 + k] = x; v[2 + k] = x; });
  const ci = list.map(({ c }) => toIdx(c));
  const payStep = Math.ceil(deck.length / PAY_CARDS);
  const per = deck.map((card, di) => {
    const doPay = !!payCall && di % payStep === 0;
    const k = toIdx([card])[0];
    hv[nb] = k; v[nb] = k;
    const hs = fastScore(hv, nb + 1);
    const nbCards = [...board, card];
    const own = hasOwnHand(hero, nbCards);
    let wn = 0, wd = 0, payW = 0;
    list.forEach(({ c, w }, i) => {
      const x = ci[i];
      if (x[0] === k || x[1] === k) return;
      wd += w;
      if (!own) return;
      v[0] = x[0]; v[1] = x[1];
      const vs = fastScore(v, nb + 1);
      const res = hs > vs ? 1 : hs === vs ? 0.5 : 0;
      wn += w * res;
      if (res === 1 && doPay) payW += w * payCall!(c, nbCards);
    });
    return { card, share: wd ? wn / wd : 0, payW: !doPay ? NaN : wd ? payW / wd : 0 };
  });
  return { eq: per.length ? per.reduce((a, p) => a + p.share, 0) / per.length : 0, per };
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

  // ---- what to do with the hand (Play-only charts keyed by your seat and the opener's: playCharts.ts)
  const preLog = s.log.filter((a) => a.street === 'preflop' && a.kind !== 'post');
  const firstRaise = preLog.findIndex((a) => a.kind === 'raise');
  const beforeRaise = firstRaise < 0 ? preLog : preLog.slice(0, firstRaise);
  const opener = firstRaise >= 0 ? s.pos[preLog[firstRaise].seat] : undefined;
  const chartKey = playChartKey({
    pos, raises: ctx.raises, limpers: ctx.limpers, limperPos: beforeRaise.filter((a) => a.kind === 'call').map((a) => s.pos[a.seat]),
    opener, callersOfRaise: ctx.callersOfRaise, heroRaised: ctx.myLastTo > 0, heroLimped: beforeRaise.some((a) => a.seat === HERO && a.kind === 'call'),
    currentBb: ctx.currentBet / bb,
  });
  const playChart = chartKey ? getPlayChart(chartKey) : null;
  let action: PreAction, good: PreAction[], close: PreAction[] = [], chart: Analysis['chart'];
  let ruleText: string;
  let whySteps: WorkingStep[] = [];
  if (!playChart) {
    // You raised and someone re-raised (a 3-bet): the size of the re-raise against yours decides.
    const ratio = ctx.currentBet / ctx.myLastTo;
    if (hc === 'AA' || hc === 'KK') { action = 'raise'; close = ['call']; ruleText = 'AA and KK re-raise again: you want all the chips in.'; }
    else if (['QQ', 'AKs', 'AKo'].includes(hc)) { action = 'call'; close = ['raise']; ruleText = 'QQ and AK are strong enough to continue against a re-raise – usually by calling.'; }
    else if (['JJ', 'TT', 'AQs'].includes(hc)) { action = ratio <= 3.5 ? 'call' : 'fold'; close = [ratio <= 3.5 ? 'fold' : 'call']; ruleText = `JJ, TT and AQs are borderline against a re-raise: call a normal one (up to about 3½× your raise), fold to a big one. This one is ${r1(ratio)}× your raise.`; }
    else { action = 'fold'; ruleText = 'Against a re-raise, players usually have a big pair or ace-king. Hands below JJ/AQs are behind and fold.'; }
    good = [action];
    whySteps = [{ brief: 'A re-raise usually means QQ, KK, AA or ace-king.', text: `**The re-raise:** a re-raise is the strongest signal before the flop. It usually means a big pair (QQ, KK, AA) or ace-king. Against those, only the very best hands are ahead – and middling pairs are mostly hoping to hit a set.` }];
  } else {
    const ans = playAnswer(playChart, hc);
    action = ans.action; good = ans.good; close = ans.ok;
    const chartPos = pos as ChartPos;
    const shown: Situation = playChart.situation === 'open' || playChart.situation === 'limpers' ? playChart.situation : 'raise';
    chart = { situation: shown, pos: chartPos, play: chartKey! };
    if (playChart.situation === 'open' || playChart.situation === 'limpers' || playChart.situation === 'raise') {
      const w = preflopWhy({
        hc, pos, chartPos, situation: playChart.situation, action, close, behind: behind.length, free: legal.toCall === 0, bb,
        chart: playChart, opener: chartKey!.startsWith('raise/') && !chartKey!.startsWith('raise/limped') && chartKey !== 'raise/big' ? opener : undefined,
        callers: playChart.situation === 'raise' ? ctx.callersOfRaise : 0, complete: pos === 'SB' && ctx.raises === 0,
      });
      ruleText = w.why;
      whySteps = w.steps;
      if (chartKey === 'raise/big') {
        ruleText = `${chips(ctx.currentBet)} is a big raise – ${Math.round(ctx.currentBet / bb)} big blinds – and it usually means a very strong hand. Re-raise only AA and KK; call with TT–QQ and the best aces; fold the rest.`;
        whySteps = [{ brief: 'A raise this big usually means a very strong hand.', text: '**The raise:** most players only raise this big with a very strong hand, often aces or kings. Against that, even good hands are behind.' }];
      }
    } else {
      const four = playChart.situation !== 'cold3bet';
      ruleText = playChart.situation === 'cold3bet'
        ? 'Someone raised and someone else re-raised before you. Both are strong, so you continue only with the very best hands: re-raise AA and KK, call QQ and ace-king suited, fold JJ, ace-queen and everything below.'
        : playChart.situation === '4bet'
          ? 'A 4-bet (the third raise) is mostly aces or kings. Continue only with QQ+ and ace-king: AA and KK raise again, QQ and AK call. JJ and below fold.'
          : 'Three raises in front of you: that is almost always aces or kings. Only AA and KK continue.';
      whySteps = [{
        brief: four ? 'A 4-bet is mostly aces or kings.' : 'A raise and a re-raise: both players are strong.',
        text: four
          ? '**The 4-bet:** a third raise before the flop is the strongest signal in poker – usually aces or kings, sometimes queens or ace-king. Against that, even JJ wins only about 1 time in 3, and you would have to put in most of your stack to find out.'
          : `**The re-raise:** the raiser showed a good hand, and the re-raiser showed a better one. ${hero.streetIn > 0 ? `The ${chips(hero.streetIn)} you already put in is gone either way, so don't let it pull you in` : `You haven't put any chips in yet, so you can let both go`}: only hands that beat a strong range – QQ+ and ace-king suited – continue.`,
      }];
    }
  }
  // A second action the chart rates just as good (e.g. checking over a small-blind limp).
  const also = good.find((a) => a !== action);
  if (also) ruleText += ` ${also === 'raise' ? 'Raising' : also === 'fold' ? 'Folding' : legal.toCall === 0 ? 'Checking' : pos === 'SB' && ctx.raises === 0 ? 'Completing' : 'Calling'} is just as good here.`;
  // Calling all-in, or raising isn't allowed: the choice is call or fold only (A16).
  const callAllIn = legal.toCall > 0 && (!legal.canBetOrRaise || legal.toCall >= hero.stack);
  if (callAllIn) {
    if (action === 'raise') { action = 'call'; ruleText += ' Raising isn\'t possible here, so calling is the play.'; }
    good = [...new Set(good.map((a): PreAction => (a === 'raise' ? 'call' : a)))];
    close = close.filter((a) => a !== 'raise' && !good.includes(a));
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
    // Effective stack: the most you can win or lose – your chips or the biggest stack still in, whichever is smaller (A18).
    const eff = Math.min(hero.stack + hero.streetIn, Math.max(0, ...oppSeats.map((seat) => s.players[seat].stack + s.players[seat].streetIn)));
    if (allIn && eff <= 35 * bb) return { verdict: 'ok', text: `All-in is fine with a short stack (${chips(eff)}).`, brief: `All-in is fine with a short stack (${chips(eff)}).` };
    const st = firstIn ? sizeStats(to) : null;
    const std = firstIn ? sizeStats(stdTo) : null;
    const foldTxt = (x: { all: MathResult }) => timesIn10(tens(x.all.printed));
    if (ratio >= 0.8 && ratio <= 1.4) {
      return { verdict: 'good', brief: `${chips(to)} – ${to === stdTo ? 'the standard size' : `close to the standard ${chips(stdTo)}`}.`, text: `${chips(to)} is ${to === stdTo ? 'the standard size' : `fine – close to the usual ${chips(stdTo)}`}. ${sizeRule}${st ? ` Everyone folds ${foldTxt(st)}.` : ''} Use the same size with every hand you raise, so nobody can read your cards from it.` };
    }
    const small = ratio < 0.8;
    // A size pauses the hand only when it is under half or over double the standard (2026-11-29); in between it's a close call.
    const verdict: Verdict = ratio >= 0.5 && ratio <= 2 ? 'ok' : 'mistake';
    const dir = sizeDir(to);
    if (small) {
      const need = (t: number) => pctOf(bbPriceMath(t, bb, potTotal(s), hero.streetIn).need.printed);
      // Re-raising: the share of the final pot the raiser must win to call your re-raise.
      const callNeed = (t: number) => { const add = t - ctx.currentBet; return `${Math.round((100 * add) / (potTotal(s) - hero.streetIn + t + add))}%`; };
      const reraiseWhy = ` At ${chips(to)} the raiser needs to win only ${callNeed(to)} of the time to call (at ${chips(stdTo)}: ${callNeed(stdTo)}), so nearly everyone calls and you play a crowded pot. Strong starting hands win most against one player: ace-king wins about 65% against one random hand, 48% against two and 39% against three. A bigger re-raise makes worse hands fold, or pay a lot to call as underdogs.`;
      return { verdict, dir, brief: `${chips(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} small (standard ${chips(stdTo)}).${st ? ` Everyone folds only ${foldTxt(st)} (${foldTxt(std!)} at ${chips(stdTo)}), so more players call.` : ' It gives them a cheap call.'}`, text: `${chips(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} small. ${sizeRule}${st ? ` At ${chips(to)} the big blind only needs ${need(to)} to call (at ${chips(stdTo)}: ${need(stdTo)}), so more players call and you play bigger fields with a hand that wants to thin them out. Everyone folds only ${foldTxt(st)} (vs ${foldTxt(std!)}).` : reraiseWhy}` };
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
    : `${ctx.raises === 1 ? 'Someone raised' : 'Someone re-raised'} to ${chips(ctx.currentBet)}.`;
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
  // A cheap off-chart choice is a close call, not a mistake (spec WP7).
  // - Playing a folding hand: against folding you can't lose more than you put in, so 1 big blind or less
  //   never pauses the hand, nor up to 3 big blinds when the hand sits at the chart's edge.
  // - Against a better play the loss can exceed the price (limping or folding aces), so: folding a hand the
  //   chart only calls (up to 3 big blinds); folding or limping a non-premium hand for 1 big blind; calling
  //   instead of raising with the weakest raising hands, or raising instead of calling next to raising hands
  //   (up to 3 big blinds). Folding when you can check never counts.
  const edge = playChart && ['open', 'limpers', 'raise'].includes(playChart.situation) ? chartEdge(playChart, hc) : null;
  const cheapClose = (a: PreAction, to?: number): boolean => {
    if (!edge || a === action) return false;
    // Premium hands (the top 5%) lose real value when limped or folded, however cheap.
    const notPremium = topShare(hc) >= 0.05;
    if (a === 'fold') return legal.toCall > 0 && ((action === 'call' && legal.toCall <= 3 * bb) || (legal.toCall <= bb && (edge.foldNeighbour || notPremium)));
    const stake = a === 'call' ? legal.toCall : (to ?? stdTo) - hero.streetIn;
    if (stake > 3 * bb) return false;
    if (action === 'fold') return stake <= bb || (a === 'raise' ? edge.raise : edge.call);
    return a === 'call' ? edge.foldNeighbour || (stake <= bb && notPremium) : edge.raise;
  };
  const vOf = (a: PreAction, to?: number): Verdict => (good.includes(a) ? 'good' : close.includes(a) || cheapClose(a, to) ? 'ok' : 'mistake');
  const options: CoachOption[] = [];
  if (legal.toCall > 0) options.push({ id: 'fold', label: 'Fold', verdict: vOf('fold'), why: '' });
  options.push({ id: legal.toCall > 0 ? 'call' : 'check', label: callLabel, verdict: vOf('call'), why: '' });
  if (legal.canBetOrRaise) options.push({ id: 'raise', label: `Raise to ${chips(stdTo)}`, verdict: vOf('raise'), why: '', to: stdTo });
  // Folding when you can check is never right.
  if (legal.toCall === 0) for (const o of options) if (o.id === 'check' && action === 'fold') o.verdict = 'good';
  const bestLine = action === 'raise' ? `Raise to ${chips(stdTo)}` : action === 'call' ? callLabel : legal.toCall === 0 ? 'Check' : 'Fold';

  const handTxt = showHole(hero.hole);
  const sitText = `${POS_NAME[pos]} · ${ctx.raises === 0 ? (ctx.limpers ? `${ctx.limpers} limper${ctx.limpers > 1 ? 's' : ''}` : legal.toCall === 0 ? 'nobody raised' : 'first to act') : `facing a ${ctx.raises === 1 ? 'raise' : 're-raise'} to ${chips(ctx.currentBet)}`} · blinds ${chips(s.blinds.sb)}/${chips(bb)}`;
  const spotOf = (did: string) => `${handTxt} ${pos}, ${ctx.raises === 0 ? (ctx.limpers ? `${ctx.limpers} limper${ctx.limpers > 1 ? 's' : ''}` : legal.toCall === 0 ? 'nobody raised' : 'first in') : `facing ${chips(ctx.currentBet)}`}, ${did}`;

  return {
    kind: 'preflop', street: 'preflop', title: 'Before the flop', read, think, options, bestLine, chart,
    grade: (a) => {
      const id = a.kind === 'bet' ? 'raise' : a.kind;
      const pa: PreAction = id === 'raise' ? 'raise' : id === 'call' || id === 'check' ? 'call' : 'fold';
      let verdict = vOf(pa, pa === 'raise' ? a.to : undefined);
      if (pa === 'fold' && legal.toCall === 0) verdict = 'mistake';
      if (pa === 'call' && legal.toCall === 0 && action === 'fold') verdict = 'good';
      // The size only matters when raising was right: if the right play was to check, call or fold,
      // grading the size too would tell you both "don't raise" and "raise bigger".
      const size = pa === 'raise' && a.to != null && verdict !== 'mistake' ? sizeGrade(a.to) : undefined;
      const did = pa === 'raise' ? `raised to ${chips(a.to ?? 0)}` : pa === 'call' ? (legal.toCall === 0 ? 'checked' : 'called') : 'folded';
      const sizeBad = size?.verdict === 'mistake' && verdict !== 'mistake';
      const headline = sizeBad
        ? `Mistake – you raised to ${chips(a.to ?? 0)}; the right size is ${chips(stdTo)}.`
        : verdict === 'good' ? `Good – you ${did}.` : verdict === 'ok' ? `Close call – you ${did}; ${bestLine.toLowerCase()} is slightly better.` : `Mistake – you ${did}; an expert would ${bestLine.toLowerCase()}.`;
      const g: Grade = { verdict, headline, why: ruleText.replace(/\*\*/g, ''), leak: 'preflop-hand', size };
      // ---- the mistake card
      const base: CardBase = { hole: hero.hole, board: [], sitText, pot: potTotal(s), spot: spotOf(did), seat: seatCue(s, HERO, { kind: 'preflop', raised: ctx.raises > 0 }) };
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
  const opps = s.players.filter((p) => p.seat !== HERO && !p.folded);
  const bSeat0 = bettorSeat(s);
  const bSeat = bSeat0 >= 0 ? bSeat0 : opps[0].seat;
  const who = bSeat0 >= 0 ? botName(s, bSeat) : 'they';
  const dead = [...hero.hole, ...s.board];
  const deck = remainingDeck(dead);
  const aggr = preflopAggressor(s);
  const river = s.street === 'river';
  const C = legal.toCall;
  const potRaw = potTotal(s);
  // Only chips you can win count: from each player, at most what you'll have in after calling.
  const heroTotal = hero.handIn + C;
  const finalPot = s.players.reduce((n, p) => n + Math.min(p.seat === HERO ? heroTotal : p.handIn, heroTotal), 0);
  const pot = finalPot - C;
  const capped = potRaw - pot;
  const need = C / finalPot;
  const T = closeCall(bb, pot);
  // After the call, can anyone still bet against you? If not, every card to the river counts and nothing is won later.
  const allIn = hero.stack - C <= 0 || opps.every((p) => p.stack === 0);
  const own = hasOwnHand(hero.hole, s.board);
  // The draw card and the later-street extras: a draw or nothing made yet – and a pair plus a draw too.
  const drawLike = !river && (!own || !!drawInfo(hero.hole, s.board).name);
  const credit = drawLike && !allIn;
  const betsNow = s.log.filter((a) => a.street === s.street && (a.kind === 'bet' || a.kind === 'raise')).length;

  // Everyone you have to beat: the bettor, anyone already in, and players still to act – each of those
  // counted by their chance to call (their hands weighted by it).
  const foes = [s.players[bSeat], ...opps.filter((p) => p.seat !== bSeat)].map((p) => {
    const r = rangeOf(s, p.seat, dead, sk);
    const full = [...live(r)].map(({ c, w }) => ({ c, w }));
    const toAct = !p.acted && !p.allIn && p.streetIn < s.currentBet;
    let list = full, cont = 1;
    if (toAct) {
      const ctx = synthCtx({ street: s.street, board: s.board, pos: s.pos[p.seat], bb }, potRaw + C, Math.min(s.currentBet - p.streetIn, p.stack), opps.length, p.seat === aggr, betsNow);
      let t = 0, k = 0;
      list = full.map(({ c, w }) => { const q = 1 - policy(ctx, c, sk).fold; t += w; k += w * q; return { c, w: w * q }; }).filter((x) => x.w > 0);
      cont = t ? k / t : 0;
    }
    return { seat: p.seat, name: botName(s, p.seat), r, full, list, cont, toAct };
  });
  const others = foes.slice(1);
  const othersNames = others.map((f) => f.name).join(' and ');
  /** Your chance against foe k, given your chance `x` against the hands they continue with. */
  const fac = (k: number, x: number) => (foes[k].toAct ? 1 - foes[k].cont + foes[k].cont * x : x);

  // The "later bet" rule: when you hit, you bet about 2/3 pot next street (no more than the stacks allow)
  // and they call per their own policy.
  const nextBet = Math.max(0, Math.min((2 / 3) * finalPot, hero.stack - C, s.players[bSeat].stack));
  const nextBase = { street: nextStreet(s.street), pos: s.pos[bSeat], bb };
  const payCall = (c: Combo, nb: Card[]) => {
    const d = policy(synthCtx({ ...nextBase, board: nb }, finalPot + nextBet, nextBet, opps.length, false, 1), c, sk);
    return d.passive + d.aggressive;
  };
  // How often you win. River: showdown. All in: every card to the river. Otherwise: one card ahead.
  let perCard: number[] = [], shares0: number[] = [], pay: number[] = [], eq: number, eqB: number;
  let req: RiverEq[] | undefined;
  if (river) {
    req = eqToRiver(hero.hole, s.board, deck, foes.map((f) => f.list));
    eqB = req[0].eq;
    eq = req.reduce((a, x, k) => a * fac(k, x.eq), 1);
  } else {
    let sh: number[][];
    if (allIn) {
      req = eqToRiver(hero.hole, s.board, deck, foes.map((f) => f.list));
      sh = req.map((x) => x.card);
    } else {
      const ah = foes.map((f, k) => oneCardAhead(hero.hole, s.board, f.list, k === 0 && credit && nextBet > 0 ? payCall : undefined));
      sh = ah.map((a) => a.per.map((x) => x.share));
      pay = ah[0].per.map((x, i) => x.payW * others.reduce((a, _, j) => a * fac(j + 1, sh[j + 1][i]), 1));
    }
    shares0 = sh[0];
    perCard = deck.map((_, i) => sh.reduce((a, row, k) => a * fac(k, row[i]), 1));
    eq = perCard.reduce((a, x) => a + x, 0) / perCard.length;
    eqB = shares0.reduce((a, x) => a + x, 0) / shares0.length;
  }

  // Free card: on the flop, if you miss and the bettor checks the turn, you see the river for nothing.
  // Their check uses their real preflop role and the turn board, over a spread of turn cards weighted by your misses.
  let checkNext = 0;
  if (credit && s.street === 'flop') {
    const step = 7; // odd: the deck is in rank order with the suits cycling, so the samples cover every suit
    let num = 0, den = 0;
    for (let i = 0; i < deck.length; i += step) {
      const miss = 1 - perCard[i];
      if (miss <= 0) continue;
      const card = deck[i];
      const ctx = synthCtx({ street: 'turn', board: [...s.board, card], pos: s.pos[bSeat], bb }, finalPot, 0, opps.length, bSeat === aggr, 0);
      let c = 0, t = 0;
      for (const { c: cc, w } of foes[0].list) { if (cc[0] === card || cc[1] === card) continue; c += w * policy(ctx, cc, sk).passive; t += w; }
      if (t) { num += miss * (c / t); den += miss; }
    }
    checkNext = den ? num / den : 0;
  }
  const evDirect = eq * pot - (1 - eq) * C;
  const free = credit && s.street === 'flop' ? (1 - eq) * checkNext * eq * finalPot : 0;
  const paid = pay.filter((x) => !Number.isNaN(x));
  const payAvg = credit && paid.length ? paid.reduce((a, x) => a + x, 0) / paid.length : 0;
  const implied = payAvg * nextBet;
  const evCall = evDirect + free + implied;

  // ---- a raise: they fold → you win the pot; called → your chance to the river against whoever calls.
  const stdRaise = Math.max(legal.minTo, Math.min(legal.maxTo, 3 * s.currentBet));
  let raiseRes: (RaiseInfo & { ev: number; allFold: number }) | undefined;
  if (legal.canBetOrRaise && bSeat0 >= 0 && !allIn) {
    const add = stdRaise - hero.streetIn;
    const rq = eqToRiver(hero.hole, s.board, deck, foes.map((f) => f.full));
    const folds: number[] = [], eqC: number[] = [], calls: number[] = [];
    let groups: RaiseInfo['groups'];
    foes.forEach((f, k) => {
      const p = s.players[f.seat];
      const toCall = Math.min(stdRaise - p.streetIn, p.stack);
      calls.push(toCall);
      const ctx = synthCtx({ street: s.street, board: s.board, pos: s.pos[f.seat], bb }, potRaw + add, toCall, opps.length, f.seat === aggr, Math.max(2, betsNow + 1));
      let fo = 0, co = 0, ec = 0, t = 0;
      const g = { strong: [0, 0, 0], medium: [0, 0, 0], draw: [0, 0, 0], weak: [0, 0, 0] } as Record<Kind, number[]>;
      f.full.forEach(({ c, w }, i) => {
        const q = 1 - policy(ctx, c, sk).fold;
        fo += w * (1 - q); co += w * q; ec += w * q * rq[k].combo[i]; t += w;
        if (foes.length === 1 && q > 0) {
          let kind = classify(c, s.board);
          if (river && kind === 'draw') kind = 'weak';
          const n = rq[k].count[i];
          g[kind][0] += w * q; g[kind][1] += w * q * n * rq[k].combo[i]; g[kind][2] += w * q * n;
        }
      });
      folds.push(t ? fo / t : 1);
      eqC.push(co > 0 ? ec / co : rq[k].eq);
      if (foes.length === 1) groups = (['strong', 'medium', 'draw', 'weak'] as Kind[]).filter((x) => g[x][0] > 0).map((x) => ({ label: KIND_LABEL[x], w: g[x][0], eq: g[x][2] ? g[x][1] / g[x][2] : 0 }));
    });
    const allFold = folds.reduce((a, x) => a * x, 1);
    // A bot that re-raises is counted as calling (re-raises after the flop are rare).
    const { called, eqIfCalled, potIfCalled } = whoCalls(potRaw + add, calls, folds, folds.map((x) => 1 - x), eqC);
    const ev = allFold * potRaw + called * (eqIfCalled * potIfCalled - add);
    raiseRes = { to: stdRaise, add, pot: potRaw, names: foes.map((f) => f.name), folds, eqIfCalled, potIfCalled, groups, ev, allFold };
  }

  // ---- verdicts: the best choice is good; another is a mistake only when it loses at least T against it.
  const evRaise = raiseRes ? raiseRes.ev : -Infinity;
  const best: 'fold' | 'call' | 'raise' = evRaise > Math.max(evCall, 0) ? 'raise' : evCall >= 0 ? 'call' : 'fold';
  const bestEv = Math.max(evRaise, evCall, 0);
  // Calling is a mistake only when it loses chips outright; folding only when calling would win T;
  // passing up a raise that only beats folding is fine for a learner.
  const callV: Verdict = best === 'call' ? 'good' : evCall <= -T ? 'mistake' : 'ok';
  const foldV: Verdict = best === 'fold' ? 'good' : evCall >= T ? 'mistake' : 'ok';
  // With everyone else all in, nobody can call a raise: it plays exactly like a call (the extra chips come back).
  const raiseIsCall = allIn && legal.canBetOrRaise;
  const raiseV: Verdict = raiseIsCall ? callV : best === 'raise' ? 'good' : bestEv - evRaise >= T ? 'mistake' : 'ok';
  const later = free > implied ? 'the free cards you\'ll sometimes get' : 'the extra chips you win when you hit';
  let reason: string;
  if (best === 'raise') {
    reason = `Raise: ${foes.length > 1 ? 'everyone folds' : `${who} folds`} about ${pc(raiseRes!.allFold)} of the time, and when called you still win about ${pc(raiseRes!.eqIfCalled)} by the river – worth about +${chips(evRaise)}, more than calling (${evCall >= 0 ? '+' : '−'}${chips(Math.abs(evCall))}).${callV === 'ok' ? ' Calling is fine too.' : ''}`;
  } else if (best === 'call') {
    if (evDirect >= 0) reason = `You need ${pc(need)} and you have about ${pc(eq)}. The price is right – call.${foldV === 'ok' ? ' It\'s close, so folding is fine too.' : ''}`;
    else reason = `On today's price alone it's a fold (need ${pc(need)}, have ${pc(eq)}), but ${later} make up the gap. ${foldV === 'ok' ? 'Calling is OK; folding is fine too.' : 'Call.'}`;
  } else if (callV === 'ok') {
    reason = `You need ${pc(need)} and you have about ${pc(eq)}${credit && free + implied > 0 ? ' with the later streets counted' : ''} – too close to matter. Folding and calling are both fine.`;
  } else {
    reason = `You need ${pc(need)} and you have about ${pc(eq)}${credit ? ', and what you win later doesn\'t close the gap' : ''}. Fold – calling here loses chips over time.`;
  }

  // ---- read (facts)
  const needHave: WorkingVisual = { kind: 'bars', need: Math.round(need * 100), have: Math.round(eq * 100), needLabel: `need ${pc(need)}`, haveLabel: `have ${pc(eq)}` };
  const read: WorkingStep[] = [];
  read.push({ brief: `Your hand: ${handLabel(hero.hole, s.board)}.`, text: `${ord[0]} **What you're holding:** ${handLabel(hero.hole, s.board)}.` });
  read.push({ brief: `What ${who} likely has, from how they've bet:`, text: makeupLine(foes[0].r, s.board, who), visual: makeupVisual(foes[0].r, s.board) });
  if (!river) {
    const full = deck.filter((_, i) => perCard[i] >= 0.8);
    const part = deck.filter((_, i) => perCard[i] >= 0.2 && perCard[i] < 0.8);
    if (drawLike || full.length + part.length <= 20) {
      read.push({
        brief: drawLike ? `Your outs: ${full.length} cards win${part.length ? `, ${part.length} more sometimes` : ''}.` : `Next cards that keep you ahead: ${full.length}${part.length ? ` (+${part.length} sometimes)` : ''}.`,
        text: drawLike ? `Your outs against those hands: **${full.length}** cards win almost every time${part.length ? `, ${part.length} more win sometimes` : ''}${allIn ? ' (counting the river too)' : ''}.` : `Cards that keep you ahead or put you ahead: ${full.length} almost always, ${part.length} sometimes.`,
        visual: { kind: 'cards', groups: [{ label: 'win almost always', cards: full }, ...(part.length ? [{ label: 'win sometimes', cards: part }] : [])].filter((g) => g.cards.length) },
      });
    }
  }
  read.push({
    brief: `Calling costs ${chips(C)}; the pot becomes ${chips(finalPot)}.`,
    text: `${ord[1]} **What it costs:** ${capped > 0 ? `you have only ${chips(C)} left, so only ${chips(pot)} of the pot can be yours (the other ${chips(capped)} goes back to whoever put it in)` : `the pot is ${chips(pot)} with their bet in it`}. You pay ${chips(C)} to call, and the pot ends at ${chips(finalPot)}. Your ${chips(C)} is **${pc(need)}** of it, so you need to win ${pc(need)} of the time.`,
    visual: { kind: 'slice', mine: C, others: [{ label: capped > 0 ? 'pot you can win' : 'pot with their bet', bb: pot }], pct: Math.round(need * 100) },
  });
  read.push({
    brief: river ? `You need to win ${pc(need)}. You win about ${pc(eq)}.` : allIn ? `You need to win ${pc(need)}. By the river you win about ${pc(eq)}.` : `You need to win ${pc(need)}. On the next card you win about ${pc(eq)}.`,
    text: river
      ? `${ord[2]} **How often you win:** against those hands you win about **${pc(eq)}** at showdown.`
      : allIn
        ? `${ord[2]} **How often you win by the river:** about **${pc(eq)}**. Nobody can bet after this call, so every card to the river counts.`
        : `${ord[2]} **How often you win on the next card:** about **${pc(eq)}** (${deck.length} unseen cards; cards that leave you with nothing count as losses, because you can't call the next bet with nothing).`,
    visual: needHave,
  });
  if (others.length) {
    const waiting = others.filter((f) => f.toAct).map((f) => f.name);
    read.push({ brief: `Against ${who} alone you'd win about ${pc(eqB)}; with ${othersNames} in too, about ${pc(eq)}.`, text: `(Against ${who} alone you'd win about ${pc(eqB)}. You have to beat ${othersNames} too, so it's about ${pc(eq)} – that's the number used here.${waiting.length ? ` ${waiting.join(' and ')} still ${waiting.length > 1 ? 'have' : 'has'} to act, counted by how often they'd call.` : ''})` });
  }

  // ---- think
  const think: WorkingStep[] = [];
  {
    // A hundred plays, from the rounded win chance – the same as the card's tiles, so the sign always matches.
    const w = Math.round(eq * 100);
    const net = w * finalPot - 100 * C;
    think.push({
      brief: `Play it 100 times: win ${w}, lose ${100 - w} → ${net > 0 ? `up ${chips(net)}` : net < 0 ? `down ${chips(-net)}` : 'break even'}.`,
      text: `**Play it 100 times:** you win about ${w} times and lose ${100 - w}. You pay ${chips(C)} × 100 = ${chips(100 * C)} and collect the ${chips(finalPot)} pot ${w} times (${chips(w * finalPot)}). ${net > 0 ? `Up ${chips(net)}` : net < 0 ? `Down ${chips(-net)}` : 'Break even'} on today's price.`,
    });
  }
  if (credit) {
    const lines: string[] = [];
    if (s.street === 'flop') lines.push(`**Free cards:** if you miss the turn, ${who} checks about ${pc(checkNext)} of the time and you see the river for free – worth about +${chips(free)} per call.`);
    lines.push(`**Later bets:** when you hit and bet about ${nextBet < (2 / 3) * finalPot ? 'what the stacks allow' : '⅔ pot'} (${chips(nextBet)}) next street, ${who} calls with some of those hands – worth about +${chips(implied)} per call.`);
    if (evDirect < 0) lines.push(`To break even you'd need about +${chips(-evDirect)} on average from those – you get +${chips(free + implied)}.`);
    const extras = [s.street === 'flop' && `free cards +${chips(free)}`, `bets when you hit +${chips(implied)}`].filter(Boolean).join(', ');
    think.push({ brief: `Later in the hand: ${extras} per call${evDirect < 0 ? ` (you need +${chips(-evDirect)} to break even)` : ''}.`, text: lines.join(' ') });
  }
  if (raiseRes) {
    const sgn = (x: number) => `${x >= 0 ? '+' : '−'}${chips(Math.abs(x))}`;
    think.push({ brief: `Raise to ${chips(stdRaise)}: worth about ${sgn(evRaise)}; calling ${sgn(evCall)}.`, text: `**Raising to ${chips(stdRaise)}:** ${foes.length > 1 ? 'everyone folds' : `${who} folds`} about ${pc(raiseRes.allFold)} of the time; when called you win about ${pc(raiseRes.eqIfCalled)} by the river. Worth about ${sgn(evRaise)}, against ${sgn(evCall)} for calling.` });
  }

  const options: CoachOption[] = [
    { id: 'fold', label: 'Fold', verdict: foldV, why: '' },
    { id: 'call', label: `Call ${chips(C)}`, verdict: callV, why: '' },
  ];
  if (legal.canBetOrRaise) options.push({ id: 'raise', label: `Raise to ${chips(stdRaise)}`, verdict: raiseV, why: '', to: stdRaise });
  const bestLine = best === 'raise' ? `Raise to about ${chips(stdRaise)}` : best === 'call' ? `Call ${chips(C)}` : 'Fold';
  const leak: Leak = drawLike ? 'call-draw' : 'call-made';
  const boardTxt = showHole(s.board);
  const betTxt = hero.streetIn === 0 ? `${who} bet ${chips(C)} into ${chips(potRaw - C)}` : `${chips(C)} to call into ${chips(potRaw)}`;
  const sitText = `${cap(s.street)} · ${betTxt} · blinds ${chips(s.blinds.sb)}/${chips(bb)}`;
  const madeGroups = () => {
    if (!req || river) return groupEq(hero.hole, s.board, foes[0].r, river);
    // All in: your chance to the river against each kind of hand, weighted by showdowns counted (as `eq` is).
    const g = { strong: [0, 0, 0], medium: [0, 0, 0], draw: [0, 0, 0], weak: [0, 0, 0] } as Record<Kind, number[]>;
    foes[0].list.forEach(({ c, w }, i) => { const k = classify(c, s.board); const n = req![0].count[i]; g[k][0] += w * n; g[k][1] += w * n * req![0].combo[i]; g[k][2] += w * n; });
    return (['strong', 'medium', 'draw', 'weak'] as Kind[]).filter((k) => g[k][0] > 0).map((k) => ({ label: KIND_LABEL[k], w: g[k][0], eq: g[k][1] / g[k][2] }));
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
      // As preflop: no size grade when raising itself was the wrong play.
      if (verdict === 'mistake') size = undefined;
      const sizeBad = size?.verdict === 'mistake' && verdict !== 'mistake';
      const headline = sizeBad ? `Mistake – you ${did}; about ${chips(3 * s.currentBet)} (3× their bet) is the normal size.`
        : verdict === 'good' ? `Good – you ${did}.` : verdict === 'ok' ? `Fine – you ${did}.` : `Mistake – you ${did}; an expert would ${bestLine.toLowerCase()}.`;
      const g: Grade = { verdict, headline, why: reason.replace(/\*\*/g, ''), leak, size: size && { ...size, brief: size.text }, visual: needHave };
      const base: CardBase = { hole: hero.hole, board: s.board, sitText, pot: potRaw, seat: seatCue(s, HERO, { kind: 'facing-bet' }), spot: `${showHole(hero.hole)} on ${boardTxt}, ${betTxt}; you ${did}` };
      let main: CoachCard | undefined, sizeCard: CoachCard | undefined;
      if (verdict === 'mistake') {
        const price = { C, pot, finalPot, capped: capped > 0 ? capped : undefined };
        const call = { verdict: callV, laterHelps: credit && evDirect < 0 && evCall >= 0 };
        // The raise picture: on a raise, and whenever raising was the best play.
        const raise = raiseRes && (id === 'raise' || best === 'raise') ? { ...raiseRes } : undefined;
        if (drawLike) {
          const what = id === 'call' ? 'called-without-odds' : id === 'fold' ? 'folded-with-odds' : 'raised-weak-draw';
          const cards = deck.map((card, i) => ({ card, share: perCard[i], makes: makesLabel(hero.hole, s.board, card) }));
          main = drawCard(base, { path: `call-draw/${what}`, hand: drawInfo(hero.hole, s.board).name ? 'draw' : 'nothing', who, bestLine, best, raiseIsCall, ...price, call, cards, against: others.length ? `${who} and ${othersNames}` : undefined, allIn, free: credit && s.street === 'flop' ? { check: checkNext } : undefined, implied: credit ? { pay: payAvg, nextBet } : undefined, raise });
        } else {
          const what = id === 'call' ? 'called-behind' : id === 'fold' ? 'folded-ahead' : 'raised-wrongly';
          main = madeCard(base, { path: `call-made/${what}`, nothing: !own, who, bestLine, best, raiseIsCall, river, allIn, ...price, call, groups: madeGroups(), others: others.length ? { names: othersNames, factor: eqB > 0 ? eq / eqB : 0 } : undefined, raise });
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

  // Per opponent, per live combo: hero's equity to the river (all cards dealt, as if nobody bets again).
  // Check and bet use the same measure, so their worths compare like for like.
  const lists = ranges.map((r) => [...live(r)].map(({ c, w }) => ({ c, w })));
  const req = eqToRiver(hero.hole, s.board, remainingDeck(dead), lists);
  const per = lists.map((list, k) => list.map((x, i) => ({ ...x, eq: req[k].combo[i] })));
  const eqVs = per.map((list) => { let a = 0, t = 0; for (const x of list) { a += x.w * x.eq; t += x.w; } return t ? a / t : 0; });
  // Against two or more players: the joint chance (all of them at once), not the product of the single chances.
  const eqAll = per.length > 1 ? jointOf(req.map((q) => runShares(q))) : eqVs[0] ?? 1;
  const T = closeCall(bb, pot);

  // Worth of a bet of `bet` chips (rough): everyone folds → win the pot; somebody calls → your share of the
  // pot those callers make; somebody raises → you call only when your chance against raising hands pays.
  const ctxBase = { street: s.street, board: s.board, bb };
  const sizeRow = (frac: number) => {
    const bet = Math.max(Math.min(legal.maxTo, Math.max(legal.minTo, Math.round((pot * frac) / (bb / 2)) * (bb / 2))), legal.minTo);
    const folds: number[] = [], calls: number[] = [], raises: number[] = [], eqC: number[] = [], eqR: number[] = [], callW: Float64Array[] = [];
    per.forEach((list, k) => {
      let f = 0, c = 0, a = 0, ec = 0, ea = 0, t = 0;
      const ctx = synthCtx({ ...ctxBase, pos: s.pos[oppSeats[k]] }, pot + bet, bet, oppSeats.length, oppSeats[k] === aggr, 1);
      const cw = new Float64Array(list.length);
      callW.push(cw);
      for (const [i, x] of list.entries()) {
        const d = policy(ctx, x.c, sk);
        cw[i] = x.w * d.passive;
        f += x.w * d.fold; c += x.w * d.passive; a += x.w * d.aggressive; ec += x.w * d.passive * x.eq; ea += x.w * d.aggressive * x.eq; t += x.w;
      }
      folds.push(t ? f / t : 1); calls.push(t ? c / t : 0); raises.push(t ? a / t : 0);
      eqC.push(c > 0 ? ec / c : eqVs[k]); eqR.push(a > 0 ? ea / a : eqVs[k]);
    });
    const allFold = folds.reduce((x, y) => x * y, 1);
    // Who calls (nobody raising): your chance when called is against the players who actually call.
    // Two or more callers: your joint chance against the hands each of them calls with.
    const callShares = per.length > 1 ? req.map((q, k) => runShares(q, callW[k])) : [];
    const eqOf = (m: number) => {
      const ks = per.map((_, k) => k).filter((k) => m & (1 << k));
      return ks.length === 1 ? eqC[ks[0]] : jointOf(ks.map((k) => callShares[k]));
    };
    const wc = whoCalls(pot + bet, folds.map(() => bet), folds, calls, per.length > 1 ? eqOf : eqC);
    const called = wc.called;
    const eqIfCalled = wc.called > 0 ? wc.eqIfCalled : eqAll;
    const potIfCalled = wc.potIfCalled;
    const raised = 1 - raises.reduce((x, y) => x * (1 - y), 1);
    const rw = raises.reduce((x, y) => x + y, 0);
    let raise: { share: number; to: number; eq: number; call: boolean } | undefined;
    if (raised > 0) {
      // Bots raise to about 3× the bet (bots.ts raiseSize); you can't put in more than you have.
      const to = Math.min(legal.maxTo, Math.max(3 * bet, 2 * bet + 0.5 * pot));
      const eq = rw > 0 ? raises.reduce((x, y, i) => x + y * eqR[i], 0) / rw : eqAll;
      raise = { share: raised, to, eq, call: eq * (pot + 2 * to) - to > -bet };
    }
    const ev = allFold * pot + called * (eqIfCalled * potIfCalled - bet) + (raise ? raised * (raise.call ? raise.eq * (pot + 2 * raise.to) - raise.to : -bet) : 0);
    const bluffNeed = bet / (pot + bet);
    return { frac, bet, allFold, eqIfCalled, potIfCalled, raise, ev, bluffNeed, folds, callers: calls.reduce((x, y) => x + y, 0) };
  };
  type Row = ReturnType<typeof sizeRow>;
  const rows = FRACS.map(sizeRow).filter((row, i, all) => all.findIndex((x) => x.bet === row.bet) === i);
  const labelOf = (row: { frac: number }) => FRAC_LABEL[FRACS.indexOf(row.frac as never)] ?? `${Math.round(row.frac * 100)}% pot`;
  const cardRow = (row: Row, label?: string): BetRow => ({ label: label ?? labelOf(row), bet: row.bet, folds: row.folds, eqIfCalled: row.eqIfCalled, callers: row.callers, potIfCalled: row.potIfCalled, raised: row.raise });
  // The worth the card prints (from its rounded inputs): verdicts never split two choices that print the same worth.
  const shownOf = (row: Row) => rowWorth(cardRow(row), pot).value;
  const checkShown = checkWorth(eqVs, pot, eqAll);
  const half = rows.find((x) => x.frac === 1 / 2) ?? rows[0];
  const evCheck = eqAll * pot;
  const topRow = rows.reduce((a, b) => (b.ev > a.ev ? b : a));
  const margin = 0.03 * pot;
  const betBetter = topRow.ev > evCheck + margin;
  // Sizes within a small margin of the best are all "good". Among those, prefer ⅔ pot, then ½:
  // one steady size for value and bluffs alike, so your size never gives your hand away.
  const inBand = (row: Row) => row.ev >= topRow.ev - 2 * margin;
  const PREF = [2 / 3, 1 / 2, 1, 1 / 3];
  // Value bets: against players who call this much, bigger wins more – but any ½-pot-or-bigger
  // value bet is good, so the standard ⅔ is never marked down.
  const valueSpot = topRow.eqIfCalled >= 0.5;
  const valueGood = (row: Row) => valueSpot && row.frac >= 1 / 2 && row.ev > evCheck + margin;
  // The size we recommend: ⅔ pot (then ½) whenever it grades good – one steady size for value and bluffs.
  const bestRow = PREF.map((f) => rows.find((x) => x.frac === f)).find((x) => x && (inBand(x) || valueGood(x))) ?? topRow;
  // Close call vs mistake: a choice is a mistake only when it loses at least T (1 big blind or 10% of the
  // pot, whichever is more) against the best choice, and prints a lower worth than the recommended one.
  const bestEv = Math.max(topRow.ev, evCheck);
  const bestShown = betBetter ? shownOf(bestRow) : checkShown.value;
  const lost = (ev: number, shown: number) => bestEv - ev >= T && shown < bestShown;
  const rowVerdict = (row: Row): Verdict => {
    if (betBetter && (valueGood(row) || inBand(row))) return 'good';
    // When betting is right, any size that still beats checking is at worst a close call.
    if (betBetter && row.ev >= evCheck) return 'ok';
    return lost(row.ev, shownOf(row)) ? 'mistake' : 'ok';
  };
  // Value and protection need a hand of your own; a draw that's the favourite by the river is a semi-bluff.
  const ownHand = hasOwnHand(hero.hole, s.board);
  // Passing up a bluff or a semi-bluff is fine for a learner (checking a draw is a real option);
  // only passing up value with a made hand of your own is the leak that pauses the hand.
  const checkV: Verdict = !betBetter ? 'good' : ownHand && bestRow.eqIfCalled >= 0.5 && lost(evCheck, checkShown.value) ? 'mistake' : 'ok';
  const valueBet = ownHand && bestRow.eqIfCalled >= 0.5;
  const protect = ownHand && !valueBet && eqAll >= 0.5;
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
    if (betBetter && !river && (!ownHand || row.allFold < row.bluffNeed)) return { why: `Bet as a semi-bluff: they fold about ${pc(row.allFold)} of the time, and when called you still win about ${pc(row.eqIfCalled)} by the river – together that beats checking. Checking is fine too.`, visual: bluffBars(row) };
    if (betBetter) return { why: `Bet as a bluff: ${chips(row.bet)} needs them all to fold ${pc(row.bluffNeed)} of the time; they fold about ${pc(row.allFold)}. Checking is fine too.`, visual: bluffBars(row) };
    if (eqAll >= 0.45) return { why: `Check: you win a fair share at showdown (${pc(eqAll)}), but a bet mostly gets called by better hands and folds out worse ones.` };
    // A draw: the bet is a semi-bluff, so say so rather than calling it a bluff.
    const draw = river ? '' : drawInfo(hero.hole, s.board).name;
    if (!ownHand && draw) return { why: `Check: with a ${draw} a bet is a semi-bluff, but ${chips(row.bet)} needs folds plus your draw: they fold only about ${pc(row.allFold)}, and when called you win about ${pc(row.eqIfCalled)} by the river. Together that's worth less than checking.`, visual: bluffBars(row) };
    return { why: `Check: a bluff needs more folds than you'll get – ${chips(row.bet)} needs ${pc(row.bluffNeed)}, they fold about ${pc(row.allFold)}.`, visual: bluffBars(row) };
  };

  const read: WorkingStep[] = [];
  read.push({ brief: `Your hand: ${handLabel(hero.hole, s.board)}.`, text: `${ord[0]} **What you're holding:** ${handLabel(hero.hole, s.board)}.` });
  oppSeats.forEach((seat, k) => read.push({ brief: `${botName(s, seat)} likely has (you win about ${pc(eqVs[k])} against it):`, text: `${makeupLine(ranges[k], s.board, botName(s, seat))} Against those hands you win about **${pc(eqVs[k])}**${river ? '' : ' by the river'}.`, visual: makeupVisual(ranges[k], s.board) }));
  const firstToAct = !s.log.some((a) => a.street === s.street && a.kind !== 'post' && a.seat !== HERO);
  read.push({ brief: `Pot ${chips(pot)} – ${firstToAct ? (aggr === HERO ? 'first to act; you raised before the flop' : 'first to act') : "checked to you"}.`, text: `${ord[1]} **The pot:** ${chips(pot)}${firstToAct ? `, and you're first to act – ${aggr === HERO ? 'you raised before the flop, so a bet here is a "continuation bet"' : aggr >= 0 ? `a bet here is a "lead" into ${botName(s, aggr)}, who raised before the flop` : 'nobody raised before the flop'}` : ", and it's checked to you"}.`, visual: { kind: 'bars', need: 50, have: Math.round(eqAll * 100), needLabel: 'half', haveLabel: `your share ${pc(eqAll)}` } });

  const think: WorkingStep[] = [];
  think.push({ text: `**Each bet size (rough – “win” counts every card to the river, as if nobody bets again):** ${rows.map((row) => `${labelOf(row)} (${chips(row.bet)}): everyone folds ${pc(row.allFold)}; if called you win ${pc(row.eqIfCalled)} → worth about ${signed(rowWorth(cardRow(row), pot).printed)}`).join('. ')}. Check: worth about ${signed(checkShown.printed)}.` });

  const options: CoachOption[] = [{ id: 'check', label: 'Check', verdict: checkV, why: '', worth: evCheck }];
  if (legal.canBetOrRaise) rows.forEach((row) => options.push({ id: 'bet', label: `Bet ${labelOf(row)} (${chips(row.bet)})`, verdict: rowVerdict(row), why: '', to: row.bet, worth: row.ev }));
  const bestLine = betBetter ? `Bet ${labelOf(bestRow)} (${chips(bestRow.bet)})` : 'Check';

  return {
    kind: 'checked-to', street: s.street, title: `${cap(s.street)} – ${firstToAct ? 'first to act' : 'checked to you'}`, read, think, options, bestLine,
    grade: (a) => {
      const base = (did: string): CardBase => ({ hole: hero.hole, board: s.board, pot, seat: seatCue(s, HERO, { kind: 'checked-to', firstToAct }), sitText: `${cap(s.street)} · pot ${chips(pot)} · ${firstToAct ? 'first to act' : 'checked to you'} · blinds ${chips(s.blinds.sb)}/${chips(bb)}`, spot: `${showHole(hero.hole)} on ${showHole(s.board)}, pot ${chips(pot)}, ${firstToAct ? 'first to act' : 'checked to you'}; you ${did}` });
      const input = (path: CoachCard['path'], mine: 'check' | 'fold' | Row, reason: string) => {
        const list = rows.map((row) => cardRow(row));
        let mineIdx: 'check' | 'fold' | number = typeof mine === 'string' ? mine : rows.indexOf(mine);
        if (typeof mine !== 'string' && mineIdx === -1) { list.push(cardRow(mine, `${Math.round((mine.bet / pot) * 100)}% pot`)); mineIdx = list.length - 1; }
        return { path, names: oppSeats.map((seat) => botName(s, seat)), pot, bestLine, reason, eqVs, eqAll, rows: list, bestIdx: betBetter ? rows.indexOf(bestRow) : -1, mine: mineIdx, valueBet, bluff: betBetter && !valueBet && !protect };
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
    my_order: myOrderFact(s, HERO),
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
