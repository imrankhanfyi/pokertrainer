/**
 * Builders for the mistake cards (contract: coachCard.ts, spec: docs/coach-cards-spec.md).
 *
 * coach.ts gathers the raw numbers for a spot and calls one builder. Every figure on a card
 * is printed once, here, and every "Why is that true?" line is built from those printed
 * figures by the helpers in cardMath.ts – so the sums on the card always add up.
 */
import { type Card, type HandClass, describeClass, showCard } from '../cards';
import type { Situation } from '../../data/ranges';
import type { ChartPos } from '../../data/positions';
import type { WorkingStep } from '../scenarios/types';
import type { Leak } from './coach';
import { STRENGTH_RANK, topShare } from './handread';
import { type CardSection, type CardTemplate, type CardVisual, type CoachCard, type MistakePath, type Tone, type WhyBlock, chips } from './coachCard';
import { type MathResult, divLine, fmt, num, p2, pctOf, prob, productLine, roundShares, signed, sumLine, tens, tileRow, timesIn10 } from './cardMath';

const TEMPLATE_CHIP: Record<CardTemplate, string> = {
  'hand-choice': 'Mistake · Which hands to play',
  'preflop-size': 'Mistake · Raise size before the flop',
  draw: 'Mistake · Calling with a draw',
  made: 'Mistake · Calling with a made hand',
  'bet-check': 'Mistake · Bet or check',
  'bet-size': 'Mistake · Bet size',
};

/** The tag follows what happened (called/folded/raised) and what the hand really is, not just the template. */
function callChip(path: MistakePath, hand: string): string {
  const w = path.split('/')[1];
  const verb = w.startsWith('called') ? 'Calling' : w.startsWith('folded') ? 'Folding' : 'Raising';
  return `Mistake · ${verb} with ${hand}`;
}

/** What every card shares: the hand, the board and the log line. */
export interface CardBase { hole: Card[]; board: Card[]; sitText: string; spot: string; /** Chips in the pot when the decision was made (for the sheet's header). */ pot?: number;
  /** The "Your seat" line (position cue). */ seat?: { facts: string; meaning?: string } }

function card(template: CardTemplate, leak: Leak, path: MistakePath, b: CardBase, x: { flag: CoachCard['flag']; title: string; sections: CardSection[]; right: string; note?: string; chip?: string }): CoachCard {
  return { template, leak, path, flag: x.flag, chip: x.chip ?? TEMPLATE_CHIP[template], title: x.title, sit: { hole: b.hole, board: b.board, text: b.sitText, pot: b.pot }, seat: b.seat, sections: x.sections, right: x.right, note: x.note, spot: b.spot };
}

const math = (...rs: (MathResult | undefined | false)[]): WhyBlock => ({ kind: 'math', lines: rs.filter((r): r is MathResult => !!r && !!r.line).map((r) => r.line) });
const p = (text: string): WhyBlock => ({ kind: 'p', text });
const fine = (text: string): WhyBlock => ({ kind: 'fine', text });
const strip = (t: string) => t.replace(/[①②③④⑤⑥⑦]\s*/g, '');
export const showHole = (cs: Card[]) => cs.map(showCard).join('');

// ------------------------------------------------------------------ shared: the price, need vs have, play it 10 times
interface Price {
  C: number; pot: number; finalPot: number;
  /** Chips in the pot you can't win (bets above what you have left); `pot` already leaves them out. */
  capped?: number;
}
/** "375 ÷ 1,125 ≈ 0.33 → 33%". */
export const needOf = (x: Price) => divLine(chips(x.C), chips(x.finalPot), 2, { tail: pctOf });

