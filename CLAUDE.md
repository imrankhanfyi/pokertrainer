# Hold’em Coach – notes for Claude sessions

User-facing setup, deploy and content-editing docs are in `README.md`. This file covers only what a new code session needs. Change history: `CHANGELOG.md`.

## What it is
- An iPhone-first static PWA that teaches No-Limit Hold'em: 6 lessons, drills, a "Mix it up" mode and Progress stats.
- No backend and no accounts.
- Live at https://imrankhanfyi.github.io/pokertrainer/. The repo is github.com/imrankhanfyi/pokertrainer (public).
- `.github/workflows/deploy.yml` runs tests, builds and deploys on every push to `main`. Netlify is configured (`netlify.toml`) but not connected.
- Stack: Vite 8, React 19, TypeScript, Vitest, vite-plugin-pwa. Routing is hash-based and `base` is `'./'`.

## Map
| Area | Where |
|---|---|
| Drill generators (each returns a `Question` with `facts` for the AI) | `src/engine/scenarios/*.ts` |
| Lessons, ranges, hands, glossary | `src/data/` |
| State and storage, plus API keys (one localStorage key per provider, never in state or backups) | `src/lib/storage.ts` |
| AI: OpenAI Responses API, the shared `SYSTEM_PROMPT`, `scenarioMessage`, `errorText(kind, provider)` | `src/lib/openai.ts` |
| AI: Gemini generateContent | `src/lib/gemini.ts` |
| AI: dispatcher | `src/lib/ai.ts` |
| AI chat sheet: "Explain more", and "Why isn't that right?" when the student types their reasoning | `src/screens/ExplainSheet.tsx` |
| Practice screen, with the reasoning box shown on wrong answers | `src/screens/Practice.tsx` |
| Settings, with the provider choice | `src/screens/Settings.tsx` |
| Grading (`gradeAnswer`), typed answers, working steps, order oval: shared types | `src/engine/scenarios/types.ts` |
| v2 UI pieces: working steps, order oval, chart after a miss | `src/ui/Working.tsx`, `src/ui/OrderOval.tsx`, `src/ui/ChartAfterMiss.tsx` |
| Play mode: table rules, bots, ranges, coach, stakes ladder (design + decisions: `docs/play-spec.md`; coach fixes: `docs/coach-fixes-spec.md`) | `src/engine/play/*.ts` |
| Play mode screen and game loop | `src/screens/Play.tsx`, `src/ui/PlayTable.tsx` |
| Session log: one sitting's hands, export, cap (spec `docs/session-review-spec.md`) | `src/lib/sessions.ts`, wired in `src/screens/usePlayTable.ts` and the Play lobby |
| Layout check | `scripts/layout-check.mjs` |

## Rules that aren't obvious from the code
- **API keys:** never hard-code them, put them in env vars or the build, commit them, or include them in backups. Keys stay in localStorage, masked in the UI, with a Remove button. Each key goes only to its own provider.
  - Gemini errors are readable from the browser.
  - The OpenAI-only `diagnose()` fallback must never receive a Gemini key.
- **Play mode coach:** the coach must never read a bot's hole cards. Ranges come only from `range.ts`, which replays the bots' policy. If you change bot behaviour in `bots.ts`, the coach's ranges change with it. Keep every bot decision a probability distribution, not a hidden rule.
- **Preflop charts:** the `home6` charts in `src/data/ranges/index.ts` are read by the bots (`bots.ts`) and the drills, so editing them changes bot play. Play-mode grading uses its own charts (`src/data/ranges/playDefence.ts` via `src/engine/play/playCharts.ts`); change those for coach advice.
- **New settings fields:** any new field in `Settings` must also be added to `normalise()` in `storage.ts`. Otherwise it silently resets on every load. `tests/gemini.test.ts` has a round-trip test.
- **iPhone storage:** the home-screen app and Safari tabs keep separate localStorage. That's the likely cause of "my progress disappeared" reports, not a save bug; on 2026-11-02 WebKit showed save → reload working. Progress and Settings show a `StorageNote` when the app isn't running from the home screen.
- **Verification:**
  - `npm test`, `npm run build`, then `npm run layout` (WebKit, iPhone SE/15/Pro Max, light and dark).
  - The layout check needs the Playwright WebKit browser: `npx playwright install webkit`, ~300 MB. The user's disk is tight, so delete `~/Library/Caches/ms-playwright` and `layout-shots/` afterwards.

