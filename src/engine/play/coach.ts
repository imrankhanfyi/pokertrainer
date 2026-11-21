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
import { type Card, type HandClass, type Rng, classOf, describeClass, remainingDeck, seededRng, showCard, shuffled } from '../cards';
import { evaluate, CATEGORY_NAME, Category } from '../evaluator';
import { preflopAnswer, type PreAction } from '../preflop';
import { SIZING, type Situation } from '../../data/ranges';
import { POS_NAME, type ChartPos, type Pos } from '../../data/positions';
import type { Question, WorkingStep, WorkingVisual } from '../scenarios/types';
import { type BotSkill, type Ctx, continueMap, ctxForDecision, policy } from './bots';
import { type Combo, combosOf, drawInfo, hasOwnHand, topShare } from './handread';
import { type Range, live, makeup, rangeOf } from './range';
import { legalActions, potTotal } from './table';
import { preflopWhy } from './preflopWhy';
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
export interface Grade { verdict: Verdict; headline: string; why: string; leak: Leak; size?: { verdict: Verdict; text: string; /** Shown by default; '' hides the note (the size is fine and the options already show it). */ brief?: string }; /** One picture under the verdict. */ visual?: WorkingVisual }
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
  const B = (chips: number) => `${r1(chips / bb)}bb`;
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
    const w = preflopWhy({ hc, pos, chartPos, situation, action, close, behind: behind.length, free: legal.toCall === 0 });
    ruleText = w.why;
    whySteps = w.steps;
  }

  // ---- raise sizing
  const callers = ctx.callersOfRaise;
  const ip = pos !== 'SB' && pos !== 'BB';
  let stdTo: number, sizeRule: string;
  if (situation === 'open') { stdTo = (pos === 'SB' ? SIZING.home6.openSB : SIZING.home6.open) * bb; sizeRule = `First in, the standard raise is ${B(stdTo)}.`; }
  else if (situation === 'limpers') { stdTo = (SIZING.home6.isoBase + ctx.limpers) * bb; sizeRule = `Over limpers: ${SIZING.home6.isoBase}bb plus 1bb for each limper = ${B(stdTo)}.`; }
  else if (situation === 'raise') { stdTo = ctx.currentBet * (ip ? 3 : 4) + callers * ctx.currentBet; sizeRule = `Re-raising: about ${ip ? 3 : 4}× their raise${ip ? ' (you have position)' : ' (4× because you\'ll be out of position)'}${callers ? `, plus one more raise-size per caller` : ''} = ${B(stdTo)}.`; }
  else { stdTo = Math.round(ctx.currentBet * 2.3); sizeRule = `Re-raising a re-raise: about 2.3× = ${B(stdTo)} (or all-in if that's most of your stack).`; }
  stdTo = Math.max(legal.minTo, Math.min(legal.maxTo, stdTo));

  // Who continues at a size (only for first-in raises, where the bots' response to size is modelled).
  const sizeStats = (to: number) => {
    const raiseBb = to / bb;
    const seats = behind.map((p) => s.pos.indexOf(p));
    let allFold = 1, combosCont = 0;
    const pool: { hc: HandClass; p: number }[] = [];
    for (const seat of seats) {
      const m = continueMap(s.pos[seat], raiseBb, sk.station);
      let n = 0;
      for (const [h, p] of m) { const c = combosOf(h).length * p; n += c; pool.push({ hc: h, p: c }); }
      allFold *= 1 - n / 1326;
      combosCont += n;
    }
    const eq = pool.length ? mcEquityVsClasses(hero.hole, pool, 500, seededRng(s.handNo * 31 + to)) : 0;
    const bbNeed = pos === 'SB' ? (to - bb) / (2 * to) : (to - bb) / (2 * to + s.blinds.sb);
    const risk = pos === 'SB' ? to - s.blinds.sb : to;
    const steal = risk / (risk + s.blinds.sb + bb - (pos === 'SB' ? s.blinds.sb : 0));
    return { allFold, eq, bbNeed, steal, share: combosCont / 1326 };
  };

  const sizeGrade = (to: number): { verdict: Verdict; text: string; brief: string } => {
    const ratio = to / stdTo;
    const allIn = to >= legal.maxTo;
    if (allIn && hero.stack + hero.streetIn <= 25 * bb) return { verdict: 'ok', text: `All-in is fine with a short stack (${B(hero.stack + hero.streetIn)}).`, brief: `All-in is fine with a short stack (${B(hero.stack + hero.streetIn)}).` };
    const firstIn = situation === 'open' || situation === 'limpers';
    const st = firstIn ? sizeStats(to) : null;
    const std = firstIn ? sizeStats(stdTo) : null;
    if (ratio >= 0.8 && ratio <= 1.4) {
      return { verdict: 'good', brief: `${B(to)} – ${to === stdTo ? 'the standard size' : `close to the standard ${B(stdTo)}`}.`, text: `${B(to)} is ${to === stdTo ? 'the standard size' : `fine – close to the usual ${B(stdTo)}`}. ${sizeRule}${st ? ` Everyone folds about ${pc(st.allFold)} of the time, and when someone calls your hand wins about ${pc(st.eq)} against the hands that call.` : ''} Use the same size with every hand you raise, so nobody can read your cards from it.` };
    }
    const small = ratio < 0.8;
    const verdict: Verdict = ratio >= 0.65 && ratio <= 1.9 ? 'ok' : 'mistake';
    if (small) {
      return { verdict, brief: `${B(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} small (standard ${B(stdTo)}).${st ? ` The big blind needs only ${pc(st.bbNeed)} to call (${pc(std!.bbNeed)} at ${B(stdTo)}), so more players call.` : ' It gives them a cheap call.'}`, text: `${B(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} small. ${sizeRule}${st ? ` At ${B(to)} the big blind only needs ${pc(st.bbNeed)} to call (at ${B(stdTo)}: ${pc(std!.bbNeed)}), so more players call and you play bigger fields with a hand that wants to thin them out. Everyone folds only ${pc(st.allFold)} (vs ${pc(std!.allFold)}).` : ' A small re-raise gives them a cheap price to call and see a flop with you.'}` };
    }
    return { verdict, brief: `${B(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} big (standard ${B(stdTo)}).${st ? ` Only better hands call: you win ${pc(st.eq)} against them (${pc(std!.eq)} at ${B(stdTo)}).` : ' Only better hands call it.'}`, text: `${B(to)} is ${verdict === 'ok' ? 'a bit' : 'too'} big. ${sizeRule}${st ? ` You risk ${B(to)} to win the ${B(s.blinds.sb + bb)} in the blinds. At ${B(to)} these players continue only with their best hands (${pc(st.share)} of hands in total, vs ${pc(std!.share)} at ${B(stdTo)}), and you win just ${pc(st.eq)} against those. ${topShare(hc) < 0.05 ? `With ${describeClass(hc)} that's the opposite of what you want – you scare off the hands that would pay you.` : `So you win small pots and play big ones against better hands.`}` : ' Bigger re-raises only get called by hands that beat you.'}` };
  };

  // ---- read (before acting): facts only
  const read: WorkingStep[] = [];
  read.push({ brief: `${POS_NAME[pos]} – ${behind.length ? `${behind.length} to act after me` : 'nobody acts after me'}.`, text: `${ord[0]} **Seat:** ${POS_NAME[pos]}. ${behind.length ? `${behind.length} player${behind.length > 1 ? 's' : ''} still to act after you` : 'Nobody acts after you'}; ${lastToAct}.` });
  const story = ctx.raises === 0
    ? (ctx.limpers ? `${ctx.limpers} player${ctx.limpers > 1 ? 's' : ''} just called the big blind (limped).` : pos === 'BB' ? 'Nobody raised – you can check for free.' : 'Everyone before you folded.')
    : `${ctx.raises === 1 ? 'Someone raised' : 'There\'s been a re-raise'} – it's ${B(ctx.currentBet)} to play.`;
  read.push({ brief: story.replace('before you', 'before me').replace('you can', 'I can'), text: `${ord[1]} **So far:** ${story}` });
  read.push({ brief: `${cap(describeClass(hc))} – better than ${Math.max(1, Math.round((1 - topShare(hc)) * 100))}% of hands.`, text: `${ord[2]} **My hand:** ${describeClass(hc)} – better than about ${Math.max(1, Math.round((1 - topShare(hc)) * 100))}% of starting hands.` });
  if (legal.toCall > 0 && ctx.raises > 0) {
    const pot = potTotal(s);
    const need = legal.toCall / (pot + legal.toCall);
    read.push({ brief: `Calling costs ${B(legal.toCall)} – ${pc(need)} of the final pot.`, text: `${ord[3]} **Price:** calling costs ${B(legal.toCall)}; the pot would be ${B(pot + legal.toCall)}. My call is ${pc(need)} of it.`, visual: { kind: 'slice', mine: r1(legal.toCall / bb), others: [{ label: 'pot', bb: r1(pot / bb) }], pct: Math.round(need * 100) } });
  }

  // ---- think (after acting)
  const think: WorkingStep[] = [...whySteps];
  if (action === 'raise' && legal.canBetOrRaise) think.push({ text: `**Size:** ${sizeRule}` });

  const callLabel = legal.toCall === 0 ? 'Check' : `Call ${B(legal.toCall)}`;
  const vOf = (a: PreAction): Verdict => (a === action ? 'good' : close.includes(a) ? 'ok' : 'mistake');
  const options: CoachOption[] = [];
  if (legal.toCall > 0) options.push({ id: 'fold', label: 'Fold', verdict: vOf('fold'), why: '' });
  options.push({ id: legal.toCall > 0 ? 'call' : 'check', label: callLabel, verdict: vOf('call'), why: '' });
  if (legal.canBetOrRaise) options.push({ id: 'raise', label: `Raise to ${B(stdTo)}`, verdict: vOf('raise'), why: '', to: stdTo });
  // Folding when you can check is never right.
  if (legal.toCall === 0) for (const o of options) if (o.id === 'check' && action === 'fold') o.verdict = 'good';
  const bestLine = action === 'raise' ? `Raise to ${B(stdTo)}` : action === 'call' ? callLabel : legal.toCall === 0 ? 'Check' : 'Fold';

  return {
    kind: 'preflop', street: 'preflop', title: 'Before the flop', read, think, options, bestLine, chart,
    grade: (a) => {
      const id = a.kind === 'bet' ? 'raise' : a.kind;
      const pa: PreAction = id === 'raise' ? 'raise' : id === 'call' || id === 'check' ? 'call' : 'fold';
      let verdict = vOf(pa);
      if (pa === 'fold' && legal.toCall === 0) verdict = 'mistake';
      if (pa === 'call' && legal.toCall === 0 && action === 'fold') verdict = 'good';
      const size = pa === 'raise' && a.to != null ? sizeGrade(a.to) : undefined;
      const did = pa === 'raise' ? `raised to ${B(a.to ?? 0)}` : pa === 'call' ? (legal.toCall === 0 ? 'checked' : 'called') : 'folded';
      const headline = verdict === 'good' ? `Good – you ${did}.` : verdict === 'ok' ? `Close call – you ${did}; ${bestLine.toLowerCase()} is slightly better.` : `Mistake – you ${did}; an expert would ${bestLine.toLowerCase()}.`;
      return { verdict, headline, why: ruleText.replace(/\*\*/g, ''), leak: 'preflop-hand', size };
    },
  };
}