function priceSection(x: Price, need: MathResult, who: string): CardSection {
  const pct = Math.round((x.C / x.finalPot) * 100);
  return {
    heading: 'What the call costs',
    visual: { kind: 'slice', mine: x.C, rest: x.pot, mineLabel: `you ${chips(x.C)}`, restLabel: x.capped ? `pot you can win ${chips(x.pot)}` : `pot + ${who === 'they' ? 'their' : `${who}'s`} bet ${chips(x.pot)}`, pct },
    caption: `You put in ${chips(x.C)} of a ${chips(x.finalPot)} pot, so you need to win **${pctOf(need.printed)}** of the time just to break even.`,
    why: [
      ...(x.capped ? [p(`You have only ${chips(x.C)} left, so you can win only that much from each player: ${chips(x.capped)} of the chips in the middle go back to their owner${who === 'they' ? '' : ` (${who})`} and don’t count.`)] : []),
      p(`The pot after your call is ${chips(x.pot)} + ${chips(x.C)} = ${chips(x.finalPot)}. Your share of it is what you need to win:`), math(need),
    ],
  };
}

function needHave(need: MathResult, have: MathResult, haveBad: boolean): CardSection {
  return {
    heading: 'Need vs have',
    visual: { kind: 'bars', rows: [
      { label: 'need', pct: Math.round(num(need.printed) * 100), text: pctOf(need.printed), bad: !haveBad },
      { label: 'have', pct: Math.round(num(have.printed) * 100), text: pctOf(have.printed), bad: haveBad },
    ] },
    caption: num(have.printed) >= num(need.printed)
      ? `You win **${pctOf(have.printed)}** and need only ${pctOf(need.printed)}.`
      : `You need ${pctOf(need.printed)} and win only **${pctOf(have.printed)}**.`,
  };
}

/** How the call itself was graded, so the 100-plays caption can say why a losing call is still fine. */
export interface CallGrade {
  verdict: 'good' | 'ok' | 'mistake';
  /** True when the call only pays because of later streets (free cards, bets when you hit). */
  laterHelps: boolean;
}

/**
 * A hundred plays of a call: the win count is the displayed percentage exactly (34% → 34 wins),
 * so the money lines match the price and the win chance with no rounding to tenths.
 */
function hundredPlays(x: Price, have: MathResult, call: CallGrade): CardSection {
  const w = Math.round(num(have.printed) * 100);
  const paid = productLine([chips(x.C), '100'], 0);
  const won = productLine([String(w), chips(x.finalPot)], 0);
  const net = sumLine([{ factors: [won.printed] }, { sign: -1, factors: [paid.printed] }], 0);
  const amt = net.printed.replace('−', '');
  const result = net.value > 0 ? `Up ${amt}` : net.value < 0 ? `Down ${amt}` : 'Break even';
  let extra = '';
  if (net.value < 0 && call.verdict !== 'mistake') {
    extra = call.laterHelps
      ? ` On today’s price alone calling loses, but the later streets – free cards and bets when you hit – win more than that back, which is what makes calling ${call.verdict === 'good' ? 'right' : 'OK'}.`
      : ' That’s close enough to break-even that calling and folding are both fine.';
  }
  const rows = Array.from({ length: 10 }, (_, r) => ({ label: '', tiles: Array.from({ length: 10 }, (_, i) => (r * 10 + i < w ? 'W' : 'L') as 'W' | 'L') }));
  return {
    heading: 'Play it 100 times',
    visual: { kind: 'tiles', grid: true, rows, legend: [{ tile: 'W', text: `win the ${chips(x.finalPot)} pot` }, { tile: 'L', text: `lose your ${chips(x.C)}` }] },
    caption: `You win ${w} times in 100. You pay ${chips(x.C)} × 100 = ${paid.printed} and collect the ${chips(x.finalPot)} pot ${w === 0 ? 'no times' : w === 1 ? 'once' : `${w} times`} (${won.printed}). **${result}.**${extra}`,
    why: [p(`${pctOf(have.printed)} is ${w} wins in 100. Each call costs ${chips(x.C)}; each win collects the whole ${chips(x.finalPot)} pot.`), math(paid, won, net)],
  };
}

// ------------------------------------------------------------------ 1. hand choice
const seatPhrase = (seat: string) => (seat === 'Under the gun' ? 'under the gun' : `from the ${seat.toLowerCase()}`);
export interface HandChoiceInput {
  path: MistakePath; hc: HandClass; seat: string; did: string; bestLine: string;
  situation: Situation | '3bet'; chart?: { situation: Situation; pos: ChartPos; play?: string };
  ruleText: string; steps: WorkingStep[];
}
export function handChoiceCard(b: CardBase, x: HandChoiceInput): CoachCard {
  const hand = describeClass(x.hc);
  const sections: CardSection[] = [];
  const kind = x.path.split('/')[1];
  if (kind === 'folded-free-check') {
    sections.push({
      heading: 'Checking was free',
      caption: 'Nobody raised, so you could see the flop for nothing. Folding gives up any chance to win the pot and saves nothing.',
      why: [p('Checking costs 0 chips and keeps every card that could still win you the pot. Folding also costs 0 – but wins 0. So checking is never worse than folding.')],
    });
  } else {
    const ladder = x.steps.find((s) => s.visual?.kind === 'ladder');
    const other = x.steps.filter((s) => s !== ladder);
    sections.push({
      heading: x.chart ? `Where ${hand} sits on the chart` : 'Against a re-raise',
      visual: x.chart ? { kind: 'chart', chart: { format: 'home6', situation: x.chart.situation, pos: x.chart.pos, hand: x.hc, ...(x.chart.play ? { play: x.chart.play } : {}) } } : undefined,
      caption: x.ruleText,
      why: other.length ? other.map((s) => p(strip(s.text))) : undefined,
    });
    if (ladder && ladder.visual?.kind === 'ladder') {
      sections.push({ heading: ladder.visual.caption ?? 'Hands raised from each seat', visual: { kind: 'ladder', rows: ladder.visual.rows, caption: ladder.visual.caption }, caption: ladder.brief ?? strip(ladder.text), why: [p(strip(ladder.text))] });
    }
  }
  const T: Record<string, [string, string, string]> = {
    'played-fold-hand': ['Played a fold hand', `${hand} ${seatPhrase(x.seat)}`, `You ${x.did}. The right play was to fold.`],
    'folded-playable': ['Folded a playable hand', `${hand} ${seatPhrase(x.seat)}`, `You folded. The right play was to ${x.bestLine.toLowerCase()}.`],
    'folded-free-check': ['Folded a free check', 'Checking cost nothing', 'You folded. The right play was to check – it was free.'],
    'played-wrong-way': ['Right hand, wrong move', `${hand}: ${x.bestLine.toLowerCase()}`, `You ${x.did}. The right play was to ${x.bestLine.toLowerCase()}.`],
  };
  const [ft, fs, title] = T[kind];
  return card('hand-choice', 'preflop-hand', x.path, b, { flag: { title: ft, sub: fs }, title, sections, right: `**Right play: ${x.bestLine.toLowerCase()}.**${sections.some((sec) => sec.caption === x.ruleText) ? '' : ` ${x.ruleText}`}`, });
}

// ------------------------------------------------------------------ 2. raise size before the flop
export interface SeatFold { name: string; note?: string; foldStd: number; foldMine: number }
export interface CallerClass { hc: HandClass; w: number; eq: number }
export interface PreflopSizeInput {
  path: MistakePath; dir: 'too-big' | 'too-small'; hc: HandClass; bb: number;
  to: number; stdTo: number; potBefore: number; sizeRule: string; rightNote: string;
  /** Only when the bots' response to size is modelled (first in). */
  model?: { seats: SeatFold[]; mine: CallerClass[]; std: CallerClass[]; bbPrice?: { potNow: number; heroIn: number } };
  /** Worked standard size, e.g. "3 × 50 = 150"; absent when the size was capped by the stack. */
  stdMath?: MathResult;
  decisionRight: boolean;
}

/** Fold-rate maths for one size, from per-seat rates printed to 2 dp. */
export function foldMath(folds: number[], to: number) {
  const printed = folds.map(prob);
  const all = printed.length > 1 ? productLine(printed, 2, { label: `at ${chips(to)}`, tail: (r) => `everyone folds ${timesIn10(tens(r))}` }) : { line: '', value: num(printed[0]), printed: printed[0] };
  return { printed, all };
}

const TONE_WORD: Record<Tone, string> = { beat: 'beat you', flip: 'coin flip', ahead: "you're way ahead" };
export const toneOf = (eq: number): Tone => (eq < 0.3 ? 'beat' : eq < 0.6 ? 'flip' : 'ahead');

/** A short name for a list of hand classes: "A-A or K-K", "J-J, 10-10, A-Q and 12 more". */
export function classList(hcs: HandClass[]): string {
  const name = (h: string) => `${h[0] === 'T' ? '10' : h[0]}-${h[1] === 'T' ? '10' : h[1]}`;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const h of hcs) {
    const base = h.slice(0, 2);
    if (seen.has(base)) continue;
    seen.add(base);
    const both = h.length === 3 && hcs.includes(base + (h[2] === 's' ? 'o' : 's'));
    out.push(h.length === 2 || both ? name(h) : `${name(h)}${h[2] === 's' ? ' suited' : ''}`);
  }
  if (out.length <= 2) return out.join(' or ');
  if (out.length <= 4) return `${out.slice(0, -1).join(', ')} or ${out[out.length - 1]}`;
  return `${out.slice(0, 3).join(', ')} and ${out.length - 3} more`;
}

/** Who calls, in three groups, and the hero's overall win % – one calculation. */
export function callerMix(pool: CallerClass[], to: number) {
  const tones: Tone[] = ['beat', 'flip', 'ahead'];
  const raw = tones.map((t) => {
    const xs = pool.filter((c) => toneOf(c.eq) === t).sort((a, b) => (STRENGTH_RANK.get(a.hc) ?? 999) - (STRENGTH_RANK.get(b.hc) ?? 999));
    const w = xs.reduce((a, c) => a + c.w, 0);
    const eq = w ? xs.reduce((a, c) => a + c.w * c.eq, 0) / w : 0;
    return { tone: t, w, eq, label: classList(xs.map((c) => c.hc)) };
  });
  const shares = roundShares(raw.map((g) => g.w));
  const groups = raw.map((g, i) => ({ ...g, share: shares[i], eqPct: Math.round(g.eq * 100) })).filter((g) => g.share > 0);
  const overall = sumLine(groups.map((g) => ({ factors: [(g.share / 100).toFixed(2), (g.eqPct / 100).toFixed(2)] })), 2, { label: `at ${chips(to)}`, tail: pctOf });
  return { groups, overall };
}

/**
 * The big blind's price to call your raise: what they add ÷ the pot after their call.
 * Pot after = pot now − your chips already in (they're part of your raise) + your raise + their call.
 */
