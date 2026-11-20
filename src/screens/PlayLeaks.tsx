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
