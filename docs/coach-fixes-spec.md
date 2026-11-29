# Coach fixes – spec (2026-11-28)

Source: the user's phone test of the coach-cards build (2026-11-27) plus a three-agent red team (preflop, postflop maths, bot realism). Decisions below were made with the user in conversation on 2026-11-27/28.

## Contents
1. Decisions (line 11)
2. Work packages (line 21; WP1 24, WP2 29, WP3 35, WP4 42, WP5 54, WP6 68, WP7 77, WP8 86)
3. Acceptance probes – committed before implementation (line 95)
4. Roadmap – deliberately NOT in this round (line 118)

## 1. Decisions
- **Graduation:** target 2,000 → **1,500** cookies; the trade stays automatic (1,000 cookies → $200) when the lobby opens. Add a **progress bar in the lobby only** (not at the table) showing cookies toward 1,500 while the Kitchen Table is locked.
- **Mistake vs close call:** small EV gaps grade as a **close call** (verdict `ok`, no pause). Only a real loss is a `mistake` (pauses the hand). Definition below in WP3.
- **Bots stay as they are**, except the lowest levels become **calling stations** (play too many hands, call too much, rarely bluff). Realistic bots at all levels are roadmap.
- **The coach teaches real poker, not exploits of today's bots.** Where the two differ (e.g. bots over-fold to 3-bets), the coach follows standard ranges.
- The `home6` charts in `src/data/ranges/index.ts` are read by the bots (`bots.ts:123,152,156,171`) and by the drills. **Do not edit them.** The coach gets its own Play-only chart layer.
- All 7 remaining screen points (§2 WP5) are in scope. Screen point "two pot numbers" was retracted: 20 is the pot before the call and 7/27 = 26% is consistent.
- The user's 80%-verdict probe (docs/play-spec.md) is deferred until after these fixes.
- **2026-11-28 follow-up (WP7, user's second phone test):** small preflop calls were punished like big ones. The user set the line at **3 big blinds or 10% of the pot, whichever is bigger**, for "losing on average"; cheap off-chart plays still count as close calls (tallied, no pause) so the charts are still taught (Claude's recommendation, user said "whatever you recommend").

## 2. Work packages
Red-team IDs (A1…, B1…) refer to the findings list kept in the session scratchpad; each item below restates what's needed.

### WP1 – Graduation (stakes.ts, Play.tsx lobby)
- `GRADUATE_AT = 1500`. Update the lobby hint text.
- Lobby progress bar: cookies / 1,500, shown while `dollars < buyIn(LEVELS[1])`. Accessible label. Works in light/dark and on iPhone SE width.
- Update/add tests in tests/ for `settle()` at 1,499 / 1,500.

