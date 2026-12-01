import { beforeEach, describe, expect, it } from 'vitest';
import { seededRng } from '../src/engine/cards';
import { analyse } from '../src/engine/play/coach';
import { chooseBotAction, skillFor } from '../src/engine/play/bots';
import { applyAction, legalActions, startHand } from '../src/engine/play/table';
import type { HandState } from '../src/engine/play/types';
import {
  MAX_STORED_HANDS, SESSIONS_KEY, appendHand, buildHandRecord, closeSession, currentOpenSession, exportSessionJson,
  loadSessions, openSession, trimSessions, type DecisionInput, type HandRecord, type SessionMeta,
} from '../src/lib/sessions';

class MemStorage {
  private m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}
beforeEach(() => { (globalThis as unknown as { localStorage: MemStorage }).localStorage = new MemStorage(); });

const META: SessionMeta = { levelId: 2, levelName: 'Back Room', blinds: { sb: 5, bb: 10 }, unit: 'dollar', botSkill: 2, startStack: 1000 };
const NAMES = ['You', 'Ava', 'Ben', 'Cleo', 'Dev', 'Elsa'];

/** Plays hands bots-vs-bots; the hero follows the bot policy too, and is graded by the coach. */
function playHands(n: number, seed = 7, heroFoldsEarly = 0.3): { hand: HandState; decisions: DecisionInput[] }[] {
  const rng = seededRng(seed);
  const skill = skillFor(2);
  const stacks = Array(6).fill(1000);
  const out: { hand: HandState; decisions: DecisionInput[] }[] = [];
  for (let i = 0; i < n; i++) {
    let h = startHand({ handNo: i, button: i % 6, blinds: { sb: 5, bb: 10 }, stacks: stacks.map((x) => (x < 400 ? 1000 : x)), names: NAMES, rng });
    const decisions: DecisionInput[] = [];
    while (h.toAct !== null) {
      const legal = legalActions(h);
      if (h.toAct === 0) {
        const an = analyse(h, skill);
        const a = rng() < heroFoldsEarly && legal.canFold ? { kind: 'fold' as const } : chooseBotAction(h, 0, legal, skill, rng);
        decisions.push({ analysis: an, action: a, grade: an.grade(a), state: h });
        h = applyAction(h, a);
      } else h = applyAction(h, chooseBotAction(h, h.toAct, legal, skill, rng));
    }
    h.players.forEach((p, s) => { stacks[s] = p.stack; });
    out.push({ hand: h, decisions });
  }
  return out;
}

describe('hand record privacy', () => {
  it('never stores unseen bot cards, the deck, or decision state', () => {
    const hands = playHands(150);
    let early = 0, showdowns = 0;
    for (const { hand, decisions } of hands) {
      const rec = buildHandRecord(hand, decisions);
      const json = JSON.stringify(rec);
      const shown = new Set(hand.result!.shown.map((x) => x.seat));
      if (!hand.result!.showdown) early++; else showdowns++;
      expect(json).not.toContain('"deck"');
      expect(json).not.toContain('"state"');
      expect(json).not.toContain('"analysis"');
      expect(json).not.toContain('seed');
      for (const p of hand.players.slice(1)) {
        if (shown.has(p.seat)) continue;
        for (const c of p.hole) expect(json, `hand ${hand.handNo} seat ${p.seat} ${c}`).not.toContain(`"${c}"`);
      }
      // Cards that aren't hero's, shown, or on the board must not appear at all.
      const allowed = new Set<string>([...rec.hole, ...rec.board, ...rec.shown.flatMap((x) => x.hole)]);
      for (const c of json.match(/"[2-9TJQKA][shdc]"/g) ?? []) expect(allowed.has(c.slice(1, 3))).toBe(true);
      expect(rec.shown.map((x) => x.seat).sort()).toEqual([...shown].filter((x) => x !== 0).sort());
    }
    expect(early).toBeGreaterThan(5); // hands that end before showdown were exercised
    expect(showdowns).toBeGreaterThan(5);
  });

  it('start stacks equal end stack minus net, and net sums to zero', () => {
    for (const { hand, decisions } of playHands(40, 3)) {
      const rec = buildHandRecord(hand, decisions);
      expect(rec.net.reduce((a, b) => a + b, 0)).toBe(0);
      rec.startStacks.forEach((s, i) => expect(s).toBe(hand.players[i].stack - rec.net[i]));
      expect(rec.startStacks.every((s) => s >= 400)).toBe(true);
    }
  });
});

