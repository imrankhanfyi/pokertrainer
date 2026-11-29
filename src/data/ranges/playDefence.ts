/**
 * PLAY-MODE COACH CHARTS – used only by the Play coach (src/engine/play/coach.ts via playCharts.ts).
 *
 * Why a separate layer: the home6 charts in index.ts are read by the bots (bots.ts) and by the
 * drills, so they must not change. They are also keyed by the hero's seat only, which is fine
 * for a drill but wrong at a real table: the big blind should defend far more hands against a
 * button raise than against an under-the-gun raise. These charts are keyed by the hero's seat
 * AND the opener's seat, and cover the spots a drill never deals (a cold 3-bet, a 4-bet).
 *
 * SOURCE / ASSUMPTIONS (our composite, not copied from one source and not solver output):
 *  - Facing one raise: the shape of standard 6-max defence charts (online 100bb, 2.5bb opens)
 *    as widely taught in free training-site material, TIGHTENED for the 3bb opens of a home
 *    game (a bigger open needs a stronger hand to call). Rough targets agreed in
 *    docs/coach-fixes-spec.md (WP4, A1), share of all 1,326 hands played (call + re-raise):
 *      big blind   ~20% vs UTG, ~28% vs hijack, ~35% vs cutoff, ~45% vs button / small blind
 *      button      ~20% vs cutoff (tighter vs earlier seats)
 *      small blind mostly re-raise or fold, ~12–15% vs cutoff / button (tighter vs earlier seats)
 *    tests/coach-fixes-preflop.test.ts measures every chart against these targets.
 *  - Re-raise (3-bet) ranges: value hands plus a few suited aces as bluffs, as standard charts do.
 *    The coach teaches standard ranges even where today's bots over-fold to 3-bets (spec §1).
 *  - Opens (folded to you) under the gun to button: the same hands as home6. Small blind: the
 *    home6 raise range, plus completing (calling 1) with a wider band of playable hands – the
 *    big blind's raises are not modelled as aggressive enough to punish that (spec A2).
 *  - Over ONE limper you raise at least your opening range from that seat (spec A3); over two
 *    or more, the home6 limper chart. The small blind completes most playable hands behind
 *    limpers: the price is about 1 chip into a pot of 7+, ~10–15% (spec A2).
 *  - Big blind when only the small blind limped: raise a value/isolation range or check;
 *    checking is never a mistake there (spec A4).
 *  - Extra callers of the open (spec A19): pairs and suited hands that can make big hands gain
 *    pot odds and implied odds, so they are added to the calling range.
 *  - Cold-calling a 3-bet (spec A14) and facing a 4-bet (spec A13): narrow. Against a 4-bet you
 *    continue with QQ+ and AK only; JJ folds.
 *  - A big open (6bb or more – the bots open 10bb only with AA/KK): a tight chart.
 *
 * Fields: `raise` and `call` are the chart's actions (anything else folds, or checks when
 * `default` is 'call'). `good` lists hands where a SECOND action is just as good; `ok` lists
 * hands where an action off the chart is a reasonable choice and grades as a close call.
 * `neighbours: false` turns off the chart-neighbour close calls (src/engine/preflop.ts) for
 * spots where they would excuse real mistakes (JJ next to a QQ that calls a 4-bet).
 *
 * Notation: see notation.ts.
 */
import type { PreAction } from '../../engine/preflop';
import type { Pos } from '../positions';

export interface PlayRangeSpec {
  raise: string;
  call?: string;
  default?: 'call';
  good?: Partial<Record<PreAction, string>>;
  ok?: Partial<Record<PreAction, string>>;
  neighbours?: false;
  note?: string;
}

export type OpenSeat = 'UTG' | 'HJ' | 'CO' | 'BTN' | 'SB';

