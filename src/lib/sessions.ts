/**
 * Play-session log (Phase 1 of docs/session-review-spec.md). One entry per sit-down; each finished hand is
 * appended as a compact HandRecord. Stored under its own localStorage key, so it is NOT part of AppState
 * or Export backup.
 *
 * PRIVACY: a record holds hole cards only for the hero and for seats in `result.shown` (cards the student
 * saw too). It never holds the deck, an RNG seed, `Decision.state` or `analysis` internals.
 */
import type { Card } from '../engine/cards';
import type { Pos } from '../data/positions';
import { type Analysis, type CoachOption, type Grade, type Leak, type Verdict, sizeLeak } from '../engine/play/coach';
import { potTotal, legalActions } from '../engine/play/table';
import type { Action, ActionKind, HandState, Street } from '../engine/play/types';

export const SESSIONS_KEY = 'holdem-coach:sessions:v1';
export const SESSION_SCHEMA = 1;
/** Most hands kept across all sessions (measured ~2.2 KB per hand, so ~1.4 MB; see tests/sessions.test.ts). Older sessions lose their hands first; summaries stay. */
export const MAX_STORED_HANDS = 650;

export interface ActionRecord {
  seat: number; pos: Pos; street: Street; kind: ActionKind | 'post';
  added: number; to: number; potBefore: number; toCallBefore: number; allIn: boolean;
}
export interface OptionRecord { id: CoachOption['id']; label: string; verdict: Verdict; to?: number; worth?: number }
export interface DecisionRecord {
  street: Street;
  kind: Analysis['kind'];
  potBefore: number;
  toCall: number;
  action: { kind: ActionKind; to?: number };
  bestLine: string;
  verdict: Verdict;
  leak: Leak;
  size?: { verdict: Verdict; dir?: 'too-big' | 'too-small' };
  path?: string;
  sizePath?: string;
  chart?: { situation: string; pos: string; play?: string };
  options: OptionRecord[];
}
export interface HandRecord {
  v: number;
  handNo: number;
  button: number;
  heroSeat: 0;
  pos: Pos[];
  startStacks: number[];
  /** Hero's hole cards. */
  hole: [Card, Card];
  /** Other seats' cards, only for seats that showed down. */
  shown: { seat: number; hole: [Card, Card]; handName: string }[];
  board: Card[];
  actions: ActionRecord[];
  net: number[];
  decisions: DecisionRecord[];
}
export type LeakCounts = Partial<Record<Leak, number>>;
export interface SessionSummary { hands: number; net: number; mistakes: LeakCounts; decisions: LeakCounts }
export interface SessionLog {
  v: number;
  id: string;
  startedAt: number;
  endedAt: number | null;
  levelId: number;
  levelName: string;
  blinds: { sb: number; bb: number };
  unit: 'cookie' | 'dollar';
  botSkill: number;
  startStack: number;
  hands: HandRecord[];
  /** True once older hands were dropped to stay under the cap; the summary still counts them. */
  trimmed?: boolean;
  summary: SessionSummary;
}
export interface SessionMeta {
  levelId: number; levelName: string; blinds: { sb: number; bb: number }; unit: 'cookie' | 'dollar'; botSkill: number; startStack: number;
}
/** What the builder reads from a coached decision (a `Decision` from usePlayTable satisfies it). */
export interface DecisionInput { analysis: Analysis; action: Action; grade: Grade; state: HandState }

// ------------------------------------------------------------------ build
export function buildHandRecord(hand: HandState, decisions: DecisionInput[]): HandRecord {
  const result = hand.result;
  if (!result) throw new Error('buildHandRecord needs a finished hand');
  const shownSeats = new Set(result.shown.map((x) => x.seat));
  return {
    v: SESSION_SCHEMA,
    handNo: hand.handNo,
    button: hand.button,
    heroSeat: 0,
    pos: [...hand.pos],
    // Hands settle by `stack += received`, and net = received − handIn, so start = end − net.
    startStacks: hand.players.map((p, i) => p.stack - result.net[i]),
    hole: [...hand.players[0].hole] as [Card, Card],
    shown: result.shown.filter((x) => x.seat !== 0 && shownSeats.has(x.seat)).map((x) => ({ seat: x.seat, hole: [...hand.players[x.seat].hole] as [Card, Card], handName: x.handName })),
    board: [...hand.board],
    actions: hand.log.map((e) => ({ seat: e.seat, pos: e.pos, street: e.street, kind: e.kind, added: e.added, to: e.to, potBefore: e.potBefore, toCallBefore: e.toCallBefore, allIn: e.allIn })),
    net: [...result.net],
    decisions: decisions.map(buildDecision),
  };
}

