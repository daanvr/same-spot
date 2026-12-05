/**
 * Logging in with a Wikimedia account: the OAuth 2.0 flow (authorization code
 * with PKCE) as the browser's side of it runs.
 *
 * Meta-Wiki's authorization server and the Commons API are played by
 * `Wikimedia` below. It checks what the real ones check: the client, the
 * callback address, that a code is used once, and that the code verifier
 * belongs to the challenge the sign-in started with.
 *
 * The page Meta-Wiki sends the user back to, public/callback.html, is run as
 * it is: the last part joins it to the sign-in module, all the way round.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSignIn, openCallbackPage, openPage, startLogin, until, type Page } from './browser';
import { FakeStorage } from './helpers';

const SITE = 'https://daanvr.github.io/same-spot/';
const CALLBACK = 'https://daanvr.github.io/same-spot/callback.html';
const AUTHORIZE = 'https://meta.wikimedia.org/w/rest.php/oauth2/authorize';
const TOKEN = 'https://meta.wikimedia.org/w/rest.php/oauth2/access_token';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const LOCAL_FILE = '/oauth_config.local.json';
const CLIENT = 'client-id-for-tests';
const SESSION_KEY = 'samespot:oauth';
const PKCE_KEY = 'samespot:pkce';

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

class Wikimedia {
  username = 'Example';
  /** How Commons answers "who am I": normally, as a stranger, or with an error. */
  identity: 'known' | 'anonymous' | 'error' = 'known';
  expiresIn = 14400;
  refusesRenewal = false;
  /** What the developer's local file holds; null when there is none. */
  localFile: Record<string, string> | null = null;

  authorizeEndpoint = AUTHORIZE;
  tokenEndpoint = TOKEN;
  tokenRequests: URLSearchParams[] = [];
  bearers: string[] = [];
  requested: string[] = [];

  private codes = new Map<string, { challenge: string; callback: string; client: string }>();
  private accessTokens = new Set<string>();
  private refreshTokens = new Set<string>();
  private counter = 0;

  /** The user logs in at Meta-Wiki and allows the tool: what the callback address then carries. */
  allow(authorizeUrl: string) {
    const url = new URL(authorizeUrl);
    const q = url.searchParams;
    const code = `code-${++this.counter}`;
    this.codes.set(code, { challenge: q.get('code_challenge') ?? '', callback: q.get('redirect_uri') ?? '', client: q.get('client_id') ?? '' });
    return { code, state: q.get('state') };
  }

  /** Where Meta-Wiki sends the browser once the user has chosen Allow or Cancel. */
  sendsBackTo(authorizeUrl: string, choice: 'allow' | 'cancel' = 'allow') {
    const q = new URL(authorizeUrl).searchParams;
    const back = new URL(q.get('redirect_uri') ?? '');
    if (choice === 'allow') {
      back.searchParams.set('code', this.allow(authorizeUrl).code);
    } else {
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('error_description', 'The resource owner or authorization server denied the request.');
      back.searchParams.set('hint', 'The user denied the request');
      back.searchParams.set('message', 'The resource owner or authorization server denied the request.');
    }
    back.searchParams.set('state', q.get('state') ?? '');
    return back.href;
  }

  /** A session from an earlier visit. */
  earlierSession(expires: number, withRefreshToken = true) {
    const n = ++this.counter;
    this.accessTokens.add(`access-${n}`);
    if (withRefreshToken) this.refreshTokens.add(`refresh-${n}`);
    return { access: `access-${n}`, refresh: withRefreshToken ? `refresh-${n}` : null, expires };
  }

  /** Out of reach: no connection ('offline') or a server that fails ('failing'). */
  commonsIs: 'up' | 'offline' | 'failing' | 'unauthorized' = 'up';
  tokenEndpointIs: 'up' | 'offline' | 'failing' = 'up';
  /** Requests that would wait for ever if the server never answered. */
  withoutTimeLimit: string[] = [];
  /** A slow token endpoint: it answers once this is settled. */
  tokenAnswersAfter: Promise<void> | null = null;

  fetch = async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    this.requested.push(url);
    if (url === LOCAL_FILE) return this.localFile ? reply(this.localFile) : new Response('Not found', { status: 404 });
    if (!(init.signal instanceof AbortSignal)) this.withoutTimeLimit.push(url);
    if (url === this.tokenEndpoint) {
      await this.tokenAnswersAfter;
      if (this.tokenEndpointIs === 'offline') throw new TypeError('Failed to fetch');
      if (this.tokenEndpointIs === 'failing') return new Response('<h1>Service unavailable</h1>', { status: 503 });
      return this.token(init);
    }
    if (url.startsWith(COMMONS)) {
      if (this.commonsIs === 'offline') throw new TypeError('Failed to fetch');
      if (this.commonsIs === 'failing') return new Response('<h1>Service unavailable</h1>', { status: 503 });
      if (this.commonsIs === 'unauthorized') return new Response('', { status: 401 });
      return this.whoAmI(init);
    }
    return new Response('Not found', { status: 404 });
  };

  private token(init: RequestInit) {
    const p = init.body as URLSearchParams;
    this.tokenRequests.push(p);
    const refuse = (error: string, text: string, status = 400) => reply({ error, error_description: text, message: text }, status);
    if (init.method !== 'POST' || !(p instanceof URLSearchParams)) return refuse('invalid_request', 'A form-encoded POST is required.');
    if (p.get('client_id') !== CLIENT) return refuse('invalid_client', 'Client authentication failed', 401);

    if (p.get('grant_type') === 'authorization_code') {
      const grant = this.codes.get(p.get('code') ?? '');
      this.codes.delete(p.get('code') ?? ''); // a code is good for one use
      if (!grant || grant.client !== CLIENT) return refuse('invalid_grant', 'Authorization code has been revoked');
      if (grant.callback !== p.get('redirect_uri')) return refuse('invalid_grant', 'Redirect URI does not match');
      const challenge = createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url');
      if (challenge !== grant.challenge) return refuse('invalid_grant', 'Failed to verify code_verifier.');
      return this.issue();
    }
    if (p.get('grant_type') === 'refresh_token') {
      // Refresh tokens rotate: each one is good for one renewal.
      if (this.refusesRenewal || !this.refreshTokens.delete(p.get('refresh_token') ?? '')) {
        return refuse('invalid_grant', 'The refresh token is invalid.', 401);
      }
      return this.issue();
    }
    return refuse('unsupported_grant_type', 'The authorization grant type is not supported.');
  }

  private issue() {
    const n = ++this.counter;
    this.accessTokens.add(`access-${n}`);
    this.refreshTokens.add(`refresh-${n}`);
    return reply({ token_type: 'Bearer', expires_in: this.expiresIn, access_token: `access-${n}`, refresh_token: `refresh-${n}` });
  }

  private whoAmI(init: RequestInit) {
    const header = (init.headers as Record<string, string> | undefined)?.Authorization ?? '';
    this.bearers.push(header);
    if (this.identity === 'error' || !this.accessTokens.has(header.replace(/^Bearer /, ''))) {
      return reply({ error: { code: 'mwoauth-invalid-authorization', info: 'The authorization headers in your request are not valid.' } });
    }
    if (this.identity === 'anonymous') return reply({ query: { userinfo: { id: 0, name: '192.0.2.1', anon: true } } });
    return reply({ query: { userinfo: { id: 7, name: this.username, rights: ['edit', 'skipcaptcha'] } } });
  }
}

