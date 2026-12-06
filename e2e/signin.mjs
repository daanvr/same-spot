/**
 * Logging in, in a real browser: headless Chrome against the development
 * server with the stand-in for Meta-Wiki (dev/oauth-standin.ts).
 *
 *   npm run test:e2e
 *
 * It walks through what a user does: the sign-in window (Cancel, closing it,
 * Allow), staying logged in, renewal, a second tab, and the same with the
 * whole page when popups are blocked.
 *
 * Nothing leaves this computer and no account is involved: the stand-in
 * hands out made-up tokens, Wikidata and Commons are played by a fake wiki
 * (e2e/fakewiki.mjs), and the browser cannot find any other host.
 *
 * Needs Chrome, Chromium or Edge; set CHROME_PATH if it is not found.
 */
import { ITEM, makeWiki } from './fakewiki.mjs';
import { check, failures, launch, LOGIN, openSignInWindow, openTab as openTabFor, part, startSite, until } from './lib.mjs';

const { server, origin: ORIGIN } = await startSite(5190);
const chromium = await launch();
const { browser } = chromium;
const wiki = makeWiki();
const seen = { complaints: [], left: [] };
const openTab = () => openTabFor(browser, wiki, ORIGIN, { seen });

const ACCOUNT = '.hdr__account button';
const says = (page, text) => until(() => page.evaluate((t) => document.body.innerText.includes(t), text));
const has = (page, selector) => page.evaluate((s) => !!document.querySelector(s), selector);
const account = (page) => page.evaluate((s) => document.querySelector(s)?.getAttribute('aria-label') ?? null, ACCOUNT);
const stored = (page) => page.evaluate(() => {
  const session = JSON.parse(localStorage.getItem('samespot:oauth') || 'null');
  return {
    session: session ? Object.keys(session).sort().join() : null,
    refresh: session?.refresh ?? null,
    checkKept: sessionStorage.getItem('samespot:pkce') !== null,
  };
});
const standInSaw = async (page) => (await page.evaluate(async () => (await fetch('/__standin/oauth2/events')).json()));

/** Press "Log in" in a browser that blocks popups: the whole page goes to the stand-in. */
async function leaveForSignIn(page) {
  await page.evaluate(() => { window.open = () => null; });
  await Promise.all([page.waitForNavigation(), page.click(LOGIN)]);
  await page.waitForSelector('button[value="allow"]');
}

async function logOut(page) {
  await page.click(ACCOUNT);
  await page.waitForSelector('.hdr__account [role="option"]');
  for (const option of await page.$$('.hdr__account [role="option"]')) {
    if ((await option.evaluate((el) => el.textContent.trim())) === 'Log out') { await option.click(); return; }
  }
  throw new Error('No "Log out" in the account menu');
}

