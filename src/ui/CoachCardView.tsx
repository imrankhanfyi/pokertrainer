import type { ReactNode } from 'react';
import { rankOf } from '../engine/cards';
import type { CardVisual, CoachCard, WhyBlock } from '../engine/play/coachCard';
import type { Question } from '../engine/scenarios/types';
import { ExplainChat } from '../screens/ExplainSheet';
import type { Provider } from '../lib/openai';
import { ChartAfterMiss } from './ChartAfterMiss';
import { Rich } from './components';
import { MiniCard } from './PlayTable';
import { WorkingVisualView } from './Working';
import { chips } from '../engine/play/coachCard';

/** Everything the "Ask about this hand" box needs. The screen builds it (aiQuestion + settings). */
export interface CardAsk {
  q: Question; yourAnswer: string; recommended: string; grade: 'right' | 'close' | 'mistake';
  provider: Provider; model: string;
  /** Called with each question typed, so the screen can log it. */
  onAsk: (text: string) => void;
}

const TILE_CLASS = { F: 'f', C: 'c', W: 'w', L: 'l' } as const;

function Visual({ v }: { v: CardVisual }) {
  switch (v.kind) {
    case 'tiles': {
      const many = v.rows.some((r) => r.tiles.length > 20) || !!v.grid;
      // A "play it 100 times" block is one 10x10 grid with no labels or letters.
      const rows = v.grid ? [{ label: '', tiles: v.rows.flatMap((r) => r.tiles), bad: false }] : v.rows;
      return (
        <>
          <div className="cc-cmp">
            {rows.map((r, i) => (
              <div className="cc-cmp-row" key={i}>
                {r.label !== '' && <div className={`cc-lbl${r.bad ? ' bad' : ''}`}>{r.label}</div>}
                <div className={`cc-tiles${many ? ' dense' : ''}`} role="img" aria-label={`${r.label ? `${r.label}: ` : ''}${r.tiles.length} tiles: ${r.tiles.filter((t) => t === 'W' || t === 'C').length} ${v.legend.map((l) => l.tile).includes('W') ? 'wins' : 'calls'}`}>
                  {r.tiles.map((t, j) => <div key={j} className={`cc-tile ${TILE_CLASS[t]}`}>{many ? '' : t}</div>)}
                </div>
              </div>
            ))}
          </div>
          <div className="cc-legend">{v.legend.map((l, i) => <span key={i}><i className={`cc-tile ${TILE_CLASS[l.tile]}`} />{l.text}</span>)}</div>
        </>
      );
    }
    case 'stack':
      return (
        <div className="cc-cmp">
          {v.rows.map((r, i) => (
            <div className="cc-cmp-row" key={i}>
              <div className={`cc-lbl${r.bad ? ' bad' : ''}`}>{r.label}</div>
              <div className="cc-stack" role="img" aria-label={`${r.label}: ${r.parts.map((p) => `${p.pct}% ${p.label ?? p.tone}`).join(', ')}`}>
                {r.parts.map((p, j) => <div key={j} className={`s-${p.tone}`} style={{ width: `${p.pct}%` }}>{p.pct >= 25 ? (p.label ?? '') : p.pct >= 10 ? `${p.pct}%` : ''}</div>)}
              </div>
            </div>
          ))}
        </div>
      );
    case 'deck':
      return (
        <>
          <div className="cc-tiles deck" role="img" aria-label={`${v.cells.length} cards, each filled by how often it wins`}>
            {v.cells.map((c, i) => (
              <div key={i} className={`cc-tile d-${c.tone}`} style={{ '--fill': `${Math.round(c.fill * 100)}%` } as React.CSSProperties}>
                {c.tone === 'none' ? '' : rankOf(c.card) === 'T' ? '10' : rankOf(c.card)}
              </div>
            ))}
          </div>
          <div className="cc-legend">{v.legend.map((l, i) => <span key={i}><i className={`cc-tile d-${l.tone}`} style={{ '--fill': l.tone === 'win' ? '90%' : l.tone === 'part' ? '25%' : '0%' } as React.CSSProperties} />{l.text}</span>)}</div>
        </>
      );
    case 'slice': {
      const pct = (v.mine / ((v.mine + v.rest) || 1)) * 100;
      return (
        <div className="cc-slice" role="img" aria-label={`${v.mineLabel}; ${v.restLabel}; ${v.pct}% of the final pot is yours`}>
          <div className="mine" style={{ width: `${pct}%` }}>{v.mineLabel}</div>
          <div className="rest" style={{ width: `${100 - pct}%` }}>{v.restLabel}</div>
        </div>
      );
    }
    case 'bars':
      return (
        <div className="cc-cmp">
          {v.rows.map((r, i) => (
            <div className="cc-cmp-row" key={i}>
              <div className={`cc-lbl${r.bad ? ' bad' : ''}`}>{r.label}</div>
              <div className={`cc-bar${r.bad ? ' bad' : ''}`} role="img" aria-label={`${r.label}: ${r.text}`}>
                <span style={{ width: `${Math.max(0, Math.min(100, r.pct))}%` }} /><em style={r.pct < 25 ? { left: `calc(${r.pct}% + 8px)` } : undefined}>{r.text}</em>
              </div>
            </div>
          ))}
        </div>
      );
    case 'worth': {
      // A "best" row that shows the same worth as your choice is a tie: say it is close, never plain "best".
      const mineText = v.rows.find((r) => r.mine)?.text;
      const tie = (r: (typeof v.rows)[number]) => !!r.best && !r.mine && mineText !== undefined && r.text === mineText;
      const max = Math.max(...v.rows.map((r) => Math.abs(r.value)), 1e-9);
      return (
        <div className="cc-worth" role="list">
          {v.rows.map((r, i) => (
            <div role="listitem" key={i} className={`cc-worth-row${r.mine ? ' mine' : ''}${r.best ? ' best' : ''}`} aria-label={`${r.label}: ${r.text}${r.mine ? ', your choice' : ''}${r.best ? (tie(r) ? ', best, close' : ', best') : ''}`}>
              <span className="cc-worth-label">{r.label}{r.mine && <b> · you</b>}{r.best && <b className="best"> · {tie(r) ? 'best · close' : 'best'}</b>}</span>
              <span className="cc-worth-track"><span className={r.value < 0 ? 'neg' : ''} style={{ width: `${Math.max(2, (Math.abs(r.value) / max) * 100)}%` }} /></span>
              <span className="cc-worth-n">{r.text}</span>
            </div>
          ))}
        </div>
      );
    }
    case 'ladder': return <WorkingVisualView v={{ kind: 'ladder', rows: v.rows, caption: v.caption }} units="chips" />;
    case 'chart': return <ChartAfterMiss chart={v.chart} initiallyOpen />;
    case 'cards': return <WorkingVisualView v={{ kind: 'cards', groups: v.groups }} units="chips" />;
  }
}

