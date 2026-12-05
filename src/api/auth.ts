/**
 * Wikimedia sign-in: OAuth 2.0 authorization code + PKCE, entirely in the
 * browser (a public client: no secret, no backend, works from a static host).
 *
 * Sign-in opens Meta-Wiki's authorize page in a popup; callback.html hands the
 * code back (postMessage; a full-page redirect is the fallback when popups
 * are blocked) and it is exchanged at Meta's token endpoint, which allows
 * CORS. The session lives in localStorage; access tokens (~4 h) are renewed
 * with the rotating refresh token.
 *
 * The requests are the ones MediaWiki documents for a non-confidential client
 * (https://www.mediawiki.org/wiki/OAuth/For_Developers#OAuth_2.0), field for
 * field what Wikimedia's own browser example sends
 * (https://github.com/wikimedia/apiclient-wiki).
 *
 * On a developer's machine a local override (see devOverride.ts) can supply an
 * owner-only access token instead, which skips the flow entirely, or point the
 * flow at another authorization server (the stand-in of `npm run dev:standin`).
 */
import { computed, reactive } from 'vue';
import { config } from '../config';
import { api, ApiError } from './http';
import { loadDevOverride } from './devOverride';

interface Session {
  access: string;
  refresh: string | null;
  /** Epoch ms after which the access token is renewed. */
  expires: number;
}

const SESSION_KEY = 'samespot:oauth';
const PKCE_KEY = 'samespot:pkce';

/** Problems this module recognises itself; anything else in `auth.error` is the server's own text. */
export type AuthProblem = 'cancelled' | 'unverified' | 'rejected';

export const auth = reactive({
  /** The start-up check (override / stored session / who-am-I) has finished. */
  ready: false,
  username: null as string | null,
  rights: [] as string[],
  /** Signed in through the local development override token. */
  devToken: false,
  busy: false,
  /** Why signing in did not work: an AuthProblem, or what the server said. */
  error: null as AuthProblem | string | null,
  /** This page load is the return from a full-page sign-in (the popup was blocked). */
  returned: false,
});

const POPUP_NAME = 'same-spot-oauth';
/** How long the authorization server and Commons get to answer while signing in. */
const ANSWER_WITHIN = 30_000;

/** One press of "Log in", until it is clear how it ended. */
interface Attempt {
  promise: Promise<boolean>;
  resolve: (ok: boolean) => void;
  popup: Window | null;
  timer: number | undefined;
  /** The sign-in window has handed over its answer: that it closes now means nothing. */
  answered: boolean;
}

let overrideToken: string | null = null;
let clientId: string = config.oauthClientId;
let authorizeUrl: string = config.oauthAuthorize;
let tokenUrl: string = config.oauthToken;
let session: Session | null = null;
let refreshing: Promise<string | null> | null = null;
let pending: Attempt | null = null;

const state = reactive({ configured: !!config.oauthClientId });

/** Sign-in can be offered: an OAuth client is configured (or a dev token is present). */
export const signInConfigured = computed(() => state.configured);
export const signedIn = computed(() => !!auth.username);

/**
 * May this account add clickable external links without a CAPTCHA?
 * (Autoconfirmed accounts carry the `skipcaptcha` right on Wikimedia wikis.)
 */
export const canAddLinks = computed(() => auth.rights.includes('skipcaptcha'));

function storeSession(s: Session | null) {
  session = s;
  try {
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  } catch { /* storage unavailable: the session lasts for this page view */ }
}

// ---- PKCE ---------------------------------------------------------------------
const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const randomToken = (bytes: number) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

