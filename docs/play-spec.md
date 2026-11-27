# Play mode – live hands with a coach (spec and decision record)

**Being redesigned (2026-11-27):** where the coach lives and when it speaks are replaced by mistake flags and coach cards. See `docs/coach-cards-spec.md` (draft).

Status: built on branch `play-mode` (2026-11-20), merged to `main` and deployed on 2026-11-21 at the user's request. Their 80% probe and further feedback are still to come.

## Why
After the basics, the user found a local poker app more engaging than drills, but "the only learning is if I win or lose the hand". Play mode deals real hands against bots, and a coach explains each decision the way a seasoned player would think about it. It judges the **decision, not the result**.

## Decisions (from the 2026-11-20 conversation; the user is the source)
| Question | Decision |
|---|---|
| New app or extension | An extension: a new **Play** tab in Hold'em Coach. It reuses the evaluator, odds, charts and the working visuals. |
| Game | 6-handed cash game, 100bb buy-in. A stakes ladder runs from **cookies** to a **$1,000,000 buy-in** (play money). |
| Where the coach lives | A panel **below the betting area** (scroll down): "Inside the expert's head". |
| When it speaks | Before you act: **facts only** (your hand, the price, your chances). After you act: the verdict and the reasoning. A **"Play blind"** toggle hides everything until the hand ends, then reviews every decision. |
| Opponents | Like the players in the user's local app: logical, raise 3–4bb preflop, very occasionally 10bb with a monster, rarely all-in, **tougher as the stakes rise**. |
| Coach without an AI key | Built-in explanations from the engine's own numbers. No AI is needed. |
| What matters most to the user | (1) Raise **size**: right amount, too much, too little? (2) **Calling with outs**: should I have folded, outs vs odds? |
| How to explain | Visually, like the pot-odds drill: your call as a slice of the final pot, the out cards, need-vs-have bars and "play it N times" tiles. No abstract "4-to-1". |

## How the coach works (`src/engine/play/`)
- **Bots** (`bots.ts`): every decision is a probability policy (fold / check-call / bet-raise). Preflop uses the Home 6 charts. A raise bigger than standard shrinks the continuing range by `continueFactor` (3.5bb → 100%, 6bb → 50%, 10bb → 26%). After the flop, hands are read as strong / medium / draw / weak (`handread.ts`), and calls get rarer as the bet grows. `skillFor(level)` makes the low stakes looser and more call-happy, and the high stakes tighter and more aggressive.
- **Ranges** (`range.ts`): the coach never looks at a bot's cards. It replays the hand and weights every starting hand by how likely the bot's own policy was to take each observed action.
- **Coach** (`coach.ts`), three kinds of decision:
  - **Preflop:** hand choice comes from the charts (close calls come from chart neighbours). Facing a re-raise, a stated rule applies: AA/KK re-raise; QQ/AK continue; JJ/TT/AQs call a normal re-raise. Size is graded against the standards in `SIZING`. The "why" comes from the bots' response at that size: how often everyone folds, what price the big blind gets, and how your hand fares against the hands that continue.
  - **Facing a bet:** your equity against the bettor's range, **one card at a time**. Cards that leave you with nothing count as losses, because you can't call the next bet with nothing. That is compared with the price. For draws there are two extra lines: **free cards** (on the flop, how often they check the turn) and **later bets** (a stated rule: you bet ⅔ pot when you hit, and they call per their own policy).
  - **Checked to you:** a rough one-street value for check and for ⅓ / ½ / ⅔ / pot bets, labelled as rough. Missing a bluff is never a "mistake"; missing value with a strong hand can be.
- Verdicts are **good / ok (fine) / mistake**. A raise or bet size gets its own verdict. Mistakes are tallied per "leak" (hand choice, preflop size, calling with draws, calling with made hands, bet or check, bet size).

## Probe (before building)
A throwaway probe graded about 12 draw-call spots and 10 preflop sizing spots. The user had set the decision rule: build if about 80% of the verdicts look right; otherwise narrow the coach to preflop and calling decisions.
- **The user didn't judge the probe.** They went out and asked for an autonomous build, so the verdicts were reviewed by Claude only.
- That review found two systematic flaws, both fixed in the real coach:
  - Flop calls ignored free turn cards.
  - "Win sometimes" outs counted plain ace-high.
- **Open item:** the user should still apply the 80% rule by playing and reading the coach.

## Independent review (2026-11-20, Opus red-team on 30 simulated panels)
- **Result:** 27 of 30 verdicts accepted as right or defensible for a learner. All 6 preflop sizing panels were judged sound.
- **Fixed after the review:**
  1. A flush or straight that uses only one of your cards on a board with four to it now counts as *medium*, not strong. Bots no longer call raises with a 4-high flush, and the coach no longer says "raise" with a 9-high flush.
  2. Raises are judged by your equity against the hands that **call the raise**, not against the bettor's whole range.
  3. Bet or check: a high card keeps half its showdown share instead of zero. Bets that are ahead but get called by better hands are labelled "protect your hand", not "bluff". Bluff sizes within a small margin are all good, with ⅔ or ½ pot preferred. For value, any bet from ½ pot up is good (these bots call a lot, so the biggest bet is "best").
  4. The panel says "first to act" (lead or continuation bet) instead of "checked to me" when nobody has acted yet.
  5. A coin-flip price that free cards or later bets tip over now grades "call" as good.
  6. JJ on an A-Q board reads "an underpair", not "a small pair".
- **Still open:**
  - Hand-strength percentiles ("better than X% of hands") use equity against a random hand, which ranks suited connectors below offsuit broadways.
  - The value-bet "best" size leans to pot because the bots' strong hands call any size.

## Known simplifications (say so if a verdict looks off)
- Multiway pots: the coach measures you against the bettor only, and says so.
- Bet-or-check values look at one street only.
- Re-raise (3-bet+) ranges come from fixed rules rather than charts.
- Bots don't adapt to the hero's tendencies.
- A hand in progress isn't saved. Reloading restores the pre-hand stack.

## Changes after the user's first hands (2026-11-21)
- **Feedback:** the preflop wording was "hard to follow… not especially intuitive/visual" (it read like a chart lookup and said the same thing twice). The user liked the expandable chart. They also asked to fast-forward the bots ("tap the table to skip forward to the next card being turned over").
- **Done:**
  - Preflop reasons now come from `preflopWhy.ts`: a one-line placement read off the chart, then the seat, the action in front, and the hand.
  - The duplicate "Expert's rule/verdict" step is removed.
  - The chart shows after every preflop decision.
  - Tapping the table skips ahead to the next card.
- **Not changed:** the verdicts themselves, and the postflop wording beyond removing the duplicate.
- **Second round (same day):** "still too text-heavy overall", and make the table a flatter oval. Coach steps now have a short `brief` shown with the picture, with the full text behind "Full reasoning". Options are one chip row, or bars of rough worth in bet-or-check spots. The table is 1.5:1 with two-line seats. Details in `CHANGELOG.md`.

## Possible next steps
- "Explain more" (AI) on a coach card, passing the analysis facts.
- Per-bot personalities at a table (one loose, one tight) with visible labels.
- Hand history list and replays.
- Coach the multiway case properly.
