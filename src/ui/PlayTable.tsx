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

/** The live table: six seats, hero at the bottom, clockwise in seat order. With `onSkip`, the whole table is a button. */
export function PlayTable({ hand, level, onSkip }: { hand: HandState; level: Level; onSkip?: () => void }) {
  const bb = level.bb;
  const over = hand.toAct === null;
  const shown = new Set(hand.result?.shown.map((x) => x.seat) ?? []);
  const at = (i: number, rx: number, ry: number, off = 0) => {
    const a = ((90 + i * 60 + off) * Math.PI) / 180;
    return { left: `${50 + rx * Math.cos(a)}%`, top: `${50 + ry * Math.sin(a)}%` };
  };
  const lastTag = (seat: number) => {
    const e = [...hand.log].reverse().find((x) => x.seat === seat && x.kind !== 'post' && x.street === hand.street);
    return e ? actionTag(e, bb) : '';
  };
  const pot = potTotal(hand);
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
        const tag = p.folded ? 'Folded' : lastTag(i);
        const cls = ['pt-seat', p.isHero && 'hero', p.folded && 'folded', hand.toAct === i && 'turn', over && hand.result && hand.result.net[i] > 0 && 'won'].filter(Boolean).join(' ');
        const reveal = p.isHero || shown.has(i);
        return (
          <div key={i} className={cls} style={at(i, 38, 37)} aria-hidden="true">
            {!(p.folded && !p.isHero) && (
              <div className="pt-hole">{reveal ? <>{<MiniCard card={p.hole[0]} />}<MiniCard card={p.hole[1]} /></> : <><Back /><Back /></>}</div>
            )}
            <div className="pt-name">{p.isHero ? 'You' : p.name}</div>
            <div className="pt-stack">{fmtBB(p.stack, bb)}</div>
            <div className="pt-money">{money(p.stack, level.unit)}</div>
            {tag && <div className="pt-tag">{tag}</div>}
          </div>
        );
      })}
      {hand.players.map((p, i) => (p.streetIn > 0 ? (
        <span key={`b${i}`} className="pt-bet" style={at(i, 24, 22)} aria-hidden="true">{fmtBB(p.streetIn, bb)}</span>
      ) : null))}
      <div className="pt-dealer" style={at(hand.button, 29, 28, 24)} aria-hidden="true">D</div>
      {onSkip && <button className="pt-skip" onClick={onSkip} aria-label="Skip ahead to the next card" />}
    </div>
  );
}
