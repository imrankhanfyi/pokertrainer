import { describe, expect, it } from 'vitest';
import { DOLLAR_STAKE, GRADUATE_AT, GRADUATE_COOKIES, START_COOKIES, settle } from '../src/engine/play/stakes';

describe('settle', () => {
  it('graduates at 1,500', () => expect(GRADUATE_AT).toBe(1500));
  it('does not trade at 1,499', () => {
    const { bank, events } = settle({ cookies: 1499, dollars: 0 });
    expect(bank).toEqual({ cookies: 1499, dollars: 0 });
    expect(events).toEqual([]);
  });
  it('trades at 1,500', () => {
    const { bank, events } = settle({ cookies: 1500, dollars: 0 });
    expect(bank).toEqual({ cookies: 1500 - GRADUATE_COOKIES, dollars: DOLLAR_STAKE });
    expect(bank.cookies).toBe(500);
    expect(events).toHaveLength(1);
  });
  it('does not trade again while holding a stake', () => {
    expect(settle({ cookies: 1800, dollars: 200 }).bank).toEqual({ cookies: 1800, dollars: 200 });
  });
  it('refills an empty jar', () => {
    const { bank, events } = settle({ cookies: 50, dollars: 0 });
    expect(bank.cookies).toBe(START_COOKIES);
    expect(events).toEqual(['The cookie jar has been refilled.']);
  });
});