/** The S256 code challenge that belongs to a verifier. */
async function challengeFor(verifier: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

interface Stash { verifier: string; state: string; ret: string }

function readStash(): Stash | null {
  try {
    const stash = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null');
    return stash && typeof stash.verifier === 'string' && typeof stash.state === 'string' ? stash : null;
  } catch {
    return null;
  }
}

/** The registered callback: callback.html next to index.html. */
const redirectUri = () => new URL('callback.html', location.href.split(/[?#]/)[0]).href;

// ---- Token exchange & refresh ---------------------------------------------------
/** The authorization server answered, and the answer was no. */
class Refused extends Error {}

async function tokenRequest(params: Record<string, string>): Promise<string> {
  const r = await fetch(tokenUrl, { method: 'POST', body: new URLSearchParams(params), signal: AbortSignal.timeout(ANSWER_WITHIN) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.access_token) {
    const message = j?.error_description || j?.message || j?.error || `Token request failed (HTTP ${r.status})`;
    // A 4xx is the server saying no. Anything else is the server not managing to answer.
    throw r.status >= 400 && r.status < 500 ? new Refused(message) : new Error(message);
  }
  storeSession({
    access: j.access_token,
    refresh: j.refresh_token || session?.refresh || null,
    // Renew five minutes early so a token never expires in the middle of a save.
    expires: Date.now() + Math.max(60, (j.expires_in || 14400) - 300) * 1000,
  });
  return j.access_token;
}

async function exchangeCode(code: string, returnedState: string | null) {
  const stash = readStash();
  // Not the answer to the request this window made: never trade the code in.
  if (!stash || stash.state !== returnedState) throw new Error('unverified' satisfies AuthProblem);
  sessionStorage.removeItem(PKCE_KEY);
  await tokenRequest({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: redirectUri(),
    code_verifier: stash.verifier,
  });
}

function refresh(): Promise<string | null> {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      return await tokenRequest({ grant_type: 'refresh_token', refresh_token: session!.refresh!, client_id: clientId });
    } catch (err) {
      console.warn('OAuth refresh failed:', err);
      // Only "no" ends the session. Without an answer (no connection, a timeout, a server
      // error) it is kept: the next try may well work.
      if (err instanceof Refused) {
        storeSession(null);
        auth.username = null;
        auth.rights = [];
      }
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** A currently valid access token, renewed if needed; null when signed out. */
export async function getToken(): Promise<string | null> {
  if (overrideToken) return overrideToken;
  if (!session) return null;
  if (Date.now() < session.expires) return session.access;
  if (!session.refresh) { storeSession(null); return null; }
  return refresh();
}

// ---- Who am I ---------------------------------------------------------------------
async function fetchIdentity(): Promise<void> {
  const token = await getToken();
  if (!token) { auth.username = null; auth.rights = []; return; }
  try {
    const res: any = await api(config.commonsApi, { action: 'query', meta: 'userinfo', uiprop: 'rights' }, { token, signal: AbortSignal.timeout(ANSWER_WITHIN) });
    const ui = res?.query?.userinfo;
    if (ui && !ui.anon) {
      auth.username = ui.name;
      auth.rights = Array.isArray(ui.rights) ? ui.rights : [];
      auth.error = null;
      return;
    }
    throw new Error('rejected' satisfies AuthProblem);
  } catch (err) {
    auth.username = null;
    auth.rights = [];
    auth.error = (err as Error).message;
    // Forget the session when Commons said no to it, not when Commons could not be asked.
    if (!overrideToken && saidNo(err)) storeSession(null);
  }
}

/** Did Commons answer and refuse the token? As opposed to: no connection, a timeout, a server error. */
function saidNo(err: unknown): boolean {
  if ((err as Error)?.message === ('rejected' satisfies AuthProblem)) return true;
  if (!(err instanceof ApiError)) return false;
  if (err.code === 'http') return err.status === 401 || err.status === 403;
  return err.code.startsWith('mwoauth-');
}

/** What a full-page sign-in came back with. */
type Return = { code: string; state: string } | { refused: string; message: string | null };

/**
 * A full-page sign-in ends on this page with ?code=&state= in the address, or with the reason
 * there is no code. Take that out at once, before the user reloads or copies it, and put back the
 * place the user left from.
 */
function takeReturn(): Return | null {
  const qs = new URLSearchParams(location.search);
  const code = qs.get('code');
  const refused = qs.get('oauth_error');
  if (refused === null && !code) return null; // an ordinary visit
  const stash = readStash();
  history.replaceState(null, '', location.pathname + (stash?.ret || location.hash));
  window.dispatchEvent(new Event('hashchange')); // the router goes by the address
  if (refused === null) return { code: code!, state: qs.get('state') ?? '' };
  // Why there is no code is worth telling only as the answer to a sign-in this window started.
  if (!stash) return null;
  sessionStorage.removeItem(PKCE_KEY);
  return { refused, message: qs.get('oauth_message') };
}

function settleLogin(ok: boolean) {
  if (!pending) return;
  clearInterval(pending.timer);
  if (ok) { try { pending.popup?.close(); } catch { /* already closed */ } }
  // The attempt is over: what was kept to check its answer is of no use any more.
  try { sessionStorage.removeItem(PKCE_KEY); } catch { /* storage unavailable */ }
  const { resolve } = pending;
  pending = null;
  auth.busy = false;
  resolve(ok);
}

// ---- Sign-in (popup; full-page redirect when the popup is blocked) -----------------
/** Call straight from a click handler: the popup must open synchronously. */
export function login(): Promise<boolean> {
  if (overrideToken) return Promise.resolve(true);
  if (!clientId) return Promise.resolve(false);
  if (pending) { try { pending.popup?.focus(); } catch { /* gone */ } return pending.promise; }

  const verifier = randomToken(32);
  const st = randomToken(16);
  // Before the popup opens: a new window starts with a copy of this one's sessionStorage, so
  // whichever window ends up doing the exchange has the verifier.
  const stash: Stash = { verifier, state: st, ret: location.hash };
  try { sessionStorage.setItem(PKCE_KEY, JSON.stringify(stash)); } catch { /* shows as "could not be verified" */ }
  const popup = window.open('', POPUP_NAME, 'width=560,height=760');
  let resolve!: (ok: boolean) => void;
  const promise = new Promise<boolean>((res) => (resolve = res));
  const attempt: Attempt = { promise, resolve, popup, timer: undefined, answered: false };
  pending = attempt;
  auth.busy = true;
  auth.error = null;

  (async () => {
    const url = `${authorizeUrl}?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri(),
      state: st,
      code_challenge: await challengeFor(verifier),
      code_challenge_method: 'S256',
    })}`;
    if (popup) {
      popup.location.href = url;
      attempt.timer = window.setInterval(() => {
        if (!popup.closed) return;
        clearInterval(attempt.timer);
        // Closed without an answer? Give the callback's message a moment: it may be in flight.
        setTimeout(() => { if (pending === attempt && !attempt.answered) settleLogin(false); }, 2000);
      }, 500);
    } else {
      location.assign(url); // popup blocked: come back through callback.html
    }
  })();
  return promise;
}

export function logout() {
  if (overrideToken) return; // the dev override is not a session to end
  storeSession(null);
  auth.username = null;
  auth.rights = [];
}

export async function initAuth(): Promise<void> {
  const back = takeReturn(); // first, before anything is awaited
  const override = await loadDevOverride();
  if (override?.accessToken) {
    overrideToken = override.accessToken;
    auth.devToken = true;
    state.configured = true;
  }
  if (override?.clientId) {
    clientId = override.clientId;
    state.configured = true;
    if (override.authorizeUrl && override.tokenUrl) {
      authorizeUrl = override.authorizeUrl;
      tokenUrl = override.tokenUrl;
    }
  }
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { session = null; }

  // Popup route: callback.html posts the code back to this window.
  window.addEventListener('message', async (ev) => {
    if (ev.origin !== location.origin || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'same-spot-oauth-error') {
      auth.error = refusal(ev.data.error, ev.data.message);
      settleLogin(false);
      return;
    }
    if (ev.data.type !== 'same-spot-oauth') return;
    if (pending) pending.answered = true;
    try {
      await exchangeCode(String(ev.data.code), ev.data.state ?? null);
      await fetchIdentity();
      settleLogin(!!auth.username);
    } catch (err) {
      auth.error = (err as Error).message;
      settleLogin(false);
    }
  });

  // Another window finished signing in (or signed out): follow it.
  window.addEventListener('storage', async (ev) => {
    if (ev.key !== SESSION_KEY || overrideToken) return;
    try { session = ev.newValue ? JSON.parse(ev.newValue) : null; } catch { session = null; }
    await fetchIdentity();
    // It was this window's own sign-in window, which could not reach us and finished by itself.
    if (pending && auth.username) settleLogin(true);
  });

  // Back online: check a session that could not be checked without a connection.
  window.addEventListener('online', () => {
    if ((overrideToken || session) && !auth.username) void fetchIdentity();
  });

  // Back from the authorization server with the browser's Back button, to this page as it was
  // left: the attempt that took the whole page there is over.
  window.addEventListener('pageshow', (ev) => {
    if ((ev as PageTransitionEvent).persisted && pending && !pending.popup) settleLogin(false);
  });

  // Full-page route: back from callback.html with a code, or with the reason there is none.
  // (Where no login is offered there is nothing to tell: the address was cleaned, that is all.)
  if (back && clientId) {
    auth.returned = true;
    let problem: string | null = null;
    if ('refused' in back) {
      problem = refusal(back.refused, back.message);
    } else {
      try {
        await exchangeCode(back.code, back.state);
      } catch (err) {
        problem = (err as Error).message;
      }
    }
    if (overrideToken || session) await fetchIdentity();
    if (problem) auth.error = problem;
    // This is the sign-in window itself and it could not reach the window that opened it. That
    // window picks the session up from storage, so this one has nothing left to do.
    if (session && window.name === POPUP_NAME) window.close();
  } else if (overrideToken || session) {
    await fetchIdentity();
  }
  auth.ready = true;
}

/** Why the authorization server sent the user back without a code. */
function refusal(error: unknown, message: unknown): AuthProblem | string {
  if (error === 'access_denied' || !message) return 'cancelled';
  return String(message).slice(0, 300);
}