export function bbPriceMath(to: number, bb: number, potNow: number, heroIn: number) {
  const add = chips(to - bb);
  const pot = sumLine([{ factors: [chips(potNow)] }, ...(heroIn ? [{ sign: -1 as const, factors: [chips(heroIn)] }] : []), { factors: [chips(to)] }, { factors: [add] }], 0);
  const need = divLine(add, pot.printed, 2, { label: `at ${chips(to)}`, tail: pctOf });
  return { pot, add, need };
}

export function preflopSizeCard(b: CardBase, x: PreflopSizeInput): CoachCard {
  const big = x.dir === 'too-big';
  const T = chips(x.to), S = chips(x.stdTo);
  const sections: CardSection[] = [];
  if (x.model) {
    const m = x.model;
    const fS = foldMath(m.seats.map((s) => s.foldStd), x.stdTo);
    const fM = foldMath(m.seats.map((s) => s.foldMine), x.to);
    const nS = tens(fS.all.printed), nM = tens(fM.all.printed);
    // Seats with the same rates at both sizes share a row ("Ava · Ben · Cal – 82% each").
    const rows: { names: string[]; s: string; m: string }[] = [];
    m.seats.forEach((s, i) => {
      const r = rows.find((x) => x.s === fS.printed[i] && x.m === fM.printed[i]);
      const nm = s.note ? `${s.name} (${s.note})` : s.name;
      if (r && !s.note && !r.names.some((n) => n.includes('('))) r.names.push(nm); else rows.push({ names: [nm], s: fS.printed[i], m: fM.printed[i] });
    });
    const each = (r: { names: string[] }, v: string) => `${pctOf(v)}${r.names.length > 1 ? ' each' : ''}`;
    const callS = sumLine(fS.printed.map((f) => ({ factors: [prob(1 - num(f))] })), 2, { label: `at ${S}`, tail: (r) => `${r} callers per hand` });
    const callM = sumLine(fM.printed.map((f) => ({ factors: [prob(1 - num(f))] })), 2, { label: `at ${T}`, tail: (r) => `${r} callers per hand` });
    sections.push({
      heading: 'Play this spot 10 times',
      visual: { kind: 'tiles', rows: [{ label: S, tiles: tileRow(nS, 'F', 'C') }, { label: T, tiles: tileRow(nM, 'F', 'C'), bad: true }], legend: [{ tile: 'F', text: `everyone folds: you win the ${chips(x.potBefore)} in the pot` }, { tile: 'C', text: 'someone calls' }] },
      caption: big
        ? `At ${T} everyone folds ${timesIn10(nM)} and you win just ${chips(x.potBefore)} (at ${S}: ${timesIn10(nS)}). ${topShare(x.hc) < 0.05 ? `With ${describeClass(x.hc)} you **want** callers – they’re the ones who pay you.` : 'The few who call are mostly the hands that beat you.'}`
        : `At ${T} everyone folds only ${timesIn10(nM)} (at ${S}: ${timesIn10(nS)}). More players stay in, and you play a bigger field with a hand that wants fewer opponents.`,
      why: [
        p(`Each of the ${m.seats.length} players decides on their own. To call, they have to put in your raise, so the bigger the raise, the better the hand they need.`),
        { kind: 'table', head: ['Player', `folds to ${S}`, `folds to ${T}`], rows: rows.map((r) => [r.names.join(' · '), each(r, r.s), each(r, r.m)]), num: [1, 2] },
        ...(m.seats.length > 1 ? [p('Everyone folds only if **each** player folds, so you multiply their chances:'), math(fS.all, fM.all)] : []),
        ...(!big ? [p('How many players call on average: add up each player’s chance to call (1 minus their fold chance):'), math(callS, callM)] : []),
        fine('How much tighter they get against a bigger raise is a rule built into these bots, set to play like logical players: the hands they continue with shrink as the raise grows.'),
      ],
    });
    // Who calls, and how you do against them: the point of a too-big card. (A too-small raise is about how many call.)
    if (big) {
      const mixM = callerMix(m.mine, x.to), mixS = callerMix(m.std, x.stdTo);
      const stackRow = (label: string, mix: ReturnType<typeof callerMix>, bad?: boolean) => ({ label, bad, parts: mix.groups.map((g) => ({ tone: g.tone, pct: g.share, label: TONE_WORD[g.tone] })) });
      const beat = (mix: ReturnType<typeof callerMix>) => mix.groups.find((g) => g.tone === 'beat')?.share ?? 0;
      const table = (mix: ReturnType<typeof callerMix>): WhyBlock => ({ kind: 'table', head: ['They have', 'share of callers', 'you win'], rows: mix.groups.map((g) => [g.label, `${g.share}%`, `${g.eqPct}%`]), num: [1, 2], shares: [1] });
      if (mixM.groups.length && mixS.groups.length) {
        sections.push({
          heading: 'Who calls you',
          visual: { kind: 'stack', rows: [stackRow(S, mixS), stackRow(T, mixM, true)] },
          caption: `At ${S}, ${beat(mixS)}% of callers have you beat; at ${T}, ${beat(mixM)}%. So when someone calls, you win about **${pctOf(mixS.overall.printed)}** at ${S} ${num(mixM.overall.printed) < num(mixS.overall.printed) ? 'but only' : 'and'} **${pctOf(mixM.overall.printed)}** at ${T}.`,
          why: [
            p(`Everyone who calls ${T}, and how your hand (${describeClass(x.hc)}) does against each:`), table(mixM),
            p(`And everyone who calls ${S}:`), table(mixS),
            p('Your overall chance is the average, weighted by how often you meet each:'), math(mixM.overall, mixS.overall),
            fine('“Win” means: if you both see all five cards with no more betting, how often your hand ends up best. Worked out by dealing the rest of the cards about 10,000 times for each kind of hand.'),
          ],
        });
      }
    }
    if (!big && m.bbPrice) {
      const a = bbPriceMath(x.to, x.bb, m.bbPrice.potNow, m.bbPrice.heroIn), c = bbPriceMath(x.stdTo, x.bb, m.bbPrice.potNow, m.bbPrice.heroIn);
      sections.push({
        heading: "The big blind's price",
        visual: { kind: 'bars', rows: [{ label: S, pct: Math.round(num(c.need.printed) * 100), text: pctOf(c.need.printed) }, { label: T, pct: Math.round(num(a.need.printed) * 100), text: pctOf(a.need.printed), bad: true }] },
        caption: `At ${T} the big blind needs to win only **${pctOf(a.need.printed)}** to call (${pctOf(c.need.printed)} at ${S}), so they can call with far more hands.`,
        why: [
          p(`The pot has ${chips(m.bbPrice.potNow)} in it now${m.bbPrice.heroIn ? `, including your ${chips(m.bbPrice.heroIn)} (part of your raise)` : ''}. The big blind already has ${chips(x.bb)} in, so to call ${T} they add ${a.add}. The pot after their call: pot now${m.bbPrice.heroIn ? ' − your chips already in' : ''} + your raise + their call.`),
          math(a.pot, c.pot),
          math(a.need, c.need),
        ],
      });
    }
  } else {
    const mx = Math.max(x.to, x.stdTo) || 1;
    sections.push({
      heading: 'The standard size',
      visual: { kind: 'bars', rows: [{ label: 'standard', pct: Math.round((x.stdTo / mx) * 100), text: S }, { label: 'yours', pct: Math.round((x.to / mx) * 100), text: T, bad: true }] },
      caption: `${x.sizeRule} ${big ? 'Bigger re-raises only get called by hands that beat you.' : 'A small re-raise gives them a cheap price to call and see a flop with you.'}`,
      why: [...(x.stdMath ? [math(x.stdMath)] : []), fine('How these bots react to the size of a re-raise isn’t modelled, so this card uses the standard-size rule.')],
    });
  }
  return card('preflop-size', 'preflop-size', x.path, b, {
    flag: { title: big ? 'Raise too big' : 'Raise too small', sub: `${T} vs the usual ${S}` },
    title: `You raised to ${T}. The right size was ${S}.`,
    sections,
    right: x.decisionRight ? `**Right play: raise to ${S}**${x.rightNote}. Use the same size with every hand you raise, so nobody can read your cards from it.` : `**Right size, if you play the hand: ${S}**${x.rightNote}. Use the same size with every hand you raise.`,
    note: x.decisionRight ? 'You chose to play the hand – that part was right. Only the size was off.' : undefined,
  });
}

