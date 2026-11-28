/**
 * Plain-English reasons for a preflop verdict, the way a coach would say them out loud.
 *
 * Every sentence is chosen *by the chart's action*, so the reasons can never argue for a
 * different play than the verdict (the chart's own situation notes could: "defend with
 * suited hands" next to "fold king-six suited"). Two parts:
 *  - `why`: one line – what an expert plays from here among hands like yours, and where
 *    your hand falls (read off the chart, so it always agrees with it).
 *  - `steps`: the reasons – the seat or the raise in front of you, then what your kind
 *    of hand needs to win – with pictures where one helps.
 */
import { type HandClass, type Rank, RANKS, RANK_NAMES, describeClass, combinations } from '../cards';
import { chips } from './coachCard';
import { type Chart, chartAction, type PreAction } from '../preflop';
import { getPlayChart } from './playCharts';
import type { Situation } from '../../data/ranges';
import type { ChartPos, Pos } from '../../data/positions';
import type { WorkingStep } from '../scenarios/types';

const SEAT_PHRASE: Record<Pos, string> = {
  UTG: 'under the gun', 'UTG+1': 'under the gun', 'UTG+2': 'under the gun', LJ: 'in the lojack', HJ: 'in the hijack',
  CO: 'in the cutoff', BTN: 'on the button', SB: 'in the small blind', BB: 'in the big blind',
} as Record<Pos, string>;

const name = (r: Rank) => RANK_NAMES[r].toLowerCase();
const plural = (r: Rank) => (r === '6' ? 'sixes' : `${name(r)}s`);
/** "king-nine" / "sixes" – a hand inside a family, named without the suit. */
const short = (hc: HandClass) => (hc.length === 2 ? plural(hc[0] as Rank) : `${name(hc[0] as Rank)}-${name(hc[1] as Rank)}`);

/** The hands of the same kind, best first: all pairs; or the same top card with each smaller kicker, same suitedness. */
function family(hc: HandClass): HandClass[] {
  if (hc.length === 2) return [...RANKS].reverse().map((r) => `${r}${r}` as HandClass);
  const top = hc[0] as Rank;
  const kickers = [...RANKS].slice(0, RANKS.indexOf(top)).reverse();
  return kickers.map((k) => `${top}${k}${hc[2]}` as HandClass);
}
function familyName(hc: HandClass): string {
  if (hc.length === 2) return 'pairs';
  return `${name(hc[0] as Rank)}-x ${hc[2] === 's' ? 'suited' : 'offsuit'}`;
}

type Run = { action: PreAction; hands: HandClass[] };
function runs(chart: Chart, fam: HandClass[]): Run[] {
  const out: Run[] = [];
  for (const h of fam) {
    const a = chartAction(chart, h);
    const last = out[out.length - 1];
    if (last && last.action === a) last.hands.push(h);
    else out.push({ action: a, hands: [h] });
  }
  return out;
}

const verbOf = (a: PreAction, free: boolean, complete = false) => (a === 'raise' ? 'raise' : a === 'call' ? (free ? 'check' : complete ? 'complete' : 'call') : 'fold');

/** "pairs from sixes up", "king-x suited from king-nine to king-queen", "every ace-x suited". */
function describeRun(r: Run, fam: HandClass[], famName: string): string {
  if (r.hands.length === fam.length) return famName === 'pairs' ? 'every pair' : `every ${famName} hand`;
  const hi = r.hands[0], lo = r.hands[r.hands.length - 1];
  if (r.hands.length === 1) return hi.length === 2 ? `a pair of ${short(hi)}` : `${short(hi)} ${hi[2] === 's' ? 'suited' : 'offsuit'}`;
  if (hi === fam[0]) return `${famName} from ${short(lo)} up`;
  if (lo === fam[fam.length - 1]) return `${famName} from ${short(hi)} down`;
  return `${famName} from ${short(lo)} to ${short(hi)}`;
}

/** Share of all 1,326 starting hands a chart raises (or plays at all). */
export function chartShare(chart: Chart, which: 'raise' | 'play'): number {
  let n = 0;
  for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) {
    const r1 = RANKS[12 - i], r2 = RANKS[12 - j];
    const hc = (i === j ? `${r1}${r1}` : i < j ? `${r1}${r2}s` : `${r2}${r1}o`) as HandClass;
    const a = chartAction(chart, hc);
    if (a === 'raise' || (which === 'play' && a === 'call')) n += i === j ? 6 : i < j ? 4 : 12;
  }
  return n / combinations(52, 2);
}

