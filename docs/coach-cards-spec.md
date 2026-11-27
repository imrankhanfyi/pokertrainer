# Play mode – mistake flags and coach cards (spec, draft for review)

Status: **approved 2026-11-27** (the user answered the six open questions; see Decisions). Building on branch `coach-cards`. The engine → UI contract is `src/engine/play/coachCard.ts`. Mockup: `docs/mockups/coach-flag.html` (published privately as an artifact for the user's phone).

This replaces the decisions in `docs/play-spec.md` about where the coach lives ("a panel below the betting area") and what it shows before you act. Everything else in that doc still stands.

## Why
The user's feedback after playing on iPhone (home-screen app), 2026-11-25:
- "visually confusing to use and follow along – I was playing, but not really 'taking in' any of the coach feedback".
- They couldn't see the coach and the table at the same time, so they couldn't compare the two.
- There was too much text to work through, compared with how simple the play itself is.
- What they wanted instead: when they make a mistake, "a little flag comes up and lets me scroll to a clear visual+math explanation of why it was too high and what would have been right", with a set number of error types, each shown in its own way.

## Decisions (from the 2026-11-25 to 2026-11-27 conversation; the user is the source)
| Question | Decision |
|---|---|
| Screen | One screen, no scrolling: seats → felt (board, pot, bets) → your cards → action buttons. The coach panel below the table goes. |
| When the coach speaks | **Only on mistakes.** A mistake pauses the hand and raises a flag. Good and fine decisions get nothing. |
| The flag | Pauses the hand until you act on it. **See why** opens the card. **Skip ✕** or a **swipe down** dismisses it, and both stay ("tapping & skipping felt good"). |
| The card | A bottom sheet over about two-thirds of the screen, with the table still visible above it. Verdict and right play at the top, pictures with one-line captions, and a **"Why is that true?"** section under each figure that shows the working. |
| Amounts | **Plain chip counts** with no currency sign ("500", "1,125"), to save space on a small screen. Applies to the table, the cards and the AI facts. |
| Ask the AI | A question box on **mistake cards only**, using the existing provider and key. |
| Question log | Saved on the phone: question, error type, one-line hand summary, date. **Not** the AI's answer. Shown in Progress as "What I keep asking about", grouped by error type next to the mistake counts, with a **Copy my questions** button (plain text) and inclusion in the backup export. |
| Hermes link | Deferred. On or after 2026-12-11: if the user has copied the log out twice, or wished Hermes had seen it, build the sync (over Tailscale) and a weekly Telegram summary. Otherwise drop it. |

## Mockup test so far
- **Pass rule (set before looking):** after a ~10-second look at a card, can the user say why the move was wrong? **Not reported yet.**
- **What the user said:**
  - The visual design is "heading in the right direction".
  - Tap and swipe both felt good.
  - Their questions were about *why* the numbers are true: how the fold and call rates and the 70% vs 61% are worked out, and why seven useful cards come to only 10%. The "Why is that true?" sections and the filled-in 47-card grid were the answer to that.
- **Lesson for the build:** every figure needs its working one tap away, and that working has to add up exactly (see Acceptance).

## Error types → cards
"Eight cards" was a first guess. The engine actually has about 16 mistake paths across its 6 error types. They group into 6 card templates. Within a template, the paths share a picture and only the words change.

| Template | Mistake paths (engine) | Pictures | Numbers: have / new |
|---|---|---|---|
| **1. Hand choice** (`preflop-hand`) | played a fold hand · folded a playable hand · folded when checking was free | chart with your hand (`ChartAfterMiss`), seat ladder (`preflopWhy`) | have all |
| **2. Raise size before the flop** (`preflop-size`) | too big · too small (`coach.ts:262-272`, ratio to standard outside 0.65–1.9) | "play it 10 times" fold/call tiles at your size vs standard; who calls you (beat you / coin flip / way ahead); win % vs callers | have: `allFold`, `eq`, `bbNeed`, `steal` (first-in only). **New:** fold rate per seat; caller groups with win % per group; a bigger deal count |
| **3. Calling a draw** (`call-draw`) | called without the odds · folded with the odds · raised a weak draw | price slice; 47-card grid filled by win share; need vs have bars; play it 10 times; later-street value | have: slice, need/have, tiles, `ahead.per` shares. **New:** expose every card's share, including those under the 0.2 cutoff; free-card and later-bet values as a picture, not only text |
| **4. Calling with a made hand** (`call-made`) | called while behind · folded while ahead · raised wrongly | what they likely hold (ladder); need vs have; play it 10 times | have all |
| **5. Bet or check** (`bet-check`) | checked when a bet was clearly better · bet when checking was better · folded when checking was free | rough worth of each option (bars); for bluffs, folds needed vs folds expected | have: `worth` per option, bluff bars. **New:** a picture for value bets (who calls and what they hold) |
| **6. Bet or raise size** (`bet-size`, and raise size facing a bet) | too big · too small | worth of each size (bars), with your size and the best size marked | have: `worth` (checked-to only). **New:** too big vs too small isn't recorded after the flop (direction is only in the wording); raise-size-facing-a-bet has no worth values |

Notes:
- Templates 2 and 6 cover re-raises too. Where the bots' response to size isn't modelled (not first in), the card falls back to the standard-size rule and says so.
- **Both verdicts are mistakes** (e.g. wrong hand *and* wrong size): one flag, one card. The decision comes first and the size is a second section.

## Flag behaviour
- **Trigger:** `grade.verdict === 'mistake'` **or** `grade.size?.verdict === 'mistake'`. After the flop with nobody betting, a bad size already lowers the headline to "Fine" (`coach.ts:639`), so the size verdict is the only signal there.
- **Pause:** while a flag or card is open, the bots don't act, tap-to-skip is off, and the action buttons are disabled. Dismissing resumes the hand where it stopped.
- Mistake tallies (`recordDecision`) are unchanged and still feed Progress.

## Chip counts
- Today there are four local `B()` bb formatters in `coach.ts`, plus `fmtBB` (`usePlayTable.ts:19`), plus hard-coded "1bb" in `preflopWhy.ts`.
- Replace them with one formatter that takes chips and returns a plain count (`1,125`). Pass it into `analyse()` and `aiQuestion()`. The coach can't see the stakes level today; it only gets `s.blinds`.
- The AI facts switch to chips as well, with the blinds stated, so the AI's answers match the cards.
- The cookie level works the same way, with no unit shown.

## Ask box and question log
- **Inline chat.** `ExplainSheet` is a modal `Sheet`, so opening it from a card would put a sheet on a sheet. Move its chat body into a component that can render inline in the card, and keep the modal wrapper for the trainer.
- **Question mode.** The existing free-text path is "what I was thinking" (`reasoning`), which isn't a question. Add an `ask` mode: the student's question is the first message, sent with the card's facts.
- **Follow-ups:** keep the existing cap (`MAX_FOLLOW_UPS = 2`, `openai.ts:9`) unless the user wants more.
- **Log entry:** `{ id, at, leak, path, spot, text, sent: false }`.
  - `path` names the mistake path, e.g. `call-draw/called-without-odds`.
  - `spot` is one line, e.g. "9♠8♠ on Q♦J♣3♥, Cal bet 375 into 375".
  - Follow-ups are logged too.
  - `sent` is there so a later Hermes sync only has to send unsent entries.
- **Storage:** add `questions` to `PlayState` and `defaultPlay()`, and validate and cap it (latest 500) in `normalisePlay()` (`storage.ts:115`). Otherwise it's silently dropped on load. Add a backup round-trip test next to the existing one in `tests/gemini.test.ts`.
- **Progress:** "What I keep asking about" counts questions per error type next to the mistake counts, with the latest questions under each. **Copy my questions** copies plain text grouped by error type.

## Engine fixes found during the mockup
1. **Contradictory verdict.**
   - Problem: an on-chart raise reads "Good – you raised to 10bb" while its size is a mistake. The headline only uses `grade.verdict`; the preflop headline is at `coach.ts:278-280`, and facing-bet raises have the same problem.
   - Fix: the headline shows the worse of the two verdicts.
2. **"102% of hands".**
   - Problem: the size note adds the continuing share across all five players.
   - Fix: say it as callers per hand ("about 1 caller per hand at 150; about 1 in 5 hands at 500"). On cards, use the per-seat fold rates and their product.
3. **Sample size.**
   - Problem: caller equity is a 500-deal Monte Carlo, so it shows 73% / 64% where a large run gives 70% / 61%.
   - Fix: compute equity per (your hand, their hand type) pair and cache it, then build group and overall figures from those cached values. Sampling error must be under ±1 point.
4. **Outs cutoff.**
   - Problem: the "win sometimes" list drops cards just under a 0.2 share (the nines in the gutshot spot, at 0.20).
   - Fix: the card's grid shows every card's share.

## Acceptance
- **Arithmetic adds up on the card.**
  - Each headline figure and its "Why is that true?" breakdown come from **one** calculation.
  - Table rows total 100%.
  - Every product or sum shown is computed from the **rounded numbers it displays**, so a reader who multiplies them gets the printed answer.
  - Tiles ("play it 10 times") come from the same number as the text.
  - A unit test per template asserts all of this on generated spots.
- **One screen.** The table view never scrolls on iPhone SE, 15 and Pro Max, in light and dark. Extend `scripts/layout-check.mjs` to assert `scrollHeight <= innerHeight` on the table view, and to open a flag and a card.
- **Existing checks pass:** `npm test`, `npm run build`, `npm run layout`.
- **The user's check:** plays on iPhone and applies the 10-second rule to real cards. The `play-spec.md` 80% verdict check is still owed as well.

## Settled open questions (user, 2026-11-27)
1. **Facts before you act:** behind a small button on the table (opens the coach's `read` steps).
2. **Play blind:** no flags during the hand; when it ends, the cards for its mistakes show in order.
3. **Hand log:** off the table; shown in the end-of-hand summary.
4. **Decisions that weren't mistakes:** not shown, for now.
5. **No AI key:** the question is still logged, with a prompt to add a key in Settings.
6. **10-second rule:** the user said "sounds good". Taken as go-ahead to build; the real check is on built cards on the phone.
