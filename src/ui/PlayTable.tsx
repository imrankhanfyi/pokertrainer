import { type Card, RANK_NAMES, SUIT_NAME, SUIT_SYMBOL, rankOf, suitOf } from '../engine/cards';
import { chips } from '../engine/play/coachCard';
import { seatLabel } from '../engine/play/seatOrder';
import { potTotal } from '../engine/play/table';
import type { HandState } from '../engine/play/types';
import { actionTag } from '../screens/usePlayTable';
import { Cards } from './components';

export function MiniCard({ card }: { card: Card }) {
  const r = rankOf(card);
  const s = suitOf(card);
  return (
    <span className={`pcard xs suit-${s}`} role="img" aria-label={`${RANK_NAMES[r]} of ${SUIT_NAME[s]}`}>
      <span className="r">{r === 'T' ? '10' : r}</span>
      <span className="s">{SUIT_SYMBOL[s]}</span>
    </span>
  );
}

/** What's in front of a seat on this street ("Raise 150", "Call 50", "Folded"). Chip counts only. */
export function seatTag(hand: HandState, seat: number): string {
  const p = hand.players[seat];
  if (p.folded) return 'Folded';
  const e = [...hand.log].reverse().find((x) => x.seat === seat && x.street === hand.street);
  if (!e) return '';
  const amt = p.streetIn > 0 ? ` ${chips(p.streetIn)}` : '';
  if (e.kind === 'post') return amt ? `Blind${amt}` : '';
  if (e.allIn && e.kind !== 'check') return `All-in${amt}`;
  if (e.kind === 'call') return `Call${amt}`;
  return e.kind === 'bet' || e.kind === 'raise' ? `${e.kind === 'bet' ? 'Bet' : 'Raise'} ${chips(e.to)}` : actionTag(e);
}

/**
 * The live table, top to bottom: the five bots in a row (name, seat, chips, what each has in front of it),
 * then the felt with the board and pot. You sit below it (see Play.tsx). With `onSkip` the whole
 * table is a button: tap to skip ahead, or at the end of a hand to deal the next one (`skipLabel`).
 */
export function PlayTable({ hand, onSkip, skipLabel, hint }: { hand: HandState; onSkip?: () => void; skipLabel?: string; hint?: string }) {
  const over = hand.toAct === null;
  const shown = new Set(hand.result?.shown.map((x) => x.seat) ?? []);
  const pot = potTotal(hand);
  const summary = hand.players.map((p) => `${p.isHero ? 'You' : p.name}: ${chips(p.stack)}${p.folded ? ', folded' : ''}`).join('; ');
  return (
    <div className="pt-wrap" role="img" aria-label={`Table. Pot ${chips(pot)}. Board: ${hand.board.length ? hand.board.join(' ') : 'none yet'}. ${summary}`}>
      <div className="pt-seats">
        {hand.players.slice(1).map((p) => {
          const tag = seatTag(hand, p.seat);
          const cls = ['pt-seat', p.folded && 'folded', hand.toAct === p.seat && 'turn', over && hand.result && hand.result.net[p.seat] > 0 && 'won'].filter(Boolean).join(' ');
          return (
            <div key={p.seat} className={cls} aria-hidden="true">
              {hand.button === p.seat && <span className="pt-dealer">D</span>}
              <div className="pt-name"><b>{p.name}</b></div>
              <div className="pt-pos">{seatLabel(hand, p.seat)}</div>
              <div className="pt-stack">{chips(p.stack)}</div>
              {shown.has(p.seat)
                ? <div className="pt-hole"><MiniCard card={p.hole[0]} /><MiniCard card={p.hole[1]} /></div>
                : <div className="pt-tag">{tag || ' '}</div>}
            </div>
          );
        })}
      </div>
      <div className="pt-felt">
        <div className="pt-center">
          <div className="pt-board">{hand.board.length > 0 ? <Cards cards={hand.board} size="sm" /> : <span className="pt-nocards">Preflop</span>}</div>
          <div className="pt-pot">Pot {chips(pot)}</div>
          <div className="pt-hint">{hint ?? ' '}</div>
        </div>
      </div>
      {onSkip && <button className="pt-skip" onClick={onSkip} aria-label={skipLabel ?? 'Skip ahead to the next card'} />}
    </div>
  );
}
