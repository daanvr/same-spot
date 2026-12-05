/**
 * The stand-in for Wikimedia's sign-in that `npm run dev:standin` adds to the
 * development server (dev/oauth-standin.ts).
 *
 * Does it behave like an authorization server for a public client? And does
 * the tool sign in through it: the sign-in module, the stand-in over real
 * HTTP on this computer, and the real callback page? Only "who am I" at
 * Wikimedia Commons is answered here; nothing leaves the machine.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STANDIN_CLIENT_ID, STANDIN_PATH, StandInAuthorizationServer, standInMiddleware } from '../dev/oauth-standin';
import { loadSignIn, openCallbackPage, openPage, startLogin, until } from './browser';
import { FakeStorage } from './helpers';

const realFetch = globalThis.fetch;
const LOCAL_TOKEN = 'local-token-for-tests';
const SESSION_KEY = 'samespot:oauth';

// ---- The authorization server itself ----------------------------------------------------

const HERE = 'http://127.0.0.1:5183';
const VERIFIER = 'v'.repeat(43);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

/** What the tool sends along when it sends the user to the authorize page. */
function asking(changes: Record<string, string | null> = {}) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: STANDIN_CLIENT_ID,
    redirect_uri: `${HERE}/callback.html`,
    state: 'state-1',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
  });
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) q.delete(key);
    else q.set(key, value);
  }
  return q;
}

/** What the tool sends to trade a code in. */
const trading = (code: string, changes: Record<string, string> = {}) => new URLSearchParams({
  grant_type: 'authorization_code',
  code,
  client_id: STANDIN_CLIENT_ID,
  redirect_uri: `${HERE}/callback.html`,
  code_verifier: VERIFIER,
  ...changes,
});

/** Ask, allow, and answer with the code the user is sent back with. */
function allowedCode(server: StandInAuthorizationServer) {
  const asked = server.authorize(asking(), HERE);
  if ('refused' in asked) throw new Error(asked.message);
  const decided = server.decide(asked.request, 'allow');
  if ('refused' in decided) throw new Error(decided.message);
  return new URL(decided.redirect).searchParams.get('code')!;
}

