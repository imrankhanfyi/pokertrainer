# Changelog

## 2026-12-02 – Play: position cue (seat name plus your place in the order); session review test passed
**Session review, the test between phases:** passed. The user sent three Cookie Jar exports, and Claude reviewed them by hand. For both sessions with 20+ hands the user agreed with the top 3 leaks, so Phase 2 uses this cost ranking. The privacy checks on the exports passed. Findings that Phase 2 must handle (no chip value for decisions facing a bet; `worth` always rises with bet size, so cost is measured against `bestLine`): `docs/session-review-spec.md` under "Result".

**Position cue:** the user couldn't tell how their seat should change their play, and the screen didn't show what changes. Spec: `docs/position-cue-spec.md`.
- **Table:** every seat shows its code plus its place in the order on the current street, out of the players still in, e.g. "CO · 3/6". Your line reads "You · Cutoff · 3/6". The number is fixed at the start of each street; folded seats show the code only, and all-in seats show "all in".
- **Coach cards:** every card has a "Your seat" line. It gives the facts (how many act after you, and where you act after the flop) and one sentence on what the seat meant for this decision. For example, a raise before you matters more than your seat; checking when last to act ends the betting. **No verdict changes**: the coach's postflop maths still ignores position.
- **AI facts:** `my_order` added next to `my_position`.
- **Code:** a new pure module `src/engine/play/seatOrder.ts`, which derives who was in at the start of the street from the action log. A `seat` field was added to `CardBase` and `CoachCard`, and `CoachCardView` renders it.
- Tests 336 → 344 (`tests/seat-order.test.ts`). Layout check passed (WebKit; removed afterwards).

## 2026-12-01 – Play: save every hand; export a session (session review, phase 1)
First step towards a coach that reviews a whole session instead of one hand at a time. Decisions and the test between phases: `docs/session-review-spec.md`.
- **Sessions:** sitting down at a table opens one and leaving closes it. Each hand is saved as it ends (`src/lib/sessions.ts`, localStorage key `holdem-coach:sessions:v1`), so a session survives a reload. Busting and rebuying, or topping up, stays in the same session.
- **What a hand saves:** your cards, the board, every action, starting stacks, the net per seat, and each of your decisions (the expert line, verdict, leak, card path, and option worths where the coach computes them).
- **Bots' cards are never saved** unless they were shown at the end of the hand. The deck and the seed are never saved either. Tested over 150 hands.
- **Cap:** 650 stored hands, about 1.4 MB at a measured 2.2 KB per hand. The oldest hands go first, and a session keeps its summary after its hands are dropped.
- **Lobby:** "Your sessions" lists each session with an **Export** button. Export shares the backup's share sheet (`src/lib/shareFile.ts`). Sessions are **not** in Export backup.
- Tests 327 → 336 (`tests/sessions.test.ts`). The layout check now also leaves a table and checks that the session was saved, closed and listed. Passed (WebKit; removed afterwards).

