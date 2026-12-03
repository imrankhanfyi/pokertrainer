# Session review – spec

The coach reviews a **whole session** of Play-mode hands and names your biggest repeated mistakes, weighted by how much they cost. This is on top of the hand-by-hand coach, not instead of it.

The decisions were agreed with the user in conversation on 2026-12-01.

## Decisions
1. **What a session is:** one sitting at a table, from sitting down to leaving. Busting and rebuying, or topping up, stays in the same session. A session survives an app reload.
2. **The pauses stay.** Big mistakes still pause the hand, as they do today. The review is extra.
3. **What the review says:**
   - Your biggest *repeated* mistakes across the session, ranked by **how much they cost**, not by how many there were.
   - For each one: a detailed explanation of why it's a mistake, and how to stop making it ("study X"). This is text; there are no links into the app.
   - Cheap preflop looseness is expected and partly fine, since WP7 already counts cheap choices as close calls. Their cost should still include what the call led to later in the hand, and small leaks should add up across the session.
4. **Who writes it:** both. The rules coach produces the numbers and the ranking, and the AI (the user's chosen provider) writes the explanation from those facts.
5. **Bots' cards:** the coach never reads a bot's hole cards. The only exception is cards **shown at the end of a hand**, which the student saw too. This is enforced when the hand record is built (see Phase 1).
6. **History:** something in between. Keep full hand records for recent sessions, and a short summary of every session forever.
7. **How you open it:** a "Review session" button. Past reviews can be reopened (cheap, because each summary is kept).
8. **Short sessions:** below 20 hands, the review says "too few hands to call this a pattern" and only lists the mistakes.
9. **Compare with earlier sessions:** yes, per leak ("calling with draws: 5 mistakes last time, 2 this time").
10. **Hermes sync:** separate, and not built now. If the 2026-12-11 rule triggers (see CLAUDE.md), the sync carries session files rather than only the question log.

## Phase 1 – save hands and export a session (build now)
- **Storage:** a separate localStorage key, `holdem-coach:sessions:v1`, written once per hand. It is not part of `AppState`, so it is **not in Export backup**. Like everything else, it is separate between Safari and the home-screen app.
- **Lifecycle:** sitting down opens a session, and leaving closes it.
  - The open session lives in the sessions store, so `normalise()` doesn't change.
  - A table with no open session (it was seated before this feature, or the store was cleared) opens one.
  - An open session with no table (the table was dropped on load) is closed.
- **Hand record** (schema-versioned, enough to replay each decision later):
  - level, blinds, bot skill, button, positions, hero seat
  - starting stacks (end stack − net), hero hole cards, board
  - the action sequence
  - net per seat, and which seats showed
- **Decision record:**
  - street, pot before, to call, the action taken
  - the expert line, verdict, leak, card path
  - the size verdict, and each option's verdict and `worth` where the coach computes one
- **Privacy, enforced and tested:** the record never contains:
  - a bot's hole cards, except for seats in `result.shown`
  - the remaining deck, which would give the bots' cards away by elimination
  - the RNG seed
  - `Decision.state`, or `analysis` internals
- **Cap:** set by measuring bytes per hand on a scripted run, and expressed as a maximum number of stored hands.
  - When a session's hands are trimmed, its summary stays: hands played, net, and mistakes per leak.
  - Trimming happens before writing, so a full store never drops new hands silently.
- **UI:** a "Your sessions" list in the Play lobby showing date, table, hands and net, with **Export** on each row. Export uses the same share or save path as Export backup.
- Session net is the sum of the hand nets.

## The test between the phases, with its rule fixed in advance
The user plays 2–3 sessions and sends the exported files. Claude writes each review by hand, here, ranking leaks by estimated cost:
- **After the flop**, the estimated cost is the coach's worth gap.
- **Before the flop**, it's a proxy, with the chips that followed shown alongside.

**Decision rule:** for each review, the user says whether the top 3 cost-ranked leaks are the ones they would most want to work on.
- If the answer is yes for at least 2 of 3 sessions, Phase 2 uses that ranking.
- Otherwise, the cost measure is reworked before Phase 2 is built.

**Result (2026-12-02): passed.** The user sent three exports, all from Cookie Jar on 2026-12-01: qb2l (37 hands), prqz (69 hands) and c5f2 (7 hands, under 20, so it got a list of mistakes and no ranking). For both ranked sessions they said yes to the top 3, so Phase 2 uses this ranking:
- **Unit:** the decision's `leak` key. Only `mistake` verdicts are ranked; `ok` decisions are listed as close calls.
- **Cost:** when checked to after the flop, it's `worth(bestLine) − worth(chosen)`. Measure against the coach's `bestLine`, never the highest `worth`, because `worth` always rises with bet size even though the coach recommends ⅔ pot. Everywhere else, the proxy is the chips put in at that decision, and the net of those hands is shown next to it.
- The privacy checks on the exports passed: no keys for deck, seed, state or analysis; no cards beyond the hero's, the board's and `shown`; no `shown` seat that had folded.

Findings that Phase 2 must handle:
- **No chip value when facing a bet:** none of the 41 `facing-bet` decisions has a `worth`, so postflop calls also need a chip value, not only preflop decisions.
- **A doubtful coach line:** in prqz hand 8, the coach rated raising with A-K high on 2-3-T-7 "good" and calling a "mistake".
- **Bust and re-sit makes a new session:** busting, then Back to lobby, then sitting down again starts a new session (qb2l → c5f2, 23 s apart). That matches decision 1. Nobody has asked to change it.

## Phase 2 – the in-app review (spec after the test)
This covers the "Review session" button, the cost ranking, the AI explanation, past reviews and comparison with earlier sessions. It also needs a chip value for preflop decisions, which the coach doesn't compute today: preflop grading is chart-based (`coach.ts` around lines 430–445).
