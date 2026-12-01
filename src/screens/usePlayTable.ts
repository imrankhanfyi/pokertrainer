import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Card, classOf, seededRng, type Rng } from '../engine/cards';
import { type Analysis, type Grade, analyse, sizeLeak } from '../engine/play/coach';
import { chips } from '../engine/play/coachCard';
import { chooseBotAction, skillFor } from '../engine/play/bots';
import { applyAction, legalActions, nextButton, startHand } from '../engine/play/table';
import type { Action, HandState, Legal, LoggedAction, Street } from '../engine/play/types';
import { BUY_IN_BB, LEVELS, buyIn, canSit, bankFor, type Level } from '../engine/play/stakes';
import { recordDecision, type PlayState } from '../lib/storage';
import { appendHand, buildHandRecord, closeSession, currentOpenSession, openSession, type SessionMeta } from '../lib/sessions';
import { useApp } from '../ui/state';

export const BOT_NAMES = ['Ava', 'Ben', 'Cleo', 'Dev', 'Elsa'];
export const BOT_DELAY_MS = 700;
/** Bot pace while skipping ahead (tap the table): fast, but each action still shows briefly. */
export const BOT_FAST_MS = 60;

/** One coached decision. `state` is the hand as it stood when you acted (for "Explain more"). */
export interface Decision { analysis: Analysis; action: Action; grade: Grade; hand: string; hole: [Card, Card]; state: HandState }


/** Short word for a logged action ("Raise 6bb", "Call", "All-in"). */
export function actionTag(e: LoggedAction): string {
  if (e.allIn && e.kind !== 'fold' && e.kind !== 'check') return 'All-in';
  switch (e.kind) {
    case 'fold': return 'Fold';
    case 'check': return 'Check';
    case 'call': return 'Call';
    case 'bet': return `Bet ${chips(e.to)}`;
    case 'raise': return `Raise ${chips(e.to)}`;
    default: return '';
  }
}

function logLine(name: string, you: boolean, e: LoggedAction): string {
  const v = (verb: string) => (you ? verb : `${verb}s`);
  if (e.allIn && e.kind !== 'fold' && e.kind !== 'check') return `${name} ${you ? 'are' : 'is'} all-in for ${chips(e.to)}`;
  switch (e.kind) {
    case 'fold': return `${name} ${v('fold')}`;
    case 'check': return `${name} ${v('check')}`;
    case 'call': return `${name} ${v('call')} ${chips(e.added)}`;
    case 'bet': return `${name} ${v('bet')} ${chips(e.to)}`;
    case 'raise': return `${name} ${v('raise')} to ${chips(e.to)}`;
    default: return '';
  }
}

function newLines(prev: HandState, next: HandState): string[] {
  const out: string[] = [];
  for (const e of next.log.slice(prev.log.length)) {
    if (e.kind === 'post') continue;
    const p = next.players[e.seat];
    const t = logLine(p.isHero ? 'You' : p.name, p.isHero, e);
    if (t) out.push(t);
  }
  if (next.street !== prev.street && next.toAct !== null) out.push(`– ${next.street[0].toUpperCase()}${next.street.slice(1)} –`);
  return out;
}

type Table = NonNullable<PlayState['table']>;

/**
 * The game loop for a seated table. Hand state lives in React state only (never saved);
 * after each hand the hero's stack, hand number and button are written to `state.play.table`.
 */
