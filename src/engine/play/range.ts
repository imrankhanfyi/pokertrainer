/**
 * Range tracking: what a bot could be holding, rebuilt by replaying the hand.
 * Every starting hand starts at weight 1; each of the bot's actions multiplies it
 * by the probability the bot's own policy takes that action with that hand.
 * The coach never looks at a bot's real cards.
 */
import type { Card } from '../cards';
import { type Combo, ALL_COMBOS, classify, type Kind } from './handread';
import { type BotSkill, ctxForLogged, probOfLogged } from './bots';
import type { HandState } from './types';

export interface Range { seat: number; w: Float64Array }

export function rangeOf(s: HandState, seat: number, dead: readonly Card[], sk: BotSkill): Range {
  const w = new Float64Array(ALL_COMBOS.length);
  const deadSet = new Set(dead);
  ALL_COMBOS.forEach(({ c }, i) => { w[i] = deadSet.has(c[0]) || deadSet.has(c[1]) ? 0 : 1; });
  const start = Float64Array.from(w);
  s.log.forEach((a, idx) => {
    if (a.seat !== seat || a.kind === 'post') return;
    const ctx = ctxForLogged(s.log, idx, s.blinds.bb);
    for (let i = 0; i < w.length; i++) {
      if (w[i] === 0) continue;
      const { c, hc } = ALL_COMBOS[i];
      if (a.board.includes(c[0]) || a.board.includes(c[1])) { w[i] = 0; continue; }
      w[i] *= probOfLogged(ctx, a, c, sk, hc);
    }
  });
  // Safety net: if the policy can't explain the line (shouldn't happen), fall back to "any two cards".
  if (!w.some((x) => x > 0)) return { seat, w: start };
  return { seat, w };
}

export function* live(r: Range): Generator<{ c: Combo; w: number; i: number }> {
  for (let i = 0; i < r.w.length; i++) if (r.w[i] > 0) yield { c: ALL_COMBOS[i].c, w: r.w[i], i };
}

export function totalWeight(r: Range): number {
  let t = 0;
  for (let i = 0; i < r.w.length; i++) t += r.w[i];
  return t;
}

/** Make-up of a range on a board: share that is strong / medium / draw / weak. */
export function makeup(r: Range, board: Card[]): Record<Kind, number> {
  const out: Record<Kind, number> = { strong: 0, medium: 0, draw: 0, weak: 0 };
  let t = 0;
  for (const { c, w } of live(r)) {
    let k = classify(c, board);
    if (board.length >= 5 && k === 'draw') k = 'weak';
    out[k] += w; t += w;
  }
  if (t > 0) for (const k of Object.keys(out) as Kind[]) out[k] /= t;
  return out;
}
