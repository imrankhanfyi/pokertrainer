import { useEffect, useState } from 'react';
import { aiQuestion } from '../engine/play/coach';
import { chips } from '../engine/play/coachCard';
import { seatLongLabel } from '../engine/play/seatOrder';
import { DOLLAR_STAKE, GRADUATE_AT, GRADUATE_COOKIES, LEVELS, buyIn, canSit, money, settle, type Level } from '../engine/play/stakes';
import { potTotal } from '../engine/play/table';
import type { Action, HandState, Legal } from '../engine/play/types';
import { CardHead, CoachCardView, SitStrip } from '../ui/CoachCardView';
import { CoachFlag, CoachSheet } from '../ui/CoachFlag';
import { PlayingCard, Rich, Sheet, Toast } from '../ui/components';
import { NumPad } from '../ui/NumPad';
import { PlayTable, seatTag } from '../ui/PlayTable';
import { useApp } from '../ui/state';
import { WorkingVisualView } from '../ui/Working';
import type { WorkingStep } from '../engine/scenarios/types';
import { LeaksList } from './PlayLeaks';
import { type Decision, usePlayTable } from './usePlayTable';
import { type SessionLog, closeSession, exportSessionJson, loadSessions, openSession, sessionFileName } from '../lib/sessions';
import { shareJson } from '../lib/shareFile';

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

  // The lobby means no table: close any session left open (for example the table was dropped on load).
  const [sessions, setSessions] = useState<SessionLog[]>(() => loadSessions());
  useEffect(() => { closeSession(); setSessions(loadSessions()); }, []);

  const sit = (l: Level) => {
    if (!play.table && canSit({ cookies: play.cookies, dollars: play.dollars }, l)) {
      openSession({ levelId: l.id, levelName: l.name, blinds: { sb: l.sb, bb: l.bb }, unit: l.unit, botSkill: l.id, startStack: buyIn(l) });
    }
    seat(l);
  };
  const seat = (l: Level) => update((s) => {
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
        <div className="pm-grad">
          <div className="pm-grad-label">{Math.round(play.cookies).toLocaleString('en-US')} / {GRADUATE_AT.toLocaleString('en-US')} 🍪 to the Kitchen Table</div>
          <div className="cc-bar" role="progressbar" aria-label="Cookies toward the Kitchen Table" aria-valuemin={0} aria-valuemax={GRADUATE_AT} aria-valuenow={Math.min(GRADUATE_AT, Math.max(0, Math.round(play.cookies)))}>
            <span style={{ width: `${Math.min(100, Math.max(0, (play.cookies / GRADUATE_AT) * 100))}%` }} />
          </div>
          <p className="muted small">At {GRADUATE_AT.toLocaleString('en-US')} 🍪, coming back to this lobby trades {GRADUATE_COOKIES.toLocaleString('en-US')} cookies for a ${DOLLAR_STAKE} stake automatically.</p>
        </div>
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
      <SessionList sessions={sessions} />
      {events.length > 0 && <Toast text={events[0]} onDone={() => setEvents((e) => e.slice(1))} />}
    </div>
  );
}