describe('the stand-in as an authorization server', () => {
  const standIn = (token: string | null = null) => new StandInAuthorizationServer(() => token);

  it('asks Allow or Cancel for a proper request and refuses any other', () => {
    const server = standIn();
    expect(server.authorize(asking(), HERE)).toEqual({ request: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) });
    const wrongs: Array<Record<string, string | null>> = [
      { response_type: 'token' },
      { client_id: 'another-client' },
      { redirect_uri: 'https://example.org/callback.html' },
      { redirect_uri: `${HERE}/elsewhere.html` },
      { redirect_uri: `${HERE}/callback.html?next=1` },
      { code_challenge_method: null },
      { code_challenge_method: 'plain' },
      { code_challenge: null },
      { code_challenge: VERIFIER.slice(1) },
    ];
    for (const wrong of wrongs) {
      expect(server.authorize(asking(wrong), HERE), JSON.stringify(wrong)).toMatchObject({ refused: true, status: 400 });
    }
  });

  it('sends the user back with a code after Allow, and with the reason after Cancel', () => {
    const server = standIn();
    const first = server.authorize(asking(), HERE) as { request: string };
    const allowed = new URL((server.decide(first.request, 'allow') as { redirect: string }).redirect);
    expect(allowed.origin + allowed.pathname).toBe(`${HERE}/callback.html`);
    expect([...allowed.searchParams.keys()]).toEqual(['code', 'state']);
    expect(allowed.searchParams.get('state')).toBe('state-1');

    const second = server.authorize(asking({ state: 'state-2' }), HERE) as { request: string };
    const cancelled = new URL((server.decide(second.request, 'cancel') as { redirect: string }).redirect);
    expect(cancelled.searchParams.get('error')).toBe('access_denied');
    expect(cancelled.searchParams.get('error_description')).toBeTruthy();
    expect(cancelled.searchParams.get('state')).toBe('state-2');
    expect(cancelled.searchParams.has('code')).toBe(false);
  });

  it('takes one answer to each question', () => {
    const server = standIn();
    const asked = server.authorize(asking(), HERE) as { request: string };
    expect(server.decide(asked.request, 'cancel')).toHaveProperty('redirect');
    expect(server.decide(asked.request, 'allow')).toMatchObject({ refused: true });
    expect(server.decide('never-asked', 'allow')).toMatchObject({ refused: true });
  });

  it('trades a code in once, for whoever holds the verifier', () => {
    const server = standIn();
    const code = allowedCode(server);
    expect(server.token(trading(code))).toEqual({
      token_type: 'Bearer',
      expires_in: 14400,
      access_token: 'standin-access-1',
      refresh_token: expect.stringMatching(/^standin-refresh-/),
    });
    expect(server.token(trading(code))).toMatchObject({ refused: true, error: 'invalid_grant' });
  });

  it('refuses a code with the wrong verifier, callback or client, and then the code is spent', () => {
    const wrongs: Array<Record<string, string>> = [
      { code_verifier: 'w'.repeat(43) },
      { code_verifier: CHALLENGE }, // the challenge is not the verifier
      { redirect_uri: `${HERE}/` },
      { client_id: 'another-client' },
    ];
    for (const wrong of wrongs) {
      const server = standIn();
      const code = allowedCode(server);
      expect(server.token(trading(code, wrong)), JSON.stringify(wrong)).toMatchObject({ refused: true });
      if (!('client_id' in wrong)) expect(server.token(trading(code))).toMatchObject({ refused: true, error: 'invalid_grant' });
    }
    expect(standIn().token(trading('never-issued'))).toMatchObject({ refused: true, error: 'invalid_grant' });
    expect(standIn().token(new URLSearchParams({ grant_type: 'password', client_id: STANDIN_CLIENT_ID }))).toMatchObject({ refused: true, error: 'unsupported_grant_type' });
  });

  it('lets a code go stale after five minutes', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    const server = standIn();
    const fresh = allowedCode(server);
    const stale = allowedCode(server);
    vi.setSystemTime(new Date('2026-12-05T10:04:59Z'));
    expect(server.token(trading(fresh))).toHaveProperty('access_token');
    vi.setSystemTime(new Date('2026-12-05T10:05:01Z'));
    expect(server.token(trading(stale))).toMatchObject({ refused: true, error: 'invalid_grant' });
  });

  it('renews with a refresh token, once per token', () => {
    const server = standIn();
    const first = server.token(trading(allowedCode(server))) as { refresh_token: string };
    const renewing = (refresh_token: string) => new URLSearchParams({ grant_type: 'refresh_token', refresh_token, client_id: STANDIN_CLIENT_ID });
    const second = server.token(renewing(first.refresh_token)) as { access_token: string; refresh_token: string };
    expect(second.access_token).toBe('standin-access-2');
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(server.token(renewing(first.refresh_token))).toMatchObject({ refused: true, status: 401 });
    expect(server.token(renewing(second.refresh_token))).toHaveProperty('access_token');
    expect(server.token(renewing('made-up'))).toMatchObject({ refused: true });
  });

  it('hands out the developer\'s own token when there is one, and keeps codes and tokens out of its notes', () => {
    const server = standIn(LOCAL_TOKEN);
    expect(server.handsOutLocalToken).toBe(true);
    expect(standIn().handsOutLocalToken).toBe(false);
    const code = allowedCode(server);
    const tokens = server.token(trading(code)) as { access_token: string; refresh_token: string };
    expect(tokens.access_token).toBe(LOCAL_TOKEN);
    server.token(trading(code)); // refused: noted too
    expect(server.events).toEqual([
      'authorize: asking Allow or Cancel',
      'Allow: sent back with a code',
      'token: code traded in',
      'token: refused (Authorization code has expired, was used before, or was never issued)',
    ]);
    const notes = server.events.join('\n');
    for (const secret of [LOCAL_TOKEN, code, tokens.refresh_token, VERIFIER, CHALLENGE]) expect(notes).not.toContain(secret);
  });
});