// ------------------------------------------------------------------ folded to you
const OPEN_RAISE: Record<OpenSeat, string> = {
  UTG: '66+, A9s+, KTs+, QTs+, JTs, T9s, AJo+, KQo',
  HJ: '44+, A7s+, A5s, K9s+, Q9s+, J9s+, T9s, 98s, ATo+, KJo+',
  CO: '22+, A2s+, K8s+, Q9s+, J9s+, T8s+, 98s, 87s, 76s, A9o+, KTo+, QTo+, JTo',
  BTN: '22+, A2s+, K2s+, Q6s+, J7s+, T7s+, 96s+, 86s+, 75s+, 65s, 54s, A2o+, K9o+, Q9o+, J9o+, T9o',
  SB: '22+, A2s+, K6s+, Q8s+, J8s+, T8s+, 97s+, 87s, 76s, 65s, A7o+, KTo+, QTo+, JTo',
};
/** Small blind, folded to: hands worth completing for 1 that are not worth a raise. */
const SB_COMPLETE = 'K2s-K5s, Q4s-Q7s, J6s-J7s, T6s-T7s, 95s-96s, 85s-86s, 74s-75s, 64s, 53s-54s, 43s, A2o-A6o, K7o-K9o, Q8o-Q9o, J8o-J9o, T8o-T9o, 98o, 87o';
/** Small blind raise-range hands where completing instead is only a little worse (not the premiums). */
const SB_COMPLETE_OK = '22-99, A2s-AJs, K6s-KJs, Q8s+, J8s+, T8s+, 97s+, 87s, 76s, 65s, A7o-AJo, KTo-KJo, QTo+, JTo';

export const PLAY_OPEN: Record<OpenSeat, PlayRangeSpec> = {
  UTG: { raise: OPEN_RAISE.UTG },
  HJ: { raise: OPEN_RAISE.HJ },
  CO: { raise: OPEN_RAISE.CO },
  BTN: { raise: OPEN_RAISE.BTN, note: 'Best seat at the table: you act last after the flop.' },
  SB: {
    raise: OPEN_RAISE.SB, call: SB_COMPLETE,
    ok: { call: SB_COMPLETE_OK, raise: SB_COMPLETE, fold: SB_COMPLETE },
    note: 'Raise your good hands, complete for 1 with playable ones, fold the rest.',
  },
};

// ------------------------------------------------------------------ limpers
/** Speculative hands that like a cheap multiway flop (home6 limper call band). */
const OVERLIMP = '22-88, A2s-A9s, KTs, Q9s+, J8s+, T7s+, 97s+, 86s+, 75s+, 64s+, 53s+, 43s';
const ISO_MULTI = '99+, ATs+, KJs+, AJo+, KQo';
const ISO_MULTI_OK = '66-88, A8s-A9s, KTs, QJs, JTs, ATo, KJo';
/** Small blind behind limpers: complete with most playable hands – the price is ~10–15%. */
const SB_LIMP_CALL = '22-88, A2s-A9s, K2s-KTs, Q4s+, J6s+, T6s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, A2o-ATo, K8o-KJo, Q9o+, J9o+, T9o, 98o';