type Kind = 'bigpair' | 'smallpair' | 'acex' | 'broadway' | 'suitedconn' | 'weakhigh' | 'junk';
function kindOf(hc: HandClass): Kind {
  const a = RANKS.indexOf(hc[0] as Rank), b = RANKS.indexOf(hc[1] as Rank);
  const T = RANKS.indexOf('T');
  if (hc.length === 2) return a >= T ? 'bigpair' : 'smallpair';
  if (a >= T && b >= T) return 'broadway';
  if (hc[0] === 'A') return 'acex';
  if (hc[2] === 's' && a - b <= 3 && a < T + 1) return 'suitedconn';
  if (a >= RANKS.indexOf('J')) return 'weakhigh';
  return 'junk';
}

export interface PreflopWhyInput {
  hc: HandClass;
  pos: Pos;
  chartPos: ChartPos;
  situation: Situation;
  action: PreAction;
  close: PreAction[];
  /** Players still to act after you. */
  behind: number;
  /** True when calling costs nothing (big blind, nobody raised). */
  free: boolean;
  /** The big blind in chips, so text shows plain chip counts ("the 50 big blind"). */
  bb: number;
  /** The Play chart the verdict came from (playCharts.ts) – the reasons are read off it. */
  chart: Chart;
  /** Seat of the first raiser, when facing a raise. */
  opener?: Pos;
  /** Players who already called the raise. */
  callers?: number;
  /** Small blind with nobody raised: calling is "completing". */
  complete?: boolean;
}

export function preflopWhy(x: PreflopWhyInput): { why: string; steps: WorkingStep[] } {
  const chart = x.chart;
  const fam = family(x.hc);
  const famName = familyName(x.hc);
  const rs = runs(chart, fam);
  const seat = SEAT_PHRASE[x.pos] ?? 'here';
  const lead = x.situation === 'open' ? `Folded to you ${seat}` : x.situation === 'raise' ? `Facing a raise${x.opener ? ` from ${OPENER_PHRASE[x.opener] ?? 'a player behind you'}` : ''} ${seat}${x.callers ? ` with ${x.callers === 1 ? 'a caller' : `${x.callers} callers`} in` : ''}` : x.free ? `With only limpers in and you ${seat}` : `Facing limpers ${seat}`;
  const plays = rs.filter((r) => r.action !== 'fold');
  const verb = verbOf(x.action, x.free, x.complete);
  const pair = x.hc.length === 2;
  const me = pair ? `Your ${short(x.hc)}` : cap(describeClass(x.hc));
  const is = pair ? 'are' : 'is';

  // ---- the one line: what you play among hands like this, and where yours falls
  let why: string;
  if (!plays.length) {
    why = `${lead}, you fold ${describeRun({ action: 'fold', hands: fam }, fam, famName)} – so ${describeClass(x.hc)} is a fold.`;
  } else {
    // One clause per verb ("raise A7s+, plus A5s"), raise first.
    const parts = (['raise', 'call'] as PreAction[])
      .map((a) => plays.filter((r) => r.action === a).map((r) => describeRun(r, fam, famName)))
      .map((d, i) => (d.length ? `${verbOf(i === 0 ? 'raise' : 'call', x.free, x.complete)} ${d.join(', plus ')}` : ''))
      .filter(Boolean);
    const folds = rs.some((r) => r.action === 'fold') && !x.free;
    const all = folds ? [...parts, 'fold the rest'] : parts;
    const list = all.length === 1 ? all[0] : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
    const mine = rs.find((r) => r.hands.includes(x.hc))!;
    const placed = mine.action === 'fold'
      ? `${me} ${rs.indexOf(mine) === rs.length - 1 ? `${is} below that` : `${pair ? 'fall' : 'falls'} in the gap`}, so you fold.`
      : mine.hands.length === 1
        ? `That's this hand, so you ${verb}.`
        : `${me} ${is} in ${parts.length > 1 ? `the ${verb} group` : 'that group'}, so you ${verb}.`;
    why = `${lead}, you ${list}. ${placed}`;
  }

  // ---- reasons
  const steps: WorkingStep[] = [];
  steps.push(spotStep(x, chart));
  const h = handStep(x);
  if (h) steps.push(h);
  return { why, steps };
}

const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
const pct = (f: number) => `${Math.round(f * 100)}%`;

const OPEN_SEATS: ChartPos[] = ['UTG', 'HJ', 'CO', 'BTN', 'SB'];
const OPENER_PHRASE: Partial<Record<Pos, string>> = { UTG: 'under the gun', HJ: 'the hijack', CO: 'the cutoff', BTN: 'the button', SB: 'the small blind', BB: 'the big blind' };
const OPEN_LABEL: Record<string, string> = { UTG: 'Under the gun', HJ: 'Hijack', CO: 'Cutoff', BTN: 'Button', SB: 'Small blind' };