/** One browser window showing the tool. */
const makePage = (href = `${SITE}#/set/abc123/mark`, name = '') => openPage(href, name);

let wikimedia: Wikimedia;
let local: FakeStorage;
let clientInConfig: string;

/** Load the tool in a window: a fresh instance of the sign-in module, started up. */
function load(page: Page = makePage(), session: FakeStorage = new FakeStorage(), order: { routerFirst?: boolean } = {}) {
  vi.doMock('../src/config', async () => {
    const real = await vi.importActual<typeof import('../src/config')>('../src/config');
    return { config: { ...real.config, oauthClientId: clientInConfig } };
  });
  return loadSignIn(page, session, order);
}

/** callback.html in the sign-in window hands the answer to the window that opened it. */
const callbackMessage = (data: object, origin = new URL(SITE).origin) => ({ origin, data });

const storedSession = () => JSON.parse(local.getItem(SESSION_KEY) ?? 'null');

/** Let the waiting between retries pass at once; answers with what the work ends in. */
async function withoutTheWait<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let done = false;
  const result = work().finally(() => { done = true; });
  result.catch(() => {});
  while (!done) {
    await vi.advanceTimersByTimeAsync(2000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  vi.useRealTimers();
  return result;
}

beforeEach(() => {
  wikimedia = new Wikimedia();
  local = new FakeStorage();
  clientInConfig = CLIENT;
  vi.stubGlobal('localStorage', local);
  vi.stubGlobal('fetch', wikimedia.fetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock('../src/config');
});

describe('before an OAuth client is registered', () => {
  it('offers no login and opens no window', async () => {
    clientInConfig = '';
    const tab = await load();
    expect(tab.signInConfigured.value).toBe(false);
    expect(await tab.login()).toBe(false);
    expect(tab.page.popups).toHaveLength(0);
    expect(tab.auth.ready).toBe(true);
    expect(await tab.getToken()).toBeNull();
  });

  it('takes a code out of the address and says nothing: there is no login to speak of', async () => {
    clientInConfig = '';
    const tab = await load(makePage(`${SITE}?code=x&state=y#/set/abc123/mark`));
    expect(tab.page.location.href).toBe(`${SITE}#/set/abc123/mark`);
    expect(tab.route).toMatchObject({ name: 'mark', setId: 'abc123' });
    expect(tab.auth.returned).toBe(false);
    expect(tab.auth.error).toBeNull();
    expect(wikimedia.requested).toEqual([]);
  });

  it('never asks a public site for the developer\'s local token file', async () => {
    wikimedia.localFile = { accessToken: 'never-served' };
    const tab = await load();
    expect(wikimedia.requested).not.toContain(LOCAL_FILE);
    expect(tab.auth.devToken).toBe(false);
    expect(tab.auth.username).toBeNull();
  });
});

describe('logging in through the sign-in window', () => {
  it('sends the user to Meta-Wiki with a PKCE challenge and this site\'s callback', async () => {
    const tab = await load();
    expect(tab.signInConfigured.value).toBe(true);
    const { popup, request } = await startLogin(tab);

    expect(popup.name).toBe('same-spot-oauth');
    expect(request.origin + request.pathname).toBe(AUTHORIZE);
    const q = request.searchParams;
    expect([...q.keys()].sort()).toEqual(['client_id', 'code_challenge', 'code_challenge_method', 'redirect_uri', 'response_type', 'state']);
    expect(q.get('response_type')).toBe('code');
    expect(q.get('client_id')).toBe(CLIENT);
    expect(q.get('redirect_uri')).toBe(CALLBACK);
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(tab.auth.busy).toBe(true);

    // The verifier stays in this browser; only its hash went out.
    const stash = JSON.parse(tab.session.getItem(PKCE_KEY)!);
    expect(stash.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(request.href).not.toContain(stash.verifier);
    expect(createHash('sha256').update(stash.verifier).digest('base64url')).toBe(q.get('code_challenge'));
    expect(stash.state).toBe(q.get('state'));
  });

  it('trades the code for tokens, proves it started the sign-in, and learns who the user is', async () => {
    const tab = await load();
    const { outcome, popup, request } = await startLogin(tab);
    const { code, state } = wikimedia.allow(request.href);

    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));

    expect(await outcome).toBe(true);
    expect(wikimedia.tokenRequests).toHaveLength(1);
    const sent = wikimedia.tokenRequests[0];
    expect([...sent.keys()].sort()).toEqual(['client_id', 'code', 'code_verifier', 'grant_type', 'redirect_uri']);
    expect(sent.get('grant_type')).toBe('authorization_code');
    expect(sent.get('redirect_uri')).toBe(CALLBACK);
    expect(wikimedia.bearers).toEqual(['Bearer access-2']);

    expect(tab.auth.username).toBe('Example');
    expect(tab.canAddLinks.value).toBe(true);
    expect(tab.auth.error).toBeNull();
    expect(tab.auth.busy).toBe(false);
    expect(popup.closed).toBe(true);
    expect(await tab.getToken()).toBe('access-2');
    expect(storedSession()).toMatchObject({ access: 'access-2', refresh: 'refresh-2' });
    expect(tab.session.getItem(PKCE_KEY)).toBeNull();
  });

  it('uses a new state and verifier for every attempt', async () => {
    const tab = await load();
    const first = await startLogin(tab);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth-error', error: 'access_denied', message: 'Denied' }));
    expect(await first.outcome).toBe(false);
    expect(tab.auth.error).toBe('cancelled');
    const second = await startLogin(tab);
    expect(tab.auth.error).toBeNull(); // the earlier attempt's problem is not this one's
    expect(second.request.searchParams.get('state')).not.toBe(first.request.searchParams.get('state'));
    expect(second.request.searchParams.get('code_challenge')).not.toBe(first.request.searchParams.get('code_challenge'));
  });

  it('does not trade in a code that comes with another state', async () => {
    const tab = await load();
    const { outcome, request } = await startLogin(tab);
    const { code } = wikimedia.allow(request.href);

    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state: 'someone-elses-state' }));

    expect(await outcome).toBe(false);
    expect(wikimedia.tokenRequests).toHaveLength(0);
    expect(tab.auth.error).toBe('unverified');
    expect(tab.auth.username).toBeNull();
    expect(storedSession()).toBeNull();
  });

  it('ignores answers from other sites', async () => {
    const tab = await load();
    const { outcome, request } = await startLogin(tab);
    const { code, state } = wikimedia.allow(request.href);

    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }, 'https://example.org'));
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth-error', message: 'Nope' }, 'https://example.org'));
    expect(wikimedia.tokenRequests).toHaveLength(0);
    expect(tab.auth.busy).toBe(true);

    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));
    expect(await outcome).toBe(true);
  });

  it('says so when the user chooses Cancel at Meta-Wiki', async () => {
    const tab = await load();
    const { outcome } = await startLogin(tab);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth-error', error: 'access_denied', message: 'The resource owner denied the request.' }));
    expect(await outcome).toBe(false);
    expect(tab.auth.error).toBe('cancelled');
    expect(tab.auth.busy).toBe(false);
    expect(wikimedia.tokenRequests).toHaveLength(0);
    expect(tab.session.getItem(PKCE_KEY)).toBeNull(); // nothing of the attempt is kept
  });

  it('passes on what the server says when it refuses for another reason', async () => {
    const tab = await load();
    const { outcome } = await startLogin(tab);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth-error', error: 'invalid_request', message: 'The consumer is not approved.' }));
    expect(await outcome).toBe(false);
    expect(tab.auth.error).toBe('The consumer is not approved.');
  });

  it('reports why the token request was refused', async () => {
    const tab = await load();
    const { outcome, request } = await startLogin(tab);
    const { code, state } = wikimedia.allow(request.href);
    wikimedia.allow(request.href); // unrelated
    // The code was already used once (say, by a double delivery).
    await wikimedia.fetch(TOKEN, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: CLIENT, code, redirect_uri: CALLBACK, code_verifier: 'x' }) });

    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));
    expect(await outcome).toBe(false);
    expect(tab.auth.error).toBe('Authorization code has been revoked');
    expect(tab.auth.username).toBeNull();
    expect(storedSession()).toBeNull();
  });

  it('keeps one sign-in window when Log in is pressed twice', async () => {
    const tab = await load();
    const { outcome, popup } = await startLogin(tab);
    const again = tab.login();
    expect(again).toBe(outcome);
    expect(tab.page.popups).toHaveLength(1);
    expect(popup.focused).toBe(1);
  });

  it('gives up quietly when the sign-in window is closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const tab = await load();
    const { outcome, popup } = await startLogin(tab);
    let settled: boolean | undefined;
    void outcome.then((ok) => { settled = ok; });

    vi.advanceTimersByTime(5000);
    await Promise.resolve();
    expect(settled).toBeUndefined(); // still open: keep waiting

    popup.closed = true;
    vi.advanceTimersByTime(600); // noticed
    vi.advanceTimersByTime(2100); // the answer may still be in flight
    expect(await outcome).toBe(false);
    expect(tab.auth.error).toBeNull();
    expect(tab.auth.busy).toBe(false);
    expect(tab.session.getItem(PKCE_KEY)).toBeNull(); // nothing of the attempt is kept
  });

  it('waits for a slow answer from the server, although the sign-in window has closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    let answer!: () => void;
    wikimedia.tokenAnswersAfter = new Promise((resolve) => { answer = resolve; });
    const tab = await load();
    const { outcome, popup, request } = await startLogin(tab);
    let settled: boolean | undefined;
    void outcome.then((ok) => { settled = ok; });

    // The callback page hands over the code and closes its window; the token endpoint takes its time.
    const { code, state } = wikimedia.allow(request.href);
    const handled = tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));
    popup.closed = true;
    await until(() => wikimedia.requested.includes(TOKEN)); // asked, not answered yet
    vi.advanceTimersByTime(10_000);
    await Promise.resolve();
    expect(settled).toBeUndefined(); // not given up on
    expect(tab.auth.busy).toBe(true);

    answer();
    await handled;
    expect(await outcome).toBe(true);
    expect(tab.auth.username).toBe('Example');
  });

  it('does not let a window that closed during an earlier attempt end the next one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const tab = await load();
    const first = await startLogin(tab);
    first.popup.closed = true;
    vi.advanceTimersByTime(600); // noticed: the answer gets two more seconds
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth-error', error: 'access_denied', message: 'Denied' }));
    expect(await first.outcome).toBe(false);

    const second = await startLogin(tab); // straight away
    let settled: boolean | undefined;
    void second.outcome.then((ok) => { settled = ok; });
    vi.advanceTimersByTime(3000); // the first attempt's two seconds run out
    await Promise.resolve();
    expect(settled).toBeUndefined();
    expect(tab.auth.busy).toBe(true);

    const { code, state } = wikimedia.allow(second.request.href);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));
    expect(await second.outcome).toBe(true);
  });

  it('gives the servers a time limit to answer', async () => {
    const tab = await load();
    const { outcome, request } = await startLogin(tab);
    const { code, state } = wikimedia.allow(request.href);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));
    expect(await outcome).toBe(true);
    expect(wikimedia.requested).toHaveLength(2); // the token endpoint and "who am I"
    expect(wikimedia.withoutTimeLimit).toEqual([]);
  });

  it('is not signed in when Commons does not recognise the user', async () => {
    wikimedia.identity = 'anonymous';
    const tab = await load();
    const { outcome, request } = await startLogin(tab);
    const { code, state } = wikimedia.allow(request.href);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));
    expect(await outcome).toBe(false);
    expect(tab.auth.error).toBe('rejected');
    expect(tab.auth.username).toBeNull();
    expect(storedSession()).toBeNull();
  });
});