/** Over exactly one limper: raise (at least) your opening range; over-limp speculative hands. */
export const PLAY_LIMP_ONE: Record<OpenSeat, PlayRangeSpec> = {
  HJ: { raise: OPEN_RAISE.HJ, call: OVERLIMP, ok: { call: OVERLIMP, raise: OVERLIMP } },
  CO: { raise: OPEN_RAISE.CO, call: OVERLIMP, ok: { call: OVERLIMP, raise: OVERLIMP } },
  BTN: { raise: OPEN_RAISE.BTN, call: OVERLIMP, ok: { call: OVERLIMP, raise: OVERLIMP } },
  SB: { raise: OPEN_RAISE.SB, call: SB_LIMP_CALL, ok: { call: SB_COMPLETE_OK, raise: SB_LIMP_CALL, fold: SB_COMPLETE }, note: 'Completing costs only 1 more: play most hands that can make a pair or better.' },
  UTG: { raise: OPEN_RAISE.UTG, call: OVERLIMP, ok: { call: OVERLIMP } },
};
/** Over two or more limpers: raise strong hands, over-limp speculative ones (home6 limper chart). */
export const PLAY_LIMP_MULTI: Record<OpenSeat, PlayRangeSpec> = {
  HJ: { raise: ISO_MULTI, call: OVERLIMP, ok: { raise: ISO_MULTI_OK, call: '99-TT, ATs-AJs, KJs, AJo, KQo' } },
  CO: { raise: ISO_MULTI, call: OVERLIMP, ok: { raise: ISO_MULTI_OK, call: '99-TT, ATs-AJs, KJs, AJo, KQo' } },
  BTN: { raise: ISO_MULTI, call: OVERLIMP, ok: { raise: ISO_MULTI_OK, call: '99-TT, ATs-AJs, KJs, AJo, KQo' } },
  SB: { raise: ISO_MULTI, call: SB_LIMP_CALL, ok: { raise: ISO_MULTI_OK, call: '99-TT, ATs-AJs, KJs, AJo, KQo', fold: SB_COMPLETE }, note: 'Completing costs only 1 more: play most hands that can make a pair or better.' },
  UTG: { raise: ISO_MULTI, call: OVERLIMP },
};
/** Big blind, limpers in (not only the small blind): raise strong hands, check the rest for free. */
export const PLAY_BB_LIMPERS: PlayRangeSpec = { raise: ISO_MULTI, default: 'call', ok: { raise: ISO_MULTI_OK }, note: 'Everything else: just check and see a free flop.' };
/** Big blind, only the small blind limped: raise a value/isolation range, or check – both fine. */
const BB_VS_SB_RAISE = '55+, A2s+, K8s+, Q9s+, J9s+, T9s, 98s, A8o+, KTo+, QTo+, JTo';
export const PLAY_BB_VS_SB_LIMP: PlayRangeSpec = {
  raise: BB_VS_SB_RAISE, default: 'call',
  good: { call: '55-99, A2s-ATs, K8s-KJs, Q9s+, J9s+, T9s, 98s, A8o-AJo, KTo-KJo, QTo+, JTo' },
  ok: { raise: '22-44, K5s-K7s, Q6s-Q8s, J7s-J8s, T7s-T8s, 97s, 86s+, 75s+, 65s, 54s, A5o-A7o, K9o, Q9o, J9o, T9o' },
  note: 'You have position on the small blind: raise good hands to take the pot, check the rest.',
};

// ------------------------------------------------------------------ facing one raise
export type DefSeat = 'HJ' | 'CO' | 'BTN' | 'SB' | 'BB';
export type OpenerSeat = 'UTG' | 'HJ' | 'CO' | 'BTN' | 'SB';

/**
 * [hero][opener]. Off-chart re-raises of the hands you'd call grade as a close call (`ok.raise`
 * is filled in from `call` by playCharts.ts), as does calling instead of re-raising.
 */
export const PLAY_VS_RAISE: Record<DefSeat, Partial<Record<OpenerSeat, PlayRangeSpec>>> = {
  HJ: {
    UTG: { raise: 'QQ+, AK', call: '88-JJ, AJs-AQs, KQs, QJs, JTs, AQo' },
  },
  CO: {
    UTG: { raise: 'QQ+, AK', call: '77-JJ, AJs-AQs, KQs, QJs, JTs, AQo' },
    HJ: { raise: 'QQ+, AK, AQs, A5s', call: '66-JJ, ATs-AJs, KJs+, QJs, JTs, T9s, AQo, KQo' },
  },
  BTN: {
    UTG: { raise: 'QQ+, AK, A5s', call: '22-JJ, ATs-AQs, KJs+, QJs, JTs, T9s, 98s, AQo, KQo' },
    HJ: { raise: 'JJ+, AK, AQs, A5s-A4s', call: '22-TT, A9s-AJs, KTs+, QTs+, JTs, T9s, 98s, 87s, AJo-AQo, KQo' },
    CO: { raise: 'TT+, AQs+, AKo, A5s-A4s, KQs', call: '22-99, A7s-AJs, K8s-KJs, Q8s+, J9s+, T8s+, 98s, 87s, 76s, ATo-AQo, KJo+, QJo' },
  },
  SB: {
    UTG: { raise: 'QQ+, AK, AQs', call: '99-JJ', note: 'Out of position for the whole hand: mostly re-raise or fold.' },
    HJ: { raise: 'JJ+, AK, AQs, AJs, KQs, A5s, AQo', call: '88-TT', note: 'Out of position for the whole hand: mostly re-raise or fold.' },
    CO: { raise: '99+, ATs+, KJs+, QJs, JTs, AJo+, KQo, A5s-A4s', call: '55-88, KTs, QTs, T9s', note: 'Out of position for the whole hand: mostly re-raise or fold.' },
    BTN: { raise: '88+, A9s+, KTs+, QTs+, JTs, ATo+, KJo+, A5s-A4s', call: '55-77, T9s, 98s', note: 'Out of position for the whole hand: mostly re-raise or fold.' },
  },
  BB: {
    UTG: { raise: 'QQ+, AK', call: '22-JJ, A2s-AQs, K9s+, Q9s+, J9s+, T9s, 98s, 87s, 76s, 65s, ATo-AQo, KJo+' },
    HJ: { raise: 'QQ+, AK, AQs, A5s', call: '22-JJ, A2s-AJs, K6s+, Q7s+, J8s+, T8s+, 96s+, 85s+, 75s+, 64s+, 54s, A9o-AQo, KTo+, QTo+, JTo' },
    CO: { raise: 'JJ+, AK, AQs, A5s-A4s, KQs', call: '22-TT, A2s-AJs, K2s-KJs, Q5s+, J6s+, T6s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, A7o-AQo, KTo+, QTo+, J9o+, T9o' },
    BTN: { raise: 'TT+, AJs+, KQs, AQo+, A5s-A4s', call: '22-99, A2s-ATs, K2s-KJs, Q4s+, J6s+, T6s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, A2o-AJo, K8o-KQo, Q9o+, J9o+, T8o+, 98o' },
    SB: { raise: 'TT+, AJs+, KQs, AQo+, A5s-A4s', call: '22-99, A2s-ATs, K2s-KJs, Q4s+, J6s+, T6s+, 95s+, 85s+, 74s+, 63s+, 53s+, 43s, A2o-AJo, K8o-KQo, Q9o+, J9o+, T8o+, 98o' },
  },
};