export function usePlayTable(table: Table) {
  const { state, update } = useApp();
  const level: Level = LEVELS[table.level];
  const bb = level.bb;
  const skill = useMemo(() => skillFor(table.level), [table.level]);
  const rng = useRef<Rng | null>(null);
  if (!rng.current) rng.current = seededRng(Date.now());
  const botStacks = useRef<number[]>(Array(5).fill(buyIn(level)));
  const settled = useRef<HandState | null>(null);

  const [hand, setHand] = useState<HandState | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  // Mirror of `decisions` so the settle effect always sees the hand's final hero decision.
  const decisionsRef = useRef<Decision[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [leaveAfter, setLeaveAfter] = useState(false);
  // A flagged mistake: your action is held (not yet applied) until the flag or card is dismissed.
  const [held, setHeld] = useState<{ next: HandState; decision: Decision } | null>(null);
  // Skip ahead: bots play fast until the street changes (the next card), it's your turn, or the hand ends.
  const [skipFrom, setSkipFrom] = useState<{ handNo: number; street: Street } | null>(null);
  const botsActing = !!hand && hand.toAct !== null && hand.toAct !== 0;
  const fast = botsActing && !!skipFrom && skipFrom.handNo === hand!.handNo && skipFrom.street === hand!.street;

  const finished = !!hand && hand.toAct === null;
  const analysis = useMemo(() => (hand && hand.toAct === 0 ? analyse(hand, skill) : null), [hand, skill]);
  const legal: Legal | null = hand && hand.toAct === 0 ? legalActions(hand) : null;

  const deal = useCallback(() => {
    setHeld(null);
    const stacks = [table.stack, ...botStacks.current.map((x) => (x < 40 * bb ? BUY_IN_BB * bb : x))];
    setDecisions([]);
    decisionsRef.current = [];
    setLog([]);
    setHand(startHand({ handNo: table.handNo, button: table.button, blinds: { sb: level.sb, bb }, stacks, names: ['You', ...BOT_NAMES], rng: rng.current! }));
  }, [table.stack, table.handNo, table.button, level.sb, bb]);

  // First hand when the table opens.
  useEffect(() => { if (!hand && table.stack > 0) deal(); }, [hand, table.stack, deal]);

  // Bots act one at a time.
  useEffect(() => {
    if (!hand || hand.toAct === null || hand.toAct === 0) return;
    const t = setTimeout(() => {
      const seat = hand.toAct!;
      const a = chooseBotAction(hand, seat, legalActions(hand), skill, rng.current!);
      const next = applyAction(hand, a);
      setLog((l) => [...l, ...newLines(hand, next)]);
      setHand(next);
    }, fast ? BOT_FAST_MS : BOT_DELAY_MS);
    return () => clearTimeout(t);
  }, [hand, skill, fast]);

  const meta: SessionMeta = useMemo(() => ({ levelId: level.id, levelName: level.name, blinds: { sb: level.sb, bb: level.bb }, unit: level.unit, botSkill: table.level, startStack: buyIn(level) }), [level, table.level]);
  // A table with no open session (seated before this feature, or the store was cleared) opens one.
  useEffect(() => { if (!currentOpenSession()) openSession(meta); }, [meta]);

  // Hand over: carry the stack, count the hand, move the button.
  useEffect(() => {
    if (!hand || !hand.result || settled.current === hand) return;
    settled.current = hand;
    appendHand(buildHandRecord(hand, decisionsRef.current), meta);
    botStacks.current = hand.players.slice(1).map((p) => p.stack);
    const stack = hand.players[0].stack;
    update((s) => (s.play.table
      ? { ...s, play: { ...s.play, handsPlayed: s.play.handsPlayed + 1, table: { ...s.play.table, stack, handNo: s.play.table.handNo + 1, button: nextButton(s.play.table.button) } } }
      : s));
  }, [hand, update, meta]);

  const act = useCallback((a: Action) => {
    if (!hand || !analysis) return;
    const grade = analysis.grade(a);
    const hole = hand.players[0].hole;
    const decision: Decision = { analysis, action: a, grade, hand: classOf(hole[0], hole[1]), hole, state: hand };
    decisionsRef.current = [...decisionsRef.current, decision];
    setDecisions((d) => [...d, decision]);
    update((s) => {
      let p = recordDecision(s.play, grade.leak, grade.verdict);
      if (grade.size) p = recordDecision(p, sizeLeak(analysis.street), grade.size.verdict);
      return { ...s, play: p };
    });
    const next = applyAction(hand, a);
    setLog((l) => [...l, ...newLines(hand, next)]);
    // Play blind: no flags during the hand (the cards are reviewed when it ends).
    if (grade.card && !state.settings.playBlind) setHeld({ next, decision });
    else setHand(next);
  }, [hand, analysis, update, state.settings.playBlind]);

  /** Dismiss the flag or card: apply the held action and the hand carries on. */
  const resume = useCallback(() => {
    if (!held) return;
    setHand(held.next);
    setHeld(null);
  }, [held]);

  const bank = { cookies: state.play.cookies, dollars: state.play.dollars };
  const avail = bankFor(bank, level);

  const leave = useCallback(() => {
    closeSession();
    update((s) => {
      const t = s.play.table;
      if (!t) return s;
      const l = LEVELS[t.level];
      const back = Math.max(0, t.stack);
      return { ...s, play: { ...s.play, table: null, cookies: s.play.cookies + (l.unit === 'cookie' ? back : 0), dollars: s.play.dollars + (l.unit === 'dollar' ? back : 0) } };
    });
  }, [update]);

  const buyChips = useCallback((amount: number) => {
    update((s) => {
      const t = s.play.table;
      if (!t) return s;
      const l = LEVELS[t.level];
      if (bankFor(s.play, l) < amount) return s;
      return { ...s, play: { ...s.play, table: { ...t, stack: t.stack + amount }, cookies: s.play.cookies - (l.unit === 'cookie' ? amount : 0), dollars: s.play.dollars - (l.unit === 'dollar' ? amount : 0) } };
    });
  }, [update]);

  const full = buyIn(level);
  const rebuy = () => buyChips(full - Math.max(0, table.stack));
  const topUpCost = full - table.stack;

  return {
    level, bb, hand, finished, held: held?.decision ?? null, resume, analysis, legal, decisions, log, leaveAfter,
    act, deal, leave,
    toggleLeave: () => setLeaveAfter((x) => !x),
    /** Tap the table: bots finish this street quickly. Does nothing on your turn or between hands. */
    skip: () => { if (hand && botsActing) setSkipFrom({ handNo: hand.handNo, street: hand.street }); },
    canSkip: botsActing && !fast && !held,
    busted: finished && table.stack <= 0,
    canRebuy: canSit(bank, level),
    rebuy,
    canTopUp: finished && table.stack > 0 && table.stack < full && avail >= topUpCost,
    topUp: () => buyChips(topUpCost),
    topUpCost,
  };
}
