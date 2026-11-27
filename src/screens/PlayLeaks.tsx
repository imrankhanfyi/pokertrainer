import { useEffect, useRef, useState } from 'react';
import { LEAK_LABEL, type Leak } from '../engine/play/coach';
import type { PlayState } from '../lib/storage';

/** The coach's tally of your decisions, worst first. Shared by the lobby and Progress. */
export function LeaksList({ play }: { play: PlayState }) {
  const rows = (Object.keys(LEAK_LABEL) as Leak[])
    .map((k) => ({ k, st: play.leaks[k] }))
    .filter((r) => r.st && r.st.good + r.st.ok + r.st.mistake > 0)
    .map((r) => {
      const st = r.st!;
      const miss = st.recent.length ? Math.round((st.recent.filter((x) => x === 0).length / st.recent.length) * 100) : 0;
      return { ...r, st, miss };
    })
    .sort((a, b) => b.miss - a.miss || b.st.mistake - a.st.mistake);
  if (!rows.length) return <p className="muted small">Play a few hands and the coach will show where you slip.</p>;
  return (
    <div className="card-section">
      {rows.map(({ k, st, miss }) => (
        <div className="stat" key={k}>
          <div className="top"><strong>{LEAK_LABEL[k]}</strong><span className={`small ${miss >= 40 ? 'pm-bad' : 'muted'}`}>{miss}% missed lately</span></div>
          <div className="tiny">{st.good} good · {st.ok} fine · {st.mistake} mistake{st.mistake === 1 ? '' : 's'} · {miss}% missed in your last {st.recent.length}</div>
        </div>
      ))}
    </div>
  );
}

const day = (iso: string) => iso.slice(0, 10);

/** Plain text of every logged question, grouped by error type: "2026-11-27 · <spot> · <text>". */
export function questionsText(play: PlayState): string {
  return (Object.keys(LEAK_LABEL) as Leak[])
    .map((k) => ({ k, qs: play.questions.filter((q) => q.leak === k) }))
    .filter((g) => g.qs.length)
    .map((g) => [LEAK_LABEL[g.k], ...g.qs.map((q) => `${day(q.at)} · ${q.spot} · ${q.text}`)].join('\n'))
    .join('\n\n');
}

/** "What I keep asking about": question counts per error type, the latest three of each, and a copy button. */
export function QuestionsLog({ play }: { play: PlayState }) {
  const [fallback, setFallback] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (fallback !== null) taRef.current?.select(); }, [fallback]);
  const groups = (Object.keys(LEAK_LABEL) as Leak[])
    .map((k) => ({ k, qs: play.questions.filter((q) => q.leak === k) }))
    .filter((g) => g.qs.length)
    .sort((a, b) => b.qs.length - a.qs.length);
  if (!groups.length) return <p className="muted small">No questions yet. Ask from a mistake card in Play.</p>;
  const copy = () => {
    const text = questionsText(play);
    setCopied(false);
    const fail = () => setFallback(text);
    try {
      if (!navigator.clipboard?.writeText) return fail();
      navigator.clipboard.writeText(text).then(() => { setFallback(null); setCopied(true); }, fail);
    } catch { fail(); }
  };
  return (
    <div className="card-section">
      {groups.map(({ k, qs }) => {
        const miss = play.leaks[k]?.mistake ?? 0;
        return (
          <div className="stat" key={k}>
            <div className="top"><strong>{LEAK_LABEL[k]}</strong><span className="small muted">{qs.length} question{qs.length === 1 ? '' : 's'}</span></div>
            <div className="tiny">{miss} mistake{miss === 1 ? '' : 's'} · {qs.length} question{qs.length === 1 ? '' : 's'}</div>
            {qs.slice(-3).reverse().map((q) => (
              <div className="tiny" key={q.id} style={{ marginTop: 4 }}>{day(q.at)} · {q.spot} · {q.text}</div>
            ))}
          </div>
        );
      })}
      <button className="btn small" onClick={copy}>{copied ? 'Copied' : 'Copy my questions'}</button>
      {fallback !== null && <textarea ref={taRef} className="input" readOnly rows={6} value={fallback} aria-label="Your questions, ready to copy" style={{ marginTop: 8, width: '100%' }} onFocus={(e) => e.currentTarget.select()} />}
    </div>
  );
}
