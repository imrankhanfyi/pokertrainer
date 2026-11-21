import { useEffect, useRef, useState } from 'react';
import { type Analysis, type CoachOption, type Verdict, aiQuestion } from '../engine/play/coach';
import { getApiKey } from '../lib/storage';
import { ExplainSheet } from './ExplainSheet';
import { DOLLAR_STAKE, GRADUATE_AT, GRADUATE_COOKIES, LEVELS, buyIn, canSit, money, settle, type Level } from '../engine/play/stakes';
import { potTotal } from '../engine/play/table';
import type { Action, HandState, Legal } from '../engine/play/types';
import { ChartAfterMiss } from '../ui/ChartAfterMiss';
import { Rich, Toast, TopBar } from '../ui/components';
import { NumPad } from '../ui/NumPad';
import { PlayTable } from '../ui/PlayTable';
import { useApp } from '../ui/state';
import { WorkingVisualView } from '../ui/Working';
import type { WorkingStep } from '../engine/scenarios/types';
import { LeaksList } from './PlayLeaks';
import { type Decision, fmtBB, usePlayTable } from './usePlayTable';

export function Play() {
  const { state } = useApp();
  return state.play.table ? <TableView table={state.play.table} /> : <Lobby />;
}

// ------------------------------------------------------------------ lobby
function Lobby() {
  const { state, update } = useApp();
  const { play } = state;
  const [events, setEvents] = useState<string[]>([]);

  useEffect(() => {
    const { bank, events: ev } = settle({ cookies: play.cookies, dollars: play.dollars });
    if (!ev.length) return;
    update((s) => ({ ...s, play: { ...s.play, cookies: bank.cookies, dollars: bank.dollars } }));
    setEvents(ev);
    // once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sit = (l: Level) => update((s) => {
    const bank = { cookies: s.play.cookies, dollars: s.play.dollars };
    if (s.play.table || !canSit(bank, l)) return s;
    const cost = buyIn(l);
    return {
      ...s,
      play: {
        ...s.play,
        cookies: s.play.cookies - (l.unit === 'cookie' ? cost : 0),
        dollars: s.play.dollars - (l.unit === 'dollar' ? cost : 0),
        table: { level: l.id, stack: cost, button: Math.floor(Math.random() * 6), handNo: 0 },
        bestLevel: Math.max(s.play.bestLevel, l.id),
      },
    };
  });

  return (
    <div className="screen">
      <h1>Play</h1>
      <p className="muted">Real hands against five bots, with the expert’s thinking under the table. Play money only.</p>
      <div className="pm-bank">
        <div><span className="tiny">Cookies</span><strong>{money(play.cookies, 'cookie')}</strong></div>
        <div><span className="tiny">Dollars</span><strong>{money(play.dollars, 'dollar')}</strong></div>
      </div>
      <div className="card-section" style={{ marginTop: 12 }}>
        <PlayBlindToggle />
      </div>
      <h2>Pick a table</h2>
      {play.dollars < buyIn(LEVELS[1]) && (
        <p className="muted small">Grow the cookie jar to {GRADUATE_AT.toLocaleString('en-US')} 🍪 and you can trade {GRADUATE_COOKIES.toLocaleString('en-US')} of them for a ${DOLLAR_STAKE} stake to play at the Kitchen Table.</p>
      )}
      <div className="stack">
        {LEVELS.map((l) => {
          const ok = canSit({ cookies: play.cookies, dollars: play.dollars }, l);
          return (
            <button key={l.id} className="tile pm-level" disabled={!ok} onClick={() => sit(l)} aria-label={`${l.name}, blinds ${money(l.sb, l.unit)} and ${money(l.bb, l.unit)}, ${ok ? `buy in ${money(buyIn(l), l.unit)}` : `need ${money(buyIn(l), l.unit)}`}`}>
              <div className="tile-body">
                <div className="tile-title">{l.name}</div>
                <div className="tile-sub">Blinds {money(l.sb, l.unit)}/{money(l.bb, l.unit)}</div>
              </div>
              <span className={`pill${ok ? '' : ' pm-need'}`}>{ok ? `Buy in ${money(buyIn(l), l.unit)}` : `Need ${money(buyIn(l), l.unit)}`}</span>
            </button>
          );
        })}
      </div>
      <h2>Your leaks</h2>
      <LeaksList play={play} />
      {events.length > 0 && <Toast text={events[0]} onDone={() => setEvents((e) => e.slice(1))} />}
    </div>
  );
}