try {
  const page = await openTab();
  await page.goto(`${ORIGIN}/`, { waitUntil: 'networkidle2' });
  await page.waitForSelector(LOGIN);

  part('Before logging in');
  const settings = await page.evaluate(async () => Object.keys(await (await fetch('/oauth_config.local.json')).json()));
  check('the tool is pointed at the stand-in and gets no token up front', settings.join() === 'clientId,authorizeUrl,tokenUrl', settings);

  // An item to work on, so that "where the user was" means something.
  const place = `#/item/${ITEM}`;
  await page.evaluate((hash) => { location.hash = hash; }, place);
  check('an item opens on its own page, with photos', await until(() => has(page, '.work .tile')) && (await page.evaluate(() => location.hash)) === place);

  part('The sign-in window');
  let popup = await openSignInWindow(page);
  check('opens on the authorize page, named, with its own copy of the check', await popup.evaluate(() =>
    location.pathname === '/__standin/oauth2/authorize' && window.name === 'same-spot-oauth' && !!window.opener
    && sessionStorage.getItem('samespot:pkce') !== null));
  const asked = new URL(popup.url()).searchParams;
  check('the request names this site\'s callback and uses PKCE with S256',
    asked.get('redirect_uri') === `${ORIGIN}/callback.html` && asked.get('code_challenge_method') === 'S256'
    && /^[A-Za-z0-9_-]{43}$/.test(asked.get('code_challenge') ?? '') && asked.get('response_type') === 'code',
    [...asked.keys()]);
  check('"Log in" cannot be pressed again meanwhile', await page.evaluate((s) => document.querySelector(s).disabled, LOGIN));

  await popup.click('button[value="cancel"]');
  check('Cancel: the window closes', await until(() => popup.isClosed()));
  check('Cancel: the tool says so', await says(page, 'Logging in was cancelled.'));
  check('Cancel: not logged in, nothing kept', await until(async () => { const s = await stored(page); return !s.session && !s.checkKept; }), await stored(page));

  popup = await openSignInWindow(page);
  await popup.close();
  check('window closed without an answer: "Log in" is offered again', await until(() => page.evaluate((s) => document.querySelector(s)?.disabled === false, LOGIN)));
  check('window closed without an answer: nothing kept', !(await stored(page)).checkKept);

  popup = await openSignInWindow(page);
  await popup.click('button[value="allow"]');
  check('Allow: the window closes', await until(() => popup.isClosed()));
  check('Allow: logged in as the account', await until(async () => (await account(page)) === 'Account: Example'), await account(page));
  check('Allow: the tool says so', await says(page, 'Logged in as Example.'));
  let now = await stored(page);
  check('Allow: a session is kept, the check is not', now.session === 'access,expires,refresh' && !now.checkKept, { session: now.session, checkKept: now.checkKept });
  check('Allow: still on the same page of the tool', (await page.evaluate(() => location.hash)) === place && await has(page, '.work .tile'));

  part('Staying logged in');
  await page.reload({ waitUntil: 'networkidle2' });
  check('after a reload', await until(async () => (await account(page)) === 'Account: Example'));
  const before = (await stored(page)).refresh;
  await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('samespot:oauth'));
    localStorage.setItem('samespot:oauth', JSON.stringify({ ...session, expires: Date.now() - 1000 }));
  });
  await page.reload({ waitUntil: 'networkidle2' });
  check('an expired token is renewed', await until(async () => (await account(page)) === 'Account: Example'));
  check('the refresh token was replaced', (await stored(page)).refresh !== before && (await standInSaw(page)).at(-1) === 'token: renewed with a refresh token');

  const other = await openTab();
  await other.goto(`${ORIGIN}/`, { waitUntil: 'networkidle2' });
  check('a second tab is logged in too', await until(async () => (await account(other)) === 'Account: Example'));
  await logOut(other);
  check('logging out there: said, and the session is gone', await says(other, 'Logged out.') && !(await stored(other)).session);
  check('logging out there: the first tab follows', await until(() => has(page, LOGIN)));
  await other.close();

  part('The whole page, when popups are blocked');
  await leaveForSignIn(page);
  check('the page itself goes to the authorize page', new URL(page.url()).pathname === '/__standin/oauth2/authorize');
  await page.goBack();
  check('the Back button: the tool is there again, and "Log in" can be pressed',
    await until(() => page.evaluate((s) => !!document.querySelector('.work') && document.querySelector(s)?.disabled === false, LOGIN)));

  await leaveForSignIn(page);
  await Promise.all([page.waitForFunction(() => document.querySelector('.work')), page.click('button[value="cancel"]')]);
  check('Cancel: back where the user was, with a clean address', page.url() === `${ORIGIN}/${place}`, page.url());
  check('Cancel: the tool says so', await says(page, 'Logging in was cancelled.'));
  check('Cancel: not logged in, nothing kept', await until(async () => { const s = await stored(page); return !s.session && !s.checkKept; }), await stored(page));

  await leaveForSignIn(page);
  await Promise.all([page.waitForFunction(() => document.querySelector('.work')), page.click('button[value="allow"]')]);
  check('Allow: back where the user was, with a clean address', page.url() === `${ORIGIN}/${place}`, page.url());
  check('Allow: logged in as the account', await until(async () => (await account(page)) === 'Account: Example'), await account(page));
  check('Allow: the tool says so', await says(page, 'Logged in as Example.'));
  now = await stored(page);
  check('Allow: a session is kept, the check is not', now.session === 'access,expires,refresh' && !now.checkKept, { session: now.session, checkKept: now.checkKept });

  part('A code in the address that nobody asked for');
  const tokenRequests = (await standInSaw(page)).filter((line) => line.startsWith('token:')).length;
  await page.goto(`${ORIGIN}/?code=made-up&state=made-up${place}`, { waitUntil: 'networkidle2' });
  check('is taken out of the address', await until(() => page.url() === `${ORIGIN}/${place}`), page.url());
  check('the tool says the login could not be verified', await says(page, 'Logging in could not be verified.'));
  check('is never sent to the server', (await standInSaw(page)).filter((line) => line.startsWith('token:')).length === tokenRequests);
  check('the earlier login stays', (await account(page)) === 'Account: Example');

  part('Logging out');
  await logOut(page);
  check('said', await says(page, 'Logged out.'));
  const left = await page.evaluate(() => ({ local: Object.keys(localStorage).filter((key) => /oauth|pkce|token/i.test(key)), session: Object.keys(sessionStorage) }));
  check('nothing of the login is left in the browser', left.local.length === 0 && left.session.length === 0, left);

  part('Throughout');
  const saw = await standInSaw(page);
  check('the stand-in refused nothing', !saw.some((line) => line.includes('refused')), saw.filter((line) => line.includes('refused')));
  check('its notes hold no code or token', !saw.some((line) => /standin-(access|refresh)|[A-Za-z0-9_-]{20,}/.test(line)));
  check('no errors in the browser', seen.complaints.length === 0, seen.complaints);
  check('nothing tried to leave this computer', seen.left.length === 0, [...new Set(seen.left)]);
  check('the fake wiki knew every question', wiki.unknown.length === 0, wiki.unknown.slice(0, 3));
} catch (err) {
  check('the walk-through ran to the end', false, err.message);
} finally {
  await chromium.close();
  await server.close();
}

console.log(failures.length ? `\n${failures.length} check(s) failed.` : '\nLogging in works in the browser.');
process.exit(failures.length ? 1 : 0);