describe('when the sign-in window cannot reach the window that opened it', () => {
  it('gets its own copy of the verifier, finishes by itself, and the first window follows', async () => {
    const first = await load();
    const { outcome, popup, request } = await startLogin(first);
    expect(JSON.parse(popup.sessionStorage.getItem(PKCE_KEY)!).state).toBe(request.searchParams.get('state'));
    const { code, state } = wikimedia.allow(request.href);

    // callback.html found no opener and sent the sign-in window on to the tool itself.
    const signInWindow = await load(makePage(`${SITE}?code=${code}&state=${state}`, 'same-spot-oauth'), popup.sessionStorage);
    expect(signInWindow.auth.username).toBe('Example');
    expect(signInWindow.page.addressBar).toEqual(['/same-spot/#/set/abc123/mark']);
    expect(signInWindow.page.closed).toBe(true);
    expect(wikimedia.tokenRequests).toHaveLength(1);

    // The browser tells the first window that the session appeared.
    await first.page.receive('storage', { key: SESSION_KEY, newValue: local.getItem(SESSION_KEY) });
    expect(await outcome).toBe(true);
    expect(first.auth.username).toBe('Example');
    expect(first.auth.busy).toBe(false);
    expect(wikimedia.tokenRequests).toHaveLength(1); // the code was traded in once
  });
});