// ---- Over HTTP, as the development server serves it -------------------------------------

let running: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await Promise.all(running.map((stop) => stop()));
  running = [];
});

/** Start the stand-in on this computer, in a project folder with or without a local settings file. */
async function startStandIn(localFile?: Record<string, string>, options: { madeUpTokens?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'same-spot-standin-'));
  if (localFile) writeFileSync(join(root, 'oauth_config.local.json'), JSON.stringify(localFile));
  const said: string[] = [];
  const handle = standInMiddleware(root, (line) => said.push(line), options);
  const server = createServer((req, res) => {
    handle(req, res, () => { res.statusCode = 404; res.end('for the development server'); });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  running.push(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  }));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, said, authorize: `${origin}${STANDIN_PATH}/authorize`, token: `${origin}${STANDIN_PATH}/access_token` };
}
type StandIn = Awaited<ReturnType<typeof startStandIn>>;

/** The user reads the stand-in's page and presses a button; answers with where the browser is sent. */
async function press(choice: 'allow' | 'cancel', authorizeUrl: string) {
  const page = await realFetch(authorizeUrl);
  expect(page.status).toBe(200);
  const html = await page.text();
  const form = /<form method="post" action="([^"]+)">\s*<input type="hidden" name="request" value="([^"]+)" \/>/.exec(html)!;
  expect(html).toContain(`<button class="primary" type="submit" name="choice" value="allow">Allow</button>`);
  expect(html).toContain(`<button type="submit" name="choice" value="cancel">Cancel</button>`);
  const answer = await realFetch(new URL(form[1], authorizeUrl), { method: 'POST', body: new URLSearchParams({ request: form[2], choice }), redirect: 'manual' });
  expect(answer.status).toBe(303);
  return answer.headers.get('location')!;
}

describe('the stand-in on the development server', () => {
  it('answers the request for local settings itself, and never with the access token', async () => {
    const standIn = await startStandIn({ accessToken: LOCAL_TOKEN, clientId: 'a-real-client' });
    const res = await realFetch(`${standIn.origin}/oauth_config.local.json`);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ clientId: STANDIN_CLIENT_ID, authorizeUrl: standIn.authorize, tokenUrl: standIn.token });
    expect(text).not.toContain(LOCAL_TOKEN);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('leaves every other address to the development server', async () => {
    const standIn = await startStandIn();
    for (const path of ['/', '/callback.html', '/src/main.ts', '/__standin', '/__standin/oauth2', '/__standin/oauth2x/authorize', '/oauth_config.example.json']) {
      const res = await realFetch(standIn.origin + path);
      expect(await res.text(), path).toBe('for the development server');
    }
  });

  it('is not there for a page that reaches this computer under another host name', async () => {
    const standIn = await startStandIn({ accessToken: LOCAL_TOKEN });
    const { hostname, port } = new URL(standIn.origin);
    /** A request to the stand-in's address that names another host, as a rebound host name would. */
    const askedFor = (host: string, path: string) => new Promise<string>((resolve, reject) => {
      request({ hostname, port, path, headers: { Host: host } }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (chunk) => { body += chunk; }).on('end', () => resolve(body));
      }).on('error', reject).end();
    });
    const paths = ['/oauth_config.local.json', `${STANDIN_PATH}/authorize?${asking({ redirect_uri: `http://evil.example:${port}/callback.html` })}`, `${STANDIN_PATH}/events`];
    for (const host of [`evil.example:${port}`, 'evil.example', `127.0.0.1.evil.example:${port}`, `localhost.evil.example:${port}`]) {
      for (const path of paths) expect(await askedFor(host, path), `${host} ${path}`).toBe('for the development server');
    }
    expect(standIn.said).toEqual([]);
    // Under its own names it is there.
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      expect(JSON.parse(await askedFor(host, '/oauth_config.local.json')).authorizeUrl).toBe(`http://${host}${STANDIN_PATH}/authorize`);
    }
  });

  it('shows a page that says what it is, and what Allow hands out', async () => {
    const withToken = await startStandIn({ accessToken: LOCAL_TOKEN });
    const res = await realFetch(`${withToken.authorize}?${asking({ redirect_uri: `${withToken.origin}/callback.html` })}`);
    const html = await res.text();
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(html).toContain('<h1>Stand-in for Meta-Wiki</h1>');
    expect(html).toContain('This page is not Wikimedia');
    expect(html).toContain('saving a set is a real, public edit');
    expect(html).not.toContain(LOCAL_TOKEN);

    const without = await startStandIn();
    const other = await (await realFetch(`${without.authorize}?${asking({ redirect_uri: `${without.origin}/callback.html` })}`)).text();
    expect(other).toContain('a made-up one');
    expect(other).not.toContain('real, public edit');
  });

  it('hands out made-up tokens only when asked to, whatever the local file holds', async () => {
    const standIn = await startStandIn({ accessToken: LOCAL_TOKEN }, { madeUpTokens: true });
    const callback = `${standIn.origin}/callback.html`;
    const asked = `${standIn.authorize}?${asking({ redirect_uri: callback })}`;
    expect(await (await realFetch(asked)).text()).toContain('a made-up one');
    const code = new URL(await press('allow', asked)).searchParams.get('code')!;
    const tokens = await (await realFetch(standIn.token, { method: 'POST', body: trading(code, { redirect_uri: callback }) })).text();
    expect(JSON.parse(tokens).access_token).toBe('standin-access-1');
    expect(tokens).not.toContain(LOCAL_TOKEN);
  });

  it('explains what is wrong with a request instead of asking', async () => {
    const standIn = await startStandIn();
    const res = await realFetch(`${standIn.authorize}?${asking({ redirect_uri: 'https://example.org/"><script>alert(1)</script>' })}`);
    const html = await res.text();
    expect(res.status).toBe(400);
    expect(html).toContain(`redirect_uri must be exactly ${standIn.origin}/callback.html`);
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<script>');
    expect(standIn.said).toHaveLength(1);
    // What the page says is written as text, not as markup.
    const quoted = await (await realFetch(`${standIn.authorize}?${asking({ response_type: 'token' })}`)).text();
    expect(quoted).toContain('response_type must be &#34;code&#34;.');
  });

  it('wants a form-encoded POST at the token endpoint', async () => {
    const standIn = await startStandIn();
    const json = await realFetch(standIn.token, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(json.status).toBe(400);
    expect(await json.json()).toMatchObject({ error: 'invalid_request' });
    expect((await realFetch(standIn.token)).status).toBe(404);
    const huge = await realFetch(standIn.token, { method: 'POST', body: new URLSearchParams({ code: 'x'.repeat(20_000) }) });
    expect(huge.status).toBe(400);
  });

  it('trades a code in over HTTP and says what happened, without codes or tokens', async () => {
    const standIn = await startStandIn({ accessToken: LOCAL_TOKEN });
    const callback = `${standIn.origin}/callback.html`;
    const back = new URL(await press('allow', `${standIn.authorize}?${asking({ redirect_uri: callback })}`));
    expect(back.origin + back.pathname).toBe(callback);
    const code = back.searchParams.get('code')!;

    const wrong = await realFetch(standIn.token, { method: 'POST', body: trading(code, { redirect_uri: callback, code_verifier: 'w'.repeat(43) }) });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: 'invalid_grant', error_description: 'Failed to verify code_verifier', message: 'Failed to verify code_verifier' });

    const second = new URL(await press('allow', `${standIn.authorize}?${asking({ redirect_uri: callback })}`)).searchParams.get('code')!;
    const good = await realFetch(standIn.token, { method: 'POST', body: trading(second, { redirect_uri: callback }) });
    expect(good.status).toBe(200);
    expect(good.headers.get('cache-control')).toBe('no-store');
    const tokens = await good.json();
    expect(tokens).toMatchObject({ token_type: 'Bearer', access_token: LOCAL_TOKEN });

    expect(standIn.said).toEqual([
      'authorize: asking Allow or Cancel',
      'Allow: sent back with a code',
      'token: refused (Failed to verify code_verifier)',
      'authorize: asking Allow or Cancel',
      'Allow: sent back with a code',
      'token: code traded in',
    ]);
    expect(await (await realFetch(`${standIn.origin}${STANDIN_PATH}/events`)).json()).toEqual(standIn.said);
    for (const secret of [LOCAL_TOKEN, code, second, tokens.refresh_token]) expect(standIn.said.join('\n')).not.toContain(secret);
  });
});

