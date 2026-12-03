/**
 * The contract between the coach engine and the mistake card UI (spec: docs/coach-cards-spec.md).
 *
 * The engine builds a `CoachCard` for every mistake. The UI only renders it: it never does
 * arithmetic. Every number on a card is already a display string, and every visual carries
 * the rounded values it draws, so the text, the picture and the "Why is that true?" working
 * all come from one calculation.
 */
import type { Card } from '../cards';
import type { Question } from '../scenarios/types';
import type { Leak } from './coach';

export type CardTemplate = 'hand-choice' | 'preflop-size' | 'draw' | 'made' | 'bet-check' | 'bet-size';

/**
 * Mistake paths, as `<leak>/<what happened>`. Logged with each question, so keep them stable.
 * Current set (spec table): preflop-hand/{played-fold-hand,folded-playable,folded-free-check},
 * preflop-size/{too-big,too-small}, call-draw/{called-without-odds,folded-with-odds,raised-weak-draw},
 * call-made/{called-behind,folded-ahead,raised-wrongly}, bet-check/{checked-missed-bet,bet-should-check,folded-free-check},
 * preflop-hand/played-wrong-way (added in the build: right hand, wrong action – e.g. a limp where the chart raises),
 * bet-size/{too-big,too-small}.
 */
export type MistakePath = `${Leak}/${string}`;

/** Plain chip count: 1125 → "1,125". The single formatter for the table, the cards and the AI facts. */
export const chips = (n: number): string => Math.round(n).toLocaleString('en-US');

/** Text with **bold** spans (rendered by the existing <Rich>). */
export type Rich = string;

export type WhyBlock =
  | { kind: 'p'; text: Rich }
  /** `num` lists column indexes to right-align. `shares` lists the percent columns that are shares of a whole: each totals exactly 100. */
  | { kind: 'table'; head: string[]; rows: string[][]; num?: number[]; shares?: number[] }
  /** Worked arithmetic, one line each, e.g. "0.82 × 0.82 × 0.89 ≈ 0.60 → about 6 times in 10". Built from the displayed (rounded) inputs. */
  | { kind: 'math'; lines: string[] }
  /** Small print, e.g. a stated model rule. */
  | { kind: 'fine'; text: Rich };

export type Tile = 'F' | 'C' | 'W' | 'L';
export type Tone = 'beat' | 'flip' | 'ahead';

export type CardVisual =
  /** Rows of 10 "play it 10 times" tiles (or, with `grid`, one 10×10 block for "play it 100 times"). Tile counts come from the same rounded number the caption uses. */
  | { kind: 'tiles'; rows: { label: string; tiles: Tile[]; bad?: boolean }[]; legend: { tile: Tile; text: string }[];
      /** "Play it 100 times": 10 unlabelled rows of 10 drawn as one block (labels are ''). */
      grid?: boolean }
  /** Stacked 100% bars (who calls you). Parts in each row total exactly 100. */
  | { kind: 'stack'; rows: { label: string; bad?: boolean; parts: { tone: Tone; pct: number; label?: string }[] }[] }
  /** Every unseen card, filled by how often it wins (0–1, already rounded to 2 dp). Ordered: best first. */
  | { kind: 'deck'; cells: { card: Card; fill: number; tone: 'win' | 'part' | 'none' }[]; legend: { tone: 'win' | 'part' | 'none'; text: string }[] }
  /** Your call as a slice of the final pot. `pct` = round(mine / (mine + rest) × 100). */
  | { kind: 'slice'; mine: number; rest: number; mineLabel: string; restLabel: string; pct: number }
  /** Horizontal 0–100 bars, e.g. need vs have, or win % vs callers. */
  | { kind: 'bars'; rows: { label: string; pct: number; text: string; bad?: boolean }[] }
  /** Rough worth of each option in chips (bet-or-check, bet sizes). `mine` = what you did, `best` = the expert's pick. */
  | { kind: 'worth'; rows: { label: string; value: number; text: string; mine?: boolean; best?: boolean }[] }
  /** Existing ladder rows (seat ladder, what they likely hold). */
  | { kind: 'ladder'; rows: { label: string; pct: number; show?: string; mine?: boolean }[]; caption?: string }
  /** The preflop chart with your hand marked (existing ChartAfterMiss). */
  | { kind: 'chart'; chart: NonNullable<Question['chart']> }
  /** Small playing cards, e.g. the outs. */
  | { kind: 'cards'; groups: { label: string; cards: Card[] }[] };

export interface CardSection {
  heading: string;
  visual?: CardVisual;
  caption: Rich;
  why?: WhyBlock[];
}

export interface CoachCard {
  template: CardTemplate;
  leak: Leak;
  path: MistakePath;
  /** The flag shown while the hand is paused. */
  flag: { title: string; sub: string };
  /** Chip on the card, e.g. "Mistake · Calling with a draw". */
  chip: string;
  /** Card headline, e.g. "You called. The right play was to fold." */
  title: string;
  /** Your cards, the board, and one line of context ("First to act · blinds 25/50"). */
  sit: { hole: Card[]; board: Card[]; text: string; /** Pot when you decided, for the sheet header. */ pot?: number };
  /** "Your seat": where you sat and what it meant for this decision (docs/position-cue-spec.md). */
  seat?: { facts: string; meaning?: string };
  sections: CardSection[];
  /** The right play, e.g. "**Right play: fold.** A gutshot can't pay a pot-sized bet." */
  right: Rich;
  /** Optional closing note, e.g. "You chose to play the hand – that part was right. Only the size was off." */
  note?: Rich;
  /** When the size was also a mistake, its own card (template preflop-size or bet-size), shown as a second part. */
  size?: CoachCard;
  /** One line for the question log, e.g. "9♠8♠ on Q♦J♣3♥, Cal bet 375 into 375". */
  spot: string;
}