describe('logging in with the whole page, when popups are blocked', () => {
  async function leaveForMeta() {
    const before = makePage();
    before.popupsBlocked = true;
    const tab = await load(before);
    void tab.login();
    await until(() => before.wentTo.length > 0);
    expect(before.wentTo).toHaveLength(1);
    expect(before.wentTo[0].startsWith(`${AUTHORIZE}?`)).toBe(true);
    return { tab, authorizeUrl: before.wentTo[0] };
  }

  it('goes to Meta-Wiki and comes back signed in, at the place the user left', async () => {
    const { tab, authorizeUrl } = await leaveForMeta();
    const { code, state } = wikimedia.allow(authorizeUrl);

    // callback.html sends the browser on to the tool, which loads afresh.
    const back = await load(makePage(`${SITE}?code=${code}&state=${state}`), tab.session);
    expect(back.auth.ready).toBe(true);
    expect(back.auth.returned).toBe(true);
    expect(back.auth.username).toBe('Example');
    expect(back.auth.error).toBeNull();
    expect(back.page.addressBar).toEqual(['/same-spot/#/set/abc123/mark']);
    expect(back.page.location.href).toBe(`${SITE}#/set/abc123/mark`); // the code is out of the address
    expect(back.route).toMatchObject({ name: 'mark', setId: 'abc123' }); // and the tool shows that place
    expect(back.page.closed).toBe(false);
    expect(back.session.getItem(PKCE_KEY)).toBeNull();
    expect(wikimedia.tokenRequests).toHaveLength(1);
    expect(wikimedia.tokenRequests[0].get('redirect_uri')).toBe(CALLBACK);
  });

  it('comes back with the reason when the user chose Cancel', async () => {
    const { tab } = await leaveForMeta();
    const back = await load(makePage(`${SITE}?oauth_error=access_denied&oauth_message=Denied`), tab.session);
    expect(back.auth.returned).toBe(true);
    expect(back.auth.error).toBe('cancelled');
    expect(back.auth.username).toBeNull();
    expect(back.page.addressBar).toEqual(['/same-spot/#/set/abc123/mark']);
    expect(back.route).toMatchObject({ name: 'mark', setId: 'abc123' });
    expect(back.session.getItem(PKCE_KEY)).toBeNull();
    expect(wikimedia.tokenRequests).toHaveLength(0);
  });

  it('shows the place the user left from the first moment, whichever part of the tool starts first', async () => {
    for (const routerFirst of [true, false]) {
      const { tab, authorizeUrl } = await leaveForMeta();
      const { code, state } = wikimedia.allow(authorizeUrl);
      const back = await load(makePage(`${SITE}?code=${code}&state=${state}`), tab.session, { routerFirst });
      // Before anything was awaited: no moment with the overview on screen or the code in the address.
      expect(back.startedAt, `router first: ${routerFirst}`).toMatchObject({ name: 'mark', setId: 'abc123' });
      expect(back.auth.username).toBe('Example');
    }
  });

  it('offers "Log in" again when the user comes back with the Back button', async () => {
    const { tab } = await leaveForMeta();
    expect(tab.auth.busy).toBe(true);
    await tab.page.receive('pageshow', { persisted: false }); // the first showing of a page: nothing to it
    expect(tab.auth.busy).toBe(true);

    await tab.page.receive('pageshow', { persisted: true }); // the page as it was left, shown again
    expect(tab.auth.busy).toBe(false);
    expect(tab.auth.error).toBeNull();
    expect(tab.session.getItem(PKCE_KEY)).toBeNull();

    // And logging in works again.
    const before = tab.page.wentTo.length;
    void tab.login();
    await until(() => tab.page.wentTo.length > before);
  });

  it('does not take a sign-in window for the Back button', async () => {
    const tab = await load();
    const { outcome, request } = await startLogin(tab);
    await tab.page.receive('pageshow', { persisted: true });
    expect(tab.auth.busy).toBe(true);
    const { code, state } = wikimedia.allow(request.href);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));
    expect(await outcome).toBe(true);
  });

  it('comes back to the overview when that is where the user left', async () => {
    const before = makePage(SITE);
    before.popupsBlocked = true;
    const tab = await load(before);
    void tab.login();
    await until(() => before.wentTo.length > 0);
    const { code, state } = wikimedia.allow(before.wentTo[0]);
    const back = await load(makePage(`${SITE}?code=${code}&state=${state}`), tab.session);
    expect(back.page.location.href).toBe(SITE);
    expect(back.route.name).toBe('home');
    expect(back.auth.username).toBe('Example');
  });

  it('does not act on a code in the address that this browser never asked for', async () => {
    const elsewhere = await load();
    const { request } = await startLogin(elsewhere);
    const { code, state } = wikimedia.allow(request.href);

    // Someone is sent a link with a code and state in it; this browser started no sign-in.
    const victim = await load(makePage(`${SITE}?code=${code}&state=${state}#/set/abc123/mark`), new FakeStorage());
    expect(wikimedia.tokenRequests).toHaveLength(0);
    expect(victim.auth.username).toBeNull();
    expect(victim.auth.returned).toBe(true);
    expect(victim.auth.error).toBe('unverified');
    expect(victim.page.location.href).toBe(`${SITE}#/set/abc123/mark`); // the code does not stay in the address
  });

  it('keeps an earlier login when such a link is opened', async () => {
    local.setItem(SESSION_KEY, JSON.stringify(wikimedia.earlierSession(Date.now() + 3600_000)));
    const tab = await load(makePage(`${SITE}?code=made-up&state=made-up`), new FakeStorage());
    expect(wikimedia.tokenRequests).toHaveLength(0);
    expect(tab.auth.username).toBe('Example');
    expect(tab.auth.error).toBe('unverified');
    expect(storedSession()).not.toBeNull();
  });

  it('says nothing about a reason in the address that this browser never asked for', async () => {
    const tab = await load(makePage(`${SITE}?oauth_error=server_error&oauth_message=Your+account+is+locked#/set/abc123/mark`), new FakeStorage());
    expect(tab.auth.returned).toBe(false);
    expect(tab.auth.error).toBeNull();
    expect(tab.page.location.href).toBe(`${SITE}#/set/abc123/mark`);
  });

  it('keeps what the server says to a few lines', async () => {
    const { tab } = await leaveForMeta();
    const back = await load(makePage(`${SITE}?oauth_error=server_error&oauth_message=${'x'.repeat(2000)}`), tab.session);
    expect(back.auth.error).toBe('x'.repeat(300));
  });

  it('rejects a code that comes back with another state, or with none', async () => {
    for (const state of ['&state=forged', '&state=', '']) {
      const { tab, authorizeUrl } = await leaveForMeta();
      const { code } = wikimedia.allow(authorizeUrl);
      const back = await load(makePage(`${SITE}?code=${code}${state}`), tab.session);
      expect(back.auth.error, state).toBe('unverified');
      expect(back.auth.username).toBeNull();
      expect(back.page.location.href).toBe(`${SITE}#/set/abc123/mark`);
      expect(wikimedia.tokenRequests).toHaveLength(0);
    }
  });

  it('leaves an ordinary address alone', async () => {
    for (const address of [SITE, `${SITE}#/set/abc123/mark`, `${SITE}?state=x#/set/abc123/mark`, `${SITE}?lang=nl`]) {
      const tab = await load(makePage(address));
      expect(tab.page.addressBar, address).toEqual([]);
      expect(tab.auth.returned).toBe(false);
    }
  });
});

