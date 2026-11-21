import { type Card, RANK_NAMES, SUIT_NAME, SUIT_SYMBOL, rankOf, suitOf } from '../engine/cards';
import { money, type Level } from '../engine/play/stakes';
import { potTotal } from '../engine/play/table';
import type { HandState } from '../engine/play/types';
import { actionTag, fmtBB } from '../screens/usePlayTable';
import { Cards } from './components';

function MiniCard({ card }: { card: Card }) {
  const r = rankOf(card);
  const s = suitOf(card);
  return (
    <span className={`pcard xs suit-${s}`} role="img" aria-label={`${RANK_NAMES[r]} of ${SUIT_NAME[s]}`}>
      <span className="r">{r === 'T' ? '10' : r}</span>
      <span className="s">{SUIT_SYMBOL[s]}</span>
    </span>
  );
}
const Back = () => <span className="pcard xs back" aria-hidden="true" />;

/**
 * The live table: a wide oval, six seats, hero at the bottom, clockwise in seat order.
 * Each seat carries its own chips-in-front ("Raise 3bb") and the dealer button, so nothing
 * floats on the felt except the board and the pot. With `onSkip`, the whole table is a button.
 */
export function PlayTable({ hand, level, onSkip }: { hand: HandState; level: Level; onSkip?: () => void }) {
  const bb = level.bb;
  const over = hand.toAct === null;
  const shown = new Set(hand.result?.shown.map((x) => x.seat) ?? []);
  const at = (i: number) => {
    const a = ((90 + i * 60) * Math.PI) / 180;
    return { left: `${50 + 40 * Math.cos(a)}%`, top: `${50 + 36 * Math.sin(a)}%` };
  };
  /** What's in front of a seat on this street: its last action plus the chips it has put in. */
  const tagFor = (seat: number) => {
    const p = hand.players[seat];
    if (p.folded) return 'Folded';
    const e = [...hand.log].reverse().find((x) => x.seat === seat && x.street === hand.street);
    const amt = p.streetIn > 0 ? seatBB(p.streetIn) : '';
    if (!e) return '';
    if (e.kind === 'post') return amt ? `Blind ${amt}` : '';
    if (e.allIn && e.kind !== 'check') return `All-in${amt ? ` ${amt}` : ''}`;
    if (e.kind === 'call') return `Call${amt ? ` ${amt}` : ''}`;
    return e.kind === 'bet' || e.kind === 'raise' ? `${e.kind === 'bet' ? 'Bet' : 'Raise'} ${seatBB(e.to)}` : actionTag(e, bb);
  };
  const pot = potTotal(hand);
  /** Seat labels are narrow: whole bb from 10bb up ("66bb"); the log keeps exact amounts. */
  const seatBB = (chips: number) => (chips >= 10 * bb ? `${Math.round(chips / bb)}bb` : fmtBB(chips, bb));
  const summary = hand.players.map((p) => `${p.isHero ? 'You' : p.name}: ${fmtBB(p.stack, bb)}${p.folded ? ', folded' : ''}`).join('; ');
  return (
    <div className="pt-wrap" role="img" aria-label={`Table. Pot ${fmtBB(pot, bb)}. Board: ${hand.board.length ? hand.board.join(' ') : 'none yet'}. ${summary}`}>
      <div className="pt-felt">
        <div className="pt-center">
          <div className="pt-board">{hand.board.length > 0 ? <Cards cards={hand.board} size="sm" /> : <span className="pt-nocards">Preflop</span>}</div>
          <div className="pt-pot">Pot {fmtBB(pot, bb)} <span>{money(pot, level.unit)}</span></div>
        </div>
      </div>
      {hand.players.map((p, i) => {
        const tag = tagFor(i);
        const cls = ['pt-seat', p.isHero && 'hero', p.folded && 'folded', hand.toAct === i && 'turn', over && hand.result && hand.result.net[i] > 0 && 'won'].filter(Boolean).join(' ');
        const reveal = p.isHero || shown.has(i);
        return (
          <div key={i} className={cls} style={at(i)} aria-hidden="true">
            {hand.button === i && <span className="pt-dealer">D</span>}
            {!(p.folded && !p.isHero) && (
              <div className="pt-hole">{reveal ? <><MiniCard card={p.hole[0]} /><MiniCard card={p.hole[1]} /></> : <><Back /><Back /></>}</div>
            )}
            <div className="pt-name"><b>{p.isHero ? 'You' : p.name}</b> {seatBB(p.stack)}</div>
            {tag && <div className="pt-tag">{tag}</div>}
          </div>
        );
      })}
      {onSkip && <button className="pt-skip" onClick={onSkip} aria-label="Skip ahead to the next card" />}
    </div>
  );
}