// ---- The tool, signing in through it ----------------------------------------------------

/**
 * The tool in a browser window on the development server. Requests to the server are real;
 * Wikimedia Commons is answered here, and accepts the developer's token only.
 */
async function openTool(standIn: StandIn, session = new FakeStorage(), address = `${standIn.origin}/#/set/abc123/mark`, name = '') {
  const commonsSaw: string[] = [];
  vi.stubGlobal('fetch', async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input), standIn.origin);
    if (url.origin === 'https://commons.wikimedia.org') {
      const bearer = (init.headers as Record<string, string> | undefined)?.Authorization ?? '';
      commonsSaw.push(bearer);
      const body = bearer === `Bearer ${LOCAL_TOKEN}`
        ? { query: { userinfo: { id: 7, name: 'Example', rights: ['edit', 'skipcaptcha'] } } }
        : { error: { code: 'mwoauth-invalid-authorization', info: 'The authorization headers in your request are not valid.' } };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    }
    if (url.origin !== standIn.origin) throw new Error(`A request left the machine: ${url.origin}`);
    return realFetch(url, init);
  });
  const tab = await loadSignIn(openPage(address, name), session);
  return { tab, commonsSaw };
}

describe('signing in to the tool through the stand-in', () => {
  let local: FakeStorage;
  const useBrowser = () => { local = new FakeStorage(); vi.stubGlobal('localStorage', local); };
  const stored = () => JSON.parse(local.getItem(SESSION_KEY) ?? 'null');

  it('logs in through the sign-in window: authorize, Allow, callback page, token, who am I', async () => {
    useBrowser();
    const standIn = await startStandIn({ accessToken: LOCAL_TOKEN });
    const { tab, commonsSaw } = await openTool(standIn);
    expect(tab.signInConfigured.value).toBe(true);
    expect(tab.auth.devToken).toBe(false); // the flow, not the shortcut
    expect(tab.auth.username).toBeNull();
    expect(commonsSaw).toEqual([]);

    const { outcome, popup, request } = await startLogin(tab);
    expect(request.href.startsWith(`${standIn.authorize}?`)).toBe(true);
    const back = await press('allow', request.href);
    expect(back.startsWith(`${standIn.origin}/callback.html?code=`)).toBe(true);
    const callback = openCallbackPage(back, 'open');
    expect(callback.closedItself).toBe(true);
    await tab.page.receive('message', { origin: callback.posted[0].readableBy, data: callback.posted[0].data });

    expect(await outcome).toBe(true);
    expect(tab.auth.username).toBe('Example');
    expect(tab.auth.error).toBeNull();
    expect(popup.closed).toBe(true);
    expect(commonsSaw).toEqual([`Bearer ${LOCAL_TOKEN}`]);
    expect(stored()).toMatchObject({ access: LOCAL_TOKEN, refresh: expect.stringMatching(/^standin-refresh-/) });
    expect(standIn.said).toEqual(['authorize: asking Allow or Cancel', 'Allow: sent back with a code', 'token: code traded in']);
  });

  it('reports Cancel', async () => {
    useBrowser();
    const standIn = await startStandIn({ accessToken: LOCAL_TOKEN });
    const { tab, commonsSaw } = await openTool(standIn);
    const { outcome, request } = await startLogin(tab);
    const callback = openCallbackPage(await press('cancel', request.href), 'open');
    await tab.page.receive('message', { origin: callback.posted[0].readableBy, data: callback.posted[0].data });
    expect(await outcome).toBe(false);
    expect(tab.auth.error).toBe('cancelled');
    expect(tab.auth.username).toBeNull();
    expect(stored()).toBeNull();
    expect(commonsSaw).toEqual([]);
    expect(standIn.said).toEqual(['authorize: asking Allow or Cancel', 'Cancel: sent back without a code']);
  });

  it('logs in with the whole page when popups are blocked', async () => {
    useBrowser();
    const standIn = await startStandIn({ accessToken: LOCAL_TOKEN });
    const { tab } = await openTool(standIn);
    tab.page.popupsBlocked = true;
    void tab.login();
    await until(() => tab.page.wentTo.length > 0);

    const callback = openCallbackPage(await press('allow', tab.page.wentTo[0]), 'none');
    expect(callback.wentTo!.startsWith(`${standIn.origin}/?code=`)).toBe(true);
    const back = await openTool(standIn, tab.session, callback.wentTo!);
    expect(back.tab.auth.returned).toBe(true);
    expect(back.tab.auth.username).toBe('Example');
    expect(back.tab.page.addressBar).toEqual(['/#/set/abc123/mark']);
    expect(standIn.said.at(-1)).toBe('token: code traded in');
  });

  it('renews an expired session through the stand-in, and logs out', async () => {
    useBrowser();
    const standIn = await startStandIn({ accessToken: LOCAL_TOKEN });
    const { tab } = await openTool(standIn);
    const { outcome, request } = await startLogin(tab);
    const callback = openCallbackPage(await press('allow', request.href), 'open');
    await tab.page.receive('message', { origin: callback.posted[0].readableBy, data: callback.posted[0].data });
    expect(await outcome).toBe(true);
    const before = stored();

    // Four hours later the tool is opened again.
    local.setItem(SESSION_KEY, JSON.stringify({ ...before, expires: Date.now() - 1000 }));
    const later = await openTool(standIn);
    expect(later.tab.auth.username).toBe('Example');
    expect(standIn.said.at(-1)).toBe('token: renewed with a refresh token');
    expect(stored().refresh).not.toBe(before.refresh);
    expect(stored().expires).toBeGreaterThan(Date.now() + 3 * 3600_000);

    later.tab.logout();
    expect(later.tab.auth.username).toBeNull();
    expect(local.getItem(SESSION_KEY)).toBeNull();
    expect((await openTool(standIn)).tab.auth.username).toBeNull();
  });

  it('ends with "not accepted" when there is no local token to hand out', async () => {
    useBrowser();
    const standIn = await startStandIn();
    const { tab, commonsSaw } = await openTool(standIn);
    const { outcome, request } = await startLogin(tab);
    const callback = openCallbackPage(await press('allow', request.href), 'open');
    await tab.page.receive('message', { origin: callback.posted[0].readableBy, data: callback.posted[0].data });
    expect(await outcome).toBe(false);
    expect(commonsSaw).toEqual(['Bearer standin-access-1']);
    expect(tab.auth.error).toBe('The authorization headers in your request are not valid.');
    expect(stored()).toBeNull();
    expect(standIn.said.at(-1)).toBe('token: code traded in');
  });
});
