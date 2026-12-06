/**
 * What the walk-throughs in a real browser share: the site, the browser, a
 * tab that cannot reach anything but this computer, and keeping score.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { pictureFor } from './fakewiki.mjs';

export const chrome = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find((path) => path && existsSync(path));
if (!chrome) {
  console.error('No Chrome, Chromium or Edge found. Set CHROME_PATH to the browser to use.');
  process.exit(1);
}

// ---- What is checked, and what went wrong ---------------------------------------------------------
export const failures = [];
export function check(what, ok, detail) {
  console.log(`  ${ok ? '✓' : '✗'} ${what}${!ok && detail !== undefined ? `  (${JSON.stringify(detail)})` : ''}`);
  if (!ok) failures.push(what);
}
export const part = (title) => console.log(`\n${title}`);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Wait until something is so; false when it does not become so in time. */
export async function until(test, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    try { if (await test()) return true; } catch { /* the page is between two documents */ }
    if (Date.now() > end) return false;
    await sleep(100);
  }
}

// ---- The site: the development server, with the stand-in for signing in ------------------------------
/**
 * Start the development server in its "standin" mode. The stand-in hands out
 * made-up tokens only, and answers /oauth_config.local.json itself: the
 * developer's own token cannot reach a page in these tests.
 */
export async function startSite(port) {
  const { createServer } = await import('vite');
  process.env.SAME_SPOT_STANDIN_TOKENS = 'made-up';
  const server = await createServer({
    mode: 'standin',
    logLevel: 'error',
    server: { port, strictPort: false, host: '127.0.0.1', hmr: false, watch: null },
  });
  await server.listen();
  return { server, origin: `http://127.0.0.1:${server.httpServer.address().port}` };
}

// ---- The browser ------------------------------------------------------------------------------------
/** Headless Chrome with a profile of its own. With `offline`, no other host exists for it. */
export async function launch({ offline = true } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'same-spot-e2e-'));
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    userDataDir: profile,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--lang=en-US',
      ...(offline ? ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'] : []),
      ...(process.env.CI ? ['--no-sandbox'] : []),
    ],
    defaultViewport: { width: 1280, height: 900 },
  });
  return {
    browser,
    async close() {
      await browser.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

const TILE_HOSTS = new Set(['server.arcgisonline.com', 'tile.openstreetmap.org']);
const TILE = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#8a9a8a"/></svg>';

/** In the page: the language, a typeface, and every request to a wiki handed to the fake one. */
function inPage(lang, typeface) {
  try { localStorage.setItem('samespot:locale', lang); } catch { /* not a page of the tool */ }
  if (typeface) {
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = `* { font-family: ${JSON.stringify(typeface)} !important; }`;
      document.head.append(style);
    });
  }
  const real = window.fetch.bind(window);
  const gaveUp = () => new DOMException('The request was called off.', 'AbortError');
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (url.origin === location.origin) return real(input, init);
    if (init.signal?.aborted) throw gaveUp();
    const answer = JSON.parse(await window.askTheFakeWiki(JSON.stringify({
      url: url.href,
      method: init.method ?? 'GET',
      headers: init.headers ?? {},
      body: init.body ? String(init.body) : '',
    })));
    if (init.signal?.aborted) throw gaveUp();
    if (!answer.status) throw new TypeError('Failed to fetch');
    return new Response(answer.body, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  };
}

/**
 * A tab for the tool in which nothing leaves this computer: what it asks of
 * Wikidata and Commons is answered by the fake wiki, photos and map tiles are
 * drawn here, and any other request is stopped and noted.
 *
 * `seen` collects what went wrong: `seen.complaints` (errors in the page and
 * in its console) and `seen.left` (hosts the page tried to reach).
 */
export async function openTab(browser, wiki, origin, { lang = 'en', typeface = '', seen = { complaints: [], left: [] } } = {}) {
  const page = await browser.newPage();
  await page.exposeFunction('askTheFakeWiki', (json) => {
    const request = JSON.parse(json);
    const host = new URL(request.url).hostname;
    if (host !== 'www.wikidata.org' && host !== 'commons.wikimedia.org') {
      seen.left.push(host);
      return JSON.stringify({ status: 0, body: '' });
    }
    return JSON.stringify(wiki.answer(request));
  });
  // SLOW=4 makes the browser four times slower, as a busy test machine is: timing mistakes in a walk-through show.
  if (Number(process.env.SLOW) > 1) await page.emulateCPUThrottling(Number(process.env.SLOW));
  await page.evaluateOnNewDocument(inPage, lang, typeface);
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:') return void request.continue();
    if (url.hostname === 'upload.wikimedia.org') return void request.respond({ status: 200, contentType: 'image/svg+xml', body: pictureFor(wiki, url) });
    if (TILE_HOSTS.has(url.hostname)) return void request.respond({ status: 200, contentType: 'image/svg+xml', body: TILE });
    seen.left.push(url.hostname);
    return void request.abort();
  });
  page.on('pageerror', (err) => seen.complaints.push(`error in the page: ${err.message}`));
  page.on('console', (msg) => {
    // The development server's own live-reload socket closes when a page is set aside: not the tool's.
    if (msg.type() === 'error' && !/^WebSocket connection to 'ws:/.test(msg.text())) seen.complaints.push(`console: ${msg.text().slice(0, 200)}`);
  });
  return page;
}

// ---- Signing in at the stand-in ---------------------------------------------------------------------
export const LOGIN = '.hdr__login';

/** Press "Log in" and get the sign-in window it opens, showing "Allow or Cancel?". */
export async function openSignInWindow(page) {
  const opened = new Promise((resolve) => page.once('popup', resolve));
  await page.click(LOGIN);
  const popup = await opened;
  await popup.waitForSelector('button[value="allow"]');
  return popup;
}

/** Log in at the stand-in, through the sign-in window. */
export async function logIn(page) {
  const popup = await openSignInWindow(page);
  await popup.click('button[value="allow"]');
  return until(() => page.evaluate(() => !!document.querySelector('.hdr__account')));
}