describe('staying logged in', () => {
  const HOUR = 3600_000;

  async function loggedIn() {
    const tab = await load();
    const { outcome, request } = await startLogin(tab);
    const { code, state } = wikimedia.allow(request.href);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }));
    expect(await outcome).toBe(true);
    return tab;
  }

  it('is still logged in after a reload', async () => {
    await loggedIn();
    const reloaded = await load();
    expect(reloaded.auth.username).toBe('Example');
    expect(await reloaded.getToken()).toBe('access-2');
    expect(wikimedia.tokenRequests).toHaveLength(1);
  });

  it('renews the access token shortly before it runs out, once for everyone who asks', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    const tab = await loggedIn();

    vi.setSystemTime(new Date('2026-12-05T13:54:00Z')); // six minutes left of four hours
    expect(await tab.getToken()).toBe('access-2');
    expect(wikimedia.tokenRequests).toHaveLength(1);

    vi.setSystemTime(new Date('2026-12-05T13:56:00Z')); // four minutes left
    const tokens = await Promise.all([tab.getToken(), tab.getToken(), tab.getToken()]);
    expect(tokens).toEqual(['access-3', 'access-3', 'access-3']);
    expect(wikimedia.tokenRequests).toHaveLength(2);
    const renewal = wikimedia.tokenRequests[1];
    expect([...renewal.keys()].sort()).toEqual(['client_id', 'grant_type', 'refresh_token']);
    expect(renewal.get('grant_type')).toBe('refresh_token');
    expect(renewal.get('refresh_token')).toBe('refresh-2');
    // The refresh token was good for one use: the next renewal needs the new one.
    expect(storedSession()).toMatchObject({ access: 'access-3', refresh: 'refresh-3' });
    expect(storedSession().expires).toBe(Date.parse('2026-12-05T13:56:00Z') + 4 * HOUR - 5 * 60_000);

    vi.setSystemTime(new Date('2026-12-05T18:00:00Z'));
    expect(await tab.getToken()).toBe('access-4');
    expect(wikimedia.tokenRequests[2].get('refresh_token')).toBe('refresh-3');
  });

  it('renews an expired session when the tool is opened again', async () => {
    local.setItem(SESSION_KEY, JSON.stringify(wikimedia.earlierSession(Date.now() - HOUR)));
    const tab = await load();
    expect(tab.auth.username).toBe('Example');
    expect(wikimedia.tokenRequests).toHaveLength(1);
    expect(wikimedia.tokenRequests[0].get('grant_type')).toBe('refresh_token');
    expect(wikimedia.bearers).toEqual(['Bearer access-2']);
  });

  it('logs out when the session can no longer be renewed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    local.setItem(SESSION_KEY, JSON.stringify(wikimedia.earlierSession(Date.now() - HOUR)));
    wikimedia.refusesRenewal = true;
    const tab = await load();
    expect(tab.auth.username).toBeNull();
    expect(await tab.getToken()).toBeNull();
    expect(storedSession()).toBeNull();
    expect(wikimedia.bearers).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('stays logged in when Commons cannot be reached, and catches up when the connection is back', async () => {
    for (const trouble of ['offline', 'failing'] as const) {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      local.setItem(SESSION_KEY, JSON.stringify(wikimedia.earlierSession(Date.now() + HOUR)));
      wikimedia.commonsIs = trouble;
      const tab = await withoutTheWait(() => load());
      expect(tab.auth.username, trouble).toBeNull(); // nobody to ask who this is
      expect(tab.auth.error).toBeTruthy();
      expect(storedSession(), trouble).not.toBeNull(); // but the login is not thrown away

      wikimedia.commonsIs = 'up';
      await tab.page.receive('online', {});
      await until(() => tab.auth.username === 'Example');
      expect(tab.auth.error).toBeNull();
      warn.mockRestore();
    }
  });

  it('forgets a session that Commons answers "not authorised" to', async () => {
    local.setItem(SESSION_KEY, JSON.stringify(wikimedia.earlierSession(Date.now() + HOUR)));
    wikimedia.commonsIs = 'unauthorized';
    const tab = await load();
    expect(tab.auth.username).toBeNull();
    expect(storedSession()).toBeNull();
  });

  it('keeps the session when the token cannot be renewed for lack of an answer', async () => {
    for (const trouble of ['offline', 'failing'] as const) {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const session = wikimedia.earlierSession(Date.now() - HOUR);
      local.setItem(SESSION_KEY, JSON.stringify(session));
      wikimedia.tokenEndpointIs = trouble;
      const tab = await load();
      expect(tab.auth.username, trouble).toBeNull();
      expect(await tab.getToken()).toBeNull();
      expect(storedSession(), trouble).toEqual(session); // refresh token and all
      expect(wikimedia.bearers).toEqual([]);
      expect(warn).toHaveBeenCalled();

      wikimedia.tokenEndpointIs = 'up';
      await tab.page.receive('online', {});
      await until(() => tab.auth.username === 'Example');
      expect(storedSession().refresh).not.toBe(session.refresh);
      wikimedia.bearers = [];
      warn.mockRestore();
    }
  });

  it('does not ask again when the connection is back and all is well', async () => {
    const tab = await loggedIn();
    const asked = wikimedia.requested.length;
    await tab.page.receive('online', {});
    expect(wikimedia.requested).toHaveLength(asked);
    const stranger = await load(makePage(), new FakeStorage());
    stranger.logout();
    await stranger.page.receive('online', {});
    expect(stranger.auth.username).toBeNull();
  });

  it('logs out when an expired session has no refresh token', async () => {
    local.setItem(SESSION_KEY, JSON.stringify(wikimedia.earlierSession(Date.now() - HOUR, false)));
    const tab = await load();
    expect(tab.auth.username).toBeNull();
    expect(storedSession()).toBeNull();
    expect(wikimedia.tokenRequests).toHaveLength(0);
  });

  it('forgets a stored session that Commons no longer accepts', async () => {
    local.setItem(SESSION_KEY, JSON.stringify({ access: 'revoked', refresh: 'revoked', expires: Date.now() + HOUR }));
    const tab = await load();
    expect(tab.auth.username).toBeNull();
    expect(tab.auth.error).toBe('The authorization headers in your request are not valid.');
    expect(storedSession()).toBeNull();
  });

  it('logs out on request, and leaves nothing behind', async () => {
    const tab = await loggedIn();
    tab.logout();
    expect(tab.auth.username).toBeNull();
    expect(await tab.getToken()).toBeNull();
    expect(local.getItem(SESSION_KEY)).toBeNull();
    expect(local.length).toBe(0);
    const reloaded = await load();
    expect(reloaded.auth.username).toBeNull();
  });

  it('follows another tab that logs in or out', async () => {
    const tab = await load();
    expect(tab.auth.username).toBeNull();

    const session = JSON.stringify(wikimedia.earlierSession(Date.now() + HOUR));
    local.setItem(SESSION_KEY, session);
    await tab.page.receive('storage', { key: SESSION_KEY, newValue: session });
    expect(tab.auth.username).toBe('Example');

    await tab.page.receive('storage', { key: 'samespot:index', newValue: '{}' }); // not about logging in
    expect(tab.auth.username).toBe('Example');

    local.removeItem(SESSION_KEY);
    await tab.page.receive('storage', { key: SESSION_KEY, newValue: null });
    expect(tab.auth.username).toBeNull();
    expect(await tab.getToken()).toBeNull();
  });
});