function mcEquityVsClasses(hero: Combo, pool: { hc: HandClass; p: number }[], trials: number, rng: Rng): number {
  const total = pool.reduce((a, x) => a + x.p, 0);
  let w = 0, n = 0;
  for (let t = 0; t < trials; t++) {
    let r = rng() * total, hc = pool[0].hc;
    for (const x of pool) { r -= x.p; if (r <= 0) { hc = x.hc; break; } }
    const opts = combosOf(hc).filter((c) => !hero.includes(c[0]) && !hero.includes(c[1]));
    if (!opts.length) continue;
    const v = opts[Math.floor(rng() * opts.length)];
    const board = shuffled(remainingDeck([...hero, ...v]), rng).slice(0, 5);
    w += showdown(hero, v, board); n++;
  }
  return n ? w / n : 0;
}

// ------------------------------------------------------------------ facing a bet
function facingBet(s: HandState, sk: BotSkill): Analysis {
  const hero = s.players[HERO];
  const bb = s.blinds.bb;
  const B = (chips: number) => `${r1(chips / bb)}bb`;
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
  read.push({ brief: `My hand: ${handLabel(hero.hole, s.board)}.`, text: `${ord[0]} **What I'm holding:** ${handLabel(hero.hole, s.board)}.` });
  read.push({ brief: `What ${who} likely has, from how they've bet:`, text: makeupLine(r, s.board, who), visual: makeupVisual(r, s.board) });
  if (!river && ahead) {
    const full = ahead.per.filter((p) => p.share >= 0.8).map((p) => p.card);
    const part = ahead.per.filter((p) => p.share >= 0.2 && p.share < 0.8).map((p) => p.card);
    if (drawing || full.length + part.length <= 20) {
      read.push({
        brief: drawing ? `My outs: ${full.length} cards win${part.length ? `, ${part.length} more sometimes` : ''}.` : `Next cards that keep me ahead: ${full.length}${part.length ? ` (+${part.length} sometimes)` : ''}.`,
        text: drawing ? `My outs against those hands: **${full.length}** cards win almost every time${part.length ? `, ${part.length} more win sometimes` : ''}.` : `Cards that keep me ahead or put me ahead: ${full.length} almost always, ${part.length} sometimes.`,
        visual: { kind: 'cards', groups: [{ label: 'win almost always', cards: full }, ...(part.length ? [{ label: 'win sometimes', cards: part }] : [])].filter((g) => g.cards.length) },
      });
    }
  }
  read.push({
    brief: `Calling costs ${B(C)}; the pot becomes ${B(finalPot)}.`,
    text: `${ord[1]} **What it costs:** the pot is ${B(pot)} with their bet in it. I pay ${B(C)} to call, and the pot ends at ${B(finalPot)}. My ${B(C)} is **${pc(need)}** of it, so I need to win ${pc(need)} of the time.`,
    visual: { kind: 'slice', mine: r1(C / bb), others: [{ label: 'pot with their bet', bb: r1(pot / bb) }], pct: Math.round(need * 100) },
  });
  const deckN = ahead ? ahead.per.length : 0;
  read.push({
    brief: river ? `I need to win ${pc(need)}. I win about ${pc(eq)}.` : `I need to win ${pc(need)}. On the next card I win about ${pc(eq)}.`,
    text: river
      ? `${ord[2]} **How often I win:** against those hands I win about **${pc(eq)}** at showdown.`
      : `${ord[2]} **How often I win on the next card:** about **${pc(eq)}** (${deckN} unseen cards; cards that leave me with nothing count as losses, because I can't call the next bet with nothing).`,
    visual: needHave,
  });
  if (others > 0) read.push({ brief: `${others} more player${others > 1 ? 's' : ''} still in – a bit worse than these numbers.`, text: `(${others} other player${others > 1 ? 's are' : ' is'} still in – that makes calling a bit worse than these numbers show.)` });

  // ---- think
  const think: WorkingStep[] = [];
  if (eq >= 0.5) {
    think.push({ brief: 'I win more often than I lose – an easy continue on price.', text: `**Play it many times:** I win more often than I lose – on price alone this is an easy continue.` });
  } else if (eq <= 0.02) {
    think.push({ brief: 'I almost never win here – every call is money gone.', text: `**Play it many times:** I almost never win here – every call is money gone.` });
  } else {
    const N = Math.max(2, Math.round(1 / eq));
    const net = finalPot - N * C;
    think.push({
      brief: `Play it ${N} times: win once, lose ${N - 1} → ${net >= 0 ? 'up' : 'down'} ${B(Math.abs(net))}.`,
      text: `**Play it ${N} times:** I win about once and lose ${N - 1} times. I pay ${B(C)} × ${N} = ${B(C * N)} and collect the ${B(finalPot)} pot once. ${net >= 0 ? 'Up' : 'Down'} ${B(Math.abs(net))}.`,
      visual: { kind: 'tiles', n: N, win: r1((finalPot - C) / bb), lose: r1(C / bb) },
    });
  }
  if (drawing) {
    const lines: string[] = [];
    if (s.street === 'flop') lines.push(`**Free cards:** if I miss the turn, ${who} checks about ${pc(checkNext)} of the time and I see the river for free – worth about +${B(free)} per call.`);
    lines.push(`**Later bets:** when I hit and bet about ⅔ pot (${B(nextBet)}) next street, ${who} calls with some of those hands – worth about +${B(implied)} per call.`);
    if (evDirect < 0) lines.push(`To break even I'd need about +${B(-evDirect)} on average from those – I get +${B(free + implied)}.`);
    const extras = [s.street === 'flop' && `free cards +${B(free)}`, `bets when I hit +${B(implied)}`].filter(Boolean).join(', ');
    think.push({ brief: `Later in the hand: ${extras} per call${evDirect < 0 ? ` (I need +${B(-evDirect)} to break even)` : ''}.`, text: lines.join(' ') });
  }

  const options: CoachOption[] = [
    { id: 'fold', label: 'Fold', verdict: foldV, why: '' },
    { id: 'call', label: `Call ${B(C)}`, verdict: callV, why: '' },
  ];
  if (legal.canBetOrRaise) options.push({ id: 'raise', label: `Raise to ${B(stdRaise)}`, verdict: raiseV, why: '', to: stdRaise });
  const bestLine = best === 'raise' ? `Raise to about ${B(stdRaise)}` : best === 'call' ? `Call ${B(C)}` : 'Fold';
  const leak: Leak = drawing ? 'call-draw' : 'call-made';

  return {
    kind: 'facing-bet', street: s.street, title: `${cap(s.street)} – facing a bet`, read, think, options, bestLine,
    grade: (a) => {
      const id = a.kind === 'bet' ? 'raise' : a.kind === 'check' ? 'call' : a.kind;
      const verdict = id === 'fold' ? foldV : id === 'call' ? callV : raiseV;
      const did = id === 'raise' ? `raised to ${B(a.to ?? 0)}` : id === 'call' ? 'called' : 'folded';
      const headline = verdict === 'good' ? `Good – you ${did}.` : verdict === 'ok' ? `Fine – you ${did}.` : `Mistake – you ${did}; an expert would ${bestLine.toLowerCase()}.`;
      let size: Grade['size'];
      if (id === 'raise' && a.to != null) {
        const ratio = a.to / (3 * s.currentBet);
        size = ratio >= 0.7 && ratio <= 1.5
          ? { verdict: 'good', text: `${B(a.to)} is a normal raise – about 3× their bet.` }
          : { verdict: ratio >= 0.5 && ratio <= 2.2 ? 'ok' : 'mistake', text: ratio < 0.7 ? `${B(a.to)} is a small raise – it gives them a cheap price to call. About 3× their bet (${B(3 * s.currentBet)}) is normal.` : `${B(a.to)} is a big raise – only better hands continue against it. About 3× their bet (${B(3 * s.currentBet)}) is normal.` };
      }
      return { verdict, headline, why: reason.replace(/\*\*/g, ''), leak, size: size && { ...size, brief: size.text }, visual: needHave };
    },
  };
}

