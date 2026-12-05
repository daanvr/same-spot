/**
 * A stand-in for Wikimedia's OAuth 2.0 authorization server, for trying the
 * whole sign-in flow on a developer's machine without a registered OAuth
 * client: `npm run dev:standin`.
 *
 * It belongs to the DEVELOPMENT SERVER only (a Vite plugin with
 * `apply: 'serve'`, added in the "standin" mode only). Nothing of it is in a
 * build, and the public site never talks to it.
 *
 * It plays Meta-Wiki's two endpoints the way the real server behaves for a
 * public client:
 *
 *   /__standin/oauth2/authorize      asks the user "Allow or Cancel?"
 *   /__standin/oauth2/access_token   trades a code, or a refresh token, for tokens
 *
 * and checks what the real one checks: the client, the exact callback
 * address, PKCE with S256, one use per code and per refresh token.
 *
 * It also answers /oauth_config.local.json itself, so the tool is told to use
 * these endpoints and never gets the access token from that file up front.
 * When the file holds an owner-only access token, that token is what a
 * successful sign-in hands out: everything after signing in then talks to the
 * real Wikimedia Commons, exactly as the normal development server does.
 * Without one, a made-up token is handed out, which Commons will not accept.
 * (The browser test, e2e/signin.mjs, asks for made-up tokens always.)
 *
 * Because it can hand out that token, it only answers when it is asked for by
 * this computer's own address (localhost, 127.0.0.1, [::1]): a page elsewhere
 * cannot reach it through a host name that points here. Its pages cannot be
 * shown inside another page, and its answers carry no CORS headers.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

export const STANDIN_CLIENT_ID = 'same-spot-standin';
export const STANDIN_PATH = '/__standin/oauth2';

const LOCAL_FILE = 'oauth_config.local.json';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const CODE_LIFETIME = 5 * 60_000;
const DENIED = 'The resource owner or authorization server denied the request.';

export interface Refusal { refused: true; status: number; error: string; message: string }
export interface Tokens { token_type: 'Bearer'; expires_in: number; access_token: string; refresh_token: string }

interface Asked { callback: string; state: string; challenge: string }

const randomId = () => randomBytes(16).toString('base64url');

export class StandInAuthorizationServer {
  private asked = new Map<string, Asked>(); // waiting for Allow or Cancel
  private codes = new Map<string, Asked & { expires: number }>(); // waiting to be traded in
  private refreshTokens = new Set<string>(); // still good for one renewal
  private madeUp = 0;

  /** What happened, for the developer to read. Never holds a code or a token. */
  readonly events: string[] = [];

  /** Reads the developer's own access token, when there is one. */
  private readonly localToken: () => string | null;

  constructor(localToken: () => string | null) {
    this.localToken = localToken;
  }

  get handsOutLocalToken() { return this.localToken() !== null; }

  private refuse(where: string, status: number, error: string, message: string): Refusal {
    this.events.push(`${where}: refused (${message})`);
    return { refused: true, status, error, message };
  }

  /** The tool sent the user here. `origin` is this server's own address. */
  authorize(q: URLSearchParams, origin: string): { request: string } | Refusal {
    const callback = `${origin}/callback.html`;
    const problem =
      q.get('response_type') !== 'code' ? 'response_type must be "code"'
      : q.get('client_id') !== STANDIN_CLIENT_ID ? 'unknown client_id'
      : q.get('redirect_uri') !== callback ? `redirect_uri must be exactly ${callback}, the registered callback`
      : q.get('code_challenge_method') !== 'S256' ? 'code_challenge_method must be "S256": a public client has to use PKCE'
      : !/^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') ?? '') ? 'code_challenge must be the base64url SHA-256 of the verifier'
      : null;
    if (problem) return this.refuse('authorize', 400, 'invalid_request', problem);
    const request = randomId();
    this.asked.set(request, { callback, state: q.get('state') ?? '', challenge: q.get('code_challenge')! });
    this.events.push('authorize: asking Allow or Cancel');
    return { request };
  }

  /** The user chose. Answers with the address to send the browser to. */
  decide(request: string, choice: string): { redirect: string } | Refusal {
    const asked = this.asked.get(request);
    this.asked.delete(request);
    if (!asked) return this.refuse('decide', 400, 'invalid_request', 'this question was answered before; start signing in again from the tool');
    const back = new URL(asked.callback);
    if (choice === 'allow') {
      const code = randomId();
      this.codes.set(code, { ...asked, expires: Date.now() + CODE_LIFETIME });
      back.searchParams.set('code', code);
      this.events.push('Allow: sent back with a code');
    } else {
      back.searchParams.set('error', 'access_denied');
      back.searchParams.set('error_description', DENIED);
      back.searchParams.set('message', DENIED);
      this.events.push('Cancel: sent back without a code');
    }
    if (asked.state) back.searchParams.set('state', asked.state);
    return { redirect: back.href };
  }

  /** The token endpoint. */
  token(form: URLSearchParams): Tokens | Refusal {
    if (form.get('client_id') !== STANDIN_CLIENT_ID) return this.refuse('token', 401, 'invalid_client', 'Client authentication failed');
    switch (form.get('grant_type')) {
      case 'authorization_code': {
        const code = form.get('code') ?? '';
        const grant = this.codes.get(code);
        this.codes.delete(code); // a code is good for one use
        if (!grant || grant.expires < Date.now()) return this.refuse('token', 400, 'invalid_grant', 'Authorization code has expired, was used before, or was never issued');
        if (form.get('redirect_uri') !== grant.callback) return this.refuse('token', 400, 'invalid_grant', 'redirect_uri is not the one the code was issued for');
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
        if (challenge !== grant.challenge) return this.refuse('token', 400, 'invalid_grant', 'Failed to verify code_verifier');
        this.events.push('token: code traded in');
        return this.issue();
      }
      case 'refresh_token':
        // Refresh tokens rotate: each one is good for one renewal.
        if (!this.refreshTokens.delete(form.get('refresh_token') ?? '')) return this.refuse('token', 401, 'invalid_grant', 'The refresh token is invalid');
        this.events.push('token: renewed with a refresh token');
        return this.issue();
      default:
        return this.refuse('token', 400, 'unsupported_grant_type', 'The authorization grant type is not supported');
    }
  }

  private issue(): Tokens {
    const refresh = `standin-refresh-${randomId()}`;
    this.refreshTokens.add(refresh);
    return {
      token_type: 'Bearer',
      expires_in: 14400,
      access_token: this.localToken() ?? `standin-access-${++this.madeUp}`,
      refresh_token: refresh,
    };
  }
}

