/**
 * Thin fetch layer for the MediaWiki action API (Commons, Wikidata).
 *
 * Anonymous reads use `origin=*` (simple CORS request, no preflight).
 * Authenticated calls put `crossorigin=` in the URL instead — since MediaWiki
 * 1.44 that keeps an OAuth 2.0 Bearer request authenticated cross-origin.
 */
import { config } from '../config';

export class ApiError extends Error {
  code: string;
  status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export type Params = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  signal?: AbortSignal;
  /** OAuth 2.0 access token; when set the request is authenticated. */
  token?: string | null;
  /** POST instead of GET (params go in the body). */
  post?: boolean;
}

/** Wait, unless the signal says to give up: then it ends like an aborted request. */
export const sleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });
  });

function toSearchParams(params: Params): URLSearchParams {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === false) continue;
    sp.set(k, v === true ? '1' : String(v));
  }
  return sp;
}

/**
 * fetch with a couple of retries on network hiccups, 429 and 5xx. For reading
 * only: an edit that got no answer may have arrived all the same, and sending
 * it again is for whoever saves to decide (see `saveAreas`).
 */
export async function fetchRetry(url: string, init: RequestInit, tries = 3): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const res = await fetch(url, init);
      if ((res.status === 429 || res.status >= 500) && attempt < tries - 1) {
        const ra = Number(res.headers.get('Retry-After'));
        await sleep(Math.min(8000, (Number.isFinite(ra) && ra > 0 ? ra * 1000 : 600 * 2 ** attempt)), init.signal ?? undefined);
        continue;
      }
      return res;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') throw err;
      lastErr = err;
      if (attempt < tries - 1) await sleep(500 * 2 ** attempt, init.signal ?? undefined);
    }
  }
  throw new ApiError('network', (lastErr as Error)?.message || 'Network error');
}

/**
 * "Not now" from the search behind a wiki, which also answers what is near a
 * point: it had too much to do at that moment. Seen on Commons and on Wikidata
 * in December 2026, for one of two identical requests two seconds apart; a
 * try a moment later works, though not always the second or the third.
 */
const BUSY = new Set(['cirrussearch-too-busy-error', 'cirrussearch-backend-error']);
/** How long to wait before each new try when the search says it is too busy, in ms. */
const BUSY_WAITS = [1000, 2000, 4000, 8000];

/** Call a MediaWiki action API; returns the parsed JSON body. */
export async function api<T = any>(endpoint: string, params: Params, opts: RequestOptions = {}): Promise<T> {
  const base: Params = { format: 'json', formatversion: 2, ...params };
  const headers: Record<string, string> = {};
  let url = endpoint;
  const init: RequestInit = { signal: opts.signal, headers };

  if (opts.token) {
    headers['Authorization'] = `Bearer ${opts.token}`;
    headers['Api-User-Agent'] = config.userAgent;
    url += '?crossorigin=';
  } else {
    base.origin = '*';
  }

  if (opts.post) {
    init.method = 'POST';
    init.body = toSearchParams(base);
    if (!opts.token) url += '?origin=*';
  } else {
    url += (url.includes('?') ? '&' : '?') + toSearchParams(base).toString();
  }

  for (let attempt = 0; ; attempt++) {
    const res = await fetchRetry(url, init, opts.post ? 1 : 3);
    if (!res.ok) throw new ApiError('http', `HTTP ${res.status}`, res.status);
    let body: any;
    try {
      body = await res.json();
    } catch {
      throw new ApiError('badjson', 'The server sent an unreadable answer');
    }
    if (!body?.error) return body as T;
    const code: string = body.error.code || 'error';
    // A read the search had no room for just now: asking again shortly works.
    // What is sent with POST is never sent twice here.
    if (!opts.post && BUSY.has(code) && attempt < BUSY_WAITS.length) {
      await sleep(BUSY_WAITS[attempt], opts.signal);
      continue;
    }
    throw new ApiError(code, body.error.info || code || 'API error');
  }
}

export interface QueryPage {
  pageid?: number;
  ns: number;
  title: string;
  missing?: boolean;
  invalid?: boolean;
  index?: number;
  [key: string]: any;
}

export interface QueryBatch {
  pages: QueryPage[];
  /** Continuation for the next batch of the generator, if there is one. */
  next?: Params;
  raw: any;
}

/**
 * One generator batch of `action=query`, complete: follows prop-continuation
 * until `batchcomplete`, merging what arrives for the same page. Pass the
 * returned `next` back in to get the following batch.
 */
export async function queryBatch(endpoint: string, params: Params, cont?: Params, opts: RequestOptions = {}): Promise<QueryBatch> {
  const byKey = new Map<string, QueryPage>();
  let raw: any = null;
  let c: Params | undefined = cont;
  for (let guard = 0; guard < 12; guard++) {
    const res: any = await api(endpoint, { action: 'query', ...params, ...(c || {}) }, opts);
    raw = raw ? { ...raw, ...res, query: { ...raw.query, ...res.query } } : res;
    for (const p of (res.query?.pages || []) as QueryPage[]) {
      const key = p.pageid ? `#${p.pageid}` : p.title;
      const prev = byKey.get(key);
      if (!prev) { byKey.set(key, { ...p }); continue; }
      for (const [k, v] of Object.entries(p)) {
        if (Array.isArray(v) && Array.isArray(prev[k])) prev[k] = [...prev[k], ...v];
        else if (prev[k] === undefined) prev[k] = v;
      }
    }
    if (res.batchcomplete || !res.continue) {
      return { pages: [...byKey.values()], next: res.continue, raw };
    }
    c = res.continue;
  }
  return { pages: [...byKey.values()], raw };
}
