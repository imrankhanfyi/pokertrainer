import { expect, it } from 'vitest';
import { skillFor } from '../src/engine/play/bots';
import { analyse } from '../src/engine/play/coach';
import { clearEquityCache } from '../src/engine/play/equity';
import { act, heroCallsUtgOpen, rigged } from './playHelpers';

/**
 * Speed of building a card (spec: keep analyse() fast). Its own file, so no earlier test has
 * warmed the equity cache. Typical is ~100–140 ms locally; the assertion is 1,000 ms so a slow
 * GitHub runner can't block a deploy. Watch the logged timings rather than the assertion.
 */
it('a preflop size card (QQ raised to 10 big blinds) builds well under a second from a cold cache (logged)', () => {
  clearEquityCache();
  const s = rigged(3, { 0: 'Qc Qd' }, '');
  const t0 = performance.now();
  const g = analyse(s, skillFor(3)).grade({ kind: 'raise', to: 20 });
  const ms = performance.now() - t0;
  expect(g.card?.path).toBe('preflop-size/too-big');
  console.log(`preflop size card, cold: ${ms.toFixed(0)} ms`);
  expect(ms).toBeLessThan(1000);
  // Warm: the same spot again is near-instant.
  const t1 = performance.now();
  analyse(s, skillFor(3)).grade({ kind: 'raise', to: 20 });
  console.log(`preflop size card, warm: ${(performance.now() - t1).toFixed(0)} ms`);
});

it('a draw card builds well under a second (logged)', () => {
  let s = heroCallsUtgOpen('9s 8s', 'Ad Qc', 'Qd Jc 3h 2s 2d');
  s = act(s, 3, { kind: 'bet', to: 15 });
  const t0 = performance.now();
  const g = analyse(s, skillFor(3)).grade({ kind: 'call' });
  const ms = performance.now() - t0;
  console.log(`draw card: ${ms.toFixed(0)} ms`);
  expect(g.card?.path).toBe('call-draw/called-without-odds');
  expect(ms).toBeLessThan(1000);
});
