// Layout check at iPhone sizes in WebKit (Safari's engine), light + dark.
// Builds nothing: run `npm run build` first. Usage: npm run layout
// - fails if any page scrolls horizontally
// - reports buttons smaller than 44px (Apple's minimum tap target)
// - drives one full drill → feedback → "Explain more" with OpenAI mocked
// Screenshots go to layout-shots/ (git-ignored).
import { webkit, devices } from 'playwright';
import { preview } from 'vite';
import { mkdirSync } from 'node:fs';

const SIZES = [
  { name: 'se', viewport: { width: 375, height: 667 } },
  { name: '15', viewport: { width: 393, height: 852 } },
  { name: 'promax', viewport: { width: 430, height: 932 } },
];
const PAGES = [
  ['home', '#/'],
  ['lessons', '#/lessons'],
  ['lesson1', '#/lesson/1'],
  ['lesson2', '#/lesson/2'],
  ['positions', '#/practice/positions'],
  ['preflop', '#/practice/preflop'],
  ['outs', '#/practice/outs'],
  ['potodds', '#/practice/potodds'],
  ['postflop', '#/practice/postflop'],
  ['fullhand', '#/practice/fullhand'],
  ['lesson3', '#/lesson/3'],
  ['lesson4', '#/lesson/4'],
  ['lesson5', '#/lesson/5'],
  ['stats', '#/stats'],
  ['settings', '#/settings'],
  ['play', '#/play'],
];
// Small by design: chart cells (read-only grid; tap shows the hand), inline glossary words.
const SMALL_OK = '.grid13 button, .gl, input.switch'; // switch: its whole row is the tap target (label)

mkdirSync('layout-shots', { recursive: true });
const server = await preview({ preview: { port: 4317, strictPort: true }, logLevel: 'silent' });
const base = 'http://localhost:4317/';

// Answer the current question: tap the first choice, or type a number for typed-answer questions.
async function answer(page) {
  const num = page.locator('.numpad');
  const choice = page.locator('.choice').first();
  await Promise.race([num.waitFor(), choice.waitFor()]);
  if (await num.isVisible()) {
    await page.locator('.num-key', { hasText: '9' }).click();
    // The cards and the answer box must both stay on screen while typing (iPhone keyboard bug, 2026-11-16).
    const vis = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
      const cards = r('.cards-view'), disp = r('.num-display'), keys = r('.num-keys');
      return !!cards && !!disp && !!keys && cards.top >= 0 && keys.bottom <= window.innerHeight && cards.bottom <= disp.top;
    });
    if (!vis) { failures++; console.log(`✗ ${page.viewportSize().width}px: cards and number pad not both visible`); }
    await page.locator('.num-check').click();
  }
  else await choice.click();
}

// After feedback: reveal all working steps and expand the chart, so their layout gets checked too.
async function expandFeedback(page) {
  const all = page.getByRole('button', { name: /Show all/ });
  if (await all.count()) await all.first().click();
  const chart = page.getByRole('button', { name: /See the whole chart/ });
  if (await chart.count()) await chart.first().click();
  await page.waitForTimeout(500);
}

async function smallTargets(page) {
  return page.evaluate((SMALL_OK) => [...document.querySelectorAll('button, input, a, [role=button]')]
    .filter((el) => !el.matches(SMALL_OK) && el.offsetParent !== null)
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.height < 44 || r.width < 44)
    .map(({ el, r }) => `${el.tagName.toLowerCase()}.${el.className || ''} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 20)}" ${Math.round(r.width)}x${Math.round(r.height)}`), SMALL_OK);
}