/** Hands added to the calling range per extra caller of the open (spec A19): [1+ callers, 2+ callers]. */
export const MULTIWAY_CALL: [string, string] = [
  '22+, A2s+, KTs+, QTs+, JTs, T9s, 98s, 87s, 76s, 65s',
  'K9s, Q9s, J9s, T8s, 97s, 86s, 75s, 64s, 54s',
];

/** Facing a raise after you limped (the raiser sits behind you): call good hands, re-raise the best. */
export const PLAY_LIMP_RAISED: PlayRangeSpec = { raise: 'QQ+, AK', call: '22-JJ, ATs-AQs, KQs, QJs, JTs, AQo', note: 'You limped and someone raised behind you: continue with pairs and good high cards.' };
/** Facing a big open (6bb or more). */
export const PLAY_VS_BIG_RAISE: PlayRangeSpec = { raise: 'KK+', call: 'TT-QQ, AK, AQs', ok: { raise: 'QQ, AK', fold: 'TT-JJ, AQs' }, note: 'A raise this big usually means a very strong hand.' };

// ------------------------------------------------------------------ re-raised pots
/** You never raised; there is a raise and a re-raise in front of you (spec A14). */
export const PLAY_COLD_3BET: PlayRangeSpec = {
  raise: 'KK+', call: 'QQ, AKs',
  ok: { call: 'AA, KK, JJ, AKo', raise: 'QQ, AK', fold: 'QQ, AK, JJ' },
  neighbours: false,
  note: 'A raise and a re-raise in front of you: both players are strong. Continue only with the very best hands.',
};
/** Facing a 4-bet after you raised (spec A13): QQ+ and AK continue, JJ folds. */
export const PLAY_4BET: PlayRangeSpec = {
  raise: 'KK+', call: 'QQ, AK',
  ok: { call: 'AA, KK', raise: 'QQ, AK', fold: 'QQ, AK' },
  neighbours: false,
  note: 'A 4-bet is mostly aces or kings: continue only with QQ+ and ace-king.',
};
/** Facing a 4-bet you never raised into: only aces and kings continue. */
export const PLAY_COLD_4BET: PlayRangeSpec = {
  raise: 'KK+',
  ok: { call: 'AA, KK', fold: 'QQ, AK' },
  neighbours: false,
  note: 'Three raises in front of you: only aces and kings continue.',
};

export const isOpener = (p: Pos): p is OpenerSeat => p === 'UTG' || p === 'HJ' || p === 'CO' || p === 'BTN' || p === 'SB';
