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
  { name: '15', viewport: { width: 390, height: 844 } },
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
/** Play table: pairs of seats / board / pot whose boxes overlap (they're all positioned by %). */
async function tableOverlaps(page) {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll('.pt-seat, .pt-board, .pt-pot')];
    const name = (e) => (e.classList.contains('pt-seat') ? `seat:${e.querySelector('.pt-name b')?.textContent}` : e.className);
    const r = els.map((e) => e.getBoundingClientRect());
    const wrap = document.querySelector('.pt-wrap')?.getBoundingClientRect();
    const out = [];
    for (let i = 0; i < r.length; i++) {
      if (wrap && (r[i].top < wrap.top - 8 || r[i].bottom > wrap.bottom + 8)) out.push(`${name(els[i])} outside the table`);
      for (let j = i + 1; j < r.length; j++) {
        const a = r[i], b = r[j];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`${name(els[i])} × ${name(els[j])}`);
      }
    }
    return out;
  });
}
let tableHeight = 0;
let riverChecked = 0;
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

    // Play mode: sit at the Cookie Jar, check the coach's read, act, check the verdict card,
    // open Explain more (mocked), and finish a hand to see the result banner.
    await page.goto(base + '#/play');
    await page.getByRole('button', { name: /Cookie Jar/ }).click();
    const heroTurn = page.locator('.pm-actions .btn.primary');
    const nextHand = page.getByRole('button', { name: 'Next hand' });
    let acted = false;
    let skips = 0;
    for (let i = 0; i < 400 && !acted; i++) {
      if (await nextHand.isVisible()) { await nextHand.click(); continue; }
      if (await heroTurn.isVisible()) {
        await page.locator('.pm-facts').waitFor();
        const tap = await smallTargets(page);
        for (const t of tap) smallReport.set(`play-table: ${t.replace(/\d+x\d+$/, '')}`, t);
        const ov = await tableOverlaps(page);
        if (ov.length) { failures++; console.log(`✗ ${scheme}/${size.name}/play table overlaps: ${ov.join(', ')}`); }
        if (size.name === 'se') tableHeight = Math.round((await page.locator('.pt-wrap').boundingBox()).height);
        await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-play-read.png`, fullPage: true });
        await heroTurn.click();
        acted = true;
        break;
      }
      await page.waitForTimeout(250);
    }
    if (!acted) { failures++; console.log(`✗ ${scheme}/${size.name}/play: never reached the hero's turn`); }
    else {
      await page.locator('.pm-headline').first().waitFor({ timeout: 5000 });
      const chartBtn = page.getByRole('button', { name: 'See the whole chart' });
      if (await chartBtn.first().isVisible()) await chartBtn.first().click();
      const pw = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      if (pw) { failures++; console.log(`✗ ${scheme}/${size.name}/play verdict: overflow`); }
      await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-play-verdict.png`, fullPage: true });
      await page.getByRole('button', { name: /Explain more/ }).first().click();
      await page.locator('.chat-note').waitFor({ timeout: 5000 });
      await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-play-explain.png` });
      await page.keyboard.press('Escape');
      // Finish the hand by checking/calling. A bust shows "Rebuy" instead of "Next hand".
      const handOver = page.getByRole('button', { name: /^(Next hand|Rebuy|Not enough to rebuy|Back to lobby)/ });
      // Tap the table to skip ahead whenever the bots are acting: it must reach the next card,
      // the hero's turn or the end of the hand within 2s (normal pace is 700ms per bot).
      const skip = page.getByRole('button', { name: 'Skip ahead to the next card' });
      const boardCount = () => page.locator('.pt-board .pcard').count();
      for (let i = 0; i < 400; i++) {
        if (await handOver.first().isVisible()) break;
        if (await heroTurn.isVisible()) await heroTurn.click();
        else if (await skip.isVisible()) {
          const before = await boardCount();
          await skip.click();
          let moved = false;
          for (let k = 0; k < 20 && !moved; k++) {
            await page.waitForTimeout(100);
            moved = (await handOver.first().isVisible()) || (await heroTurn.isVisible()) || (await boardCount()) !== before;
          }
          if (moved) skips++;
          else { failures++; console.log(`✗ ${scheme}/${size.name}/play: skip didn't advance within 2s`); break; }
        }
        await page.waitForTimeout(200);
      }
      if (!(await handOver.first().isVisible())) { failures++; console.log(`✗ ${scheme}/${size.name}/play: hand never finished`); }
      // Play on (calling everything) until a hand ends with five board cards, checking the table each time.
      for (let h = 0; h < 8; h++) {
        const ov = await tableOverlaps(page);
        if (ov.length) { failures++; console.log(`✗ ${scheme}/${size.name}/play table overlaps at hand end: ${ov.join(', ')}`); break; }
        if ((await page.locator('.pt-board .pcard').count()) === 5) { riverChecked++; break; }
        const nh = page.getByRole('button', { name: 'Next hand' });
        if (!(await nh.isVisible())) break;
        await nh.click();
        for (let i = 0; i < 300; i++) {
          if (await nh.isVisible()) break;
          const ov2 = await tableOverlaps(page);
          if (ov2.length) { failures++; console.log(`✗ ${scheme}/${size.name}/play table overlaps mid-hand: ${ov2.join(', ')}`); break; }
          if (await heroTurn.isVisible()) await heroTurn.click();
          else if (await skip.isVisible()) await skip.click();
          await page.waitForTimeout(150);
        }
      }
      totalSkips += skips;
      await page.screenshot({ path: `layout-shots/${scheme}-${size.name}-play-result.png`, fullPage: true });
      const rw = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      if (rw) { failures++; console.log(`✗ ${scheme}/${size.name}/play result: overflow`); }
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
console.log(`Play table height at 375px: ${tableHeight}px; hands checked with a full 5-card board: ${riverChecked} of 6 runs`);
console.log(failures ? `\n${failures} layout failure(s)` : '\n✓ No horizontal overflow at 375/390/430px in light and dark; drill → feedback → Explain more works; Play: read → verdict → Explain more → hand result');
process.exit(failures ? 1 : 0);