// ------------------------------------------------------------------ 3. calling with a draw
export interface DrawInput extends Price {
  call: CallGrade;
  path: MistakePath; who: string; bestLine: string;
  /** What hero holds: a named draw, or no made hand and no named draw. Sets the tag. */
  hand?: 'draw' | 'nothing';
  /** The best choice, for the right line. */
  best: 'fold' | 'call' | 'raise';
  /** Everyone else is all in: a raise plays like a call. */
  raiseIsCall?: boolean;
  /** Every unseen card: its win share and what it makes for you ("a straight", "a pair of nines", "" for nothing). */
  cards: { card: Card; share: number; makes: string }[];
  /** Everyone you have to beat, when more than the bettor ("Ava and Ben"). */
  against?: string;
  /** All in after the call: shares count every card to the river, and there are no later bets. */
  allIn?: boolean;
  /** Free river (flop only): you miss, they check, you then win. */
  free?: { check: number };
  /** Bets when you hit: share of the time you hit and they call; the bet size. Absent when nobody can bet again. */
  implied?: { pay: number; nextBet: number };
  raise?: RaiseInfo;
}
/** A raise facing a bet: who folds, and what you win when called (to the river). */
export interface RaiseInfo {
  to: number;
  /** Chips you add by raising, and the pot before you raise. */
  add: number; pot: number;
  names: string[]; folds: number[];
  /** Your chance (to the river) when called, and the average pot then. */
  eqIfCalled: number; potIfCalled: number;
  /** One opponent: their calling hands by kind, with your chance to the river against each. */
  groups?: { label: string; w: number; eq: number }[];
}

const RANK_NAME: Record<string, [string, string]> = { A: ['an ace', 'aces'], K: ['a king', 'kings'], Q: ['a queen', 'queens'], J: ['a jack', 'jacks'], T: ['a ten', 'tens'], 9: ['a nine', 'nines'], 8: ['an eight', 'eights'], 7: ['a seven', 'sevens'], 6: ['a six', 'sixes'], 5: ['a five', 'fives'], 4: ['a four', 'fours'], 3: ['a three', 'threes'], 2: ['a two', 'twos'] };
const SUIT_ONE: Record<string, string> = { s: 'a spade', h: 'a heart', d: 'a diamond', c: 'a club' };
export const rankPlural = (r: string) => RANK_NAME[r][1];

/** The deck grid and the "worth" table – the draw card's "have" comes from this one calculation. */
export function deckMath(cards: DrawInput['cards']) {
  const N = cards.length;
  const groups = new Map<string, { label: string; cards: Card[]; shares: number[] }>();
  for (const c of cards) {
    const key = c.share > 0 ? c.makes || 'something' : '';
    if (!groups.has(key)) groups.set(key, { label: key, cards: [], shares: [] });
    groups.get(key)!.cards.push(c.card); groups.get(key)!.shares.push(c.share);
  }
  const rows = [...groups.values()].map((g) => {
    const n = g.cards.length;
    const pct = g.label ? Math.round((g.shares.reduce((a, b) => a + b, 0) / n) * 100) : 0;
    const worth = fmt((n * pct) / 100, 1);
    const ranks = new Set(g.cards.map((c) => c[0])), suits = new Set(g.cards.map((c) => c[1]));
    const which = !g.label ? 'anything else' : ranks.size === 1 ? RANK_NAME[g.cards[0][0]][0] : suits.size === 1 ? SUIT_ONE[g.cards[0][1]] : `${n} cards`;
    const short = !g.label ? `${n} others` : ranks.size === 1 ? `${n} ${RANK_NAME[g.cards[0][0]][1]}` : suits.size === 1 ? `${n} ${SUIT_ONE[g.cards[0][1]].slice(2)}s` : `${n} cards`;
    return { label: g.label ? `${which} – ${g.label}` : which, short, n, pct, worth, cards: g.cards };
  }).sort((a, b) => b.pct - a.pct);
  const terms = rows.filter((r) => num(r.worth) > 0);
  const total = terms.length ? sumLine(terms.map((r) => ({ factors: [r.worth] })), 1, { tail: () => 'winning cards' }) : { line: '', value: 0, printed: '0.0' };
  const have = divLine(total.printed, String(N), 2, { tail: (r) => `about ${pctOf(r)}` });
  const cells = rows.flatMap((r) => r.cards.map((card) => ({ card, fill: r.pct / 100, tone: (r.pct >= 80 ? 'win' : r.pct > 0 ? 'part' : 'none') as 'win' | 'part' | 'none' })));
  return { N, rows, total, have, cells, terms };
}

function laterStreets(x: DrawInput, have: MathResult) {
  const miss = fmt(1 - num(have.printed), 2);
  const free = x.free ? productLine([miss, p2(x.free.check), have.printed, chips(x.finalPot)], 0, { label: 'free river' }) : undefined;
  const implied = x.implied ? productLine([fmt(x.implied.pay, 3), chips(x.implied.nextBet)], 0, { label: 'bet when you hit' }) : undefined;
  const together = free && implied ? sumLine([{ factors: [free.printed] }, { factors: [implied.printed] }], 0, { label: 'together' }) : implied ?? free;
  const gap = sumLine([{ factors: [miss, chips(x.C)] }, { sign: -1, factors: [have.printed, chips(x.pot)] }], 0, { label: 'lost per call on today’s price' });
  return { miss, free, implied, together, gap };
}

const kindMine = (path: string): 'fold' | 'call' | 'raise' => (/folded/.test(path) ? 'fold' : /raised/.test(path) ? 'raise' : 'call');
/** What a call is worth on the card: (win) × pot − (lose) × the call [+ later streets]. */
function callWorthLine(x: Price, have: MathResult, later?: MathResult): MathResult {
  const miss = fmt(1 - num(have.printed), 2);
  return sumLine([{ factors: [have.printed, chips(x.pot)] }, { sign: -1, factors: [miss, chips(x.C)] }, ...(later ? [{ factors: [later.printed] }] : [])], 0, { label: 'Call' });
}

