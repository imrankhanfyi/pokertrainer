import type { Format } from '../data/positions';
import type { Grade, SkillId } from '../engine/scenarios/types';
import type { Provider } from './openai';
import { LEAK_LABEL, type Leak, type Verdict } from '../engine/play/coach';
import { LEVELS, START_COOKIES } from '../engine/play/stakes';

export const STATE_KEY = 'holdem-coach:state:v1';
/** The API key lives under its own key and is never part of the state object or backups. */
export const API_KEY_KEY = 'holdem-coach:openai-key';
export const GEMINI_KEY_KEY = 'holdem-coach:gemini-key';
const KEY_FOR: Record<Provider, string> = { openai: API_KEY_KEY, gemini: GEMINI_KEY_KEY };

export const DEFAULT_MODEL = 'gpt-6-luna';
/** Google's recommended Flash-Lite on 2026-11-02; free tier available. */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

/** `correct` = strictly right; `close` = close calls (not a miss); `recent` holds 1 for right or close, 0 for a mistake (last 20). */
export interface SkillStats { seen: number; correct: number; close: number; recent: number[] }

export interface Settings {
  format: Format;
  fourColor: boolean;
  theme: 'system' | 'light' | 'dark';
  /** OpenAI model name. */
  model: string;
  provider: Provider;
  geminiModel: string;
  /** Play mode: hide the coach's read until after you act; review the whole hand at the end. */
  playBlind: boolean;
}

/** A question the student asked from a mistake card. `sent` is for a later sync that only sends unsent entries. */
export interface QuestionEntry { id: string; at: string; leak: Leak; path: string; spot: string; text: string; sent: boolean }
export const MAX_QUESTIONS = 500;

export type LeakStats = { good: number; ok: number; mistake: number; recent: number[] };

/** Play mode: bankroll, the table you're sitting at, and the coach's tally of your decisions. */
export interface PlayState {
  cookies: number;
  dollars: number;
  /** Seated: level, chips in front of you (saved after every hand), dealer button, hand counter. */
  table: { level: number; stack: number; button: number; handNo: number } | null;
  /** Highest level you've sat at. */
  bestLevel: number;
  handsPlayed: number;
  leaks: Partial<Record<Leak, LeakStats>>;
  /** Questions asked from mistake cards (latest 500). */
  questions: QuestionEntry[];
}

export const defaultPlay = (): PlayState => ({ cookies: START_COOKIES, dollars: 0, table: null, bestLevel: 0, handsPlayed: 0, leaks: {}, questions: [] });

export interface AppState {
  version: 2;
  settings: Settings;
  stats: Partial<Record<SkillId, SkillStats>>;
  lessons: Record<number, { screen: number; done: boolean }>;
  play: PlayState;
}

export const defaultState = (): AppState => ({
  version: 2,
  settings: { format: 'home6', fourColor: false, theme: 'system', model: DEFAULT_MODEL, provider: 'openai', geminiModel: DEFAULT_GEMINI_MODEL, playBlind: false },
  stats: {},
  lessons: {},
  play: defaultPlay(),
});

function safeGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSet(key: string, v: string) {
  try { localStorage.setItem(key, v); } catch { /* storage full or blocked – nothing we can do */ }
}

export function loadState(): AppState {
  const raw = safeGet(STATE_KEY);
  if (!raw) return defaultState();
  try { return normalise(JSON.parse(raw)); } catch { return defaultState(); }
}

export function saveState(s: AppState) { safeSet(STATE_KEY, JSON.stringify(s)); }

/** Validate/repair anything loaded from storage or an imported backup. */
export function normalise(x: unknown): AppState {
  const d = defaultState();
  if (!x || typeof x !== 'object') throw new Error('Not a backup file');
  const o = x as Partial<AppState> & { app?: string; data?: unknown };
  const src = (o.app === 'holdem-coach' ? o.data : o) as Omit<Partial<AppState>, 'version'> & { version?: number };
  if (!src || typeof src !== 'object' || (src.version !== 1 && src.version !== 2)) throw new Error('Unrecognised backup version');
  const st = src.settings ?? d.settings;
  // One-time migration: a version-1 state switches to the new 6-handed home game charts.
  const migrated = src.version === 1;
  const fmt: Format = migrated ? 'home6' : st.format === 'sixmax' || st.format === 'fullring' || st.format === 'home6' ? st.format : 'home6';
  return {
    version: 2,
    settings: {
      format: fmt,
      fourColor: !!st.fourColor,
      theme: st.theme === 'light' || st.theme === 'dark' ? st.theme : 'system',
      model: typeof st.model === 'string' && st.model.trim() ? st.model.trim() : DEFAULT_MODEL,
      provider: st.provider === 'gemini' ? 'gemini' : 'openai',
      geminiModel: typeof st.geminiModel === 'string' && st.geminiModel.trim() ? st.geminiModel.trim() : DEFAULT_GEMINI_MODEL,
      playBlind: !!st.playBlind,
    },
    stats: Object.fromEntries(
      Object.entries(src.stats ?? {}).map(([k, v]) => [k, {
        seen: Number(v?.seen) || 0,
        correct: Number(v?.correct) || 0,
        close: Number(v?.close) || 0,
        recent: Array.isArray(v?.recent) ? v!.recent.slice(-20).map((n) => (n ? 1 : 0)) : [],
      }]),
    ),
    lessons: typeof src.lessons === 'object' && src.lessons ? src.lessons : {},
    play: normalisePlay((src as { play?: unknown }).play),
  };
}

