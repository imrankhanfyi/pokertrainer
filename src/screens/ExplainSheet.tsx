import { useEffect, useRef, useState } from 'react';
import type { Grade, Question } from '../engine/scenarios/types';
import { askAI } from '../lib/ai';
import { getApiKey } from '../lib/storage';
import { type ChatMsg, type Provider, ExplainError, MAX_FOLLOW_UPS, errorText, scenarioMessage } from '../lib/openai';
import { Sheet } from '../ui/components';

// Keep answers per question for this app session so re-opening doesn't cost another call.
const cache = new Map<string, ChatMsg[]>();

function Answer({ text }: { text: string }) {
  // Highlight a trailing "Note:" (the model disagreeing with the app) so it's easy to spot.
  const idx = text.search(/(^|\n)\s*Note:/);
  if (idx < 0) return <div className="chat-msg assistant">{text}</div>;
  return (
    <>
      <div className="chat-msg assistant">{text.slice(0, idx).trim()}</div>
      <div className="chat-msg assistant chat-note"><strong>The AI disagrees with the app: </strong>{text.slice(idx).replace(/^\s*Note:\s*/, '').trim()}</div>
    </>
  );
}

type Mode = 'explain' | 'why' | 'ask';
interface ChatProps { q: Question; yourAnswer: string; recommended: string; provider: Provider; model: string; reasoning?: string; grade?: Grade; mode?: Mode; /** Called with each question the student types (ask mode), before any network call. */ onAsk?: (text: string) => void }

export const explainTitle = (mode: Mode, grade?: Grade) => (mode === 'why' ? (grade === 'close' ? 'Why the other answer?' : 'Why wasn’t that right?') : mode === 'ask' ? 'Ask about this hand' : 'Explain more');

/** The chat itself, with no modal around it, so it can sit inside a card. */
export function ExplainChat({ q, yourAnswer, recommended, provider, model, reasoning, grade, mode, onAsk }: ChatProps) {
  const askMode = mode === 'ask';
  const why = !askMode && !!reasoning?.trim();
  // Separate cache slots so "Explain more" and "Why was I wrong?" on the same hand don't overwrite each other.
  const cacheKey = `${q.id}:${grade ?? ''}:${yourAnswer}:${why ? `why:${reasoning!.trim()}` : 'explain'}:${provider}`;
  const base = { yourAnswer, recommended, explanation: q.explanation, closeNote: q.closeNote, grade };
  const facts = { ...q.facts, skill: q.skill };
  const first: ChatMsg = { role: 'user', content: scenarioMessage(facts, { ...base, reasoning }) };
  // Ask mode starts empty: nothing is sent until the student writes a question.
  const [msgs, setMsgs] = useState<ChatMsg[]>(() => (askMode ? [] : cache.get(cacheKey) ?? [first]));
  const [askText, setAskText] = useState('');
  const [saved, setSaved] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [errKind, setErrKind] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const followUps = msgs.filter((m) => m.role === 'user').length - 1;

  const send = async (history: ChatMsg[]) => {
    setLoading(true);
    setErr(null);
    try {
      const r = await askAI(provider, model, history);
      const next = [...history, { role: 'assistant' as const, content: r.text }];
      setTruncated(r.truncated);
      setMsgs(next);
      if (!askMode) cache.set(cacheKey, next);
    } catch (e) {
      const kind = e instanceof ExplainError ? e.kind : 'unknown';
      setErr(errorText(kind, provider));
      setErrKind(kind);
      setMsgs(history);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!askMode && msgs.length === 1) void send(msgs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Ask mode starts empty inside a card: don't scroll the card down to the box on open.
  useEffect(() => { if (!askMode || msgs.length > 0 || saved.length > 0) endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [msgs, loading, saved, askMode]);

  const submit = (text: string, asFirst: boolean) => {
    if (askMode) onAsk?.(text); // log first, so it's kept even if the request fails
    setDraft('');
    setErr(null);
    // No key for this provider: keep the question, make no network call.
    if (askMode && !getApiKey(provider)) { setSaved((l) => [...l, text]); return; }
    if (asFirst) {
      setAskText(text);
      void send([{ role: 'user', content: scenarioMessage(facts, { ...base, question: text }) }]);
    } else void send([...msgs, { role: 'user', content: text }]);
  };
  const ask = () => {
    const text = draft.trim();
    if (!text || loading) return;
    submit(text, askMode && msgs.length === 0);
  };

  // In "why" mode, show the student's own reasoning as the first bubble; in ask mode, their question.
  const shown = askMode
    ? msgs.map((m, i) => (i === 0 ? { ...m, content: askText } : m))
    : why ? [{ role: 'user' as const, content: `You chose ${yourAnswer}: “${reasoning!.trim()}”` }, ...msgs.slice(1)] : msgs.slice(1);
  // Retrying can't help with a bad key or model name – those need Settings.
  const lastFailed = !loading && err && msgs.length > 0 && msgs[msgs.length - 1].role === 'user' && !['auth', 'model', 'no-key'].includes(errKind ?? '');
  const canType = !loading && (askMode ? msgs.length === 0 || msgs[msgs.length - 1].role === 'assistant' : msgs[msgs.length - 1].role === 'assistant');
  const noKeySaved = askMode && saved.length > 0 && msgs.length === 0;

  return (
    <>
      {shown.map((m, i) => (m.role === 'assistant' ? <Answer key={i} text={m.content} /> : <div key={i} className="chat-msg user">{m.content}</div>))}
      {saved.map((t, i) => <div key={`s${i}`} className="chat-msg user">{t}</div>)}
      {noKeySaved && <div className="tiny" role="status">Saved. Add an AI key in Settings to get answers.</div>}
      {loading && <div className="chat-msg assistant muted">Thinking…</div>}
      {truncated && !loading && <div className="tiny">Answer was cut short to keep costs low.</div>}
      {err && (
        <div className="err" role="alert">
          {err}
          {lastFailed && <div style={{ marginTop: 8 }}><button className="btn small" onClick={() => send(msgs)}>Try again</button></div>}
        </div>
      )}
      {canType && (
        followUps < MAX_FOLLOW_UPS ? (
          <form className="row" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); ask(); }}>
            <input className="input" value={draft} onChange={(e) => setDraft(e.target.value)}
              placeholder={askMode && msgs.length === 0 ? 'Why would A-K call but A-Q fold?' : `Ask a follow-up (${MAX_FOLLOW_UPS - followUps} left)`}
              enterKeyHint="send" maxLength={300} aria-label={askMode && msgs.length === 0 ? 'Ask about this hand' : 'Follow-up question'} />
            <button className="btn primary small" style={{ flex: 'none' }} disabled={!draft.trim()}>Ask</button>
          </form>
        ) : <div className="tiny" style={{ marginTop: 8 }}>That’s the follow-up limit for this hand – keeps things quick and cheap.</div>
      )}
      <div className="tiny" style={{ marginTop: 10 }}>AI explanations can be wrong. The app’s answer comes from its built-in charts.</div>
      <div ref={endRef} />
    </>
  );
}

export function ExplainSheet({ onClose, ...p }: ChatProps & { onClose: () => void }) {
  const mode: Mode = p.mode ?? (p.reasoning?.trim() ? 'why' : 'explain');
  return (
    <Sheet title={explainTitle(mode, p.grade)} onClose={onClose}>
      <ExplainChat {...p} mode={mode} />
    </Sheet>
  );
}