describe('on a developer\'s machine', () => {
  const DEV = 'http://localhost:5183/';

  it('logs in with the token from the local file, without any flow', async () => {
    clientInConfig = '';
    const token = wikimedia.earlierSession(0).access;
    wikimedia.localFile = { accessToken: token };
    const tab = await load(makePage(DEV));
    expect(wikimedia.requested[0]).toBe(LOCAL_FILE);
    expect(tab.auth.devToken).toBe(true);
    expect(tab.auth.username).toBe('Example');
    expect(tab.signInConfigured.value).toBe(true);
    expect(await tab.login()).toBe(true);
    expect(tab.page.popups).toHaveLength(0);
    // Kept in memory only, and not a session that "Log out" could end.
    expect(local.length).toBe(0);
    tab.logout();
    expect(tab.auth.username).toBe('Example');
    expect(await tab.getToken()).toBe(token);
  });

  it('works without a local file', async () => {
    clientInConfig = '';
    const tab = await load(makePage(DEV));
    expect(wikimedia.requested).toEqual([LOCAL_FILE]);
    expect(tab.signInConfigured.value).toBe(false);
    expect(tab.auth.devToken).toBe(false);
  });

  it('can run the flow against another authorization server', async () => {
    clientInConfig = '';
    wikimedia.localFile = { clientId: CLIENT, authorizeUrl: '/stand-in/authorize', tokenUrl: '/stand-in/access_token' };
    wikimedia.tokenEndpoint = '/stand-in/access_token';
    const tab = await load(makePage(DEV));
    const { outcome, popup, request } = await startLogin(tab);
    expect(popup.location.href.startsWith('/stand-in/authorize?')).toBe(true);
    expect(request.searchParams.get('redirect_uri')).toBe('http://localhost:5183/callback.html');
    const { code, state } = wikimedia.allow(request.href);
    await tab.page.receive('message', callbackMessage({ type: 'same-spot-oauth', code, state }, 'http://localhost:5183'));
    expect(await outcome).toBe(true);
    expect(tab.auth.devToken).toBe(false);
    expect(wikimedia.requested).toContain('/stand-in/access_token');
    expect(wikimedia.requested).not.toContain(TOKEN);
  });
});

