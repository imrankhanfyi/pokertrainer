/**
 * Play mode – shared types for the live 6-handed cash game.
 *
 * Amounts are integer chips. The big blind is `blinds.bb` chips (e.g. 2 at the
 * cookie table, 10,000 at the top table); the coach converts to bb for display.
 * Seats are 0..5. Seat 0 is always the hero.
 */
import type { Card } from '../cards';
import type { Pos } from '../../data/positions';

export type Street = 'preflop' | 'flop' | 'turn' | 'river';
export type ActionKind = 'fold' | 'check' | 'call' | 'bet' | 'raise';

/** What a player chooses. For bet/raise, `to` is the player's TOTAL chips in front of them this street after the action. */
export interface Action { kind: ActionKind; to?: number }

export interface PlayerState {
  seat: number;
  name: string;
  isHero: boolean;
  /** Chips behind (not yet committed). */
  stack: number;
  hole: [Card, Card];
  folded: boolean;
  allIn: boolean;
  /** Chips put in on the current street. */
  streetIn: number;
  /** Chips put in over the whole hand (for side pots). */
  handIn: number;
  /** Has acted since the last bet/raise on this street (needed to know when a street is over). */
  acted: boolean;
}

export interface LoggedAction {
  seat: number;
  pos: Pos;
  street: Street;
  kind: ActionKind | 'post';
  /** Chips this action added. */
  added: number;
  /** Player's street total after the action. */
  to: number;
  /** Pot (all streets, everything in front of everyone) just before this action. */
  potBefore: number;
  /** Amount this player had to call just before acting. */
  toCallBefore: number;
  /** Board at the time of the action. */
  board: Card[];
  allIn: boolean;
}

export interface PotResult {
  amount: number;
  /** Seats eligible for this pot. */
  eligible: number[];
  winners: number[];
}

export interface HandResult {
  /** Net chips won (+) or lost (−) this hand, per seat. */
  net: number[];
  pots: PotResult[];
  /** True if cards were shown down (more than one player reached the end). */
  showdown: boolean;
  /** Seats whose cards are shown, with their best-hand name (e.g. "Two pair"). */
  shown: { seat: number; handName: string }[];
}

export interface HandState {
  handNo: number;
  blinds: { sb: number; bb: number };
  /** Seat with the dealer button. */
  button: number;
  players: PlayerState[];
  /** Seat → position name for this hand. */
  pos: Pos[];
  street: Street;
  board: Card[];
  /** Remaining deck (top = index 0). */
  deck: Card[];
  /** Highest streetIn this street. */
  currentBet: number;
  /** Size of the last full bet/raise increment this street (min-raise rule). Starts at bb. */
  lastRaise: number;
  /** Seat to act, or null when the hand is over. */
  toAct: number | null;
  log: LoggedAction[];
  result: HandResult | null;
}

export interface Legal {
  canFold: boolean;
  canCheck: boolean;
  /** Chips needed to call (0 if checking is possible). Capped at the stack. */
  toCall: number;
  canBetOrRaise: boolean;
  /** 'bet' when nobody has bet this street, else 'raise'. */
  raiseKind: 'bet' | 'raise';
  /** Smallest legal `to` for a bet/raise (or all-in if the stack is shorter). */
  minTo: number;
  /** Largest legal `to` (all-in: streetIn + stack). */
  maxTo: number;
}