export function drawCard(b: CardBase, x: DrawInput): CoachCard {
  const need = needOf(x);
  const d = deckMath(x.cards);
  const have = d.have;
  const kind = x.path.split('/')[1];
  const vs = x.against ?? x.who;
  const legend: { tone: 'win' | 'part' | 'none'; text: string }[] = [];
  if (d.cells.some((c) => c.tone === 'win')) legend.push({ tone: 'win', text: 'nearly full: wins almost every time' });
  if (d.cells.some((c) => c.tone === 'part')) legend.push({ tone: 'part', text: 'partly full: wins some of the time' });
  if (d.cells.some((c) => c.tone === 'none')) legend.push({ tone: 'none', text: 'empty: never wins' });
  const named = d.rows.filter((r) => r.pct > 0);
  const deckSection: CardSection = {
    heading: `The ${d.N} cards that could come next`,
    visual: { kind: 'deck', cells: d.cells, legend },
    caption: `Each card is filled in by how often it wins${x.allIn ? ', counting every river after it' : ''}. ${named.map((r) => `${r.short} at ${r.pct}%`).join(', ') || 'None of them win'}${named.length ? ` add up to about **${d.total.printed} winning cards out of ${d.N}** – about ${pctOf(have.printed)}` : ''}.`,
    why: [
      p(`**Why ${d.N}?** 52 cards, minus your 2 and the ${b.board.length} on the board. You can’t see ${x.who === 'they' ? 'their' : `${x.who}’s`} cards, so they still count as cards that could come.`),
      p('**Not every useful card is a sure win.** Count each one by how often it wins:'),
      { kind: 'table', head: ['Next card', 'how many', 'wins', 'worth'], rows: d.rows.map((r) => [r.label, String(r.n), r.pct ? `${r.pct}%` : 'never', r.worth]), num: [1, 2, 3] },
      math(d.terms.length > 1 && d.total, have),
      p(x.allIn
        ? `A card “wins” by how often your hand beats the hands ${vs} ${x.against ? 'are' : 'is'} likely to have once the river is out too. You’re all in, so nobody bets again: every card to the river counts.`
        : `A card only “wins” when your new hand beats the hands ${vs} ${x.against ? 'are' : 'is'} likely to have, given how they’ve bet. A card that leaves you with nothing counts as a loss: you can’t call the next bet with nothing.`),
      p(`**Shortcut:** one card out of ${d.N} is about 2%. Count your winning cards and double.`),
    ],
  };
  const L = laterStreets(x, have);
  const sections: CardSection[] = [priceSection(x, need, x.who), deckSection, needHave(need, have, num(have.printed) < num(need.printed))];
  sections.push(hundredPlays(x, have, x.call));
  if (L.together) {
    const worthRows = [
      ...(L.free ? [{ label: 'Free river (sometimes)', value: L.free.value, text: signed(L.free.printed) }] : []),
      ...(L.implied ? [{ label: 'A bet when you hit', value: L.implied.value, text: signed(L.implied.printed) }] : []),
      ...(L.free && L.implied ? [{ label: 'Together', value: L.together.value, text: signed(L.together.printed) }] : []),
      ...(L.gap.value > 0 ? [{ label: 'Needed to break even', value: L.gap.value, text: signed(L.gap.printed) }] : []),
    ];
    sections.push({
      heading: 'Later streets',
      visual: { kind: 'worth', rows: worthRows },
      caption: L.gap.value > 0
        ? `Later streets add about ${signed(L.together.printed)} a call, but you’d need ${signed(L.gap.printed)} to break even.`
        : `You’re already ahead on today’s price, and later streets add about ${signed(L.together.printed)} a call on top.`,
      why: [
        ...(L.free ? [p(`**Free river:** you miss the turn (${L.miss}), ${x.who} checks it (${p2(x.free!.check)}), and you then win on the river (${have.printed}) the ${chips(x.finalPot)} pot.`)] : []),
        ...(L.implied ? [p(`**A bet when you hit:** you bet about ⅔ of the pot (${chips(x.implied!.nextBet)}) next street, and ${x.who} calls with some hands you beat – ${fmt(x.implied!.pay, 3)} of the time on average.`)] : []),
        p(`**To break even:** each call loses ${L.miss} × ${chips(x.C)} and wins ${have.printed} × ${chips(x.pot)}.`),
        math(L.free, L.implied, L.free && L.implied && L.together, L.gap),
        fine('A stated rule, not a full model: one bet next street of about ⅔ pot (less if the stacks are short), and they call it as their own policy says.'),
      ],
    });
  }
  const callW = callWorthLine(x, have, L.together);
  const rs = x.raise ? raiseSection(x.raise, x.who, callW, x.best, kindMine(x.path)) : undefined;
  if (rs) sections.push(rs.section);
  const T: Record<string, [string, string, string]> = {
    'called-without-odds': ['Called without the odds', `Need ${pctOf(need.printed)}, have ${pctOf(have.printed)}`, `You called. The right play was to ${x.bestLine.toLowerCase()}.`],
    'folded-with-odds': ['Folded a draw with the odds', `Need ${pctOf(need.printed)}, have ${pctOf(have.printed)}${L.together ? ' + later bets' : ''}`, `You folded. The right play was to ${x.bestLine.toLowerCase()}.`],
    'raised-weak-draw': ['Raised a weak draw', rs ? `Raise ${signed(rs.ev.printed)}, ${x.best === 'call' ? 'call' : 'fold'} ${x.best === 'call' ? signed(callW.printed) : '0'}` : `It wins ${pctOf(have.printed)} of the time`, `You raised. The right play was to ${x.bestLine.toLowerCase()}.`],
  };
  const [ft, fs, title] = T[kind];
  const right = kind === 'called-without-odds' ? `**Right play: fold.** You win ${pctOf(have.printed)} but need ${pctOf(need.printed)}${L.together ? ', and later bets don’t close the gap' : ''}.`
    : kind === 'folded-with-odds' ? (x.best === 'raise'
      ? `**Right play: ${x.bestLine.toLowerCase()}.** Calling pays (the price${L.together ? ' plus what you win later' : ''}), and raising pays even more.`
      : `**Right play: ${x.bestLine.toLowerCase()}.** The price${L.together ? ' plus what you win later' : ''} makes calling pay.`)
      : `**Right play: ${x.bestLine.toLowerCase()}.** ${rs ? `A raise is worth about ${signed(rs.ev.printed)}; ${x.best === 'call' ? `calling about ${signed(callW.printed)}` : 'folding costs nothing more'}.` : x.raiseIsCall ? `Everyone else is all in, so a raise plays like a call: you win ${pctOf(have.printed)} and need ${pctOf(need.printed)}.` : 'Raising puts more chips in with a hand that usually misses.'}`;
  return card('draw', 'call-draw', x.path, b, { flag: { title: ft, sub: fs }, title, sections, right, chip: callChip(x.path, x.hand === 'nothing' ? 'no made hand' : 'a draw') });
}