## 2026-11-29 – Coach: several players at once, gentler size rule, how it reads hands; tap to deal
From the user's third phone test. Spec: `docs/coach-fixes-spec.md` WP8.
- **Calibration probe** (2,000 hands each at Kitchen Table and Cookie Jar, coach vs the bots' real cards): the coach's read of their hands is honest (facing a bet within ~2 points; backed folds won 9%). But Bet/Check multiplied your chances against each player, 2–5 points low with 2+ players.
- **Joint chance:** Bet/Check and "your chance when called" now use your chance against everyone at once (`equity.ts` `jointOf`). Now within 0.5 points, except +1.1 with three or more players checked to you. Changed 8 of 1,040 postflop verdicts.
- **Preflop size:** a mistake only under half or over double the standard (else a close call). A small re-raise explains the raiser's price to call and why strong hands want fewer opponents.
- **"What X likely has"** says the coach can't see the cards and explains how it reads them.
- **Tap the table** at the end of a hand to deal the next one (arms after 0.7 s). Layout check now tests it.
- Tests 321 → 327 (`tests/coach-multiway.test.ts`). Layout check passed (WebKit; removed afterwards).

## 2026-11-29 – Coach: the price matters (small calls are close calls)
From the user's second phone test: limping for 2 cookies was graded like calling 50. Cause: preflop verdicts were chart squares only, and the after-the-flop floor was 1 big blind. Spec: `docs/coach-fixes-spec.md` WP7.
- **The line is 3 big blinds or 10% of the pot** (user's choice), after the flop and as the cap for cheap preflop forgiveness.
- **Preflop:** a cheap off-chart choice is a close call (tallied, no pause): playing a folding hand for ≤1 bb, or ≤3 bb at the chart's edge; folding a hand the chart only calls for ≤3 bb; folding or limping a non-premium hand for 1 bb. Premiums, folding a free check, and anything over 3 bb are still mistakes.
- **Chart edge:** facing a raise, hands next to playing hands may call or re-raise (KTs, KQo); the small blind re-raises AQo against a hijack open.
- **Text:** "facing a raise to 8" instead of "8 to play"; the "check" reason names your draw instead of calling the bet a bluff.
- Probe, 1,500 simulated hands: pauses 284 → 134; preflop pauses at ≤1 bb 77 → 0; pauses with >10 bb at stake 21 → 20. Tests 311 → 321 (`tests/coach-small-stakes.test.ts`; two tests that expected cheap mistakes were moved to expensive spots).

## 2026-11-28 – Coach fixes: fewer false mistakes, sounder maths, calling-station bots, cookie ladder
From the user's phone test of the coach cards (over-cautious coach, confusing screens, no visible way to graduate from cookies) plus a three-agent red team (preflop, postflop maths, bots). Spec, acceptance probes and roadmap: `docs/coach-fixes-spec.md`.
- **Graduation:** target 2,000 → 1,500 cookies; a lobby progress bar shows how close you are. The trade (1,000 🍪 → $200) stays automatic.
- **Close calls:** a choice is a mistake (pauses the hand) only if it loses ≥ max(1 bb, 10% of the pot) vs the best option; equal printed worths can't split into best vs mistake. Checking a draw is never a mistake, only missed value with a made hand.
- **Preflop (Play-only charts, `src/data/ranges/playDefence.ts` + `src/engine/play/playCharts.ts`; `home6` untouched because bots and drills read it):** defence depends on the opener's seat (BB defends 19% vs UTG … 45% vs BTN; A8o vs a BTN open is a call); SB can complete; iso over one limper ≥ the open range; BB can raise an SB limp; 4-bets and cold 3-bets get tight charts; all-in calls graded call vs fold only; jams fine to 35 bb; extra callers widen calls; opens ≥6 bb get a tight chart.
- **Postflop maths:** bet and raise EV credit draws to the river and fold equity (semi-bluffs, raises with draws); multiway bet EV counts only who calls; facing a bet multiway uses equity vs everyone left; short stacks count only winnable chips; all-in spots use equity to the river with no later-street credit; pair + draw gets draw credit; free-card estimate uses the bettor's real role; "play it 100 times" tiles always match the verdict.
- **Bots:** Cookie Jar and Kitchen Table bots are calling stations (Cookie Jar VPIP 23% → 40%, fold to a flop bet 50% → 28%; level 7 unchanged). "Loose" extra hands now come from just below the chart (not J3o while folding ATo). Range replay is exact for forced all-in calls.
- **Screens:** one equation per section, the rest behind "Show the working"; "best · close" on ties; "A bet of 3" not "A 3 bet"; tags follow the hand ("with a draw" / "with no made hand"); no duplicated "Right play" text and the chart shows inline; plain wording for "one card ahead"; a sticky strip keeps your cards, the board and the pot in the sheet header.
- **Follow-up (user report):** a raise size is graded only when raising was right, so a card no longer says both "check" and "raise to 14" (BB A2o over 3 limpers).
- Tests 268 → 311. Roadmap (not done): realistic bots at every level, see the spec §4. The user's 80% verdict check is now due on this build.

## 2026-11-27 – Play mode: mistake flags and coach cards (merged and deployed)
The user found the coach panel hard to take in while playing ("visually confusing… not really 'taking in' any of the coach feedback") and asked for a flag on mistakes that opens a visual + maths explanation. Spec: `docs/coach-cards-spec.md`; mockup: `docs/mockups/coach-flag.html`.
- **One-screen table** in plain chip counts (no bb); the coach panel and hand log are gone from the table (log is in the end-of-hand summary). An ⓘ button shows the facts before you act.
- **Mistake flag** pauses the hand before your action is applied; See why / Skip ✕ / swipe down. Good and fine decisions get no flag. Play blind: no flags; "Review N mistakes" when the hand ends.
- **Coach cards** (`src/engine/play/coachCards.ts`, contract `coachCard.ts`): 17 mistake paths in 6 templates, each figure with "Why is that true?" working built from the printed numbers (tests re-check every sum and product). Calling cards use "play it 100 times"; the draw card fills all 47 next cards by how often each wins.
- **Engine fixes:** headline shows the worse of decision and size verdicts; per-seat fold rates replace "102% of hands"; caller equity cached per hand pair (~9,700 deals) instead of 500 deals; every out shown, not only those over 20%; near-certain folds print as ">99%"; coach text speaks to "you".
- **Ask box** on mistake cards (inline chat, ask mode); each question is logged on the phone (even without a key) and listed in Progress under "What I keep asking about", with Copy my questions.
- Not reachable yet: `bet-size/too-small`. Open: the user's 10-second check on real cards and the earlier 80% verdict check; possible 3:2 felt on tall phones.

## 2026-11-21 – Play mode merged to `main` and deployed
The user asked to ship `play-mode` so they can try it on the live app and send more feedback. Their 80%-looks-right probe (`docs/play-spec.md`) is still to come.

## 2026-11-21 (later) – Play mode: less text, flatter table
The user found the coach "still too text-heavy overall" and asked for a flatter, oval table.
- **Brief by default.** Each coach step has a `brief` (a few words) shown with its picture; the full text sits behind "Full reasoning" (after acting) or "More detail" (before). Average words shown, 8 panels per kind (scratch probe): preflop 44→23 before acting and 117→58 after; bet-or-check 57→23 and 149→65; facing a bet 110→42 and 93→52.
- **Pictures carry the numbers.** The need/have bars now show their numbers ("need 29%", "have 9%") and sit under the verdict when facing a bet. What a bettor likely holds is a bar chart (strong / pair / draws / nothing).
- **Options.** One wrapped row of coloured chips; in bet-or-check spots, one bar per choice showing roughly what it's worth, which replaces the bullet list of sizes.
- **One size per card.** The bet-or-check reason and its picture use the size you bet (or the expert's pick if you checked), not three different sizes. When a nearby size shows slightly more, the card says why the steady size is still the pick.
- Repeats removed: the headline inside a collapsed decision, "It's a close one…", the circled step numbers after acting, and long "good size" notes.
- **Table.** Aspect ratio 0.98 → 1.5 (229px tall at 375px, was about 350px). Seats are two lines (cards; name and stack, with chips-in-front as "Raise 3bb"), the dealer button sits on the seat, and your money moved to the line above the table. The layout check now fails if seats, board or pot overlap, and plays on until a 5-card board has been checked.

## 2026-11-21 – Play mode: plainer preflop coaching, skip ahead
After the user's first hands (`play-mode` branch, not merged):
- **Preflop wording.** The chart lookup ("The Under the gun chart, folded to you: fold with…") is replaced by a coach's sentence read off the chart for hands like yours: "Folded to me under the gun, I raise pairs from sixes up and fold the rest. My threes are below that, so I fold." The reasons follow (`src/engine/play/preflopWhy.ts`): the seat (with a new `ladder` picture of how many hands each seat raises), the raise or limpers in front of you, and what your kind of hand needs to win (set tiles for small pairs). Each reason is chosen by the chart's action, so it can't argue for a different play. The chart's situation notes are no longer appended (the big-blind note said "defend with suited hands" next to "fold king-six suited").
- **No more saying it twice.** Every coach card repeated its reason as "Expert's rule/verdict"; that step is gone (the AI "Explain more" still gets the reason).
- "Fine – …is the textbook play" → "Close call – …is slightly better". The size rule only shows when the expert would raise.
- **The whole chart** ("See the whole chart") now shows after every preflop decision, not only after a miss, right under the verdict.
- **Skip ahead.** While bots act, tap the table: they play at 60ms per action until the next card, your turn, or the end of the hand. The table is a real button ("Skip ahead to the next card"); the layout check taps it and requires progress within 2s.

## 2026-11-20 — Play mode (branch `play-mode`; spec in `docs/play-spec.md`)
- **Play tab: live 6-handed cash hands against five bots.**
  - The bots play like the user's local app: they raise 3–4bb, very occasionally 10bb with a monster, and get tougher as the stakes rise.
  - The stakes ladder runs from the Cookie Jar to the Million-Dollar Table (play money). Win 2,000 cookies to trade 1,000 of them for a $200 stake.
- **"Inside the expert's head" coach panel** under the betting buttons:
  - Before you act it shows the facts only.
  - After you act it shows a verdict (good / fine / mistake), a separate verdict on bet size, and the reasoning, using the drill visuals (slice of the pot, out cards, need-vs-have bars, play-it-N-times tiles).
  - It covers preflop hand choice and raise size, calling a bet (outs vs odds, with free cards and later bets for draws), and bet or check after the flop.
  - It never looks at the bots' cards: ranges are rebuilt by replaying the bots' own policy.
- **Play blind** setting: the coach stays silent during the hand and reviews every decision at the end.
- **Leak tallies** in Progress and the Play lobby.
- New engine in `src/engine/play/`: `table.ts` (no-limit rules, side pots), `bots.ts`, `range.ts`, `handread.ts`, `coach.ts`, `stakes.ts`. Tests are in `tests/play-table.test.ts` and `tests/play-coach.test.ts`.

## 2026-11-16 — v2.2
- **Pot odds now show why the price is what it is.** In the drill and in Lesson 4, the working shows your call as a slice of the final pot (with a 0–100% ruler), then a "play it N times" check with win/lose tiles (only when the ratio is close to a whole number), then the bet-size shortcut (half pot → 25%, pot → 33%). The AI coach is told to explain it the same way. New `slice` and `tiles` working visuals and a lesson `visual` block.

## 2026-11-16 — v2.1
- **In-app number pad for typed answers.** On iPhone, the system keyboard covered the sticky answer box, and scrolling to it pushed the cards off screen. Typed answers now use a built-in pad (1–6 / 7–0 ⌫, plus Check), so the keyboard never opens. On short screens (iPhone SE in Safari) the cards shrink and the outs summary line is hidden. `npm run layout` now fails if the cards and the pad aren't both fully visible.

## 2026-11-16 — v2 (branch `v2`; spec in `docs/v2-spec.md`)
- **Big-blind check bug fixed:** facing limpers, the big blind could be told to fold hands like K5s. Unlisted hands now default to check (chart-level `default`), with a regression test.
- **New "Home 6" format (default):** 6-handed, loose-passive home game. Ranges cite Advanced Poker Training's "NL Hold'em Starting Hand Charts" (charts #1 and #3); deviations are listed in the `src/data/ranges/index.ts` header. The big-blind defence against a raise uses the 6-max range rather than the source's "pairs and AQ". Existing installs are switched to Home 6 once (state `version` 1 → 2).
- **Three grades:** Right / Close call (amber, not counted as a miss) / Mistake. A close call is a hand next to a different action on the 13×13 grid, and it now works for the blinds too. Stats count close calls separately.
- **Chart after a miss:** a "See the whole chart" grid with your hand outlined.
- **Typed answers:** outs and % are typed in, and so is the "% you need" in pot odds. Feedback shows the working one step at a time: the out cards flash up, chip bars show the pot, and a "need" line sits next to your chance.
- **Order-of-play oval:** a small dot oval showing who has acted, who has folded, you, and who is still to come, on starting hands, post-flop and full hands. Full-hand steps now record `inHand`/`acted`.
- **Layout check:** it now handles typed answers and expands the working and chart.

## 2026-11-02
- **Gemini option for "Explain more":**
  - Settings now offers a choice of AI provider, Gemini (free tier, default model `gemini-3.5-flash-lite`) or OpenAI.
  - Each provider's key is stored separately on the device and never included in backups.
  - Gemini errors such as a bad key, a free-limit hit or an unknown model get their own messages.
- **"Why isn't that right?":** after a wrong answer, the student can type what they were thinking, and the AI coach responds to that reasoning.
- **Positions questions:** they now give the AI the seat order and where the student sits relative to the button.
- **Separate-storage reminder:** Progress and Settings show it when the app is open in a browser tab rather than from the home screen. The app also asks the browser to keep its storage.
- **"Try again":** hidden for errors a retry can't fix (bad key or model name).
- **Docs:** README updated for Gemini setup and the iPhone storage split. Added `CLAUDE.md` with handoff notes.

## 2026-10-31
- Lessons 1–6, practice drills, Progress stats, Settings, and OpenAI "Explain more".
- Deployed to GitHub Pages.