const browser = await webkit.launch();
let failures = 0;
/** Play table: seats stay in their row, board and pot stay inside the felt and apart from each other. */
async function tableOverlaps(page) {
  return page.evaluate(() => {
    const out = [];
    const felt = document.querySelector('.pt-felt')?.getBoundingClientRect();
    const board = document.querySelector('.pt-board')?.getBoundingClientRect();
    const pot = document.querySelector('.pt-pot')?.getBoundingClientRect();
    if (felt && board && (board.top < felt.top - 1 || board.bottom > felt.bottom + 1)) out.push('board outside the felt');
    if (felt && pot && (pot.top < felt.top - 1 || pot.bottom > felt.bottom + 1)) out.push('pot outside the felt');
    if (board && pot && board.top < pot.bottom - 1 && pot.top < board.bottom - 1 && board.left < pot.right && pot.left < board.right) out.push('board × pot');
    for (const e of document.querySelectorAll('.pt-seat')) {
      for (const c of e.querySelectorAll('.pt-name, .pt-tag, .pt-pos, .pt-stack')) {
        if (c.scrollWidth > c.clientWidth + 1) out.push(`seat ${e.querySelector('.pt-name b')?.textContent}: "${c.textContent}" is cut off`);
      }
    }
    return out;
  });
}
let tableHeight = 0;
let riverChecked = 0;
let tapDeals = 0;
let totalSkips = 0;
const smallReport = new Map();