export function PlayBlindToggle() {
  const { state, update } = useApp();
  return (
    <label className="switch-row">
      <div><strong>Play blind</strong><div className="tiny">Hide the coach until the hand is over, then review every decision.</div></div>
      <input type="checkbox" className="switch" aria-label="Play blind" checked={state.settings.playBlind}
        onChange={(e) => update((s) => ({ ...s, settings: { ...s.settings, playBlind: e.target.checked } }))} />
    </label>
  );
}

// ------------------------------------------------------------------ table
function TableView({ table }: { table: NonNullable<ReturnType<typeof useApp>['state']['play']['table']> }) {
  const { state } = useApp();
  const t = usePlayTable(table);
  const { level, hand } = t;
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight; }, [t.log.length]);
  const midHand = !!hand && !t.finished;

  return (
    <div className="screen no-tabs">
      <TopBar
        title={level.name}
        right={
          <button className="btn small ghost pm-leave" onClick={() => (midHand ? t.toggleLeave() : t.leave())} aria-pressed={midHand ? t.leaveAfter : undefined}>
            {midHand ? (t.leaveAfter ? 'Leaving after hand' : 'Leave after this hand') : 'Leave'}
          </button>
        }
      />
      <div className="tiny pm-blinds">Blinds {money(level.sb, level.unit)}/{money(level.bb, level.unit)} · hand {table.handNo + (t.finished ? 0 : 1)}{hand && <> · you have {money(hand.players[0].stack, level.unit)}</>}</div>
      {hand && <PlayTable hand={hand} level={level} onSkip={t.canSkip ? t.skip : undefined} />}
      <div className="pm-log" ref={logRef} aria-live="polite" aria-label="Hand log">
        {t.log.length === 0 ? <div>Cards are dealt.</div> : t.log.map((l, i) => <div key={i}>{l}</div>)}
      </div>
      {hand && t.finished && <ResultBanner hand={hand} level={level} t={t} />}
      {hand && t.legal && <ActionBar key={hand.log.length} hand={hand} legal={t.legal} level={level} onAct={t.act} />}
      {hand && !t.finished && !t.legal && <div className="pm-wait tiny">{hand.players[hand.toAct!]?.name} is thinking…{t.canSkip ? ' Tap the table to skip to the next card.' : ' Skipping ahead…'}</div>}
      <CoachPanel analysis={t.analysis} decisions={t.decisions} blind={state.settings.playBlind} finished={t.finished} bb={level.bb} />
    </div>
  );
}

