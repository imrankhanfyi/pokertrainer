/**
 * The stakes ladder: start playing for cookies, earn a dollar stake, climb to the
 * $1,000,000 buy-in. Buy-in is always 100 big blinds. Bots get tougher each level.
 * Play money only.
 */
export interface Level { id: number; name: string; unit: 'cookie' | 'dollar'; sb: number; bb: number }

export const LEVELS: Level[] = [
  { id: 0, name: 'Cookie Jar', unit: 'cookie', sb: 1, bb: 2 },
  { id: 1, name: 'Kitchen Table', unit: 'dollar', sb: 1, bb: 2 },
  { id: 2, name: 'Back Room', unit: 'dollar', sb: 5, bb: 10 },
  { id: 3, name: 'Card Club', unit: 'dollar', sb: 25, bb: 50 },
  { id: 4, name: 'Casino Floor', unit: 'dollar', sb: 100, bb: 200 },
  { id: 5, name: 'High Roller Room', unit: 'dollar', sb: 500, bb: 1000 },
  { id: 6, name: 'Penthouse Game', unit: 'dollar', sb: 2500, bb: 5000 },
  { id: 7, name: 'Million-Dollar Table', unit: 'dollar', sb: 5000, bb: 10000 },
];

export const BUY_IN_BB = 100;
export const buyIn = (l: Level) => l.bb * BUY_IN_BB;
export const START_COOKIES = 1000;
/** Cookies needed to earn a dollar stake: at 1,500 you hand in 1,000 cookies for $200. */
export const GRADUATE_AT = 1500;
export const GRADUATE_COOKIES = 1000;
export const DOLLAR_STAKE = 200;

export interface Bankroll { cookies: number; dollars: number }

export const bankFor = (b: Bankroll, l: Level) => (l.unit === 'cookie' ? b.cookies : b.dollars);
export const canSit = (b: Bankroll, l: Level) => bankFor(b, l) >= buyIn(l);

export function money(n: number, unit: Level['unit']): string {
  const v = Math.round(n).toLocaleString('en-US');
  return unit === 'cookie' ? `${v} 🍪` : `$${v}`;
}

/** Between sessions: refill an empty cookie jar, and swap cookies for a dollar stake once you've earned it. */
export function settle(b: Bankroll): { bank: Bankroll; events: string[] } {
  const bank = { ...b };
  const events: string[] = [];
  if (bank.cookies >= GRADUATE_AT && bank.dollars < DOLLAR_STAKE) {
    bank.cookies -= GRADUATE_COOKIES;
    bank.dollars += DOLLAR_STAKE;
    events.push(`You traded ${GRADUATE_COOKIES.toLocaleString('en-US')} cookies for a $${DOLLAR_STAKE} stake – the Kitchen Table is open.`);
  }
  if (bank.cookies < buyIn(LEVELS[0])) {
    bank.cookies = START_COOKIES;
    events.push('The cookie jar has been refilled.');
  }
  return { bank, events };
}