/** Why this seat / this situation changes which hands are worth playing. */
function spotStep(x: PreflopWhyInput, chart: Chart): WorkingStep {
  if (x.situation === 'open') {
    const rows = OPEN_SEATS.map((p) => ({ label: OPEN_LABEL[p], pct: Math.round(chartShare(getPlayChart(`open/${p}`)!, 'raise') * 100), mine: p === x.chartPos }));
    const n = x.behind;
    const text = x.pos === 'BTN'
      ? `**The seat:** only the two blinds are left to act, and you act last on every later street – the best seat at the table. So you can raise far more hands here than anywhere else.`
      : x.pos === 'SB'
        ? `**The seat:** only the big blind is left to act, but you'll act first on every later street, which makes every hand harder to play. So you raise a fair number of hands, fewer than the button – and with more playable hands you can just complete for ${chips(x.bb / 2)} more.`
        : `**The seat:** ${n} player${n === 1 ? '' : 's'} still act after you. Each one could wake up with a better hand, and most of them will act after you on every later street. The more players behind you, the fewer hands you raise.`;
    const brief = x.pos === 'BTN' ? 'Last to act after the flop – the seat that plays the most hands.'
      : x.pos === 'SB' ? 'Only the big blind left, but you act first after the flop.'
        : `${n} player${n === 1 ? '' : 's'} act after you – the more behind, the fewer hands you raise.`;
    return { text, brief, visual: { kind: 'ladder', rows, caption: 'Hands raised from each seat' } };
  }
  if (x.situation === 'raise') {
    const share = pct(chartShare(chart, 'play'));
    const op = x.opener ? OPENER_PHRASE[x.opener] : undefined;
    const late = x.opener === 'CO' || x.opener === 'BTN' || x.opener === 'SB';
    const who = !op ? 'A raise usually means a good hand.'
      : late ? `A raise from ${op} is often a wide range – that seat raises lots of hands to win the blinds.`
        : `A raise from ${op} is strong – they raised with most of the table still to act behind them.`;
    const whoBrief = !op ? 'A raise usually means a good hand' : late ? `${cap(op)} raises lots of hands` : `A raise from ${op} is strong`;
    const extra = x.callers ? ` Because ${x.callers === 1 ? 'a player has' : `${x.callers} players have`} already called, the pot is bigger and you play a few more hands that can make something big (small pairs, suited hands).` : '';
    if (x.pos === 'BB') return {
      brief: `${whoBrief}; your ${chips(x.bb)} is already in – you play ${share} of hands here.`,
      text: `**The raise:** ${who} You already have the big blind (${chips(x.bb)}) in and you close the action, so calling is cheaper for you than for anyone else – that's why you play ${share} of hands here.${extra} But you'll act first on every later street, so the hands you keep need to hit the flop well and not be beaten by the same hand with a bigger card.`,
    };
    if (x.pos === 'SB') return {
      brief: `${whoBrief}; out of position, so mostly re-raise or fold – ${share} of hands.`,
      text: `**The raise:** ${who} You'll act first on every later street and the big blind can still raise behind you, so you mostly re-raise or fold rather than call: about ${share} of hands from here.${extra}`,
    };
    return {
      brief: `${whoBrief} – you play ${share} of hands here.`,
      text: `**The raise:** ${who} To continue you need a hand that's often ahead of theirs or can hit something big – about ${share} of hands from here.${extra}`,
    };
  }
  if (x.free) return { brief: 'Free flop – raise only with hands ahead of the limpers.', text: `**The price:** nobody raised, so you can see the flop for free. Raising only makes sense with a hand that's ahead of the limpers.` };
  if (x.complete) return { brief: `Completing costs only ${chips(x.bb / 2)} more – play most hands that can make a pair or better.`, text: `**The price:** you already have the small blind in, so completing costs only ${chips(x.bb / 2)} more, and the limpers' chips are already in the pot. That's a small share of the pot, so you play most hands that can make a pair or better – and raise the strong ones to make the limpers pay.` };
  return { brief: 'Limpers hold middling hands: raise strong ones, call ones that hit big, fold the rest.', text: `**The limpers:** players who just call usually hold middling hands. Strong hands raise to make them pay; hands that can hit something big can call cheaply; the rest fold.` };
}