for (const scheme of ['light', 'dark']) {
  for (const size of SIZES) {
    // Service workers blocked so Playwright can mock api.openai.com (offline behaviour is checked separately).
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: size.viewport, colorScheme: scheme, serviceWorkers: 'block' });
    await ctx.addInitScript(() => localStorage.setItem('holdem-coach:openai-key', 'sk-test-layout-check-0000'));
    await ctx.route('https://api.openai.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Position matters because you act last.\nNote: test disagreement line.' }] }] }) }));
    const page = await ctx.newPage();
    for (const [name, hash] of PAGES) {
      await page.goto(base + hash);
      await page.waitForTimeout(250);
      const m = await page.evaluate((SMALL_OK) => {
        const sw = document.documentElement.scrollWidth, iw = window.innerWidth;
        const small = [...document.querySelectorAll('button, input, a, [role=button]')]
          .filter((el) => !el.matches(SMALL_OK) && el.offsetParent !== null)
          .map((el) => ({ el, r: el.getBoundingClientRect() }))
          .filter(({ r }) => r.height < 44 || r.width < 44)
          .map(({ el, r }) => `${el.tagName.toLowerCase()}.${el.className || ''} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 20)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
        return { sw, iw, small };
      }, SMALL_OK);
      if (m.sw > m.iw) { failures++; console.log(`✗ ${scheme}/${size.name}/${name}: horizontal overflow ${m.sw} > ${m.iw}`); }
      for (const s of m.small) smallReport.set(`${name}: ${s.replace(/\d+x\d+$/, '')}`, s);
      await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-${name}.png`, fullPage: true });
    }

    // End-to-end drill: answer → feedback → Explain more (mocked) → follow-up box.
    await page.goto(base + '#/practice/preflop');
    await answer(page);
    await page.locator('.feedback').waitFor();
    await page.waitForTimeout(400); // let the fade-in finish
    await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-feedback.png`, fullPage: true });
    await page.getByRole('button', { name: /Explain more/ }).click();
    await page.locator('.chat-note').waitFor({ timeout: 5000 });
    await page.waitForTimeout(400);
    const sheetOk = await page.locator('input[aria-label="Follow-up question"]').isVisible();
    if (!sheetOk) { failures++; console.log(`✗ ${scheme}/${size.name}: follow-up input missing`); }
    const ow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    if (ow) { failures++; console.log(`✗ ${scheme}/${size.name}/explain: overflow`); }
    await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-explain.png` });

    // Lesson 2, screen 2: the 13x13 chart.
    await page.goto(base + '#/lesson/2');
    await page.getByRole('button', { name: 'Next', exact: true }).click();
    await page.locator('.grid13').waitFor();
    await page.locator('.grid13 button', { hasText: 'A5s' }).click();
    await page.waitForTimeout(300);
    const gw = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    if (gw) { failures++; console.log(`✗ ${scheme}/${size.name}/chart: overflow`); }
    await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-chart.png`, fullPage: true });

    // Each new drill: answer once, screenshot feedback, follow any multi-step chain to the end.
    for (const d of ['preflop', 'outs', 'potodds', 'postflop', 'fullhand']) {
      await page.goto(base + `#/practice/${d}`);
      for (let step = 0; step < 6; step++) {
        await answer(page);
        await page.locator('.feedback').waitFor();
        await expandFeedback(page);
        const ow2 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
        if (ow2) { failures++; console.log(`✗ ${scheme}/${size.name}/${d} step ${step}: overflow`); }
        await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-${d}-fb${step}.png`, fullPage: true });
        const label = await page.locator('.choices .btn.primary').innerText();
        if (!label.startsWith('Continue')) break;
        await page.locator('.choices .btn.primary').click();
      }
    }
    // Lesson tables: lesson 3 screen 4 (odds table), lesson 4 screen 2 (price table).
    for (const [l, n] of [[3, 3], [4, 1]]) {
      await page.goto(base + `#/lesson/${l}`);
      for (let k = 0; k < n; k++) await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.locator('.mini-table').waitFor();
      await page.waitForTimeout(400); // let the screen fade-in finish
      const ow3 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      if (ow3) { failures++; console.log(`✗ ${scheme}/${size.name}/lesson${l} table: overflow`); }
      await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-lesson${l}-table.png`, fullPage: true });
    }

    // Play mode (one-screen table, mistake flag, coach card, play blind). The mistake is made on purpose:
    // all-in before the flop is always graded a mistake (size, or hand), so it always raises a flag.
    // Table view must never scroll: scrollHeight <= innerHeight.
    const tag = `${scheme}/${size.name}`;
    const noScroll = async (where) => {
      const m = await page.evaluate(() => ({ sh: document.scrollingElement.scrollHeight, ih: window.innerHeight, sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      if (m.sh > m.ih + 1) { failures++; console.log(`✗ ${tag}/play ${where}: page scrolls (${m.sh} > ${m.ih})`); }
      if (m.sw > m.iw) { failures++; console.log(`✗ ${tag}/play ${where}: horizontal overflow ${m.sw} > ${m.iw}`); }
    };
    const shot = (name, full = false) => page.screenshot({ path: `layout-shots/${tag.replace('/', '-')}-play-${name}.png`, fullPage: full });
    const heroTurn = page.locator('.pm-actions .btn.primary');
    const handOver = page.getByRole('button', { name: /^(Next hand|Rebuy|Not enough to rebuy|Back to lobby)/ });
    const nextHand = page.getByRole('button', { name: 'Next hand' });
    const skip = page.getByRole('button', { name: 'Skip ahead to the next card' });
    /** Wait for the hero's turn (calling through hands that end first). Returns false if it never comes. */
    /** Calling or checking can also be a graded mistake: skip any flag so the hand carries on. */
    const skipFlag = async () => {
      if (await page.locator('.cc-flag').isVisible()) { await page.getByRole('button', { name: 'Skip and keep playing' }).click(); return true; }
      return false;
    };
    const toHeroTurn = async () => {
      for (let i = 0; i < 400; i++) {
        if (await skipFlag()) continue;
        if (await heroTurn.isVisible() && await heroTurn.isEnabled()) return true;
        if (await nextHand.isVisible()) await nextHand.click();
        else if (await skip.isVisible()) await skip.click();
        await page.waitForTimeout(150);
      }
      return false;
    };
    /** Raise… → All-in chip → confirm. Always a graded mistake before the flop. */
    const allIn = async () => {
      await page.getByRole('button', { name: /^(Raise|Bet)…$/ }).click();
      await page.locator('.pm-size', { hasText: 'All-in' }).click();
      await page.locator('.pm-confirm').click();
    };
    let skips = 0;
    await page.goto(base + '#/play');
    await page.getByRole('button', { name: /^Cookie Jar/ }).click();
    if (!(await toHeroTurn())) { failures++; console.log(`✗ ${tag}/play: never reached the hero's turn`); }
    else {
      await page.waitForTimeout(300);
      for (const t of await smallTargets(page)) smallReport.set(`play-table: ${t.replace(/\d+x\d+$/, '')}`, t);
      const ov = await tableOverlaps(page);
      if (ov.length) { failures++; console.log(`✗ ${tag}/play table overlaps: ${ov.join(', ')}`); }
      await noScroll('hero turn');
      if (size.name === 'se') tableHeight = Math.round((await page.locator('.pt-wrap').boundingBox()).height);
      await shot('table');
      // Facts button: the coach's read in a sheet.
      await page.getByRole('button', { name: /^Facts/ }).click();
      await page.locator('.pm-step').first().waitFor();
      await shot('facts');
      await page.keyboard.press('Escape');
      // Sizes open: still one screen.
      await page.getByRole('button', { name: /^(Raise|Bet)…$/ }).click();
      await page.waitForTimeout(150);
      await noScroll('sizes open');
      await shot('sizes');
      await page.getByRole('button', { name: /^(Raise|Bet)…$/ }).click();
      // The mistake.
      await allIn();
      await page.locator('.cc-flag').waitFor({ timeout: 5000 });
      await page.waitForTimeout(350);
      await shot('flag');
      await noScroll('flag');
      // Paused: buttons disabled, no skip, and the bots don't move for 1.8s (longer than a bot's 700ms turn).
      const seatsBefore = await page.locator('.pt-seats').innerText();
      const enabled = await page.locator('.pm-actions .btn:enabled').count();
      await page.waitForTimeout(1800);
      const seatsAfter = await page.locator('.pt-seats').innerText();
      if (enabled || seatsBefore !== seatsAfter || (await skip.count())) { failures++; console.log(`✗ ${tag}/play: hand not paused behind the flag (enabled buttons ${enabled}, skip ${await skip.count()}, table moved ${seatsBefore !== seatsAfter})`); }
      // See why → card, table visible above.
      await page.getByRole('button', { name: 'See why' }).click();
      await page.locator('.cc-sheet').waitFor();
      await page.waitForTimeout(400);
      const sheet = await page.locator('.cc-sheet').boundingBox();
      const vh = page.viewportSize().height;
      if (Math.abs(sheet.height / vh - 0.66) > 0.03 || (await page.locator('.cc-scrim').count())) { failures++; console.log(`✗ ${tag}/play card: sheet is ${Math.round((sheet.height / vh) * 100)}% tall or a scrim is showing`); }
      await noScroll('card open');
      await shot('card');
      // Open every "Why is that true?", scroll through, and check nothing is wider than the sheet.
      for (const d of await page.locator('.cc-why').all()) await d.locator(':scope > summary').click();
      const wide = await page.evaluate(() => { const b = document.querySelector('.cc-sheet-body'); return b.scrollWidth - b.clientWidth; });
      if (wide > 1) { failures++; console.log(`✗ ${tag}/play card: content ${wide}px wider than the sheet`); }
      await page.locator('.cc-sheet-body').evaluate((e) => { e.scrollTop = e.scrollHeight / 2; });
      await shot('card-mid');
      await page.locator('.cc-sheet-body').evaluate((e) => { e.scrollTop = e.scrollHeight; });
      await shot('card-end');
      // Ask about this hand (OpenAI mocked).
      await page.getByLabel('Ask about this hand', { exact: true }).fill('Why not call?');
      await page.getByRole('button', { name: 'Ask', exact: true }).click();
      await page.locator('.cc-sheet .chat-note').waitFor({ timeout: 5000 });
      await page.locator('.cc-sheet-body').evaluate((e) => { e.scrollTop = e.scrollHeight; });
      await shot('card-ask');
      await page.getByRole('button', { name: 'Back to the hand' }).click();
      if (await page.locator('.cc-sheet, .cc-flag').count()) { failures++; console.log(`✗ ${tag}/play: card didn't close`); }
      // The hand resumes and finishes (all-in: the bots just play it out; tap the table to skip).
      for (let i = 0; i < 400 && !(await handOver.first().isVisible()); i++) {
        if (await skip.isVisible()) {
          const before = await page.locator('.pt-board .pcard').count();
          await skip.click();
          let moved = false;
          for (let k = 0; k < 20 && !moved; k++) {
            await page.waitForTimeout(100);
            moved = (await handOver.first().isVisible()) || (await heroTurn.isVisible()) || (await page.locator('.pt-board .pcard').count()) !== before;
          }
          if (moved) skips++; else { failures++; console.log(`✗ ${tag}/play: skip didn't advance within 2s`); break; }
        }
        await page.waitForTimeout(200);
      }
      if (!(await handOver.first().isVisible())) { failures++; console.log(`✗ ${tag}/play: hand never finished after the card`); }
      else {
        await noScroll('result');
        await page.locator('.pm-logd summary').click();
        await noScroll('result with log');
        await shot('result');
        // Tapping the table deals the next hand, but only after a short pause (so a skip tap can't run past the result).
        const tapDeal = page.getByRole('button', { name: 'Deal again (tap the table)' });
        if (await tapDeal.count()) { failures++; console.log(`✗ ${tag}/play: table tap armed the moment the hand ended`); }
        await tapDeal.waitFor({ timeout: 3000 }).catch(() => {});
        const handNo = async () => (await page.locator('.pm-top-title .tiny').innerText()).match(/hand (\d+)/)?.[1];
        const before = await handNo();
        if (!(await tapDeal.count())) { if (await nextHand.isVisible()) { failures++; console.log(`✗ ${tag}/play: no tap-the-table to deal after the hand ended`); } }
        else {
          await tapDeal.click();
          await page.waitForTimeout(400);
          if ((await handNo()) === before || (await nextHand.isVisible())) { failures++; console.log(`✗ ${tag}/play: tapping the table didn't deal the next hand`); }
          else tapDeals++;
        }
      }
      // Skip ✕ on a second flag, then keep playing (checking/calling) until a hand ends on a full board.
      if (await nextHand.isVisible()) await nextHand.click();
      if (await toHeroTurn()) {
        await allIn();
        await page.locator('.cc-flag').waitFor({ timeout: 5000 });
        await page.getByRole('button', { name: 'Skip and keep playing' }).click();
        if (await page.locator('.cc-flag').count()) { failures++; console.log(`✗ ${tag}/play: Skip didn't dismiss the flag`); }
      }
      for (let h = 0; h < 8; h++) {
        for (let i = 0; i < 300 && !(await nextHand.isVisible()); i++) {
          const ov2 = await tableOverlaps(page);
          if (ov2.length) { failures++; console.log(`✗ ${tag}/play table overlaps mid-hand: ${ov2.join(', ')}`); break; }
          if (await skipFlag()) continue;
          if (await heroTurn.isVisible() && await heroTurn.isEnabled()) await heroTurn.click();
          else if (await skip.isVisible()) await skip.click();
          await page.waitForTimeout(150);
        }
        if (!(await nextHand.isVisible())) break;
        if ((await page.locator('.pt-board .pcard').count()) === 5) { riverChecked++; await noScroll('result, full board'); await shot('result-river'); break; }
        await nextHand.click();
      }
      totalSkips += skips;

      // Play blind: no flags in the hand; "Review N mistakes" when it ends.
      for (let i = 0; i < 300 && !(await handOver.first().isVisible()); i++) {
        if (await skipFlag()) continue;
        if (await heroTurn.isVisible() && await heroTurn.isEnabled()) await heroTurn.click();
        else if (await skip.isVisible()) await skip.click();
        await page.waitForTimeout(150);
      }
      // A bust shows "Back to lobby"; otherwise the top-bar Leave works between hands.
      await shot('before-leave');
      const lobby = page.getByRole('button', { name: 'Back to lobby' });
      if (await lobby.isVisible()) await lobby.click(); else await page.getByRole('button', { name: 'Leave', exact: true }).click();
      // Session log: leaving closes the session; its hands were saved and it's listed in the lobby with Export.
      const sess = await page.evaluate(() => JSON.parse(localStorage.getItem('holdem-coach:sessions:v1') || '[]'));
      const last = sess[sess.length - 1];
      if (!last || last.endedAt === null || last.hands.length < 1 || last.summary.hands !== last.hands.length || sess.some((s) => s.endedAt === null)) {
        failures++; console.log(`✗ ${tag}/play sessions: not saved and closed (${sess.length} sessions, last ${last ? `${last.hands.length} hands, ended ${last.endedAt}` : 'none'})`);
      }
      await page.getByRole('heading', { name: 'Your sessions' }).scrollIntoViewIfNeeded();
      if (!(await page.getByRole('button', { name: /^Export session from/ }).first().isVisible())) { failures++; console.log(`✗ ${tag}/play sessions: no Export button in the lobby`); }
      await shot('lobby-sessions');
      await page.getByRole('checkbox', { name: 'Play blind' }).check();
      await page.getByRole('button', { name: /^Cookie Jar/ }).click();
      if (!(await toHeroTurn())) { failures++; console.log(`✗ ${tag}/play blind: never reached the hero's turn`); }
      else {
        await noScroll('blind hero turn');
        if (await page.getByRole('button', { name: /^Facts/ }).count()) { failures++; console.log(`✗ ${tag}/play blind: Facts button shown`); }
        await allIn();
        await page.waitForTimeout(500);
        if (await page.locator('.cc-flag').count()) { failures++; console.log(`✗ ${tag}/play blind: a flag appeared mid-hand`); }
        for (let i = 0; i < 400 && !(await handOver.first().isVisible()); i++) {
          if (await skip.isVisible()) await skip.click();
          await page.waitForTimeout(200);
        }
        const review = page.getByRole('button', { name: /^Review \d+ mistake/ });
        if (!(await review.isVisible())) { failures++; console.log(`✗ ${tag}/play blind: no Review button at hand end`); }
        else {
          await noScroll('blind result');
          await shot('blind-result');
          await review.click();
          await page.locator('.cc-sheet').waitFor();
          await page.waitForTimeout(400);
          await shot('blind-card');
          await page.getByRole('button', { name: /^(Done|Next)$/ }).click();
        }
      }
    }

    // Glossary sheet from a lesson link.
    await page.goto(base + '#/lesson/1');
    await page.locator('.gl').first().click();
    await page.locator('.sheet').waitFor();
    await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-glossary.png` });
    await ctx.close();
  }
}
await browser.close();
await new Promise((r) => server.httpServer.close(r));
console.log(`\nUndersized tap targets (<44px), excluding chart cells, inline glossary words and row-wrapped switches:`);
console.log(smallReport.size ? [...smallReport.values()].map((s) => '  ' + s).join('\n') : '  none');
console.log(`Play skip-ahead taps that advanced: ${totalSkips}`);
console.log(`Tap-the-table deals: ${tapDeals} of 6 runs`);
console.log(`Play table height at 375px: ${tableHeight}px; hands checked with a full 5-card board: ${riverChecked} of 6 runs`);
console.log(failures ? `\n${failures} layout failure(s)` : '\n✓ No horizontal overflow at 375/393/430px in light and dark; drill → feedback → Explain more works; Play: table never scrolls, flag pauses the hand, card + ask, skip, play blind review');
process.exit(failures ? 1 : 0);