function raiseSection(r: RaiseInfo, who: string, callW: MathResult, best: 'fold' | 'call' | 'raise', mine: 'fold' | 'call' | 'raise'): { section: CardSection; ev: MathResult } {
  const fp = r.folds.map(p2);
  const all = fp.length > 1 ? productLine(fp, 2, { label: 'everyone folds' }) : { line: '', value: num(fp[0]), printed: fp[0] };
  const called = fmt(1 - num(all.printed), 2);
  let e: MathResult, table: WhyBlock | undefined;
  if (r.groups?.length) {
    const shares = roundShares(r.groups.map((g) => g.w));
    const gs = r.groups.map((g, i) => ({ ...g, share: shares[i], eqPct: Math.round(g.eq * 100) })).filter((g) => g.share > 0);
    e = sumLine(gs.map((g) => ({ factors: [(g.share / 100).toFixed(2), (g.eqPct / 100).toFixed(2)] })), 2, { label: 'you win when called', tail: pctOf });
    table = { kind: 'table', head: ['Hands that call a raise', 'share', 'you win'], rows: gs.map((g) => [g.label, `${g.share}%`, `${g.eqPct}%`]), num: [1, 2], shares: [1] };
  } else e = { line: '', value: num(p2(r.eqIfCalled)), printed: p2(r.eqIfCalled) };
  const theirs = chips(Math.max(0, r.potIfCalled - r.pot - r.add));
  const P = sumLine([{ factors: [chips(r.pot)] }, { factors: [chips(r.add)] }, { factors: [theirs] }], 0, { label: 'pot if called' });
  const ev = sumLine([{ factors: [all.printed, chips(r.pot)] }, { factors: [called, e.printed, P.printed] }, { sign: -1, factors: [called, chips(r.add)] }], 0, { label: 'Raise' });
  const opp = r.names.length > 1 ? r.names.join(' and ') : who;
  return {
    ev,
    section: {
      heading: `If you raise to ${chips(r.to)}`,
      visual: { kind: 'worth', rows: [
        { label: 'Fold', value: 0, text: '0', mine: mine === 'fold', best: best === 'fold' },
        { label: 'Call', value: callW.value, text: signed(callW.printed), mine: mine === 'call', best: best === 'call' },
        { label: `Raise to ${chips(r.to)}`, value: ev.value, text: signed(ev.printed), mine: mine === 'raise', best: best === 'raise' },
      ] },
      caption: `${r.names.length > 1 ? 'Everyone folds' : `${opp} folds`} about **${pctOf(all.printed)}** of the time; when called you win about **${pctOf(e.printed)}**. Raising is worth about ${signed(ev.printed)}, calling about ${signed(callW.printed)}.`,
      why: [
        p(`**Raise:** (everyone folds) × the pot ${chips(r.pot)}, plus (someone calls) × (you win) × (the pot if called), minus (someone calls) × the ${chips(r.add)} you put in. The pot if called is the pot, your ${chips(r.add)}, and what ${r.names.length > 1 ? 'the callers put in (on average over who calls)' : `${who} puts in to call`}: ${theirs}.`),
        ...(table ? [table] : []),
        math(r.names.length > 1 && all, e, P, callW, ev),
        fine(`“Win when called” counts every card to the river, as if nobody bets again${r.names.length > 1 ? ', against whoever calls' : ''}. The call is worked out card by card with the later-street extras, so the two are rough to compare.`),
      ],
    },
  };
}

// ------------------------------------------------------------------ 4. calling with a made hand
export interface MadeInput extends Price {
  call: CallGrade;
  path: MistakePath; who: string; bestLine: string; river: boolean;
  /** Hero has no pair or better of their own (a missed draw on the river). Sets the tag. */
  nothing?: boolean;
  best: 'fold' | 'call' | 'raise';
  /** Everyone else is all in: a raise plays like a call. */
  raiseIsCall?: boolean;
  /** All in after the call: "win" counts every card to the river. */
  allIn?: boolean;
  /** What they likely hold, by kind of hand, with your win chance against each. */
  groups: { label: string; w: number; eq: number }[];
  /** Others still in: you have to beat them too. `factor` is your chance against them, given you beat the bettor. */
  others?: { names: string; factor: number };
  raise?: RaiseInfo;
}
export function madeHave(groups: MadeInput['groups'], others?: MadeInput['others']) {
  const shares = roundShares(groups.map((g) => g.w));
  const gs = groups.map((g, i) => ({ ...g, share: shares[i], eqPct: Math.round(g.eq * 100) }));
  const used = gs.filter((g) => g.share > 0);
  const vsOne = sumLine(used.map((g) => ({ factors: [(g.share / 100).toFixed(2), (g.eqPct / 100).toFixed(2)] })), 2, { tail: pctOf });
  const have = others ? productLine([vsOne.printed, p2(others.factor)], 2, { label: `with ${others.names} too`, tail: pctOf }) : vsOne;
  return { gs, used, vsOne, have };
}
export function madeCard(b: CardBase, x: MadeInput): CoachCard {
  const need = needOf(x);
  const { gs, used, vsOne, have } = madeHave(x.groups, x.others);
  const kind = x.path.split('/')[1];
  const when = x.river ? '' : x.allIn ? ' by the river' : ' on the next card';
  const sections: CardSection[] = [
    {
      heading: `What ${x.who} likely has`,
      visual: { kind: 'ladder', rows: gs.map((g) => ({ label: g.label, pct: g.share, show: `${g.share}%` })) },
      caption: x.others
        ? `The coach can't see ${x.who}'s cards: it works out which hands would bet like that. Against all of them you win about ${pctOf(vsOne.printed)}${when}; with ${x.others.names} still in too, about **${pctOf(have.printed)}**.`
        : `The coach can't see ${x.who}'s cards: it works out which hands would bet like that. Against all of them you win about **${pctOf(have.printed)}**${when}.`,
      why: [
        p(`**How the coach reads ${x.who}:** it knows how players at this table play, but never sees their cards. It starts with every hand ${x.who} could hold. After each of ${x.who}'s actions, it keeps each hand in proportion to how often ${x.who} would have done that with it. Hands that nearly always bet like this (strong ones) keep their full weight; hands that usually check (weak pairs, nothing) shrink. What's left is the picture above.`),
        { kind: 'table', head: ['They have', 'share', 'you win'], rows: used.map((g) => [g.label, `${g.share}%`, `${g.eqPct}%`]), num: [1, 2], shares: [1] },
        p('Your overall chance is the average, weighted by how often you meet each:'),
        math(vsOne),
        ...(x.others ? [p(`You also have to beat ${x.others.names}: given you beat ${x.who}, you beat ${x.others.names} too about ${p2(x.others.factor)} of the time.`), math(have)] : []),
        fine(x.river ? '“Win” is at showdown: all the cards are out.'
          : x.allIn ? '“Win” counts every card to the river: you’re all in, so nobody bets again.'
            : '“Win” is your chance to be ahead after the next card: each unseen card is dealt in turn, and a card that leaves you with nothing counts as a loss.'),
      ],
    },
    priceSection(x, need, x.who),
    needHave(need, have, num(have.printed) < num(need.printed)),
    hundredPlays(x, have, x.call),
  ];
  const callW = callWorthLine(x, have);
  const rs = x.raise ? raiseSection(x.raise, x.who, callW, x.best, kindMine(x.path)) : undefined;
  if (rs) sections.push(rs.section);
  const T: Record<string, [string, string, string]> = {
    'called-behind': ['Called while behind', `Need ${pctOf(need.printed)}, have ${pctOf(have.printed)}`, `You called. The right play was to ${x.bestLine.toLowerCase()}.`],
    'folded-ahead': ['Folded while ahead', `Need ${pctOf(need.printed)}, have ${pctOf(have.printed)}`, `You folded. The right play was to ${x.bestLine.toLowerCase()}.`],
    'raised-wrongly': ['A raise that didn’t pay', rs ? `Raise ${signed(rs.ev.printed)}, ${x.best === 'call' ? 'call' : 'fold'} ${x.best === 'call' ? signed(callW.printed) : '0'}` : x.raiseIsCall ? `Need ${pctOf(need.printed)}, have ${pctOf(have.printed)}` : 'Only better hands call it', `You raised. The right play was to ${x.bestLine.toLowerCase()}.`],
  };
  const [ft, fs, title] = T[kind];
  const right = kind === 'called-behind' ? `**Right play: fold.** You win ${pctOf(have.printed)} and need ${pctOf(need.printed)}.`
    : kind === 'folded-ahead' ? `**Right play: ${x.bestLine.toLowerCase()}.** You win ${pctOf(have.printed)} and need only ${pctOf(need.printed)}.`
      : `**Right play: ${x.bestLine.toLowerCase()}.** ${rs ? `A raise is worth about ${signed(rs.ev.printed)}; ${x.best === 'call' ? `calling about ${signed(callW.printed)}` : 'folding costs nothing more'}.` : x.raiseIsCall ? `Everyone else is all in, so a raise plays like a call: you win ${pctOf(have.printed)} and need ${pctOf(need.printed)}.` : 'Keep the worse hands in; a raise mostly gets called by better ones.'}`;
  return card('made', 'call-made', x.path, b, { flag: { title: ft, sub: fs }, title, sections, right, chip: callChip(x.path, x.nothing ? 'nothing' : 'a made hand') });
}

