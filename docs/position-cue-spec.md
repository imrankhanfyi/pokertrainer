# Position cue – spec

The problem: the student doesn't know how their play should change with their seat, and the screen doesn't say what changes from seat to seat. They haven't memorised the seat names.

The decisions were agreed with the user in conversation on 2026-12-02.

## Decisions
1. **The explanation goes in the coach card.** Each card says where you sat and what that meant for this decision.
2. **Keep the seat names, and add a number.** The number is your **place in the order on the current street, out of the players still in the hand**:
   - Before the flop the cutoff shows "Cutoff · 3/6".
   - After the flop, with three players left, the same seat might show "2/3".
3. **The number is on the table too:** on every seat and on your own info line.
4. **The cue covers after the flop as well.** There it is words only: the card states your place in the order and the plain consequence for this decision. **No verdict changes.** A coach whose maths takes position into account is a possible later step. It changes verdicts, so it needs its own probe first (the 80% verdict check).

## What exists (checked 2026-12-02)
- **Table:** each bot's seat shows only the code (`src/ui/PlayTable.tsx:52`). Your info line shows the full name (`src/screens/Play.tsx:199`).
- **Preflop cards:** they name the seat in the flag subtitle and show that seat's chart (`coachCards.ts` `handChoiceCard`). They never say why the seat matters.
- **The "What an expert notices first" sheet:** it already has a seat line (`coach.ts:411`), but only before the flop.
- **After the flop:** the coach's maths never uses position. A search of `coach.ts` lines 600–1040 found nothing about acting first or last, or players behind. The postflop cards don't mention the seat.
- **One place to add it:** every card goes through `card()` with a `CardBase`. `CardBase` is built in four places: `coach.ts:477` (preflop), `:760` (facing a bet), and the `base()` helper near `:990` (checked to). So adding a seat field to `CardBase` reaches every template.

## Build
### How the order number is worked out (a pure function with tests)
- The number is fixed at the **start of each street** and doesn't change while players fold during that street, so the cue stays steady.
- **Before the flop:** your place in the preflop order (`positionsFor`), out of the players dealt in, e.g. UTG 1/6 … BB 6/6.
- **After the flop:** your place in `postflopOrder`, counting only the players who haven't folded when the street starts.
- **All-in players:** a player who is all in won't act again. Their seat shows "all in" instead of a number, and they aren't counted. *(This is a default; change it if it reads oddly.)*
- **Folded players:** their seat shows the code with no number.

### Table
- Each seat's label becomes, for example, "CO · 3/6". Your info line becomes "You · Cutoff · 3/6".
- Both update when a new street starts.
- It must fit on an iPhone SE: check with `npm run layout`.

### Coach card: a "Your seat" line on every card
- **The facts, every time:** for example "Cutoff · 3/6 before the flop – 3 players act after you; after the flop you act last."
- **One sentence on what the seat meant for this decision**, picked from the facts. None of these sentences changes the verdict.
  - **Before the flop, nobody raised:** the more players still to act, the more often one of them holds a better hand, so play fewer hands early and more hands late. Show the seat ladder too if the card already has one.
  - **Before the flop, someone raised:** "Someone raised before you – that matters more than your seat. Your hand now has to beat the hands they raise with."
  - **After the flop, last to act and checked:** "Nobody acts after you, so checking ends the betting on this street – there's no second chance to win more."
  - **After the flop, first to act and checked:** "Checking hands the choice to the N players after you. Strong hands lose value when everyone checks behind."
  - **After the flop, facing a bet with players still to act:** "N player(s) still act after you – a call isn't the last word; they can raise behind you."
  - **Otherwise:** the facts only.

### AI facts
- Add `my_order`, e.g. "3/6 before the flop; 2/3 on the river", next to `my_position` (`coach.ts` ~1045).

### Unchanged
- Verdicts, worth, bots and charts.
- The session record already stores `pos` for each hand, so it doesn't change.

## Acceptance
- **Unit tests for the order number:** every preflop seat; a postflop street after folds; a player all in; the number fixed while players fold during a street.
- **A card test for each of the 6 templates:** it shows the seat line, and its sentence matches the case.
- **The usual checks:** `npm test`, `npm run build`, then `npm run layout` (WebKit; iPhone SE, 15 and Pro Max; light and dark).
- **On the phone:** the user plays a session and says whether the cue and the card lines help them tell what changes between seats.