describe('session lifecycle', () => {
  const recs = () => playHands(5, 11).map(({ hand, decisions }) => buildHandRecord(hand, decisions));

  it('opens, appends, closes; open is idempotent; net is the sum of hero nets', () => {
    const a = openSession(META);
    expect(openSession(META).id).toBe(a.id);
    expect(currentOpenSession()?.id).toBe(a.id);
    const rs = recs();
    rs.forEach((r) => appendHand(r, META));
    const s = loadSessions()[0];
    expect(s.hands).toHaveLength(5);
    expect(s.summary.hands).toBe(5);
    expect(s.summary.net).toBe(rs.reduce((n, r) => n + r.net[0], 0));
    expect(Object.values(s.summary.decisions).reduce((n, x) => n + (x ?? 0), 0)).toBeGreaterThan(0);
    closeSession();
    expect(currentOpenSession()).toBeNull();
    expect(loadSessions()[0].endedAt).not.toBeNull();
    const b = openSession(META);
    expect(b.id).not.toBe(a.id);
    expect(loadSessions()).toHaveLength(2);
  });

  it('appendHand opens a session when none is open', () => {
    appendHand(recs()[0], META);
    expect(loadSessions()).toHaveLength(1);
    expect(currentOpenSession()).not.toBeNull();
  });

  it('exports one session as JSON; unknown id gives null', () => {
    const a = openSession(META);
    appendHand(recs()[0], META);
    expect(JSON.parse(exportSessionJson(a.id)!).id).toBe(a.id);
    expect(exportSessionJson('nope')).toBeNull();
  });

  it('survives corrupt storage', () => {
    localStorage.setItem(SESSIONS_KEY, '{not json');
    expect(loadSessions()).toEqual([]);
  });

  it('cap trims the oldest sessions’ hands first and keeps summaries', () => {
    const r = recs()[0];
    for (let i = 0; i < 3; i++) { openSession(META); for (let j = 0; j < 4; j++) appendHand(r, META); closeSession(); }
    const before = loadSessions();
    const trimmed = trimSessions(before, 6);
    expect(trimmed.map((s) => s.hands.length)).toEqual([0, 2, 4]);
    expect(trimmed[0].trimmed).toBe(true);
    expect(trimmed.map((s) => s.summary)).toEqual(before.map((s) => s.summary));
  });

  it('trims before writing: the newest hand is kept when the store is full', () => {
    const rs = recs();
    const s = openSession(META);
    const full = loadSessions();
    full[0].hands = Array(MAX_STORED_HANDS).fill(rs[0]);
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(full));
    appendHand(rs[1], META);
    const after = loadSessions().find((x) => x.id === s.id)!;
    expect(after.hands).toHaveLength(MAX_STORED_HANDS);
    expect(after.hands[after.hands.length - 1].handNo).toBe(rs[1].handNo);
  });
});

describe('measurement', () => {
  it('bytes per hand on a 300-hand scripted run', () => {
    const recs: HandRecord[] = playHands(300, 21, 0.1).map(({ hand, decisions }) => buildHandRecord(hand, decisions));
    const bytes = recs.map((r) => JSON.stringify(r).length);
    const avg = bytes.reduce((a, b) => a + b, 0) / bytes.length;
    console.log(`MEASURED avg ${avg.toFixed(0)} bytes/hand, max ${Math.max(...bytes)}, MAX_STORED_HANDS=${MAX_STORED_HANDS} -> ~${((avg * MAX_STORED_HANDS) / 1e6).toFixed(2)} MB`);
    expect(avg * MAX_STORED_HANDS).toBeLessThan(1.5e6);
  });
});
