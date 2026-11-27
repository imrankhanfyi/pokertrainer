import { expect, it } from 'vitest';
import { skillFor } from '../src/engine/play/bots';
import { analyse } from '../src/engine/play/coach';
import { clearEquityCache } from '../src/engine/play/equity';
import { act, heroCallsUtgOpen, rigged } from './playHelpers';

/**
 * Speed budget for building a card (spec: keep analyse() fast). Its own file, so no earlier
 * test has warmed the equity cache. The budget is generous (CI machines vary); typical is ~100 ms.
 */
it('a preflop size card (QQ raised to 10 big blinds) builds in under 250 ms from a cold cache', () => {
  clearEquityCache();
  const s = rigged(3, { 0: 'Qc Qd' }, '');
  const t0 = performance.now();
  const g = analyse(s, skillFor(3)).grade({ kind: 'raise', to: 20 });
  const ms = performance.now() - t0;
  expect(g.card?.path).toBe('preflop-size/too-big');
  console.log(`preflop size card, cold: ${ms.toFixed(0)} ms`);
  expect(ms).toBeLessThan(250);
  // Warm: the same spot again is near-instant.
  const t1 = performance.now();
  analyse(s, skillFor(3)).grade({ kind: 'raise', to: 20 });
  console.log(`preflop size card, warm: ${(performance.now() - t1).toFixed(0)} ms`);
});

it('a draw card builds in under 250 ms', () => {
  let s = heroCallsUtgOpen('9s 8s', 'Ad Qc', 'Qd Jc 3h 2s 2d');
  s = act(s, 3, { kind: 'bet', to: 15 });
  const t0 = performance.now();
  const g = analyse(s, skillFor(3)).grade({ kind: 'call' });
  const ms = performance.now() - t0;
  console.log(`draw card: ${ms.toFixed(0)} ms`);
  expect(g.card?.path).toBe('call-draw/called-without-odds');
  expect(ms).toBeLessThan(250);
});