const num = (x: unknown, d = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
function normalisePlay(x: unknown): PlayState {
  const d = defaultPlay();
  if (!x || typeof x !== 'object') return d;
  const o = x as Partial<PlayState>;
  const t = o.table;
  const level = t && typeof t === 'object' ? Math.max(0, Math.min(LEVELS.length - 1, Math.round(num(t.level)))) : 0;
  return {
    cookies: Math.max(0, num(o.cookies, d.cookies)),
    dollars: Math.max(0, num(o.dollars, d.dollars)),
    table: t && typeof t === 'object' && num(t.stack) > 0
      ? { level, stack: num(t.stack), button: Math.max(0, Math.min(5, Math.round(num(t.button)))), handNo: Math.max(0, Math.round(num(t.handNo))) }
      : null,
    bestLevel: Math.max(0, Math.min(LEVELS.length - 1, Math.round(num(o.bestLevel)))),
    handsPlayed: Math.max(0, Math.round(num(o.handsPlayed))),
    leaks: Object.fromEntries(
      Object.entries(o.leaks && typeof o.leaks === 'object' ? o.leaks : {}).map(([k, v]) => [k, {
        good: num(v?.good), ok: num(v?.ok), mistake: num(v?.mistake),
        recent: Array.isArray(v?.recent) ? v!.recent.slice(-20).map((n) => (n ? 1 : 0)) : [],
      }]),
    ),
    questions: normaliseQuestions(o.questions),
  };
}

function normaliseQuestions(x: unknown): QuestionEntry[] {
  if (!Array.isArray(x)) return [];
  const out: QuestionEntry[] = [];
  for (const e of x) {
    if (!e || typeof e !== 'object') continue;
    const q = e as Record<string, unknown>;
    if (typeof q.id !== 'string' || !q.id || typeof q.at !== 'string' || typeof q.text !== 'string' || !q.text.trim()) continue;
    if (typeof q.leak !== 'string' || !Object.prototype.hasOwnProperty.call(LEAK_LABEL, q.leak)) continue;
    out.push({ id: q.id, at: q.at, leak: q.leak as Leak, path: typeof q.path === 'string' ? q.path : '', spot: typeof q.spot === 'string' ? q.spot : '', text: q.text, sent: q.sent === true });
  }
  return out.slice(-MAX_QUESTIONS);
}

/** Add a question to the log (newest last, capped). */
export function logQuestion(p: PlayState, e: Omit<QuestionEntry, 'id' | 'at' | 'sent'>): PlayState {
  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return { ...p, questions: [...p.questions, { ...e, id, at: new Date().toISOString(), sent: false }].slice(-MAX_QUESTIONS) };
}

/** Tally one coached decision. `recent` keeps 1 for good/ok and 0 for a mistake (last 20). */
export function recordDecision(p: PlayState, leak: Leak, v: Verdict): PlayState {
  const cur = p.leaks[leak] ?? { good: 0, ok: 0, mistake: 0, recent: [] };
  return { ...p, leaks: { ...p.leaks, [leak]: { ...cur, [v]: cur[v] + 1, recent: [...cur.recent, v === 'mistake' ? 0 : 1].slice(-20) } } };
}

/** Backup JSON. Built from the state object only – the API key is stored elsewhere and never included. */
export function exportBackup(s: AppState): string {
  return JSON.stringify({ app: 'holdem-coach', exportedAt: new Date().toISOString(), data: s }, null, 2);
}

export function importBackup(json: string): AppState { return normalise(JSON.parse(json)); }

export function recordAnswer(s: AppState, skill: SkillId, grade: Grade): AppState {
  const cur = s.stats[skill] ?? { seen: 0, correct: 0, close: 0, recent: [] };
  const pass = grade !== 'mistake';
  return {
    ...s,
    stats: { ...s.stats, [skill]: { seen: cur.seen + 1, correct: cur.correct + (grade === 'right' ? 1 : 0), close: (cur.close ?? 0) + (grade === 'close' ? 1 : 0), recent: [...cur.recent, pass ? 1 : 0].slice(-20) } },
  };
}

/** "Mix it up" weighting: lean (gently) towards skills with a higher recent error rate. */
export function mixWeights(s: AppState, skills: SkillId[]): Record<SkillId, number> {
  const out = {} as Record<SkillId, number>;
  for (const k of skills) {
    const r = s.stats[k]?.recent ?? [];
    const err = r.length >= 5 ? 1 - r.reduce((a, b) => a + b, 0) / r.length : 0.3;
    out[k] = 1 + 2 * err; // between 1× and 3×
  }
  return out;
}

// ---- API keys: device-only, one per provider, never part of the state object ----
export const getApiKey = (p: Provider = 'openai'): string | null => safeGet(KEY_FOR[p]);
export const setApiKey = (k: string, p: Provider = 'openai') => safeSet(KEY_FOR[p], k.trim());
export const removeApiKey = (p: Provider = 'openai') => { try { localStorage.removeItem(KEY_FOR[p]); } catch { /* ignore */ } };

/** Ask the browser not to evict our storage under pressure (best effort; harmless if refused). */
export function requestPersistentStorage() {
  try { void navigator.storage?.persist?.().catch(() => undefined); } catch { /* unsupported */ }
}

/** True when running from the iPhone home screen (or as an installed app elsewhere). */
export function isInstalledApp(): boolean {
  try {
    return (navigator as Navigator & { standalone?: boolean }).standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  } catch { return false; }
}
export const maskKey = (k: string) => (k.length <= 8 ? '••••' : `${k.slice(0, 3)}••••••••${k.slice(-4)}`);
