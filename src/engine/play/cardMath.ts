/**
 * Display arithmetic for coach cards. The rule: every printed result is computed from the
 * PRINTED (rounded) inputs, so a reader who redoes the sum gets the printed answer.
 */
import { chips } from './coachCard';
import type { Tile } from './coachCard';

/** Parse a printed number: "1,125" → 1125, "−0.5" → -0.5. */
export const num = (printed: string): number => Number(printed.replace(/,/g, '').replace(/−/g, '-'));

/** Print with `dp` decimals; dp = 0 prints a chip count with thousands commas. Negative numbers use "−". */
export function fmt(x: number, dp: number): string {
  const r = dp === 0 ? Math.round(x) : Math.round(x * 10 ** dp) / 10 ** dp;
  const body = dp === 0 ? chips(Math.abs(r)) : Math.abs(r).toFixed(dp);
  return r < 0 && Number(body.replace(/,/g, '')) !== 0 ? `−${body}` : body;
}
/** A probability printed to 2 dp, e.g. 0.8234 → "0.82". */
export const p2 = (x: number) => fmt(x, 2);
/** Printed 2-dp probability → whole percent string, e.g. "0.61" → "61%". */
/** "34%". A rate that is not 0 or 1 never prints as 0% or 100% (shown as "<1%" / ">99%"). */
export const pctOf = (printed: string) => {
  const v = num(printed), r = Math.round(v * 100);
  return r >= 100 && v < 1 ? '>99%' : r <= 0 && v > 0 ? '<1%' : `${r}%`;
};
/** Probability to 2 dp, but never "1.00" or "0.00" unless it is exactly 1 or 0 (then 3 dp, capped at 0.999 / 0.001). */
export const prob = (x: number): string => {
  const s = fmt(x, 2);
  if (x < 1 && s === '1.00') return fmt(x, 3) === '1.000' ? '0.999' : fmt(x, 3);
  if (x > 0 && s === '0.00') return fmt(x, 3) === '0.000' ? '0.001' : fmt(x, 3);
  return s;
};

/** Largest-remainder rounding: non-negative weights → integers that total exactly `total` (all zeros if no weight). */
export function roundShares(weights: number[], total = 100): number[] {
  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (Math.max(0, w) / sum) * total);
  const out = raw.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; left > 0; k++, left--) out[order[k % order.length].i]++;
  return out;
}

export interface Term { sign?: 1 | -1; factors: string[] }
export interface MathResult { line: string; value: number; printed: string }

/**
 * One worked line: Σ ± Πfactors, from printed factors, rounded to `dp`.
 * Format: "[label: ]a × b + c × d ≈ r[ → tail]" ("=" when exact). Tests re-evaluate these lines.
 */
export function sumLine(terms: Term[], dp: number, opts: { label?: string; tail?: (printed: string) => string } = {}): MathResult {
  let value = 0;
  const parts = terms.map((t, i) => {
    const v = t.factors.reduce((a, f) => a * num(f), 1);
    value += (t.sign ?? 1) * v;
    const body = t.factors.join(' × ');
    return i === 0 ? (t.sign === -1 ? `−${body}` : body) : `${t.sign === -1 ? '−' : '+'} ${body}`;
  });
  const printed = fmt(value, dp);
  const exact = Math.abs(num(printed) - value) < 1e-9;
  const tail = opts.tail ? ` → ${opts.tail(printed)}` : '';
  return { line: `${opts.label ? `${opts.label}: ` : ''}${parts.join(' ')} ${exact ? '=' : '≈'} ${printed}${tail}`, value: num(printed), printed };
}
export const productLine = (factors: string[], dp: number, opts: Parameters<typeof sumLine>[2] = {}) => sumLine([{ factors }], dp, opts);
/** "a ÷ b ≈ r". */
export function divLine(a: string, b: string, dp: number, opts: Parameters<typeof sumLine>[2] = {}): MathResult {
  const value = num(b) ? num(a) / num(b) : 0;
  const printed = fmt(value, dp);
  const exact = Math.abs(num(printed) - value) < 1e-9;
  const tail = opts.tail ? ` → ${opts.tail(printed)}` : '';
  return { line: `${opts.label ? `${opts.label}: ` : ''}${a} ÷ ${b} ${exact ? '=' : '≈'} ${printed}${tail}`, value: num(printed), printed };
}

/** Tiles out of 10 from a printed probability: round half up on the printed hundredths. */
export const tens = (printedProb: string): number => Math.min(10, Math.max(0, Math.floor((Math.round(num(printedProb) * 100) + 5) / 10)));
export function tileRow(n: number, yes: Tile, no: Tile): Tile[] { return Array.from({ length: 10 }, (_, i) => (i < n ? yes : no)); }
/** "about 4 times in 10" for the same n the tiles show. */
export function timesIn10(n: number): string {
  if (n <= 0) return 'almost never';
  if (n >= 10) return 'almost every time';
  return `about ${n} time${n === 1 ? '' : 's'} in 10`;
}
/** Signed chip text: +55 / −263. */
export const signed = (printed: string) => (printed.startsWith('−') ? printed : `+${printed}`);