function SessionList({ sessions }: { sessions: SessionLog[] }) {
  if (!sessions.length) return null;
  const doExport = async (s: SessionLog) => {
    const json = exportSessionJson(s.id);
    if (json) await shareJson(sessionFileName(s), json, 'Hold’em Coach session');
  };
  return (
    <>
      <h2>Your sessions</h2>
      <div className="stack">
        {[...sessions].reverse().map((s) => (
          <div key={s.id} className="tile">
            <div className="tile-body">
              <div className="tile-title">{new Date(s.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {s.levelName}</div>
              <div className="tile-sub">{s.summary.hands} {s.summary.hands === 1 ? 'hand' : 'hands'} · {s.summary.net > 0 ? '+' : s.summary.net < 0 ? '−' : ''}{money(Math.abs(s.summary.net), s.unit)}</div>
            </div>
            <button className="btn small ghost" onClick={() => doExport(s)} aria-label={`Export session from ${s.levelName}`}>Export</button>
          </div>
        ))}
      </div>
    </>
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
type TableData = NonNullable<ReturnType<typeof useApp>['state']['play']['table']>;

function TableView({ table }: { table: TableData }) {
  const { state, logQuestion } = useApp();
  const t = usePlayTable(table);
  const { level, hand, held } = t;
  const blind = state.settings.playBlind;
  const midHand = !!hand && !t.finished;
  // The flag shows first; "See why" opens the card. Both clear when dismissed, and the hand resumes.
  const [flagStage, setFlagStage] = useState<'flag' | 'card'>('flag');
  const [facts, setFacts] = useState(false);
  // Play blind: review the hand's cards in order once it has ended (index into `mistakes`), or null.
  const [review, setReview] = useState<number | null>(null);
  const mistakes = t.decisions.filter((d) => d.grade.card);
  useEffect(() => { if (!held) setFlagStage('flag'); }, [held]);
  useEffect(() => { setReview(null); }, [hand?.handNo]);
  // At the end of a hand, tapping the table deals the next one (same as "Next hand"). It arms after a
  // short pause, so a tap that was skipping the bots' thinking doesn't also skip past the result.
  const canTapDeal = !!hand && t.finished && !held && !t.busted && !t.leaveAfter;
  const [tapReady, setTapReady] = useState(false);
  useEffect(() => {
    setTapReady(false);
    if (!canTapDeal) return;
    const id = setTimeout(() => setTapReady(true), 700);
    return () => clearTimeout(id);
  }, [canTapDeal, hand?.handNo]);
  const tapDeal = canTapDeal && tapReady && review === null;

  const provider = state.settings.provider;
  const model = provider === 'gemini' ? state.settings.geminiModel : state.settings.model;
  const askFor = (d: Decision) => {
    const x = aiQuestion(d.analysis, d.state, d.action, d.grade);
    const c = d.grade.card!;
    return { ...x, provider, model, onAsk: (text: string) => logQuestion({ leak: c.leak, path: c.path, spot: c.spot, text }) };
  };

  const hero = hand?.players[0];
  const hint = !hand ? undefined : held ? 'Hand paused' : tapDeal ? 'Tap for the next hand' : t.finished || t.legal ? undefined : `${hand.players[hand.toAct!]?.name} is thinking…${t.canSkip ? ' tap to skip' : ''}`;

  return (
    <div className="screen no-tabs pm-screen">
      <div className="pm-top">
        <div className="pm-top-title"><strong>{level.name}</strong><span className="tiny">Blinds {chips(level.sb)}/{chips(level.bb)} · hand {table.handNo + (t.finished ? 0 : 1)}</span></div>
        {t.analysis && !blind && !held && <button className="icon-btn pm-facts-btn" onClick={() => setFacts(true)} aria-label="Facts: what the coach notices"><span aria-hidden="true">ⓘ</span></button>}
        <button className="btn small ghost pm-leave" onClick={() => (midHand ? t.toggleLeave() : t.leave())} aria-pressed={midHand ? t.leaveAfter : undefined}>
          {midHand ? (t.leaveAfter ? 'Leaving after hand' : 'Leave after hand') : 'Leave'}
        </button>
      </div>
      {hand && <PlayTable hand={hand} onSkip={t.canSkip ? t.skip : tapDeal ? t.deal : undefined} skipLabel={tapDeal ? 'Deal again (tap the table)' : undefined} hint={hint} />}
      {hero && hand && (
        <div className="pm-me">
          <div className="pm-me-cards">{hero.hole.map((c) => <PlayingCard key={c} card={c} size="lg" />)}</div>
          <div className="pm-me-info">
            <b>You · {seatLongLabel(hand, 0)}{hand.button === 0 ? ' · dealer' : ''}</b>
            <span>Stack {chips(hero.stack)}</span>
            {seatTag(hand, 0) && <span className="pm-me-tag">{seatTag(hand, 0)}</span>}
          </div>
        </div>
      )}
      {hand && t.finished && !held && <ResultArea hand={hand} t={t} mistakes={mistakes.length} onReview={() => setReview(0)} />}
      {hand && t.legal && <ActionBar key={hand.log.length} hand={hand} legal={t.legal} bb={level.bb} onAct={t.act} disabled={!!held} />}
      {hand && !t.finished && !t.legal && <ActionPlaceholder />}

      {facts && t.analysis && (
        <Sheet title={t.analysis.title} onClose={() => setFacts(false)}>
          <div className="tiny">What an expert notices first</div>
          <Steps steps={t.analysis.read} full />
        </Sheet>
      )}
      {held && held.grade.card && flagStage === 'flag' && <CoachFlag card={held.grade.card} onOpen={() => setFlagStage('card')} onSkip={t.resume} />}
      {held && held.grade.card && flagStage === 'card' && (
        <CoachSheet head={<CardHead card={held.grade.card} />} strip={<SitStrip card={held.grade.card} />} onClose={t.resume}>
          <CoachCardView card={held.grade.card} headless ask={askFor(held)}>
            <button className="cc-btn back" onClick={t.resume}>Back to the hand</button>
          </CoachCardView>
        </CoachSheet>
      )}
      {review !== null && mistakes[review] && (
        <CoachSheet head={<><div className="tiny">Mistake {review + 1} of {mistakes.length}</div><CardHead card={mistakes[review].grade.card!} /></>} strip={<SitStrip card={mistakes[review].grade.card!} />} onClose={() => setReview(null)}>
          <CoachCardView key={review} card={mistakes[review].grade.card!} headless ask={askFor(mistakes[review])}>
            <div className="cc-nav">
              <button className="cc-btn" disabled={review === 0} onClick={() => setReview(review - 1)}>Back</button>
              {review < mistakes.length - 1
                ? <button className="cc-btn primary" onClick={() => setReview(review + 1)}>Next</button>
                : <button className="cc-btn primary" onClick={() => setReview(null)}>Done</button>}
            </div>
          </CoachCardView>
        </CoachSheet>
      )}
    </div>
  );
}

function ResultArea({ hand, t, mistakes, onReview }: { hand: HandState; t: ReturnType<typeof usePlayTable>; mistakes: number; onReview: () => void }) {
  const res = hand.result!;
  const level = t.level;
  const net = res.net[0];
  const winners = hand.players.filter((p) => res.net[p.seat] > 0);
  const won = (p: (typeof winners)[number]) => `${p.isHero ? 'You win' : `${p.name} wins`} ${chips(p.handIn + res.net[p.seat])}`;
  const tone = net > 0 ? 'good' : net < 0 ? 'bad' : 'even';
  const sign = net > 0 ? '+' : net < 0 ? '−' : '';
  return (
    <div className={`pm-end pm-result ${tone}`} role="status">
      <div className="pm-result-top">
        <strong>{winners.map(won).join(' · ') || 'Pot split'}</strong>
        <span className="pm-net">{sign}{chips(Math.abs(net))}</span>
      </div>
      {res.shown.length > 0 && <div className="tiny pm-shown">{res.shown.map((x) => `${hand.players[x.seat].isHero ? 'You' : hand.players[x.seat].name}: ${x.handName}`).join(' · ')}</div>}
      {!res.showdown && <div className="tiny pm-shown">Everyone else folded.</div>}
      {mistakes > 0 && <button className="btn pm-review" onClick={onReview}>Review {mistakes} mistake{mistakes > 1 ? 's' : ''}</button>}
      <details className="pm-logd">
        <summary>Hand log</summary>
        <div className="pm-log" aria-label="Hand log">{t.log.length === 0 ? <div>Cards were dealt.</div> : t.log.map((l, i) => <div key={i}>{l}</div>)}</div>
      </details>
      <div className="pm-result-actions">
        {t.busted ? (
          <>
            <button className="btn primary" onClick={t.rebuy} disabled={!t.canRebuy}>{t.canRebuy ? `Rebuy ${chips(buyIn(level))}` : 'Not enough to rebuy'}</button>
            <button className="btn" onClick={t.leave}>Back to lobby</button>
          </>
        ) : (
          <>
            {t.leaveAfter ? <button className="btn primary" onClick={t.leave}>Leave table</button> : <button className="btn primary" onClick={t.deal}>Next hand</button>}
            {t.canTopUp && <button className="btn" onClick={t.topUp}>Top up to {chips(buyIn(level))} ({chips(t.topUpCost)} more)</button>}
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

/** Same footprint as the action bar while the bots act, so the table doesn't jump. */
function ActionPlaceholder() {
  return (
    <div className="pm-actionbar" aria-hidden="true">
      <div className="pm-actions-ph"><button className="btn" disabled tabIndex={-1}>Fold</button><button className="btn" disabled tabIndex={-1}>Call</button><button className="btn" disabled tabIndex={-1}>Raise…</button></div>
    </div>
  );
}

function ActionBar({ hand, legal, bb, onAct, disabled }: { hand: HandState; legal: Legal; bb: number; onAct: (a: Action) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const [custom, setCustom] = useState(false);
  const [val, setVal] = useState('');
  const verb = legal.raiseKind === 'bet' ? 'Bet' : 'Raise';
  const presets = presetsFor(hand, legal, bb);
  const applyCustom = () => {
    const n = Number(val);
    if (!n) return;
    setSel(Math.min(legal.maxTo, Math.max(legal.minTo, Math.round(n))));
    setCustom(false);
  };
  return (
    <div className="pm-actionbar" aria-label="Your move">
      <div className="pm-actions">
        {legal.toCall > 0 && <button className="btn" disabled={disabled} onClick={() => onAct({ kind: 'fold' })}>Fold</button>}
        {legal.canCheck
          ? <button className="btn primary" disabled={disabled} onClick={() => onAct({ kind: 'check' })}>Check</button>
          : <button className="btn primary" disabled={disabled} onClick={() => onAct({ kind: 'call' })}>Call {chips(legal.toCall)}</button>}
        {legal.canBetOrRaise && <button className="btn" disabled={disabled} aria-expanded={open} onClick={() => setOpen((o) => !o)}>{verb}…</button>}
      </div>
      {open && legal.canBetOrRaise && !disabled && (
        <div className="pm-sizes">
          <div className="pm-size-row" role="group" aria-label={`${verb} size`}>
            {presets.map((p) => (
              <button key={p.label} className="pm-size" aria-pressed={!custom && sel === p.to} onClick={() => { setSel(p.to); setCustom(false); }}>
                <b>{chips(p.to)}</b>
                <span>{p.label}</span>
              </button>
            ))}
            <button className="pm-size" aria-pressed={custom} onClick={() => { setCustom(true); setSel(null); setVal(''); }}><b>Custom</b><span>type it</span></button>
          </div>
          {sel != null && !custom && (
            <button className="btn primary pm-confirm" onClick={() => onAct({ kind: legal.raiseKind, to: sel })}>
              {sel >= legal.maxTo ? 'All-in' : `${verb} to`} {chips(sel)}
            </button>
          )}
        </div>
      )}
      {custom && (
        <Sheet title={`${verb} to how many chips?`} onClose={() => setCustom(false)}>
          <NumPad value={val} onChange={setVal} onSubmit={applyCustom} unit="chips" placeholder="0" />
        </Sheet>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ facts
/** The coach's read of the spot (the "Facts" button). Full text, with pictures in chip counts. */
function Steps({ steps, full }: { steps: WorkingStep[]; full?: boolean }) {
  const shown = full ? steps : steps.filter((st) => st.brief);
  if (!shown.length) return null;
  return (
    <div className="pm-steps">
      {shown.map((st, i) => (
        <div className="pm-step" key={i}>
          <div><Rich text={full ? st.text : st.brief!} /></div>
          {st.visual && <div className="wk-visual"><WorkingVisualView v={st.visual} units="chips" /></div>}
        </div>
      ))}
    </div>
  );
}
