import { describe, expect, it } from 'vitest';
import { defaultState, exportBackup, importBackup, logQuestion, MAX_QUESTIONS } from '../src/lib/storage';
import { questionsText } from '../src/screens/PlayLeaks';
import { scenarioMessage } from '../src/lib/openai';

const entry = { leak: 'call-draw' as const, path: 'call-draw/called-without-odds', spot: '9♠8♠ on Q♦J♣3♥', text: 'Why fold?' };
const withPlay = (questions: unknown[]) => {
  const s = defaultState();
  return { ...s, play: { ...s.play, questions } } as never;
};

describe('question log', () => {
  it('logQuestion fills id, at, sent', () => {
    const p = logQuestion(defaultState().play, entry);
    expect(p.questions).toHaveLength(1);
    expect(p.questions[0]).toMatchObject({ ...entry, sent: false });
    expect(p.questions[0].id).toBeTruthy();
    expect(Number.isNaN(Date.parse(p.questions[0].at))).toBe(false);
  });
  it('survives a backup round-trip', () => {
    const s = defaultState();
    const back = importBackup(exportBackup({ ...s, play: logQuestion(s.play, entry) }));
    expect(back.play.questions).toHaveLength(1);
    expect(back.play.questions[0].text).toBe('Why fold?');
  });
  it('drops malformed entries and unknown leaks', () => {
    const ok = { id: 'a', at: '2026-11-27T00:00:00Z', leak: 'bet-size', path: 'bet-size/too-big', spot: 's', text: 't', sent: false };
    const back = importBackup(JSON.stringify({ app: 'holdem-coach', data: withPlay([ok, null, 5, { ...ok, id: 3 }, { ...ok, leak: 'nope' }, { ...ok, text: '  ' }, { ...ok, id: 'b', sent: 'x' }]) }));
    expect(back.play.questions.map((q) => q.id)).toEqual(['a', 'b']);
    expect(back.play.questions[1].sent).toBe(false);
  });
  it('keeps the latest 500', () => {
    let p = defaultState().play;
    for (let i = 0; i < MAX_QUESTIONS + 5; i++) p = logQuestion(p, { ...entry, text: `q${i}` });
    expect(p.questions).toHaveLength(MAX_QUESTIONS);
    expect(p.questions[MAX_QUESTIONS - 1].text).toBe(`q${MAX_QUESTIONS + 4}`);
    const many = Array.from({ length: 600 }, (_, i) => ({ id: `i${i}`, at: 'x', leak: 'bet-check', path: '', spot: '', text: `t${i}`, sent: false }));
    const back = importBackup(JSON.stringify({ app: 'holdem-coach', data: withPlay(many) }));
    expect(back.play.questions).toHaveLength(500);
    expect(back.play.questions[0].id).toBe('i100');
  });
  it('copies grouped plain text', () => {
    const p = logQuestion(defaultState().play, entry);
    expect(questionsText(p)).toBe(`Calling with a draw (outs vs odds)\n${p.questions[0].at.slice(0, 10)} · 9♠8♠ on Q♦J♣3♥ · Why fold?`);
  });
  it('ask message carries the facts and the question', () => {
    const m = scenarioMessage({ pot: '100' }, { yourAnswer: 'call', recommended: 'fold', explanation: 'e', question: 'Why fold?' });
    expect(m).toContain('- pot: 100');
    expect(m).toContain('The student asks: Why fold?');
  });
});