describe('the page Meta-Wiki sends the user back to (callback.html)', () => {
  const ORIGIN = 'https://daanvr.github.io';

  it('hands the code to the window that opened it, readable by this site only, and closes', () => {
    const did = openCallbackPage(`${CALLBACK}?code=abc%2B1&state=xyz`, 'open');
    expect(did.posted).toEqual([{ data: { type: 'same-spot-oauth', code: 'abc+1', state: 'xyz' }, readableBy: ORIGIN }]);
    expect(did.closedItself).toBe(true);
    expect(did.wentTo).toBeNull();
  });

  it('tells that window why there is no code', () => {
    const did = openCallbackPage(`${CALLBACK}?error=access_denied&error_description=Denied+by+the+user&message=Something+else&state=xyz`, 'open');
    expect(did.posted).toEqual([{ data: { type: 'same-spot-oauth-error', error: 'access_denied', message: 'Denied by the user' }, readableBy: ORIGIN }]);
    expect(did.closedItself).toBe(true);
    expect(openCallbackPage(`${CALLBACK}?error=server_error&message=Something+else`, 'open').posted[0].data.message).toBe('Something else');
  });

  it('goes on to the tool with the code when there is no window to report to', () => {
    for (const opener of ['none', 'closed'] as const) {
      const did = openCallbackPage(`${CALLBACK}?code=a%26b%3Dc&state=x%20y`, opener);
      expect(did.posted).toEqual([]);
      expect(did.closedItself).toBe(false);
      expect(did.wentTo).toBe(`${SITE}?code=a%26b%3Dc&state=x%20y`);
      expect(new URL(did.wentTo!).searchParams.get('code')).toBe('a&b=c');
    }
  });

  it('goes on to the tool with the reason when there is no code either', () => {
    const did = openCallbackPage(`${CALLBACK}?error=access_denied&error_description=Denied+by+the+user&state=xyz`, 'none');
    expect(did.wentTo).toBe(`${SITE}?oauth_error=access_denied&oauth_message=Denied%20by%20the%20user`);
  });
});

