/** What the walk-throughs in a real browser share: finding the browser, and keeping score. */
import { existsSync } from 'node:fs';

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