// ------------------------------------------------------------------ 5 + 6. bet or check, bet size (nobody has bet)
export interface BetRow {
  label: string; bet: number; folds: number[]; eqIfCalled: number; callers: number;
  /** Average pot when somebody calls (from who is likely to call). Without it: pot + bet × (1 + max(1, callers)). */
  potIfCalled?: number;
  /** Somebody raises your bet: how often, to how much, your chance against raising hands, and whether you'd call. */
  raised?: { share: number; to: number; eq: number; call: boolean };
}
export interface BetCheckInput {
  path: MistakePath; names: string[]; pot: number; bestLine: string; reason: string;
  eqVs: number[]; rows: BetRow[]; bestIdx: number;
  /** Your chance against all of them at once (two or more players): more than the product of `eqVs`. */
  eqAll?: number;
  /** What you did: 'check', 'fold', or the index in `rows`. */
  mine: 'check' | 'fold' | number;
  valueBet: boolean; bluff: boolean;
  to?: number; dir?: 'too-big' | 'too-small';
}

function rowMath(r: BetRow, pot: number) {
  const fp = r.folds.map(p2);
  const all = fp.length > 1 ? productLine(fp, 2, { label: `${r.label}, everyone folds` }) : { line: '', value: num(fp[0]), printed: fp[0] };
  const rs = r.raised && r.raised.share >= 0.005 ? r.raised : undefined;
  const raised = rs ? p2(rs.share) : '';
  const called = fmt(1 - num(all.printed) - (rs ? num(raised) : 0), 2);
  const e = p2(r.eqIfCalled);
  // Pot if called: your bet plus one call per caller, on average over who calls.
  const k = r.potIfCalled != null ? fmt((r.potIfCalled - pot - r.bet) / Math.max(r.bet, 1e-9), 2) : '';
  const potLine = r.potIfCalled != null && k !== '1.00'
    ? sumLine([{ factors: [chips(pot)] }, { factors: [chips(r.bet)] }, { factors: [chips(r.bet), k] }], 0, { label: `${r.label}, pot if called` })
    : undefined;
  const P = potLine ? potLine.printed : chips(r.potIfCalled ?? pot + r.bet * (1 + Math.max(1, r.callers)));
  const terms = [{ factors: [all.printed, chips(pot)] }, { factors: [called, e, P] }, { sign: -1 as const, factors: [called, chips(r.bet)] }];
  let raiseLine: MathResult | undefined;
  if (rs?.call) {
    raiseLine = sumLine([{ factors: [chips(pot)] }, { factors: ['2', chips(rs.to)] }], 0, { label: `${r.label}, pot if you call a raise` });
    terms.push({ factors: [raised, p2(rs.eq), raiseLine.printed] }, { sign: -1, factors: [raised, chips(rs.to)] });
  } else if (rs) terms.push({ sign: -1, factors: [raised, chips(r.bet)] });
  const ev = sumLine(terms, 0, { label: r.label });
  const need = divLine(chips(r.bet), chips(pot + r.bet), 2, { label: `${r.label}, folds needed`, tail: pctOf });
  return { fp, all, called, raised, rs, e, P, potLine, raiseLine, ev, need };
}
/** The worth a bet row prints on the card (computed from its rounded inputs). */
export const rowWorth = (r: BetRow, pot: number) => rowMath(r, pot).ev;
/** The worth "Check" prints on the card. */
export const checkWorth = (eqVs: number[], pot: number, eqAll?: number) => checkMath(eqVs, pot, eqAll).ev;
function checkMath(eqVs: number[], pot: number, eqAll?: number) {
  const ep = eqVs.map(p2);
  const printed = ep.length > 1 ? p2(eqAll ?? eqVs.reduce((a, b) => a * b, 1)) : ep[0];
  const all: MathResult = { line: '', value: num(printed), printed };
  const ev = productLine([all.printed, chips(pot)], 0, { label: 'Check' });
  return { all, ev };
}

function worthSection(x: BetCheckInput, heading: string): { section: CardSection; rm: ReturnType<typeof rowMath>[]; cm: ReturnType<typeof checkMath> } {
  const rm = x.rows.map((r) => rowMath(r, x.pot));
  const cm = checkMath(x.eqVs, x.pot, x.eqAll);
  const rows: Extract<CardVisual, { kind: 'worth' }>['rows'] = [];
  if (x.mine === 'fold') rows.push({ label: 'Fold', value: 0, text: '0', mine: true });
  rows.push({ label: 'Check', value: cm.ev.value, text: signed(cm.ev.printed), mine: x.mine === 'check', best: x.bestIdx < 0 });
  x.rows.forEach((r, i) => rows.push({ label: `Bet ${r.label}`, value: rm[i].ev.value, text: signed(rm[i].ev.printed), mine: x.mine === i, best: x.bestIdx === i }));
  const opp = x.names.join(' and ');
  return {
    rm, cm,
    section: {
      heading,
      visual: { kind: 'worth', rows },
      caption: x.reason,
      why: [
        p(`Rough worth of each choice. **Bet:** (everyone folds) × the pot ${chips(x.pot)}, plus (someone calls) × (you win) × (the pot if called), minus (someone calls) × your bet.${rm.some((m) => m.rs) ? ' If someone raises, you call only when your chance against raising hands pays for it; otherwise you fold and lose your bet.' : ''} **Check:** your share at showdown × the pot.`),
        { kind: 'table', head: ['Choice', 'everyone folds', 'you win', 'worth'], rows: [['Check', '–', pctOf(cm.all.printed), signed(cm.ev.printed)], ...x.rows.map((r, i) => [`Bet ${r.label}`, pctOf(rm[i].all.printed), pctOf(rm[i].e), signed(rm[i].ev.printed)])], num: [1, 2, 3] },
        ...(x.eqVs.length > 1 ? [p(`Against each player alone you win ${x.eqVs.map((e, i) => `${pctOf(p2(e))} (${x.names[i]})`).join(', ')}. Against ${x.eqVs.length === 2 ? 'both' : 'all of them'} at once, about **${pctOf(cm.all.printed)}**. That's more than multiplying those together, because a card that helps you usually beats everyone together.`)] : []),
        math(cm.ev, ...x.rows.flatMap((_, i) => [x.names.length > 1 && rm[i].all, rm[i].potLine, rm[i].raiseLine, rm[i].ev])),
        fine(`“Win” is against the hands ${opp} likely hold${x.names.length > 1 ? '' : 's'}, worked out from how they’ve played (the coach never sees their cards), counting every card to the river as if nobody bets again.${x.names.length > 1 ? ' When called, it is against the players who call, weighted by how often each set of callers happens.' : ''}`),
      ],
    },
  };
}