describe('all the way round: the tool, Meta-Wiki, the callback page, and back', () => {
  it('logs in through the sign-in window', async () => {
    const tab = await load();
    const { outcome, popup, request } = await startLogin(tab);

    const back = wikimedia.sendsBackTo(request.href);
    expect(back.startsWith(`${CALLBACK}?code=`)).toBe(true);
    const callback = openCallbackPage(back, 'open');
    expect(callback.posted).toHaveLength(1);
    await tab.page.receive('message', { origin: callback.posted[0].readableBy, data: callback.posted[0].data });

    expect(await outcome).toBe(true);
    expect(tab.auth.username).toBe('Example');
    expect(popup.closed).toBe(true);
    expect(await tab.getToken()).toBe('access-2');
  });

  it('reports Cancel in the sign-in window', async () => {
    const tab = await load();
    const { outcome, request } = await startLogin(tab);
    const callback = openCallbackPage(wikimedia.sendsBackTo(request.href, 'cancel'), 'open');
    await tab.page.receive('message', { origin: callback.posted[0].readableBy, data: callback.posted[0].data });
    expect(await outcome).toBe(false);
    expect(tab.auth.error).toBe('cancelled');
    expect(wikimedia.tokenRequests).toHaveLength(0);
  });

  async function throughTheWholePage(choice: 'allow' | 'cancel') {
    const before = makePage();
    before.popupsBlocked = true;
    const tab = await load(before);
    void tab.login();
    await until(() => before.wentTo.length > 0);
    const callback = openCallbackPage(wikimedia.sendsBackTo(before.wentTo[0], choice), 'none');
    expect(callback.wentTo!.startsWith(`${SITE}?`)).toBe(true);
    return load(makePage(callback.wentTo!), tab.session);
  }

  it('logs in with the whole page when popups are blocked', async () => {
    const back = await throughTheWholePage('allow');
    expect(back.auth.returned).toBe(true);
    expect(back.auth.username).toBe('Example');
    expect(back.page.addressBar).toEqual(['/same-spot/#/set/abc123/mark']);
    expect(wikimedia.tokenRequests).toHaveLength(1);
  });

  it('reports Cancel with the whole page', async () => {
    const back = await throughTheWholePage('cancel');
    expect(back.auth.returned).toBe(true);
    expect(back.auth.error).toBe('cancelled');
    expect(back.auth.username).toBeNull();
    expect(back.page.addressBar).toEqual(['/same-spot/#/set/abc123/mark']);
    expect(wikimedia.tokenRequests).toHaveLength(0);
  });

  it('finishes in the sign-in window when that cannot reach the window that opened it', async () => {
    const first = await load();
    const { outcome, popup, request } = await startLogin(first);
    const callback = openCallbackPage(wikimedia.sendsBackTo(request.href), 'none');
    const signInWindow = await load(makePage(callback.wentTo!, popup.name), popup.sessionStorage);
    expect(signInWindow.auth.username).toBe('Example');
    expect(signInWindow.page.closed).toBe(true);
    await first.page.receive('storage', { key: SESSION_KEY, newValue: local.getItem(SESSION_KEY) });
    expect(await outcome).toBe(true);
    expect(first.auth.username).toBe('Example');
  });
});