// ---- Over HTTP ----------------------------------------------------------------------

function readLocalToken(root: string): string | null {
  try {
    const data = JSON.parse(readFileSync(resolve(root, LOCAL_FILE), 'utf8'));
    return typeof data?.accessToken === 'string' && data.accessToken.trim() ? data.accessToken.trim() : null;
  } catch {
    return null; // no local file
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function send(res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(body);
}

const sendJson = (res: ServerResponse, status: number, body: unknown) => send(res, status, 'application/json', JSON.stringify(body));

/** A page of the stand-in: no scripts, not inside another page, its form goes nowhere else. */
const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

function sendPage(res: ServerResponse, status: number, body: string) {
  send(res, status, 'text/html; charset=utf-8', `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex" />
  <title>Stand-in for Meta-Wiki – Same Spot (development)</title>
  <style>
    body { margin: 0; background: #fef6e7; color: #202122; font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    main { max-width: 30em; margin: 0 auto; padding: 24px; }
    h1 { font-size: 1.25em; margin: 0 0 4px; }
    .kind { margin: 0 0 16px; color: #54595d; font-size: 0.875em; }
    .buttons { display: flex; gap: 12px; margin-top: 24px; }
    button { min-height: 40px; padding: 0 16px; border: 1px solid #a2a9b1; border-radius: 2px; background: #f8f9fa; color: #202122; font: inherit; font-weight: bold; cursor: pointer; }
    button.primary { border-color: #36c; background: #36c; color: #fff; }
    button:focus-visible { outline: 2px solid #36c; outline-offset: 2px; }
  </style>
</head>
<body>
  <main>
    <h1>Stand-in for Meta-Wiki</h1>
    <p class="kind">Development only. This page is not Wikimedia: it plays the part of Wikimedia's sign-in for the copy of Same Spot running on this computer.</p>
    ${body}
  </main>
</body>
</html>`, { 'Content-Security-Policy': PAGE_POLICY, 'X-Frame-Options': 'DENY' });
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers['content-type'] ?? '')) return null;
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 16_384) return null;
  }
  return new URLSearchParams(body);
}