/** What this kind of hand needs to win – the sentence is picked to agree with the action. [brief, full] */
function handStep(x: PreflopWhyInput): WorkingStep | null {
  const k = kindOf(x.hc);
  const a = x.action;
  const top = name(x.hc[0] as Rank);
  const suited = x.hc[2] === 's';
  const step = ([brief, full]: [string, string], visual?: WorkingStep['visual']): WorkingStep => ({ brief, text: `**Your hand:** ${full}`, ...(visual ? { visual } : {}) });
  const pick = (fold: [string, string], call: [string, string], raise: [string, string]) => (a === 'fold' ? fold : a === 'call' ? call : raise);
  switch (k) {
    case 'smallpair': {
      const base = 'A small pair wins a big pot mostly by making three of a kind (a set) – about 1 flop in 8. The other 7 times there are usually bigger cards on the board and you\'re guessing.';
      return step(pick(
        ['Small pairs need a set to win big: about 1 flop in 8. Not enough from here.', `${base} From here that doesn't happen often enough to pay for it.`],
        ['A set comes about 1 flop in 8 – and pays big. Worth a cheap call.', `${base} A cheap call is worth it, because when you hit, you can win a big pot from their good hand.`],
        ['Few players left, so the pair is often best already.', `${base} But with fewer players left, an unimproved pair is often already the best hand, so you raise.`],
      ), { kind: 'tiles', n: 8, win: 1, lose: 7 });
    }
    case 'bigpair':
      return step(pick(
        ['Good pair, but behind the hands that act like this.', 'a good pair, but this action says it\'s behind more often than not.'],
        ['Good pair, but a raiser may hold a bigger one or ace-king.', 'a good pair, but against a raise it can run into a bigger pair or ace-king. Calling keeps the pot smaller.'],
        ['A big pair is ahead of almost everything – build the pot.', 'a big pair is ahead of almost every hand before the flop. You want more chips in the pot while you\'re ahead.'],
      ));
    case 'acex':
      return step(pick(
        ['If you pair your ace, their ace usually has a bigger kicker.', 'when you pair your ace, anyone else holding an ace usually has a bigger kicker. You\'d win small pots and lose big ones.'],
        suited ? ['Can make the best flush – worth a cheap look.', 'an ace with a small kicker. Pairing it isn\'t worth much, but being suited it can make the best possible flush – worth a cheap look.']
          : ['Cheap enough to see a flop; careful with just a pair of aces.', 'an ace with a small kicker – worth seeing a flop at this price, but careful if you only pair the ace.'],
        ['Few players left, so an ace is often best already.', 'with fewer players left, an ace is often the best hand already, and when someone calls you can still make top pair or a flush.'],
      ));
    case 'broadway':
      return step(pick(
        x.situation === 'raise' ? ['Raisers often hold bigger cards – your pair would be second best.', 'two high cards, but raisers often hold better ones (ace-king, king-queen, big pairs). When you pair, your kicker is often second best.']
          : ['With this many players left, someone often holds bigger cards.', 'two high cards, but with this many players to act, someone often holds bigger ones.'],
        ['Makes top pair often – good for a call, not a re-raise.', 'two high cards – when one pairs it\'s usually top pair. Good enough to see a flop, not strong enough to re-raise.'],
        ['Two high cards: top pair, good kicker when it hits.', 'two high cards – when one pairs it\'s usually top pair with a good kicker. That\'s a strong hand from here.'],
      ));
    case 'suitedconn':
      return step(pick(
        ['Needs a cheap flop and a good seat – not this spot.', 'suited and close together: it rarely makes top pair but can make straights and flushes. Those need a cheap flop and a good seat – not this spot.'],
        ['Straights and flushes win big pots – cheap enough to try.', 'suited and close together: it rarely makes top pair, but it makes straights and flushes – hidden hands that win big pots. A cheap call gives it that chance.'],
        ['Wins the blinds often, and plays well when called.', 'suited and close together. Raising often wins the blinds straight away, and when called it can make straights and flushes.'],
      ));
    case 'weakhigh':
      return step(pick(
        [`If you pair your ${top}, their ${top} usually has a bigger kicker.`, `when you pair your ${top}, anyone else with a ${top} usually has a bigger kicker. You'd win small pots and lose big ones${suited ? ' – being suited doesn\'t make up for that from here' : ''}.`],
        ['Cheap enough to see a flop; careful with just one pair.', `a ${top} with a middling kicker. ${suited ? 'Suited adds flush chances, so it\'s worth seeing the flop at this price' : 'Worth seeing the flop at this price'} – but careful if you only make one pair.`],
        [`Few players left, so a ${top} is often best already.`, `with few players left, a ${top} is often the best hand, and they'll fold often enough to make raising pay.`],
      ));
    case 'junk':
      return step(pick(
        ['Rarely makes a strong hand.', suited ? 'small cards that don\'t connect well – even suited, it rarely makes a strong hand.' : 'unsuited, with no big card – it rarely makes a strong hand, and a pair with these cards is seldom the best one.'],
        x.free ? ['Free to see the flop – give up if you miss.', 'weak, but checking is free – see the flop and give up if you miss.']
          : ['Cheap to see the flop – give up if you miss.', 'weak, but the price is small – see the flop and give up if you miss.'],
        ['Only the blinds left, and they fold a lot.', 'weak cards, but only the blinds are left and they fold a lot. Raising wins the pot straight away often enough by itself.'],
      ));
  }
}