function Why({ blocks }: { blocks: WhyBlock[] }) {
  // One short equation line shows; every other working line waits behind "Show the working".
  let first = true;
  const hidden: string[] = [];
  const shown = new Map<number, string>();
  blocks.forEach((b, i) => {
    if (b.kind !== 'math') return;
    b.lines.forEach((l, j) => {
      if (first && j === 0) { shown.set(i, l); first = false; } else hidden.push(l);
    });
  });
  return (
    <details className="cc-why">
      <summary>Why is that true?</summary>
      <div className="cc-why-body">
        {blocks.map((b, i) => {
          switch (b.kind) {
            case 'p': return <p key={i}><Rich text={b.text} /></p>;
            case 'fine': return <p key={i} className="fine"><Rich text={b.text} /></p>;
            case 'math': return shown.has(i) ? <div key={i} className="math"><div>{shown.get(i)}</div></div> : null;
            case 'table': {
              const num = new Set(b.num ?? []);
              return (
                <div key={i} className="cc-table-wrap">
                  <table>
                    <thead><tr>{b.head.map((h, j) => <th key={j} className={num.has(j) ? 'n' : ''}>{h}</th>)}</tr></thead>
                    <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className={num.has(k) ? 'n' : ''}><Rich text={c} /></td>)}</tr>)}</tbody>
                  </table>
                </div>
              );
            }
          }
        })}
        {hidden.length > 0 && (
          <details className="cc-work">
            <summary>Show the working</summary>
            <div className="math">{hidden.map((l, j) => <div key={j}>{l}</div>)}</div>
          </details>
        )}
      </div>
    </details>
  );
}