/** "Check: you win…" → "You win…": the RIGHT line already names the play. */
const dropLead = (t: string) => { const r = t.replace(/^(Check|Bet[^:]*): /, ''); return r[0].toUpperCase() + r.slice(1); };

export function betCheckCard(b: CardBase, x: BetCheckInput): CoachCard {
  const kind = x.path.split('/')[1];
  const { section, rm, cm } = worthSection(x, 'What each choice is worth');
  const sections: CardSection[] = [section];
  const focus = typeof x.mine === 'number' ? x.mine : x.bestIdx;
  if (focus >= 0 && x.rows[focus]) {
    const r = x.rows[focus], m = rm[focus];
    if (x.bluff || kind === 'bet-should-check') {
      sections.push({
        heading: `Folds needed for ${r.label}`,
        visual: { kind: 'bars', rows: [{ label: 'need', pct: Math.round(num(m.need.printed) * 100), text: pctOf(m.need.printed) }, { label: 'they fold', pct: Math.round(num(m.all.printed) * 100), text: pctOf(m.all.printed), bad: num(m.all.printed) < num(m.need.printed) }] },
        caption: `A bet of ${chips(r.bet)} needs everyone to fold **${pctOf(m.need.printed)}** of the time to pay for itself; they fold about **${pctOf(m.all.printed)}**.`,
        why: [
          p(`You risk ${chips(r.bet)} to win the ${chips(x.pot)} pot, so the bet pays when they fold more than your share of the new pot:`),
          math(m.need, x.names.length > 1 && m.all),
          ...(x.names.length > 1 ? [p('Everyone folds only if **each** player folds, so their fold chances multiply.')] : []),
        ],
      });
    } else if (x.valueBet) {
      sections.push({
        heading: `Who calls ${chips(r.bet)}`,
        visual: { kind: 'bars', rows: [...x.names.map((n, k) => ({ label: `${n} calls`, pct: Math.round((1 - num(m.fp[k])) * 100), text: pctOf(fmt(1 - num(m.fp[k]), 2)) })), { label: 'you win when called', pct: Math.round(num(m.e) * 100), text: pctOf(m.e) }] },
        caption: `When ${x.names.join(' or ')} call${x.names.length > 1 ? '' : 's'}, you still win about **${pctOf(m.e)}** – worse hands are paying you. Checking gives that away.`,
        why: [p(`Each player’s chance to call is 1 minus their chance to fold (${m.fp.join(', ')}). The hands that call still include many you beat, because ${x.names.length > 1 ? 'these players call' : `${x.names[0]} calls`} with pairs and draws as well as strong hands.`)],
      });
    }
  }
  const T: Record<string, [string, string, string]> = {
    'checked-missed-bet': [x.valueBet ? 'Missed a value bet' : 'Missed a semi-bluff', `${x.bestLine} is worth more`, `You checked. The right play was to ${x.bestLine.toLowerCase()}.`],
    'bet-should-check': ['Bet when checking was better', `Check ${signed(cm.ev.printed)} vs your bet ${typeof x.mine === 'number' ? signed(rm[x.mine].ev.printed) : ''}`.trim(), `You bet. The right play was to ${x.bestLine.toLowerCase()}.`],
    'folded-free-check': ['Folded a free check', 'Checking cost nothing', 'You folded. The right play was to check – it was free.'],
  };
  const [ft, fs, title] = T[kind];
  const right = kind === 'folded-free-check' ? '**Right play: check.** Never fold when checking costs nothing.' : `**Right play: ${x.bestLine.toLowerCase()}.** ${dropLead(x.reason)}`;
  return card('bet-check', 'bet-check', x.path, b, { flag: { title: ft, sub: fs }, title, sections, right });
}

export function betSizeCard(b: CardBase, x: BetCheckInput): CoachCard {
  const { section, rm } = worthSection(x, 'What each size is worth');
  const big = x.dir === 'too-big';
  const mine = typeof x.mine === 'number' ? rm[x.mine] : undefined;
  const best = rm[x.bestIdx];
  const why = x.valueBet ? (big ? 'A bigger bet makes the hands you beat fold.' : 'A smaller bet leaves chips behind when you’re ahead.') : big ? 'A bigger bluff risks more than the extra folds it wins.' : 'A smaller bluff doesn’t get enough folds.';
  section.caption = `Your ${chips(x.to ?? 0)} is worth about ${mine ? signed(mine.ev.printed) : '?'}; ${x.rows[x.bestIdx].label} (${chips(x.rows[x.bestIdx].bet)}) about **${signed(best.ev.printed)}**. ${why}`;
  return card('bet-size', 'bet-size', x.path, b, {
    flag: { title: big ? 'Bet too big' : 'Bet too small', sub: `${chips(x.to ?? 0)} vs ${chips(x.rows[x.bestIdx].bet)}` },
    title: `You bet ${chips(x.to ?? 0)}. The right size was ${chips(x.rows[x.bestIdx].bet)} (${x.rows[x.bestIdx].label}).`,
    sections: [section],
    right: `**Right play: bet ${x.rows[x.bestIdx].label} (${chips(x.rows[x.bestIdx].bet)}).** Betting was right – only the size was off.`,
    note: 'You chose to bet – that part was right. Only the size was off.',
  });
}

/** Raise size facing a bet: the bots' response to raise size isn't modelled, so the card uses the 3× rule. */
export function raiseSizeCard(b: CardBase, x: { path: MistakePath; to: number; currentBet: number; decisionRight: boolean }): CoachCard {
  const std = productLine([chips(x.currentBet), '3'], 0, { label: 'standard' });
  const big = x.path.endsWith('too-big');
  const mx = Math.max(x.to, std.value) || 1;
  return card('bet-size', 'bet-size', x.path, b, {
    flag: { title: big ? 'Raise too big' : 'Raise too small', sub: `${chips(x.to)} vs about ${std.printed}` },
    title: `You raised to ${chips(x.to)}. About ${std.printed} is the normal size.`,
    sections: [{
      heading: 'The standard raise',
      visual: { kind: 'bars', rows: [{ label: 'standard', pct: Math.round((std.value / mx) * 100), text: std.printed }, { label: 'yours', pct: Math.round((x.to / mx) * 100), text: chips(x.to), bad: true }] },
      caption: big ? `A raise of ${chips(x.to)} only gets called by hands that beat you; the worse ones fold.` : `A raise of ${chips(x.to)} gives them a cheap price to call and see the next card.`,
      why: [p('A normal raise after a bet is about 3 times their bet:'), math(std), fine('How these bots react to the size of a raise isn’t modelled, so this card uses the standard 3× rule.')],
    }],
    right: `**Right size: about ${std.printed}** (3× their ${chips(x.currentBet)}).`,
    note: x.decisionRight ? 'You chose to raise – that part was right. Only the size was off.' : undefined,
  });
}