function buildDecision(d: DecisionInput): DecisionRecord {
  const { analysis: a, grade: g } = d;
  const rec: DecisionRecord = {
    street: a.street,
    kind: a.kind,
    potBefore: potTotal(d.state),
    toCall: legalActions(d.state).toCall,
    action: d.action.to === undefined ? { kind: d.action.kind } : { kind: d.action.kind, to: d.action.to },
    bestLine: a.bestLine,
    verdict: g.verdict,
    leak: g.leak,
    options: a.options.map((o) => {
      const r: OptionRecord = { id: o.id, label: o.label, verdict: o.verdict };
      if (o.to !== undefined) r.to = o.to;
      if (o.worth !== undefined) r.worth = o.worth;
      return r;
    }),
  };
  if (g.size) rec.size = g.size.dir ? { verdict: g.size.verdict, dir: g.size.dir } : { verdict: g.size.verdict };
  if (g.card) { rec.path = g.card.path; if (g.card.size) rec.sizePath = g.card.size.path; }
  if (a.chart) rec.chart = { situation: String(a.chart.situation), pos: String(a.chart.pos), ...(a.chart.play ? { play: a.chart.play } : {}) };
  return rec;
}

const bump = (c: LeakCounts, k: Leak) => { c[k] = (c[k] ?? 0) + 1; };
function addToSummary(sum: SessionSummary, rec: HandRecord) {
  sum.hands += 1;
  sum.net += rec.net[0];
  for (const d of rec.decisions) {
    bump(sum.decisions, d.leak);
    if (d.verdict === 'mistake') bump(sum.mistakes, d.leak);
    if (d.size) {
      bump(sum.decisions, sizeLeak(d.street));
      if (d.size.verdict === 'mistake') bump(sum.mistakes, sizeLeak(d.street));
    }
  }
}

// ------------------------------------------------------------------ storage
function safeGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSet(key: string, v: string) {
  try { localStorage.setItem(key, v); } catch { /* storage full or blocked – nothing we can do */ }
}

/** Oldest first. */
export function loadSessions(): SessionLog[] {
  const raw = safeGet(SESSIONS_KEY);
  if (!raw) return [];
  try {
    const j = JSON.parse(raw);
    return Array.isArray(j) ? (j as SessionLog[]).filter((s) => s && typeof s.id === 'string' && Array.isArray(s.hands) && s.summary) : [];
  } catch { return []; }
}

/** Drop the oldest hands (oldest session first) until at most `cap` remain. Summaries are untouched. */
export function trimSessions(list: SessionLog[], cap = MAX_STORED_HANDS): SessionLog[] {
  let total = list.reduce((n, s) => n + s.hands.length, 0);
  if (total <= cap) return list;
  const out = list.map((s) => ({ ...s }));
  for (const s of out) {
    if (total <= cap) break;
    const drop = Math.min(s.hands.length, total - cap);
    if (drop > 0) { s.hands = s.hands.slice(drop); s.trimmed = true; total -= drop; }
  }
  return out;
}

export function saveSessions(list: SessionLog[]) {
  safeSet(SESSIONS_KEY, JSON.stringify(trimSessions(list)));
}

export const currentOpenSession = (list: SessionLog[] = loadSessions()): SessionLog | null =>
  [...list].reverse().find((s) => s.endedAt === null) ?? null;

const newId = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);

/** Opens a session, or returns the one already open (so a table seated twice never double-opens). */
export function openSession(meta: SessionMeta, now = Date.now()): SessionLog {
  const list = loadSessions();
  const open = currentOpenSession(list);
  if (open) return open;
  const s: SessionLog = { v: SESSION_SCHEMA, id: newId(), startedAt: now, endedAt: null, ...meta, hands: [], summary: { hands: 0, net: 0, mistakes: {}, decisions: {} } };
  saveSessions([...list, s]);
  return s;
}

/** Closes every open session (there should be at most one). */
export function closeSession(now = Date.now()) {
  const list = loadSessions();
  if (!list.some((s) => s.endedAt === null)) return;
  saveSessions(list.map((s) => (s.endedAt === null ? { ...s, endedAt: now } : s)));
}

/** Adds a finished hand to the open session (opening one from `meta` if none is open). */
export function appendHand(rec: HandRecord, meta: SessionMeta, now = Date.now()) {
  const list = loadSessions();
  let open = currentOpenSession(list);
  if (!open) {
    open = { v: SESSION_SCHEMA, id: newId(), startedAt: now, endedAt: null, ...meta, hands: [], summary: { hands: 0, net: 0, mistakes: {}, decisions: {} } };
    list.push(open);
  }
  const target = open;
  const summary: SessionSummary = { hands: target.summary.hands, net: target.summary.net, mistakes: { ...target.summary.mistakes }, decisions: { ...target.summary.decisions } };
  addToSummary(summary, rec);
  saveSessions(list.map((s) => (s.id === target.id ? { ...s, hands: [...s.hands, rec], summary } : s)));
}

export function exportSessionJson(id: string): string | null {
  const s = loadSessions().find((x) => x.id === id);
  return s ? JSON.stringify(s, null, 1) : null;
}

export function sessionFileName(s: SessionLog): string {
  return `holdem-coach-session-${new Date(s.startedAt).toISOString().slice(0, 10)}-${s.id.slice(0, 4)}.json`;
}