/** Compact hero cards + board + pot, kept in the sheet header so they never scroll away. */
export function SitStrip({ card }: { card: CoachCard }) {
  return (
    <div className="cc-strip" aria-label="Your cards and the board">
      <span className="cc-sit-cards">{card.sit.hole.map((c) => <MiniCard key={c} card={c} />)}</span>
      {card.sit.board.length > 0 && <span className="cc-sit-cards">{card.sit.board.map((c) => <MiniCard key={c} card={c} />)}</span>}
      {card.sit.pot !== undefined && <span className="cc-strip-pot">Pot {chips(card.sit.pot)}</span>}
    </div>
  );
}

/** Chip + headline. In the sheet it sits in the fixed header; a size part shows its own inline. */
export function CardHead({ card }: { card: CoachCard }) {
  return (
    <div className="cc-head">
      <span className="cc-chip">{card.chip}</span>
      <h2>{card.title}</h2>
    </div>
  );
}

/** `stripShown`: the sheet header already shows the cards (SitStrip), so the body keeps only the text. */
function Body({ card, stripShown }: { card: CoachCard; stripShown?: boolean }) {
  return (
    <>
      <div className="cc-sit">
        {!stripShown && <>You <span className="cc-sit-cards">{card.sit.hole.map((c) => <MiniCard key={c} card={c} />)}</span></>}
        {!stripShown && card.sit.board.length > 0 && <>Board <span className="cc-sit-cards">{card.sit.board.map((c) => <MiniCard key={c} card={c} />)}</span></>}
        <span>{card.sit.text}</span>
      </div>
      {card.seat && (
        <p className="cc-seat"><b>Your seat:</b> {card.seat.facts}{card.seat.meaning ? ` ${card.seat.meaning}` : ''}</p>
      )}
      {card.sections.map((s, i) => (
        <section key={i} className="cc-section">
          <h3>{s.heading}</h3>
          {s.visual && <Visual v={s.visual} />}
          <p className="cap"><Rich text={s.caption} /></p>
          {s.why && s.why.length > 0 && <Why blocks={s.why} />}
        </section>
      ))}
      <div className="cc-right"><Rich text={card.right} /></div>
      {card.note && <p className="cc-note"><Rich text={card.note} /></p>}
    </>
  );
}

/**
 * Renders any CoachCard: chip and headline (unless `headless`, when the sheet shows them in its header),
 * what happened, sections (picture, one-line caption, "Why is that true?"), the right play and a note;
 * then the size card as a second part, the "Ask about this hand" box and `children` (the Back button).
 * It never does arithmetic: every number arrives already worked out.
 */
export function CoachCardView({ card, ask, headless, children }: { card: CoachCard; ask?: CardAsk; headless?: boolean; children?: ReactNode }) {
  return (
    <>
      {!headless && <CardHead card={card} />}
      <Body card={card} stripShown={headless} />
      {card.size && (
        <div className="cc-part" aria-label="Second part: the size">
          <CardHead card={card.size} />
          <Body card={card.size} stripShown={headless} />
        </div>
      )}
      {ask && (
        <section className="cc-section cc-ask">
          <h3>Ask about this hand</h3>
          <ExplainChat q={ask.q} yourAnswer={ask.yourAnswer} recommended={ask.recommended} grade={ask.grade} provider={ask.provider} model={ask.model} mode="ask" onAsk={ask.onAsk} />
          <p className="small-print">Answered by your AI with this hand’s numbers. Your question is saved so we can see what keeps coming up.</p>
        </section>
      )}
      {children}
    </>
  );
}
