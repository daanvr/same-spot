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
 * On a developer's machine a local override (see devOverride.ts) can supply an
 * owner-only access token instead, which skips the flow entirely.
 */
import { computed, reactive } from 'vue';
import { config } from '../config';
import { api } from './http';
import { loadDevOverride } from './devOverride';

interface Session {
  access: string;
  refresh: string | null;
  /** Epoch ms after which the access token is renewed. */
  expires: number;
}

const SESSION_KEY = 'samespot:oauth';
const PKCE_KEY = 'samespot:pkce';

export const auth = reactive({
  /** The start-up check (override / stored session / who-am-I) has finished. */
  ready: false,
  username: null as string | null,
  rights: [] as string[],
  /** Signed in through the local development override token. */
  devToken: false,
  busy: false,
  error: null as string | null,
});

let overrideToken: string | null = null;
let clientId: string = config.oauthClientId;
let session: Session | null = null;
let refreshing: Promise<string | null> | null = null;
let pending: { promise: Promise<boolean>; resolve: (ok: boolean) => void; popup: Window | null; timer: number | undefined } | null = null;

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

async function pkcePair() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(new Uint8Array(digest)) };
}

/** The registered callback: callback.html next to index.html. */
const redirectUri = () => new URL('callback.html', location.href.split(/[?#]/)[0]).href;

// ---- Token exchange & refresh ---------------------------------------------------
async function tokenRequest(params: Record<string, string>): Promise<string> {
  const r = await fetch(config.oauthToken, { method: 'POST', body: new URLSearchParams(params) });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.access_token) {
    throw new Error(j?.error_description || j?.message || j?.error || `Token request failed (HTTP ${r.status})`);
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
  let stash: { verifier: string; state: string } | null = null;
  try { stash = JSON.parse(sessionStorage.getItem(PKCE_KEY) || 'null'); } catch { /* handled below */ }
  if (!stash || stash.state !== returnedState) throw new Error('Sign-in could not be verified (state mismatch). Please try again.');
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
      storeSession(null);
      auth.username = null;
      auth.rights = [];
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
    const res: any = await api(config.commonsApi, { action: 'query', meta: 'userinfo', uiprop: 'rights' }, { token });
    const ui = res?.query?.userinfo;
    if (ui && !ui.anon) {
      auth.username = ui.name;
      auth.rights = Array.isArray(ui.rights) ? ui.rights : [];
      auth.error = null;
      return;
    }
    throw new Error('The sign-in was not accepted.');
  } catch (err) {
    auth.username = null;
    auth.rights = [];
    auth.error = (err as Error).message;
    if (!overrideToken) storeSession(null);
  }
}

function settleLogin(ok: boolean) {
  if (!pending) return;
  clearInterval(pending.timer);
  if (ok) { try { pending.popup?.close(); } catch { /* already closed */ } }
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

  const popup = window.open('', 'same-spot-oauth', 'width=560,height=760');
  let resolve!: (ok: boolean) => void;
  const promise = new Promise<boolean>((res) => (resolve = res));
  pending = { promise, resolve, popup, timer: undefined };
  auth.busy = true;
  auth.error = null;

  (async () => {
    const { verifier, challenge } = await pkcePair();
    const st = b64url(crypto.getRandomValues(new Uint8Array(16)));
    // sessionStorage: the popup inherits a copy, so whichever window ends up
    // doing the exchange has the verifier.
    sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state: st, ret: location.hash }));
    const url = `${config.oauthAuthorize}?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri(),
      state: st,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })}`;
    if (popup) {
      popup.location.href = url;
      pending!.timer = window.setInterval(() => {
        if (!popup.closed) return;
        clearInterval(pending?.timer);
        // Grace period: the callback's message may still be in flight.
        setTimeout(() => settleLogin(false), 2000);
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
  const override = await loadDevOverride();
  if (override?.accessToken) {
    overrideToken = override.accessToken;
    auth.devToken = true;
    state.configured = true;
  }
  if (override?.clientId) {
    clientId = override.clientId;
    state.configured = true;
  }
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { session = null; }

  // Popup route: callback.html posts the code back to this window.
  window.addEventListener('message', async (ev) => {
    if (ev.origin !== location.origin || !ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'same-spot-oauth-error') {
      auth.error = String(ev.data.message || 'Sign-in failed');
      settleLogin(false);
      return;
    }
    if (ev.data.type !== 'same-spot-oauth') return;
    try {
      await exchangeCode(String(ev.data.code), ev.data.state ?? null);
      await fetchIdentity();
      settleLogin(!!auth.username);
    } catch (err) {
      auth.error = (err as Error).message;
      settleLogin(false);
    }
  });

  // Another tab finished signing in (or signed out): follow it.
  window.addEventListener('storage', (ev) => {
    if (ev.key !== SESSION_KEY || overrideToken) return;
    try { session = ev.newValue ? JSON.parse(ev.newValue) : null; } catch { session = null; }
    void fetchIdentity();
  });

  // Full-redirect route: back from callback.html with ?code=&state=.
  const qs = new URLSearchParams(location.search);
  const code = qs.get('code');
  if (code && qs.get('state') && sessionStorage.getItem(PKCE_KEY)) {
    let ret = '';
    try { ret = JSON.parse(sessionStorage.getItem(PKCE_KEY) || '{}').ret || ''; } catch { /* no return target */ }
    try {
      await exchangeCode(code, qs.get('state'));
    } catch (err) {
      auth.error = (err as Error).message;
    }
    history.replaceState(null, '', location.pathname + (ret || location.hash));
  }

  if (overrideToken || session) await fetchIdentity();
  auth.ready = true;
}
