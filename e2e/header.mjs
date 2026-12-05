/**
 * The top bar at every width, in a real browser: from a small phone to a wide screen, in both
 * languages, logged out and logged in.
 *
 *   npm run test:e2e                       (after the sign-in walk-through)
 *   node e2e/header.mjs                    (the development server with the stand-in)
 *   node e2e/header.mjs https://…/         (a site that is running: logged out only)
 *   node e2e/header.mjs --show             (also print what the bar looks like at each width)
 *   node e2e/header.mjs --shots=<folder>   (also save pictures of the bar at a few widths)
 *   node e2e/header.mjs --font=Verdana     (in another typeface: wider or narrower words)
 *
 * It checks what has to hold with any font and any wording: the page is not wider than the
 * window, every control is inside the bar and holds what is in it, the title keeps room, and no
 * word is cut off for want of a fraction of a pixel. Where words give way to icons is not
 * checked: that differs per font and language.
 *
 * Nothing leaves this computer when it runs on the development server: the browser cannot find
 * any other host (photos and map tiles stay empty, which the bar does not mind).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { check, chrome, failures, part, until } from './lib.mjs';

const args = process.argv.slice(2);
const show = args.includes('--show');
const shots = args.find((arg) => arg.startsWith('--shots='))?.slice('--shots='.length);
const font = args.find((arg) => arg.startsWith('--font='))?.slice('--font='.length) ?? '';
const elsewhere = args.find((arg) => /^https?:\/\//.test(arg))?.replace(/\/$/, '');

const WIDTHS = [
  320, 360, 375, 390, 414, 480, 520, 560, 640, 700, 768, 800, 860, 861, 900, 960, 1000, 1024, 1080, 1100,
  1180, 1181, 1200, 1280, 1281, 1320, 1366, 1400, 1440, 1512, 1536, 1600, 1680, 1920,
];
const SOME_WIDTHS = [320, 375, 560, 768, 1024, 1280, 1440, 1920];
/** Room the title's words keep at least, in px, however full the bar is. */
const TITLE_KEEPS = 56;
const NAME = 'Example with a long user name';

// ---- The site ---------------------------------------------------------------------------------------
let server = null;
let ORIGIN = elsewhere;
if (!elsewhere) {
  const { createServer } = await import('vite');
  process.env.SAME_SPOT_STANDIN_TOKENS = 'made-up'; // never the developer's own token in this test
  server = await createServer({
    mode: 'standin',
    logLevel: 'error',
    server: { port: 5191, strictPort: false, host: '127.0.0.1', hmr: false, watch: null },
  });
  await server.listen();
  ORIGIN = `http://127.0.0.1:${server.httpServer.address().port}`;
}

// ---- The browser ------------------------------------------------------------------------------------
const profile = mkdtempSync(join(tmpdir(), 'same-spot-e2e-'));
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  userDataDir: profile,
  args: [
    '--no-first-run',
    '--no-default-browser-check',
    '--lang=en-US',
    // On the development server no other host exists for this browser.
    ...(elsewhere ? [] : ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']),
    ...(process.env.CI ? ['--no-sandbox'] : []),
  ],
  defaultViewport: { width: 1280, height: 900 },
});

/** In the page: the language, and (on the development server) "who am I" answered here. */
function setUp(lang, name, local, typeface) {
  try { localStorage.setItem('samespot:locale', lang); } catch { /* not a page of the tool */ }
  if (typeface) {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = `* { font-family: ${JSON.stringify(typeface)} !important; }`;
      document.head.append(style);
    });
  }
  if (!local) return;
  const real = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin === location.origin) return real(input, init);
    if (url.origin === 'https://commons.wikimedia.org' && url.searchParams.get('meta') === 'userinfo') {
      const known = /^Bearer standin-access-\d+$/.test(init.headers?.Authorization ?? '');
      const body = known
        ? { query: { userinfo: { id: 7, name, rights: ['edit', 'skipcaptcha'] } } }
        : { error: { code: 'mwoauth-invalid-authorization', info: 'The authorization headers in your request are not valid.' } };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    }
    throw new TypeError(`Nothing leaves this computer in this test: ${url.origin}`);
  };
}

