/**
 * Position cue (spec docs/position-cue-spec.md): a seat's place in the action order on the current
 * street, out of the players still in. Pure, and display only: nothing here changes a verdict.
 *
 * The number is fixed at the START of the street. Who was in then is derived from the action log:
 * a seat that folded on an earlier street is out, and a seat logged all in on an earlier street
 * won't act again. A seat that folds or goes all in during the street keeps the count steady.
 */
import { POS_NAME, type Pos, positionsFor, postflopOrder } from '../../data/positions';
import type { HandState, Street } from './types';

const STREETS: Street[] = ['preflop', 'flop', 'turn', 'river'];
const PRE_ORDER: Pos[] = positionsFor('home6');
const POST_ORDER: Pos[] = postflopOrder(PRE_ORDER);

export type SeatOrder =
  | { kind: 'num'; n: number; of: number }
  | { kind: 'allin' }
  | { kind: 'folded' };

/** Seats that count in the order at the start of the hand's current street, in action order. */
function startOrderSeats(s: HandState): number[] {
  const cur = STREETS.indexOf(s.street);
  const before = s.log.filter((a) => STREETS.indexOf(a.street) < cur);
  const out = new Set<number>();
  for (const a of before) if (a.kind === 'fold') out.add(a.seat);
  const allIn = new Set(before.filter((a) => a.allIn).map((a) => a.seat));
  const order = cur === 0 ? PRE_ORDER : POST_ORDER;
  return order
    .map((pos) => s.pos.indexOf(pos))
    .filter((seat) => seat >= 0 && !out.has(seat) && !allIn.has(seat));
}

export function seatOrder(s: HandState, seat: number): SeatOrder {
  if (s.players[seat].folded) return { kind: 'folded' };
  const seats = startOrderSeats(s);
  const i = seats.indexOf(seat);
  if (i < 0) return { kind: 'allin' };
  return { kind: 'num', n: i + 1, of: seats.length };
}

/** "3/6", "all in", or '' for a folded seat. */
export function orderText(o: SeatOrder): string {
  return o.kind === 'num' ? `${o.n}/${o.of}` : o.kind === 'allin' ? 'all in' : '';
}

/** Table label: "CO · 3/6", "CO · all in", or just "CO" once folded. */
export function seatLabel(s: HandState, seat: number): string {
  const t = orderText(seatOrder(s, seat));
  return t ? `${s.pos[seat]} · ${t}` : s.pos[seat];
}

/** Your info line: "Cutoff · 3/6" (just "Cutoff" once folded). */
export function seatLongLabel(s: HandState, seat: number): string {
  const t = orderText(seatOrder(s, seat));
  return t ? `${POS_NAME[s.pos[seat]]} · ${t}` : POS_NAME[s.pos[seat]];
}

/** Players who still act after `seat` on this street: in the hand, not all in, later in the order. */
export function actingAfter(s: HandState, seat: number): number {
  const order = s.street === 'preflop' ? PRE_ORDER : POST_ORDER;
  const mine = order.indexOf(s.pos[seat]);
  return order.slice(mine + 1).filter((pos) => {
    const p = s.players[s.pos.indexOf(pos)];
    return p && !p.folded && !p.allIn;
  }).length;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the coach card says in its "Your seat" line. `meaning` is one sentence picked from the facts. */
export interface SeatCue { facts: string; meaning?: string }

export type SeatCueCase =
  | { kind: 'preflop'; raised: boolean }
  | { kind: 'facing-bet' }
  | { kind: 'checked-to'; firstToAct: boolean };

export function seatCue(s: HandState, seat: number, c: SeatCueCase): SeatCue {
  const name = POS_NAME[s.pos[seat]];
  const o = seatOrder(s, seat);
  const after = actingAfter(s, seat);
  const afterTxt = after === 0 ? 'nobody acts after you' : `${plural(after, 'player acts', 'players act')} after you`;
  const num = o.kind === 'num' ? ` · ${o.n}/${o.of}` : '';
  if (c.kind === 'preflop') {
    const pos = s.pos[seat];
    const flop = pos === 'BTN' ? '; after the flop you act last'
      : pos === 'SB' ? '; after the flop you act first'
      : pos === 'BB' ? '; after the flop you act first, or second if the small blind is still in'
      : '';
    return {
      facts: `${name}${num} before the flop – ${afterTxt}${flop}.`,
      meaning: c.raised
        ? 'Someone raised before you – that matters more than your seat. Your hand now has to beat the hands they raise with.'
        : 'The more players still to act after you, the more often one of them holds a better hand – so play fewer hands from early seats and more from late ones.',
    };
  }
  const st = s.street;
  const facts = `${name}${num} on the ${st} – ${afterTxt}${after === 0 ? '; you act last' : ''}.`;
  if (c.kind === 'facing-bet') {
    return { facts, meaning: after > 0 ? `${plural(after, 'player still acts', 'players still act')} after you – a call isn’t the last word; they can raise behind you.` : undefined };
  }
  if (after === 0) return { facts, meaning: 'Nobody acts after you, so checking ends the betting on this street – there’s no second chance to win more.' };
  if (c.firstToAct) return { facts, meaning: `Checking hands the choice to the ${plural(after, 'player', 'players')} after you. Strong hands lose value when everyone checks behind.` };
  return { facts };
}

/** AI fact: "3/6 before the flop; 2/3 on the river" (the street's part only on later streets). */
export function myOrderFact(s: HandState, seat: number): string {
  const pre = `${PRE_ORDER.indexOf(s.pos[seat]) + 1}/${PRE_ORDER.length} before the flop`;
  if (s.street === 'preflop') return pre;
  const t = orderText(seatOrder(s, seat));
  return `${pre}; ${t || 'folded'} on the ${s.street}`;
}