function ResultBanner({ hand, level, t }: { hand: HandState; level: Level; t: ReturnType<typeof usePlayTable> }) {
  const res = hand.result!;
  const bb = level.bb;
  const net = res.net[0];
  const winners = hand.players.filter((p) => res.net[p.seat] > 0);
  const won = (p: (typeof winners)[number]) => `${p.isHero ? 'You win' : `${p.name} wins`} ${fmtBB(p.handIn + res.net[p.seat], bb)}`;
  const tone = net > 0 ? 'good' : net < 0 ? 'bad' : 'even';
  const sign = net > 0 ? '+' : net < 0 ? '−' : '';
  return (
    <div className={`pm-result ${tone}`} role="status">
      <div className="pm-result-top">
        <strong>{winners.map(won).join(' · ') || 'Pot split'}</strong>
        <span className="pm-net">{sign}{fmtBB(Math.abs(net), bb)} <span>({sign}{money(Math.abs(net), level.unit)})</span></span>
      </div>
      {res.shown.length > 0 && <div className="tiny pm-shown">{res.shown.map((x) => `${hand.players[x.seat].isHero ? 'You' : hand.players[x.seat].name}: ${x.handName}`).join(' · ')}</div>}
      {!res.showdown && <div className="tiny pm-shown">Everyone else folded.</div>}
      <div className="pm-result-actions">
        {t.busted ? (
          <>
            <button className="btn primary" onClick={t.rebuy} disabled={!t.canRebuy}>{t.canRebuy ? `Rebuy ${money(buyIn(level), level.unit)}` : 'Not enough to rebuy'}</button>
            <button className="btn" onClick={t.leave}>Back to lobby</button>
          </>
        ) : (
          <>
            {t.leaveAfter ? <button className="btn primary" onClick={t.leave}>Leave table</button> : <button className="btn primary" onClick={t.deal}>Next hand</button>}
            {t.canTopUp && <button className="btn" onClick={t.topUp}>Top up to 100bb ({money(t.topUpCost, level.unit)})</button>}
          </>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ action bar
interface Preset { label: string; to: number }

function presetsFor(hand: HandState, legal: Legal, bb: number): Preset[] {
  const raising = legal.raiseKind === 'raise';
  const pot = potTotal(hand);
  let raw: Preset[];
  if (hand.street === 'preflop') {
    raw = hand.currentBet <= bb
      ? [2, 3, 4, 6, 10].map((n) => ({ label: `${n}bb`, to: n * bb }))
      : [2, 3, 4, 6].map((k) => ({ label: `${k}×`, to: k * hand.currentBet }));
  } else {
    const base = raising ? pot + legal.toCall : pot;
    raw = ([[1 / 3, '⅓ pot'], [1 / 2, '½ pot'], [2 / 3, '⅔ pot'], [1, 'Full pot']] as const)
      .map(([f, label]) => ({ label, to: (raising ? hand.currentBet : 0) + f * base }));
  }
  const out: Preset[] = [];
  for (const p of raw) {
    const to = Math.min(legal.maxTo, Math.max(legal.minTo, Math.round(p.to)));
    if (to >= legal.maxTo || out.some((o) => o.to === to)) continue;
    out.push({ label: p.label, to });
  }
  out.push({ label: 'All-in', to: legal.maxTo });
  return out;
}

function ActionBar({ hand, legal, level, onAct }: { hand: HandState; legal: Legal; level: Level; onAct: (a: Action) => void }) {
  const bb = level.bb;
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const [custom, setCustom] = useState(false);
  const [val, setVal] = useState('');
  const verb = legal.raiseKind === 'bet' ? 'Bet' : 'Raise';
  const presets = presetsFor(hand, legal, bb);
  const applyCustom = () => {
    const n = Number(val);
    if (!n) return;
    setSel(Math.min(legal.maxTo, Math.max(legal.minTo, Math.round(n * bb))));
    setCustom(false);
  };
  return (
    <div className="pm-actionbar" aria-label="Your move">
      <div className="pm-actions">
        {legal.toCall > 0 && <button className="btn" onClick={() => onAct({ kind: 'fold' })}>Fold</button>}
        {legal.canCheck
          ? <button className="btn primary" onClick={() => onAct({ kind: 'check' })}>Check</button>
          : <button className="btn primary" onClick={() => onAct({ kind: 'call' })}>Call {money(legal.toCall, level.unit)}</button>}
        {legal.canBetOrRaise && <button className="btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{verb}…</button>}
      </div>
      {open && legal.canBetOrRaise && (
        <div className="pm-sizes">
          <div className="pm-size-row" role="group" aria-label={`${verb} size`}>
            {presets.map((p) => (
              <button key={p.label} className="pm-size" aria-pressed={!custom && sel === p.to} onClick={() => { setSel(p.to); setCustom(false); }}>
                <b>{p.label}</b>
                <span>{p.label.endsWith('bb') && p.label !== 'All-in' ? money(p.to, level.unit) : `${fmtBB(p.to, bb)} · ${money(p.to, level.unit)}`}</span>
              </button>
            ))}
            <button className="pm-size" aria-pressed={custom} onClick={() => { setCustom(true); setSel(null); }}><b>Custom</b><span>type bb</span></button>
          </div>
          {custom && <NumPad value={val} onChange={setVal} onSubmit={applyCustom} unit="bb" placeholder="0" />}
          {sel != null && !custom && (
            <button className="btn primary pm-confirm" onClick={() => onAct({ kind: legal.raiseKind, to: sel })}>
              {sel >= legal.maxTo ? 'All-in' : `${verb} to`} {fmtBB(sel, bb)} ({money(sel, level.unit)})
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ coach
/**
 * Brief view (default): each step's `brief` with its picture. Steps without a brief are left
 * for the full view. Full view: every step's whole text (pictures optional, to avoid repeats).
 */
function Steps({ steps, full, pictures = true }: { steps: WorkingStep[]; full?: boolean; pictures?: boolean }) {
  const shown = full ? steps : steps.filter((st) => st.brief);
  if (!shown.length) return null;
  return (
    <div className={`pm-steps${full ? '' : ' brief'}`}>
      {shown.map((st, i) => (
        <div className="pm-step" key={i}>
          <div><Rich text={full ? st.text : st.brief!} /></div>
          {st.visual && pictures && <div className="wk-visual"><WorkingVisualView v={st.visual} /></div>}
        </div>
      ))}
    </div>
  );
}

const VERDICT_CHIP: Record<Verdict, string> = { good: '✓ good', ok: '~ fine', mistake: '✗ mistake' };
const VERDICT_MARK: Record<Verdict, string> = { good: '✓', ok: '~', mistake: '✗' };
const VERDICT_WORD: Record<Verdict, string> = { good: 'good', ok: 'fine', mistake: 'mistake' };

/**
 * Your options. With values (bet or check): one bar per option, coloured by verdict.
 * Otherwise a single wrapped row of chips. Your choice is outlined.
 */
function Options({ opts, chosen, bb }: { opts: CoachOption[]; chosen: number; bb: number }) {
  if (opts.every((o) => o.worth != null)) {
    const max = Math.max(...opts.map((o) => o.worth!), 1e-9);
    return (
      <div className="pm-worth" role="list" aria-label="Your options, with roughly what each is worth">
        <div className="tiny muted">Roughly what each choice is worth (this street only)</div>
        {opts.map((o, i) => (
          <div role="listitem" key={i} className={`pm-worth-row ${o.verdict}${i === chosen ? ' you' : ''}`} aria-label={`${o.label}: ${VERDICT_WORD[o.verdict]}, about ${fmtBB(o.worth!, bb)}${i === chosen ? ', your choice' : ''}`}>
            <span className="pm-worth-label"><span className="pm-mark">{VERDICT_MARK[o.verdict]}</span> {o.label}{i === chosen && <b className="pm-you"> · you</b>}</span>
            <span className="pm-worth-track"><span className="pm-worth-fill" style={{ width: `${Math.max(0, (o.worth! / max) * 100)}%` }} /></span>
            <span className="pm-worth-n">{o.worth! >= 0 ? '+' : '−'}{fmtBB(Math.abs(o.worth!), bb)}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <ul className="pm-chips" aria-label="Your options">
      {opts.map((o, i) => (
        <li key={i} className={`pm-opt-chip ${o.verdict}${i === chosen ? ' you' : ''}`} aria-label={`${o.label}: ${VERDICT_WORD[o.verdict]}${i === chosen ? ', your choice' : ''}`}>
          <span className="pm-mark" aria-hidden="true">{VERDICT_MARK[o.verdict]}</span> {o.label}{i === chosen && <b className="pm-you"> · you</b>}
        </li>
      ))}
    </ul>
  );
}

function DecisionBody({ d, bb, collapsed }: { d: Decision; bb: number; collapsed?: boolean }) {
  const { grade, analysis, action } = d;
  const sizeLine = grade.size ? (grade.size.brief ?? grade.size.text) : '';
  return (
    <div className="pm-decision">
      <div className={`pm-headline ${grade.verdict}`}>
        {!collapsed && <strong>{grade.headline}</strong>}
        <div className="small"><Rich text={grade.why} /></div>
      </div>
      {grade.visual && <div className="wk-visual pm-grade-visual"><WorkingVisualView v={grade.visual} /></div>}
      {grade.size && sizeLine && <div className={`pm-size-note ${grade.size.verdict}`}><span className="pm-chip">{VERDICT_CHIP[grade.size.verdict]}</span> <Rich text={sizeLine} /></div>}
      {analysis.chart && (
        <ChartAfterMiss chart={{ format: 'home6', situation: analysis.chart.situation, pos: analysis.chart.pos, hand: d.hand }} />
      )}
      <Steps steps={analysis.think} />
      <Options opts={analysis.options} chosen={chosenIndex(analysis.options, action)} bb={bb} />
      <ExplainMore d={d} />
      <details className="pm-read">
        <summary>Full reasoning</summary>
        <h4>What I saw before acting</h4>
        <Steps steps={analysis.read} full />
        <h4>How I decided</h4>
        <Steps steps={analysis.think} full pictures={false} />
        {grade.size && grade.size.text !== sizeLine && <p className="small"><Rich text={`**Size:** ${grade.size.text}`} /></p>}
      </details>
    </div>
  );
}

/** Which option you picked: same kind, and for bets/raises the nearest size. */
function chosenIndex(opts: CoachOption[], a: Action): number {
  const kind = a.kind === 'raise' || a.kind === 'bet' ? ['raise', 'bet'] : [a.kind];
  let best = -1, gap = Infinity;
  opts.forEach((o, i) => {
    if (!kind.includes(o.id)) return;
    const g = o.to != null && a.to != null ? Math.abs(o.to - a.to) : 0;
    if (g < gap) { gap = g; best = i; }
  });
  return best;
}

/** Optional AI follow-up, same sheet as the drills. Only shown when a key is set. */
function ExplainMore({ d }: { d: Decision }) {
  const { state } = useApp();
  const [open, setOpen] = useState(false);
  const provider = state.settings.provider;
  if (!getApiKey(provider)) return null;
  const model = provider === 'gemini' ? state.settings.geminiModel : state.settings.model;
  const x = aiQuestion(d.analysis, d.state, d.action, d.grade);
  return (
    <>
      <button className="btn ghost small" onClick={() => setOpen(true)}>Explain more</button>
      {open && <ExplainSheet q={x.q} yourAnswer={x.yourAnswer} recommended={x.recommended} grade={x.grade} provider={provider} model={model} onClose={() => setOpen(false)} />}
    </>
  );
}

const streetName = (s: string) => s[0].toUpperCase() + s.slice(1);

function CollapsedDecision({ d, open, bb }: { d: Decision; open?: boolean; bb: number }) {
  return (
    <details className="pm-old" open={open}>
      <summary><span className={`pm-dot ${d.grade.verdict}`} aria-hidden="true" />{streetName(d.analysis.street)}: {d.grade.headline}</summary>
      <DecisionBody d={d} bb={bb} collapsed />
    </details>
  );
}

function CoachPanel({ analysis, decisions, blind, finished, bb }: { analysis: Analysis | null; decisions: Decision[]; blind: boolean; finished: boolean; bb: number }) {
  let body: React.ReactNode;
  if (blind) {
    body = !finished
      ? <p className="muted">Playing blind – the coach reviews this hand when it’s over.</p>
      : decisions.length === 0
        ? <p className="muted">You didn’t face a decision this hand.</p>
        : decisions.map((d, i) => (
          <div key={i} className="pm-blind-item">
            <div className="tiny">Decision {i + 1} · {streetName(d.analysis.street)}</div>
            <DecisionBody d={d} bb={bb} />
          </div>
        ));
  } else {
    const newest = decisions[decisions.length - 1];
    const older = analysis ? decisions : decisions.slice(0, -1);
    body = (
      <>
        {analysis ? (
          <div className="pm-facts">
            <h3>{analysis.title}</h3>
            <div className="tiny">What an expert notices first</div>
            <Steps steps={analysis.read} />
            <details className="pm-read">
              <summary>More detail</summary>
              <Steps steps={analysis.read} full pictures={false} />
            </details>
          </div>
        ) : newest ? (
          <DecisionBody d={newest} bb={bb} />
        ) : (
          <p className="muted">The coach shows its thinking when it’s your turn.</p>
        )}
        {older.length > 0 && <div className="pm-older">{[...older].reverse().map((d, i) => <CollapsedDecision key={`${d.state.handNo}-${d.state.log.length}`} d={d} bb={bb} open={i === 0 && !!analysis} />)}</div>}
      </>
    );
  }
  return (
    <section className="pm-coach" aria-label="Inside the expert's head">
      <h2>Inside the expert’s head</h2>
      {body}
    </section>
  );
}