## Where to pick up (as of 2026-12-01)
0a. **Session review (spec `docs/session-review-spec.md`).** Phase 1 shipped 2026-12-01: hands are saved, with Export in the Play lobby. Next:
   - The test passed on 2026-12-02. The cost measure and the findings Phase 2 must handle are in the spec under "Result".
   - Next: spec Phase 2.
0b. **Position cue (spec `docs/position-cue-spec.md`, agreed 2026-12-02):** puts the seat name plus an order number ("Cutoff · 3/6") on the table, and a "Your seat" line on every coach card. Not built yet. Retire this item when it ships.
   - Retire this item when Phase 2 ships.
0. **Play mode is live** (merged and deployed 2026-11-21). The user is trying it and will send more feedback.
   - They still have to apply their probe rule from `docs/play-spec.md`: about 80% of the coach's verdicts must look right to them.
   - Open items from the review are listed in that doc.
   - Remove this item once the probe is done and the feedback is handled.
   - **Coach redesign merged and deployed (2026-11-27):** one-screen table in chip counts, mistake flags that pause the hand, a card per mistake path (17 paths, 6 templates; engine `src/engine/play/coachCards.ts`, contract `coachCard.ts`), ask box with a question log. `bet-size/too-small` can't occur yet (checked-to grading never rates a small bet below checking). Spec: `docs/coach-cards-spec.md`.
   - **The price matters (2026-11-29, WP7 in the same spec):** cheap preflop choices are close calls; the close-call line is 3 bb or 10% of the pot.
   - **Several players at once (2026-11-29, WP8):** Bet/Check uses the joint chance (`equity.ts` `jointOf`), preflop size pauses only under half / over double the standard, tap the table to deal.
   - **Coach fixes deployed (2026-11-28)** after the user's phone feedback + red team: close-call thresholds, opener-aware Play charts, postflop maths, calling-station low-level bots, 1,500-cookie graduation with a lobby bar, screen fixes. Spec, acceptance probes and **roadmap (realistic bots at every level — agreed for later)**: `docs/coach-fixes-spec.md`. Waiting on the user's phone test and the owed 80% verdict check, now on this build.
   - **On or after 2026-12-11, ask the user about the Hermes link.** Rule agreed 2026-11-27: if they've copied the question log out twice, or wished Hermes had seen it, build the sync to their server (over Tailscale) and a weekly Telegram summary. If built, it carries session files (`docs/session-review-spec.md` decision 10). Otherwise drop it. Remove this line once it's decided.
1. **Possible follow-ups from v2** (spec `docs/v2-spec.md`, history in `CHANGELOG.md`; on 2026-11-16 the user confirmed the number pad and the pot-odds teaching on iPhone):
   - Count a near miss on a typed answer as a close call (e.g. 48% when about 44% is expected). Today `gradeAnswer` only returns right or mistake for typed answers.
   - Add the chip and bar pictures to full-hand steps that face a bet.
   - Write 6-seat full hands for Home 6, which currently draws 9-seat hands too.
2. **The progress-loss report is unconfirmed.** The user was asked whether they practised in Safari and then checked the home-screen app, or re-added the icon. Follow up if it recurs inside the installed app.
3. **Deploy warnings:** the GitHub Actions in `deploy.yml` (checkout, setup-node, upload-artifact and deploy-pages, all @v4) are flagged as Node-20-deprecated, and ubuntu-latest is moving to 26. Bump them when convenient.
4. **Optional:** connect Netlify (see README §2B).

Retire this section once those items are done; history goes in `CHANGELOG.md`.