const cap = (x: string) => x[0].toUpperCase() + x.slice(1);

// ------------------------------------------------------------------ checked to you (bet or check, and how much)
const FRACS = [1 / 3, 1 / 2, 2 / 3, 1] as const;
const FRAC_LABEL = ['⅓ pot', '½ pot', '⅔ pot', 'pot'];

function checkedTo(s: HandState, sk: BotSkill): Analysis {
  const hero = s.players[HERO];
  const bb = s.blinds.bb;
  const B = (chips: number) => `${r1(chips / bb)}bb`;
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
    per.forEach((list, k) => {
      let f = 0, cont = 0, eqC = 0, t = 0;
      for (const x of list) {
        const d = policy(synthCtx({ ...ctxBase, pos: s.pos[oppSeats[k]] }, pot + bet, bet, oppSeats.length, oppSeats[k] === aggr, 1), x.c, sk);
        f += x.w * d.fold; cont += x.w * (1 - d.fold); eqC += x.w * (1 - d.fold) * x.eq; t += x.w;
      }
      const pf = t ? f / t : 1;
      allFold *= pf;
      callers += 1 - pf;
      eqIfCalled *= cont > 0 ? eqC / cont : eqVs[k];
    });
    const called = 1 - allFold;
    const ev = allFold * pot + called * (eqIfCalled * (pot + bet * (1 + Math.max(1, callers))) - bet);
    const bluffNeed = bet / (pot + bet);
    return { frac, bet, allFold, eqIfCalled, ev, bluffNeed };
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
    if (betBetter) return { why: `Bet as a bluff: ${B(row.bet)} needs them all to fold ${pc(row.bluffNeed)} of the time; they fold about ${pc(row.allFold)}. Checking is fine too.`, visual: bluffBars(row) };
    if (eqAll >= 0.45) return { why: `Check: you win a fair share at showdown (${pc(eqAll)}), but a bet mostly gets called by better hands and folds out worse ones.` };
    return { why: `Check: a bluff needs more folds than you'll get – ${B(row.bet)} needs ${pc(row.bluffNeed)}, they fold about ${pc(row.allFold)}.`, visual: bluffBars(row) };
  };

  const read: WorkingStep[] = [];
  read.push({ brief: `My hand: ${handLabel(hero.hole, s.board)}.`, text: `${ord[0]} **What I'm holding:** ${handLabel(hero.hole, s.board)}.` });
  oppSeats.forEach((seat, k) => read.push({ brief: `${botName(s, seat)} likely has (I win about ${pc(eqVs[k])} against it):`, text: `${makeupLine(ranges[k], s.board, botName(s, seat))} Against those hands I win about **${pc(eqVs[k])}**${river ? '' : ' (looking one card ahead)'}.`, visual: makeupVisual(ranges[k], s.board) }));
  const firstToAct = !s.log.some((a) => a.street === s.street && a.kind !== 'post' && a.seat !== HERO);
  read.push({ brief: `Pot ${B(pot)} – ${firstToAct ? (aggr === HERO ? 'first to act; I raised before the flop' : 'first to act') : "checked to me"}.`, text: `${ord[1]} **The pot:** ${B(pot)}${firstToAct ? `, and I'm first to act – ${aggr === HERO ? 'I raised before the flop, so a bet here is a "continuation bet"' : aggr >= 0 ? `a bet here is a "lead" into ${botName(s, aggr)}, who raised before the flop` : 'nobody raised before the flop'}` : ", and it's checked to me"}.`, visual: { kind: 'bars', need: 50, have: Math.round(eqAll * 100), needLabel: 'half', haveLabel: `my share ${pc(eqAll)}` } });

  const think: WorkingStep[] = [];
  think.push({ text: `**Each bet size (rough – this street only):** ${rows.map((row) => `${labelOf(row)} (${B(row.bet)}): everyone folds ${pc(row.allFold)}; if called I win ${pc(row.eqIfCalled)} → worth about ${row.ev >= 0 ? '+' : ''}${B(row.ev)}`).join('. ')}. Check: worth about +${B(evCheck)}.` });

  const options: CoachOption[] = [{ id: 'check', label: 'Check', verdict: checkV, why: '', worth: evCheck }];
  if (legal.canBetOrRaise) rows.forEach((row) => options.push({ id: 'bet', label: `Bet ${labelOf(row)} (${B(row.bet)})`, verdict: rowVerdict(row), why: '', to: row.bet, worth: row.ev }));
  const bestLine = betBetter ? `Bet ${labelOf(bestRow)} (${B(bestRow.bet)})` : 'Check';

  return {
    kind: 'checked-to', street: s.street, title: `${cap(s.street)} – ${firstToAct ? 'first to act' : 'checked to you'}`, read, think, options, bestLine,
    grade: (a) => {
      if (a.kind === 'check' || a.kind === 'call') {
        const r0 = reasonFor(betBetter ? bestRow : half);
        return { verdict: checkV, headline: checkV === 'good' ? 'Good – you checked.' : checkV === 'ok' ? `Fine – you checked; ${bestLine.toLowerCase()} wins a little more.` : `Mistake – you checked; an expert would ${bestLine.toLowerCase()}.`, why: r0.why, visual: r0.visual, leak: 'bet-check' };
      }
      if (a.kind === 'fold') return { verdict: 'mistake', headline: 'Mistake – you folded when you could check for free.', why: 'Never fold when checking costs nothing.', leak: 'bet-check' };
      const to = a.to ?? 0;
      const frac = to / pot;
      const nearest = rows.reduce((x, y) => (Math.abs(y.frac - frac) < Math.abs(x.frac - frac) ? y : x));
      const row = frac > 1.5 || to >= legal.maxTo ? sizeRow(Math.min(frac, legal.maxTo / pot)) : nearest;
      const v = rowVerdict(row);
      const betVerdict: Verdict = betBetter ? 'good' : v;
      const sizeV: Verdict = betBetter ? v : v;
      const sizeText = `Your ${B(to)} (${pc(frac)} of the pot): everyone folds about ${pc(row.allFold)}; when called you win ${pc(row.eqIfCalled)}.${betBetter && !inBand(row) ? ` ${labelOf(bestRow)} (${B(bestRow.bet)}) works out a bit better.` : ''}`;
      const verdict: Verdict = betBetter ? (sizeV === 'mistake' ? 'ok' : 'good') : betVerdict;
      const headline = verdict === 'good' ? `Good – you bet ${B(to)}.` : verdict === 'ok' ? `Fine – you bet ${B(to)}; ${bestLine.toLowerCase()} is a little better.` : `Mistake – you bet ${B(to)}; an expert would ${bestLine.toLowerCase()}.`;
      const r0 = reasonFor(row);
      const sizeBrief = sizeV === 'good' ? '' : `${labelOf(bestRow)} (${B(bestRow.bet)}) works out better than ${B(to)}.`;
      return { verdict, headline, why: r0.why, visual: r0.visual, leak: 'bet-check', size: betBetter ? { verdict: sizeV, text: sizeText, brief: sizeBrief } : undefined };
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
  const B = (chips: number) => `${r1(chips / bb)}bb`;
  const yourAnswer = action.kind === 'fold' ? 'Fold' : action.kind === 'check' ? 'Check' : action.kind === 'call' ? `Call ${B(legalActions(s).toCall)}` : `${action.kind === 'bet' ? 'Bet' : 'Raise to'} ${B(action.to ?? 0)}`;
  const history = s.log.filter((a) => a.kind !== 'post').map((a) => `${a.seat === HERO ? 'me' : s.players[a.seat].name} (${a.pos}) ${a.street}: ${a.kind}${a.kind === 'bet' || a.kind === 'raise' ? ` to ${B(a.to)}` : ''}`).join('; ');
  const facts: Record<string, string> = {
    game: '6-handed no-limit cash game against bots, 100bb stacks (Play mode)',
    my_position: POS_NAME[s.pos[HERO]],
    my_cards: `${showCard(hero.hole[0])} ${showCard(hero.hole[1])}`,
    board: s.board.map(showCard).join(' ') || 'none yet (preflop)',
    street: s.street,
    pot: B(potTotal(s)),
    action_so_far: history || 'none',
    coach_read: an.read.map((r) => plain(r.text)).join(' | '),
    ...(g.size ? { size_verdict: `${g.size.verdict}: ${plain(g.size.text)}` } : {}),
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