/** In the page: what is wrong with the bar at this width, and what it looks like. */
function look(titleKeeps) {
  const page = document.documentElement;
  const bar = document.querySelector('.hdr');
  const from = bar.getBoundingClientRect().left;
  const to = Math.min(bar.getBoundingClientRect().right, page.clientWidth);
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const aside = (el) => !!el.closest('.cdx-menu, .cdx-tooltip');
  const called = (el) => (el.getAttribute('aria-label') || el.textContent.trim().replace(/\s+/g, ' ') || el.className.toString()).slice(0, 40);
  const room = (el) => {
    const style = getComputedStyle(el);
    return el.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
  };
  /** The box around a piece of text. */
  const textBox = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  };
  /** How wide what is in an element is: its words and the boxes in it, without what is kept out of sight. */
  const needs = (el) => {
    let left = Infinity;
    let right = -Infinity;
    for (const node of el.childNodes) {
      let box = null;
      if (node.nodeType === 3 && node.textContent.trim()) box = textBox(node);
      else if (node.nodeType === 1 && shown(node) && !/absolute|fixed/.test(getComputedStyle(node).position)) box = node.getBoundingClientRect();
      if (!box || !box.width) continue;
      left = Math.min(left, box.left);
      right = Math.max(right, box.right);
    }
    return right > left ? right - left : 0;
  };
  const outer = (el) => {
    const style = getComputedStyle(el);
    return el.getBoundingClientRect().width + parseFloat(style.marginLeft) + parseFloat(style.marginRight);
  };
  const sameLine = (a, b) => {
    const p = a.getBoundingClientRect();
    const q = b.getBoundingClientRect();
    return Math.abs((p.top + p.bottom) / 2 - (q.top + q.bottom) / 2) < 16;
  };
  const status = bar.querySelector('.hdr__status');
  /** Room the line of an element has to spare: what the status holds beyond its icon, or what is empty at its end. */
  const spare = (el) => {
    if (status && shown(status) && sameLine(status, el) && !status.matches('.hdr__status--warn')) return status.getBoundingClientRect().width - 20;
    const line = [...bar.children].filter((part) => shown(part) && !aside(part) && sameLine(part, el));
    const style = getComputedStyle(bar);
    const within = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return within - line.reduce((sum, part) => sum + outer(part), 0) - parseFloat(style.columnGap) * (line.length - 1);
  };
  const wrong = [];

  if (page.scrollWidth > page.clientWidth) wrong.push(`the page is ${page.scrollWidth - page.clientWidth}px wider than the window`);

  // Every control is inside the bar, and wide enough for what is in it.
  for (const el of bar.querySelectorAll('a, button, input, .hdr__status')) {
    if (!shown(el) || aside(el)) continue;
    const box = el.getBoundingClientRect();
    if (box.left < from - 0.5 || box.right > to + 0.5) wrong.push(`"${called(el)}" is outside the bar`);
    if (el.matches('a, button') && el.scrollWidth > el.clientWidth + 1) wrong.push(`"${called(el)}" is narrower than what is in it`);
  }

  // Words are cut off only where the room has run out. A fraction of a pixel too little is enough for an
  // ellipsis that hides whole letters, and that is what happens when two things give way at once.
  const steps = bar.querySelector('.hdr__steps');
  for (const el of bar.querySelectorAll('*')) {
    if (!shown(el) || aside(el) || el.matches('.hdr__status, input')) continue;
    const style = getComputedStyle(el);
    if (style.overflowX === 'visible' || /absolute|fixed/.test(style.position)) continue;
    const short = needs(el) - room(el);
    if (short <= 0.01) continue;
    let fair = false; // whether it had to give way
    if (el.matches('.hdr__title-text')) fair = spare(el) < 1; // the line is full
    else if (el.matches('.hdr__step-label')) fair = spare(steps) < 1; // the steps do not fit a line by themselves
    else if (el.matches('.hdr__username')) fair = el.getBoundingClientRect().width >= parseFloat(style.maxWidth) - 0.5; // a long name, at the width a name gets
    if (!fair) wrong.push(`"${called(el)}" is cut off, ${short.toFixed(2)}px short, while there is room`);
  }

  // The title does not give way altogether.
  const title = bar.querySelector('.hdr__title-text');
  const titleShown = !!title && shown(title);
  if (titleShown && room(title) < Math.min(needs(title), titleKeeps) - 0.5) wrong.push(`the title keeps ${room(title).toFixed(0)}px`);
  const input = bar.querySelector('.hdr__title-input');
  if (input && shown(input) && input.getBoundingClientRect().width < 100) wrong.push(`the field for the title is ${input.getBoundingClientRect().width.toFixed(0)}px wide`);

  // Whether the words of the status are there: when there is no room they are on a second, hidden line.
  let saved = '';
  if (status && shown(status)) {
    const words = [...status.childNodes].find((node) => node.nodeType === 3 && node.textContent.trim());
    const at = words ? textBox(words) : null;
    const box = status.getBoundingClientRect();
    saved = at && at.top < box.bottom - 1 && at.left >= box.left - 0.5 && at.right <= box.right + 0.5 ? 'words' : 'icon';
    if (status.matches('.hdr__status--warn') && saved !== 'words') wrong.push('the warning that nothing is stored has lost its words');
  }

  const sees = (selector) => [...bar.querySelectorAll(selector)].some((el) => shown(el) && el.getBoundingClientRect().width > 2);
  const widths = [...bar.querySelectorAll(':scope > *, .hdr__actions > *')].filter((el) => shown(el) && !aside(el))
    .map((el) => `${(el.className.toString().match(/hdr__(\w+)/) || ['', el.tagName.toLowerCase()])[1]} ${Math.round(el.getBoundingClientRect().width)}`).join(', ');
  return {
    wrong,
    widths,
    high: Math.round(bar.getBoundingClientRect().height),
    title: titleShown ? `${Math.round(room(title))}/${Math.round(needs(title))}` : '',
    parts: [sees('.hdr__name') && 'name', sees('.hdr__step-count') && 'counts', saved && `saved:${saved}`, sees('.hdr__save-label') && 'save', sees('.hdr__username') && 'who']
      .filter(Boolean).join(' '),
  };
}