/**
 * The stand-in as middleware for the development server. `root` is the folder
 * where oauth_config.local.json may be; `say` gets a line for each thing that
 * happens (never a code or a token).
 */
export function standInMiddleware(root: string, say: (line: string) => void = () => {}, { madeUpTokens = false } = {}) {
  const server = new StandInAuthorizationServer(() => (madeUpTokens ? null : readLocalToken(root)));
  let said = 0;
  const report = () => { while (said < server.events.length) say(server.events[said++]); };

  async function answer(req: IncomingMessage, res: ServerResponse, url: URL) {
    switch (`${req.method} ${url.pathname.slice(STANDIN_PATH.length)}`) {
      case 'GET /authorize': {
        const asked = server.authorize(url.searchParams, url.origin);
        if ('refused' in asked) {
          sendPage(res, asked.status, `<p><strong>This sign-in request is not valid:</strong> ${escapeHtml(asked.message)}.</p>`);
          return;
        }
        sendPage(res, 200, `
    <p><strong>Same Spot</strong> on this computer asks to act on Wikimedia Commons in your name.</p>
    <p>${server.handsOutLocalToken
      ? `If you allow it, the tool receives the access token from <code>${LOCAL_FILE}</code>, the one the normal development server uses. From then on it talks to the real Wikimedia Commons: saving a set is a real, public edit.`
      : `There is no access token in <code>${LOCAL_FILE}</code>, so the tool receives a made-up one. Wikimedia Commons will not accept it: signing in ends with "did not accept the login". Everything up to that point is the real flow.`}</p>
    <form method="post" action="${STANDIN_PATH}/decide">
      <input type="hidden" name="request" value="${escapeHtml(asked.request)}" />
      <div class="buttons">
        <button class="primary" type="submit" name="choice" value="allow">Allow</button>
        <button type="submit" name="choice" value="cancel">Cancel</button>
      </div>
    </form>`);
        return;
      }
      case 'POST /decide': {
        const form = await readForm(req);
        const decided = form ? server.decide(form.get('request') ?? '', form.get('choice') ?? '') : null;
        if (!decided) sendPage(res, 400, '<p>This is not an answer to a sign-in request.</p>');
        else if ('refused' in decided) sendPage(res, decided.status, `<p>${escapeHtml(decided.message)}.</p>`);
        else send(res, 303, 'text/plain', 'Back to the tool.', { Location: decided.redirect });
        return;
      }
      case 'POST /access_token': {
        const form = await readForm(req);
        const tokens = form
          ? server.token(form)
          : { refused: true as const, status: 400, error: 'invalid_request', message: 'A form-encoded POST is required' };
        if ('refused' in tokens) sendJson(res, tokens.status, { error: tokens.error, error_description: tokens.message, message: tokens.message });
        else sendJson(res, 200, tokens);
        return;
      }
      case 'GET /events': // what the stand-in saw, for checking a test run
        sendJson(res, 200, server.events);
        return;
      default:
        sendPage(res, 404, '<p>The stand-in has no such page.</p>');
    }
  }

  return (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? ''}`);
    } catch {
      next(); // not a request this can make sense of
      return;
    }
    // Only for this computer's own address. Asked for by any other host name (one that was
    // made to point here, say) the stand-in is not there.
    if (!LOOPBACK.has(url.hostname)) { next(); return; }

    // The tool asks for its local settings: point it at the stand-in. No access token here.
    if (url.pathname === `/${LOCAL_FILE}`) {
      sendJson(res, 200, {
        clientId: STANDIN_CLIENT_ID,
        authorizeUrl: `${url.origin}${STANDIN_PATH}/authorize`,
        tokenUrl: `${url.origin}${STANDIN_PATH}/access_token`,
      });
      return;
    }
    if (!url.pathname.startsWith(`${STANDIN_PATH}/`)) { next(); return; }
    answer(req, res, url).catch(next).finally(report);
  };
}

/** Adds the stand-in to the development server. `madeUpTokens`: never hand out the developer's own token. */
export function oauthStandIn(options: { madeUpTokens?: boolean } = {}): Plugin {
  return {
    name: 'same-spot-oauth-stand-in',
    apply: 'serve',
    configureServer(server) {
      const say = (line: string) => server.config.logger.info(`[stand-in] ${line}`, { timestamp: true });
      server.middlewares.use(standInMiddleware(server.config.root, say, options));
      say('Signing in goes through the stand-in for Meta-Wiki on this computer, not through Wikimedia.');
    },
  };
}
