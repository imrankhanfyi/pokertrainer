import { useEffect, useRef, type ReactNode, type PointerEvent as RPointerEvent } from 'react';
import type { CoachCard } from '../engine/play/coachCard';

/** Swipe down on the element to dismiss. Moves `target` while dragging (touch-action must be none on `el`). */
function useSwipeDown(onDismiss: () => void, base = '') {
  const target = useRef<HTMLDivElement>(null);
  const st = useRef<{ y0: number; dy: number } | null>(null);
  const move = (dy: number, anim: boolean) => {
    const t = target.current;
    if (!t) return;
    t.style.transition = anim ? '' : 'none';
    t.style.transform = `${base} translateY(${dy}px)`;
  };
  return {
    target,
    handlers: {
      onPointerDown: (e: RPointerEvent) => {
        if ((e.target as HTMLElement).closest('button')) return;
        st.current = { y0: e.clientY, dy: 0 };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      },
      onPointerMove: (e: RPointerEvent) => {
        if (!st.current) return;
        st.current.dy = Math.max(0, e.clientY - st.current.y0);
        move(st.current.dy, false);
      },
      onPointerUp: () => {
        if (!st.current) return;
        const { dy } = st.current;
        st.current = null;
        if (dy > 80) onDismiss(); else move(0, true);
      },
      onPointerCancel: () => { st.current = null; move(0, true); },
    },
  };
}

function useEscape(fn: () => void) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && fn();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [fn]);
}

/** The pause flag: red top edge, "Hand paused", the mistake in one line, "See why" and "Skip". */
export function CoachFlag({ card, onOpen, onSkip }: { card: CoachCard; onOpen: () => void; onSkip: () => void }) {
  const sw = useSwipeDown(onSkip, 'translateX(-50%)');
  const open = useRef<HTMLButtonElement>(null);
  useEffect(() => open.current?.focus(), []);
  useEscape(onSkip);
  return (
    <>
      <div className="cc-scrim" />
      <div className="cc-flag" ref={sw.target} role="dialog" aria-label="Mistake flag" {...sw.handlers}>
        <div className="cc-paused">Hand paused</div>
        <h2>⚑ {card.flag.title}</h2>
        <p>{card.flag.sub}</p>
        <div className="cc-flag-row">
          <button className="cc-btn primary" ref={open} onClick={onOpen}>See why</button>
          <button className="cc-btn" onClick={onSkip} aria-label="Skip and keep playing">Skip ✕</button>
        </div>
        <div className="cc-swipe-note">or swipe down to skip</div>
      </div>
    </>
  );
}

/** Bottom sheet over about two thirds of the screen. No scrim: the table stays visible above it. */
export function CoachSheet({ head, strip, onClose, children }: { head: ReactNode; strip?: ReactNode; onClose: () => void; children: ReactNode }) {
  const sw = useSwipeDown(onClose);
  const body = useRef<HTMLDivElement>(null);
  useEscape(onClose);
  useEffect(() => { body.current?.scrollTo?.(0, 0); }, [head]);
  return (
    <div className="cc-sheet" ref={sw.target} role="dialog" aria-label="Why that was a mistake">
      <div className="cc-sheet-head" {...sw.handlers}>
        <div className="cc-grabber" />
        <div className="cc-sheet-title">
          <div className="cc-sheet-h">{head}</div>
          <button className="cc-x" onClick={onClose} aria-label="Close and keep playing">✕</button>
        </div>
        {strip}
      </div>
      <div className="cc-sheet-body" ref={body}>{children}</div>
    </div>
  );
}