async function sweep(page, widths = WIDTHS) {
  const seen = [];
  for (const width of widths) {
    await page.setViewport({ width, height: 900 });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    seen.push({ width, ...(await page.evaluate(look, TITLE_KEEPS)) });
  }
  return seen;
}

/** Sweep the widths and say what was wrong where. */
async function holds(what, page, widths) {
  const seen = await sweep(page, widths);
  const bad = seen.filter((at) => at.wrong.length).map((at) => `${at.width}: ${at.wrong.join('; ')}`);
  check(`${what}: holds from ${seen[0].width} to ${seen.at(-1).width} px`, bad.length === 0, bad);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    for (const width of [375, 800, 1024, 1280, 1440, 1512]) {
      if (widths && !widths.includes(width)) continue;
      await page.setViewport({ width, height: 900 });
      const name = `${what.replace(/[^a-z]+/gi, '-').replace(/^-|-$/g, '')}-${width}.png`;
      await page.screenshot({ path: join(shots, name), clip: { x: 0, y: 0, width, height: 170 } });
    }
  }
  if (show) for (const at of seen) console.log(`      ${String(at.width).padStart(4)}  ${String(at.high).padStart(3)}px high  title ${at.title.padEnd(8)} ${at.parts.padEnd(36)} ${process.env.SHOW_WIDTHS ? at.widths : ''}`);
}

const messages = (lang) => JSON.parse(readFileSync(new URL(`../src/i18n/${lang}.json`, import.meta.url), 'utf8'));

try {
  for (const lang of ['en', 'nl']) {
    part(lang === 'en' ? 'The top bar in English' : 'The top bar in Dutch');
    // A browser of its own for each language: nothing is kept from the one before, least of all its login.
    const fresh = await browser.createBrowserContext();
    const page = await fresh.newPage();
    await page.evaluateOnNewDocument(setUp, lang, NAME, !elsewhere, font);

    await page.goto(`${ORIGIN}/#/`, { waitUntil: 'load' });
    await page.waitForSelector('.hdr__login');
    await holds(`${lang}: the overview`, page);

    await page.goto(`${ORIGIN}/#/example`, { waitUntil: 'load' });
    await page.waitForSelector('.hdr__steps');
    await page.waitForSelector('.hdr__status');
    await holds(`${lang}: a set`, page);

    // The label of the save button differs with what there is to save: take the longest.
    const text = messages(lang);
    const longest = ['save-commons', 'save-commons-busy', 'save-commons-changes', 'save-commons-saved']
      .map((key) => text[key]).sort((a, b) => b.length - a.length)[0];
    const relabelled = await page.evaluate((label) => {
      const at = document.querySelector('.hdr__save-label');
      if (at) at.textContent = label;
      return !!at;
    }, longest);
    if (relabelled) await holds(`${lang}: a set, with "${longest}" on the save button`, page);

    await page.click('.hdr__title');
    await page.waitForSelector('.hdr__title-input input');
    await holds(`${lang}: a set, while its title is being changed`, page, SOME_WIDTHS);
    await page.keyboard.press('Escape');

    if (!elsewhere) {
      await page.setViewport({ width: 1280, height: 900 });
      const opened = new Promise((resolve) => page.once('popup', resolve));
      await page.click('.hdr__login');
      const popup = await opened;
      await popup.waitForSelector('button[value="allow"]');
      await popup.click('button[value="allow"]');
      check('logged in at the stand-in, under a long name', await until(() => page.evaluate(() => !!document.querySelector('.hdr__account'))));
      await holds(`${lang}: a set, logged in`, page);

      // The browser refuses to store: the bar has to say so at every width.
      await page.evaluate(() => {
        const store = Storage.prototype.setItem;
        Storage.prototype.setItem = function setItem(key, value) {
          if (String(key).startsWith('samespot:set:')) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          return store.call(this, key, value);
        };
      });
      await page.click('.hdr__title');
      await page.waitForSelector('.hdr__title-input input');
      await page.keyboard.press('End'); // the field opens with its text selected
      await page.keyboard.type(' again');
      await page.keyboard.press('Enter');
      check('a set that cannot be stored gets a warning in the bar', await until(() => page.evaluate(() => !!document.querySelector('.hdr__status--warn')), 5000));
      await holds(`${lang}: a set, logged in, that the browser refuses to store`, page);
    }
    await fresh.close();
  }
} catch (err) {
  check('the sweep ran to the end', false, err.message);
} finally {
  await browser.close();
  await server?.close();
  rmSync(profile, { recursive: true, force: true });
}

console.log(failures.length ? `\n${failures.length} check(s) failed.` : '\nThe top bar holds at every width.');
process.exit(failures.length ? 1 : 0);