### WP2 – Low-level bots become calling stations (bots.ts, range.ts)
- Fix the "loose" bug (B4, `bots.ts:160-164`): extra hands must come from just *below the chart edge* (nearest hands, e.g. ATo, KJo, 55 before J3o), as the comment at :160 says.
- Retune `skillFor` so levels 0–1 are loose-passive stations: more hands played, more calling, fewer bluffs. Level 7 unchanged; levels in between interpolate.
- Fix the forced-all-in replay bug (A23: `bots.ts:284` turns a raise into a call when the bot can't raise, but `probOfLogged` at :243 weights the call by the call share only). Coach replay must stay exact (range.ts).
- Every decision stays a probability distribution.

### WP3 – Close-call thresholds (coach.ts)
A wrong choice is a `mistake` only when it loses at least **max(1 bb, 10% of the pot before the decision)** versus the best option, by the coach's own EV estimate; otherwise `ok`.
- Bet-or-check (`checkedTo`, margin today `0.03*pot`, coach.ts:715-733).
- Call/fold/raise facing a bet (`facingBet`; call margin today 2% of the final pot).
- Two options that display the same rounded number must never be graded differently with one of them `mistake`.
- Preflop chart verdicts keep their neighbour-based close logic (src/engine/preflop.ts:76-82), plus WP4 changes.

### WP4 – Preflop coach fixes (new Play-only charts + coach.ts preflop section 192-394 + preflopWhy.ts)
- **A1 opener-aware defence:** new chart layer (e.g. `src/data/ranges/playDefence.ts`) keyed by hero seat AND opener seat, from standard 6-max practice adjusted for 3 bb opens. Rough targets: BB defends ~20% vs UTG, ~28% vs HJ, ~35% vs CO, ~45% vs BTN/SB; BTN vs CO call+3-bet ~20%; SB vs CO/BTN mostly 3-bet-or-fold (~12–15%). Off-chart 3-bets of reasonable hands must be able to grade `ok`, not always `mistake`.
- **A2 small blind:** folded to SB → raising the raise range is good; completing for 1 is good with a wider playable range, folding junk is good. Behind limpers → complete with most playable hands (price is ~10–15%).
- **A3 iso over one limper:** the iso-raise range must not be tighter than the open range from the same seat.
- **A4 BB over an SB limp:** raising a reasonable value/iso range is good, checking is good.
- **A13 4-bets:** a bot 4-bet (two+ raises before hero, hero already raised) is its own situation: continue only with a narrow range (QQ+/AK, JJ fold) per the bot's actual 4-bet range.
- **A14 cold-calling a 3-bet:** hero never raised → don't use a ratio vs `myLastTo=0`; use a tight cold-call/4-bet range; fix the "This one is 3×" text.
- **A16:** calling all-in when raising isn't legal (or a call puts hero all-in) must never be graded against "raise"; grade call vs fold only.
- **A18:** jamming is fine up to ~35 bb effective (today 25 bb, coach.ts:306).
- **A19:** extra callers of an open widen hero's calling range (pot odds + implied odds), e.g. 76s on the BTN vs open + 2 callers is not a mistake.
- Fix false text: "Home-game raisers usually have it" (index.ts:107 note — override in the Play layer, don't edit home6), "rarely raise with junk" (preflopWhy.ts:174).

### WP5 – Postflop coach fixes (coach.ts 395-814, equity.ts, cardMath.ts)
Too cautious:
- **A5 multiway bet EV:** `eqIfCalled` must reflect the players who actually call, not the product over all opponents (coach.ts:703,706).
- **A6 raises with draws:** raise verdicts get an EV with fold equity (fold share × pot + called share × (equity × final pot − cost)), not a rule.
- **A7 semi-bluff bets:** credit draws for later streets (equity to the river, or the same free-card/implied model `facingBet` already uses), so A♦7♦ on T♦Q♦3♠ is not a "pure bluff".
- **A8 pair + draw:** gets the same later-street credit as a naked draw (`drawing = !own`, coach.ts:408).
- **A10:** free-card estimate uses the bettor's real preflop role and the right board (coach.ts:427).
Too loose:
- **A11 short stacks:** pot odds count only chips hero can win (cap the bettor's contribution at hero's stack); no free-card/implied credit when hero has nothing behind.
- **A12 multiway facing a bet:** equity against the bettor AND the players still to act/already called, not the bettor only (coach.ts:401,509).
- **A17 all-in mode:** when no one has chips behind after the call, use equity to the river and no free-card/implied credit.
Minor: A20 (bot raises counted as calls in bet EV, coach.ts:687 vs 697), A21 ("nothing made" credit differs, coach.ts:679 vs 127), A22 (bot call price short by C, coach.ts:441,549), A24 ("play it N times" tiles can contradict the verdict, coach.ts:518).
Rule: every number shown on a card must be reproducible from the arithmetic the card shows.

### WP6 – Screens (coachCards.ts, CoachCardView / sheet UI, Play.tsx)
1. Formula walls: show at most one short equation line per section; the full working moves behind a second "Show the working" disclosure.
2. Verdict contradicting the numbers — covered by WP3; also never show a "best" badge on an option whose rounded worth ties the student's option without saying "close".
3. "A 3 bet needs…" → "A bet of 3 needs…" (anywhere a chip amount precedes "bet"/"raise").
4. Tag vs content: the category tag must match the reason (e.g. no "Calling with a made hand" when the hand is really calling as a draw or for price).
5. Duplicated text: the "Right play" box must not repeat the rule paragraph verbatim; the "Where X sits on the chart" heading must show the chart (or be renamed).
6. Jargon: replace "'Win' looks one card ahead…" with plain wording ("your chance to be ahead after the next card").
7. Space: while the coach sheet is open, hero's cards and the board stay visible (sticky mini-summary in the sheet header or a shorter felt).

### WP7 – The price matters (2026-11-28; coach.ts `cheapClose`, playCharts.ts `chartEdge`, tests/coach-small-stakes.test.ts)
Cause: preflop verdicts were chart squares only (price never entered; WP3 had kept preflop on neighbour logic), and the postflop floor was 1 big blind.
- Postflop: `closeCall` = max(3 bb, 10% of the pot before the decision).
- Preflop, a choice the chart doesn't play is a close call when it is cheap: playing a folding hand for ≤1 bb (or ≤3 bb at the chart's edge – the hand or a comparable neighbour plays; raises need a raising neighbour); folding a hand the chart only calls for ≤3 bb; folding or limping a non-premium hand (outside the top 5%) for ≤1 bb; calling instead of raising with the weakest raising hands, or raising instead of calling next to raising hands (≤3 bb). Folding when you can check, limping/folding premiums, and anything over 3 bb keep the old rules.
- Facing one raise, a folding hand next to hands that play may call or re-raise as a close call (KTs next to KJs/ATs).
- SB vs HJ raise chart: AQo added to the re-raises (it was folding).
- Text: "facing a raise to 8" (was "8 to play"); the "check" reason names a draw ("with a … draw a bet is a semi-bluff, but…") instead of calling it a bluff.
- Probe (1,500 simulated hands, hero = level-2 bot, Cookie Jar opponents, seed 20261128), pass rule committed before the run: no preflop pause at ≤1 bb except premiums; the screenshot spots become close calls; free-check folds, premium limps/folds, >10 bb spots and big river calls stay mistakes. Result: pauses 284 → 134; preflop pauses at ≤1 bb 77 → 0, at (1,3] bb 22 → 20, (3,10] 24 → 23; postflop pauses with >10 bb at stake 21 → 20. Passed.

### WP8 – Several players at once, size rule, reading wording, tap to deal (2026-11-29; equity.ts `runShares`/`jointOf`, coach.ts, coachCards.ts, Play.tsx, tests/coach-multiway.test.ts)
User's third phone test: "too cautious with 2–3 players left", "why a big re-raise?", "how does the coach know their hands?", plus tap the table for the next hand.
- Calibration probe first (2,000 hands each at Kitchen Table and Cookie Jar, hero = level-2 bot, seed 20261129; the coach's estimate vs the bots' REAL cards, which only the probe sees). Rules set before the run: the range read counts as honest if within ±4 points of real; the multiway maths needs fixing if it is ≥3 points low with 2+ players. Result: the range read is honest (facing a bet within 2.1 points everywhere; folds the coach backed won 9% of the time). The multiway maths was low (product of single chances: −2.2 to −3.2 points with two opponents, −3.6 to −5.5 with three or more).
- Fix: Bet/Check and "your chance when called" use the joint chance – per runout, the product of your shares against each player, averaged (`jointOf`); runouts no combo fits are skipped. Re-run (rule: within 1 point): −0.2 to +0.5 everywhere except three or more players checked to you, +1.1 at both levels (likely card clashes between opponents, ignored). Verdicts changed: 8 of 1,040 postflop decisions. The facing-a-bet path already multiplied per next card, so it was nearly unbiased and is unchanged.
- Bet/Check card: multiway "Why" shows each single chance and the joint one in words (no "a × b" line, since it isn't a product any more).
- Preflop size: a mistake only under half or over double the standard (was outside 0.65–1.9); in between is a close call. A small re-raise now explains the raiser's price to call (e.g. 19% at 12 vs 36% at 30) and that ace-king wins 65% / 48% / 39% against 1 / 2 / 3 random hands (measured, 60,000 deals each).
- "What X likely has": the caption says the coach can't see the cards, and "Why" explains the read (every hand starts in, each action keeps hands in proportion to how often they'd do it).
- Tap the table at the end of a hand to deal the next one (same as "Next hand"; not when busted or leaving). It arms 0.7 s after the hand ends, so a tap skipping the bots can't skip the result. Layout check: 6 of 6 runs.

## 3. Acceptance probes (committed before implementation)
Run through `analyse()`/`grade()` with tests/playHelpers.ts. Each becomes a test in tests/.
| # | Spot | Required |
|---|---|---|
| P1 | Flop, first to act, A♦7♦ on T♦Q♦3♠, pot 6, ½-pot bet when check is marginally best | not `mistake` |
| P2 | 3-way, 9♠8♠ on T♠9♦3♣, pot 19, checked to | betting not `mistake` |
| P3 | Hero 34 behind with 6♠6♥ on K♣9♥4♦, bot shoves 194 | fold `good`, call `mistake` |
| P4 | BB bets 10, UTG calls, hero J♠T♠ on Q♣T♥4♦ | call not `good` |
| P5 | A♥K♥ on 9♥5♥2♣ facing a 25 bb shove | call `good` |
| P6 | Facing a flop bet with the nut flush draw, raise | not `mistake` |
| P7 | BB A8o vs BTN 3 bb open, folded to BTN | call `good` |
| P8 | BB 72o vs UTG open | fold `good` |
| P9 | SB K9o completing behind one limper; SB Q8o completing when folded to | neither `mistake` |
| P10 | Hero opened, bot 4-bets: JJ | fold `good`, call `mistake` |
| P11 | AA, calling an all-in when raising isn't legal | call `good` |
| P12 | Hero CO, UTG opens, HJ 3-bets to 5×: AQs | fold `good` |
| P13 | BTN, one UTG limper, KJo iso-raise | `good` |
| P14 | Any spot where the student's option and the best option show the same rounded worth | not `mistake` |
Bots (WP2), measured by a simulation of ≥5,000 hands:
- Cookie Jar (level 0): VPIP 35–45%, fold to a flop bet ≤35% (before: 23%, 49%).
- Level 7: VPIP/PFR/fold-to-bet within ±2 points of before (it must not change).
- Range replay: the bot's actual hand never has zero weight; replay matches the policy in every sampled decision.

## 4. Roadmap (not this round)
- Realistic bots at every level: bluff on later streets, defend vs 3-bets (today 74–84% fold vs CO/BTN opens), fold strong hands on scary boards, react to position and stack depth; make the ladder tougher at the top (today level 7 over-folds: 65% to flop bets vs 49% at level 0).
- A 10 bb bot open is exactly AA/KK today (bots.ts:158,261) – goes away with realistic sizing.
- Coach's read of bot calling ranges runs ~3 points too strong (likely card removal).
- How bots react to the size of a re-raise (today the size card uses the standard-size rule; the card says so).
- Out-of-position check realisation (evCheck = eqAll·pot) – inferred, needs a probe first.
