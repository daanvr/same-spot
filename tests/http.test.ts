/**
 * Asking a wiki something: how a request is made, when it is made again, and
 * when it is not. The wiki is a list of answers here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, fetchRetry, queryBatch, sleep } from '../src/api/http';

const API = 'https://commons.wikimedia.org/w/api.php';
const BUSY = { error: { code: 'cirrussearch-too-busy-error', info: 'Search is currently too busy. Please try again later.' } };

type Answer =
  /** The body of an answer of the API. */
  | { body: unknown; status?: number; headers?: Record<string, string> }
  /** Not JSON. */
  | { text: string; status?: number }
  /** No answer at all. */
  | 'nothing';

interface Asked {
  url: URL;
  method: string;
  /** What was sent: the query of a GET, the body of a POST. */
  q: URLSearchParams;
  headers: Record<string, string>;
  at: number;
}

/** A wiki that gives its answers in order; when they run out, the last one again. */
class Wiki {
  answers: Answer[] = [{ body: { batchcomplete: true } }];
  asked: Asked[] = [];

  fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const q = method === 'POST' ? new URLSearchParams(init.body as URLSearchParams) : url.searchParams;
    this.asked.push({ url, method, q, headers: { ...(init.headers as Record<string, string>) }, at: Date.now() });
    const answer = this.answers[Math.min(this.asked.length, this.answers.length) - 1];
    if (answer === 'nothing') throw new TypeError('Failed to fetch');
    if ('text' in answer) return new Response(answer.text, { status: answer.status ?? 200 });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json', ...answer.headers } });
  };

  /** The time between each request and the one before it, in ms. */
  get waits() { return this.asked.slice(1).map((a, i) => a.at - this.asked[i].at); }
}

let wiki: Wiki;

/** Let the waits pass at once. */
async function run<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const result = work.finally(() => { done = true; });
  result.catch(() => {});
  while (!done) await vi.advanceTimersByTimeAsync(100);
  return result;
}

beforeEach(() => {
  wiki = new Wiki();
  vi.stubGlobal('fetch', wiki.fetch);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('how a request is made', () => {
  it('reads as anyone with a request every site may make', async () => {
    wiki.answers = [{ body: { query: { pages: [] } } }];

    const body = await api(API, { action: 'query', titles: 'File:A b.jpg|File:Ünï.jpg' });

    expect(body).toEqual({ query: { pages: [] } });
    const [asked] = wiki.asked;
    expect(asked.method).toBe('GET');
    expect(asked.url.origin + asked.url.pathname).toBe(API);
    expect(Object.fromEntries(asked.q)).toEqual({ format: 'json', formatversion: '2', action: 'query', titles: 'File:A b.jpg|File:Ünï.jpg', origin: '*' });
    // No headers of its own: the browser need not ask first whether it may.
    expect(asked.headers).toEqual({});
  });

  it('reads as the user with their token, and says who is asking', async () => {
    await api(API, { action: 'query', meta: 'userinfo' }, { token: 'the-token' });

    const [asked] = wiki.asked;
    expect(asked.headers).toEqual({ Authorization: 'Bearer the-token', 'Api-User-Agent': 'SameSpot/0.1 (https://daanvr.github.io/same-spot/)' });
    expect(asked.url.search.startsWith('?crossorigin=&')).toBe(true);
    expect(asked.q.has('origin')).toBe(false);
    expect(asked.q.get('meta')).toBe('userinfo');
  });

  it('sends what a POST says in its body', async () => {
    await api(API, { action: 'wbsetqualifier', value: '"pct:1,2,3,4"' }, { token: 'the-token', post: true });
    await api(API, { action: 'checktoken' }, { post: true });

    const [user, anyone] = wiki.asked;
    expect(user.method).toBe('POST');
    expect(user.url.href).toBe(`${API}?crossorigin=`);
    expect(Object.fromEntries(user.q)).toEqual({ format: 'json', formatversion: '2', action: 'wbsetqualifier', value: '"pct:1,2,3,4"' });
    expect(anyone.url.href).toBe(`${API}?origin=*`);
    expect(anyone.q.get('origin')).toBe('*');
  });

  it('leaves out what has no value, and writes yes as 1', async () => {
    await api(API, { action: 'query', a: undefined, b: null, c: false, d: true, e: 0, f: '' });

    expect(Object.fromEntries(wiki.asked[0].q)).toEqual({ format: 'json', formatversion: '2', action: 'query', d: '1', e: '0', f: '', origin: '*' });
  });
});

describe('an answer that is no answer', () => {
  it('is an error with the server\'s code and words', async () => {
    wiki.answers = [{ body: { error: { code: 'permissiondenied', info: 'You are not allowed.' } } }];

    const outcome = api(API, { action: 'query' });

    await expect(outcome).rejects.toBeInstanceOf(ApiError);
    await expect(outcome).rejects.toMatchObject({ name: 'ApiError', code: 'permissiondenied', message: 'You are not allowed.' });
  });

  it('says so when the server sends something else than JSON, or refuses outright', async () => {
    wiki.answers = [{ text: '<html>Sorry</html>' }];
    await expect(api(API, { action: 'query' })).rejects.toMatchObject({ code: 'badjson' });

    wiki = new Wiki();
    vi.stubGlobal('fetch', wiki.fetch);
    wiki.answers = [{ body: {}, status: 400 }];
    await expect(api(API, { action: 'query' })).rejects.toMatchObject({ code: 'http', status: 400, message: 'HTTP 400' });
    expect(wiki.asked).toHaveLength(1); // asking the same again would be refused again
  });
});

describe('reading when the search is too busy', () => {
  it('asks again after one, two, four and eight seconds, and then gives up', async () => {
    wiki.answers = [{ body: BUSY }];

    await expect(run(api(API, { action: 'query', list: 'geosearch' }))).rejects.toMatchObject({ code: 'cirrussearch-too-busy-error' });

    expect(wiki.asked).toHaveLength(5);
    expect(wiki.waits).toEqual([1000, 2000, 4000, 8000]);
  });

  it('takes the answer as soon as there is one', async () => {
    wiki.answers = [{ body: BUSY }, { body: { error: { code: 'cirrussearch-backend-error', info: 'An error occurred.' } } }, { body: { query: { geosearch: [] } } }];

    expect(await run(api(API, { action: 'query', list: 'geosearch' }))).toEqual({ query: { geosearch: [] } });
    expect(wiki.asked).toHaveLength(3);
  });

  it('does not ask again for any other refusal', async () => {
    wiki.answers = [{ body: { error: { code: 'toobig', info: 'Bounding box is too big' } } }];

    await expect(run(api(API, { action: 'query' }))).rejects.toMatchObject({ code: 'toobig' });
    expect(wiki.asked).toHaveLength(1);
  });

  it('stops waiting when what it was for is given up', async () => {
    wiki.answers = [{ body: BUSY }];
    const stop = new AbortController();

    const outcome = api(API, { action: 'query' }, { signal: stop.signal });
    outcome.catch(() => {});
    await vi.advanceTimersByTimeAsync(500);
    stop.abort();

    await expect(outcome).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(wiki.asked).toHaveLength(1);
  });
});

describe('reading when the network or the server stumbles', () => {
  it('tries three times, a little later each time', async () => {
    wiki.answers = ['nothing'];

    await expect(run(api(API, { action: 'query' }))).rejects.toMatchObject({ name: 'ApiError', code: 'network', message: 'Failed to fetch' });

    expect(wiki.asked).toHaveLength(3);
    expect(wiki.waits).toEqual([500, 1000]);
  });

  it('tries again after a server error, and when it is asked to slow down', async () => {
    wiki.answers = [{ body: {}, status: 503 }, { body: {}, status: 429 }, { body: { ok: 1 } }];

    expect(await run(api(API, { action: 'query' }))).toEqual({ ok: 1 });
    expect(wiki.waits).toEqual([600, 1200]);
  });

  it('waits as long as the server asks, up to eight seconds', async () => {
    wiki.answers = [{ body: {}, status: 429, headers: { 'Retry-After': '3' } }, { body: {}, status: 503, headers: { 'Retry-After': '120' } }, { body: { ok: 1 } }];

    expect(await run(api(API, { action: 'query' }))).toEqual({ ok: 1 });
    expect(wiki.waits).toEqual([3000, 8000]);
  });

  it('reports the server error when it stays', async () => {
    wiki.answers = [{ body: {}, status: 502 }];

    await expect(run(api(API, { action: 'query' }))).rejects.toMatchObject({ code: 'http', status: 502 });
    expect(wiki.asked).toHaveLength(3);
  });

  it('does not try again once it was told to stop', async () => {
    const stop = new AbortController();
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const answer = wiki.fetch(input, init);
      stop.abort();
      await answer;
      throw new DOMException('Aborted', 'AbortError');
    });

    await expect(run(fetchRetry(`${API}?action=query`, { signal: stop.signal }))).rejects.toMatchObject({ name: 'AbortError' });
    expect(wiki.asked).toHaveLength(1);
  });
});

describe('an edit', () => {
  const edit = () => run(api(API, { action: 'wbsetclaim', claim: '{}' }, { token: 'the-token', post: true }));

  it('is sent once when no answer comes: it may have arrived', async () => {
    wiki.answers = ['nothing'];

    await expect(edit()).rejects.toMatchObject({ code: 'network' });
    expect(wiki.asked).toHaveLength(1);
  });

  it('is sent once when the server stumbles or asks to slow down', async () => {
    for (const status of [500, 502, 503, 429]) {
      wiki = new Wiki();
      vi.stubGlobal('fetch', wiki.fetch);
      wiki.answers = [{ body: {}, status }];

      await expect(edit(), String(status)).rejects.toMatchObject({ code: 'http', status });
      expect(wiki.asked, String(status)).toHaveLength(1);
    }
  });

  it('is sent once when the search says it is too busy', async () => {
    wiki.answers = [{ body: BUSY }];

    await expect(edit()).rejects.toMatchObject({ code: 'cirrussearch-too-busy-error' });
    expect(wiki.asked).toHaveLength(1);
  });
});

describe('waiting', () => {
  it('ends when the time is up', async () => {
    let done = false;
    sleep(1000).then(() => { done = true; });

    await vi.advanceTimersByTimeAsync(999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it('ends at once, like a request that was broken off, when it is given up', async () => {
    const stop = new AbortController();
    const waiting = sleep(60_000, stop.signal);
    waiting.catch(() => {});
    stop.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });

    await expect(sleep(60_000, stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a list that comes in parts', () => {
  const page = (pageid: number, extra: object = {}) => ({ pageid, ns: 6, title: `File:Photo ${pageid}.jpg`, ...extra });

  it('puts together what arrives about the same page in several answers', async () => {
    wiki.answers = [
      {
        body: {
          continue: { iicontinue: 'Photo_2.jpg|20200101000000', continue: 'gcmcontinue||' },
          query: { pages: [page(1, { imageinfo: [{ width: 10 }], categories: [{ title: 'Category:A' }] }), page(2)] },
        },
      },
      {
        body: {
          batchcomplete: true,
          continue: { gcmcontinue: 'file|next', continue: 'gcmcontinue||' },
          query: { pages: [page(1, { categories: [{ title: 'Category:B' }] }), page(2, { imageinfo: [{ width: 20 }] })] },
        },
      },
    ];

    const batch = await queryBatch(API, { generator: 'categorymembers', gcmtitle: 'Category:X', prop: 'imageinfo|categories' });

    expect(batch.pages).toEqual([
      page(1, { imageinfo: [{ width: 10 }], categories: [{ title: 'Category:A' }, { title: 'Category:B' }] }),
      page(2, { imageinfo: [{ width: 20 }] }),
    ]);
    // Where the list itself goes on is for the caller to ask for.
    expect(batch.next).toEqual({ gcmcontinue: 'file|next', continue: 'gcmcontinue||' });
    expect(wiki.asked).toHaveLength(2);
    expect(wiki.asked[1].q.get('iicontinue')).toBe('Photo_2.jpg|20200101000000');
    expect(wiki.asked[1].q.get('gcmtitle')).toBe('Category:X');
  });

  it('asks on from where the caller says, and has no next part when the list is at its end', async () => {
    wiki.answers = [{ body: { batchcomplete: true, query: { pages: [page(3)] } } }];

    const batch = await queryBatch(API, { generator: 'categorymembers' }, { gcmcontinue: 'file|next', continue: 'gcmcontinue||' });

    expect(batch.pages).toEqual([page(3)]);
    expect(batch.next).toBeUndefined();
    expect(wiki.asked[0].q.get('gcmcontinue')).toBe('file|next');
  });

  it('gives an empty list for an answer without pages, and keeps pages without an id apart by title', async () => {
    wiki.answers = [{ body: { batchcomplete: true } }];
    expect((await queryBatch(API, { titles: 'x' })).pages).toEqual([]);

    wiki = new Wiki();
    vi.stubGlobal('fetch', wiki.fetch);
    wiki.answers = [{ body: { batchcomplete: true, query: { pages: [{ ns: 6, title: 'File:A.jpg', missing: true }, { ns: 6, title: 'File:B.jpg', missing: true }] } } }];
    expect((await queryBatch(API, { titles: 'File:A.jpg|File:B.jpg' })).pages.map((p) => p.title)).toEqual(['File:A.jpg', 'File:B.jpg']);
  });

  it('does not go on for ever when the parts never end', async () => {
    wiki.answers = [{ body: { continue: { iicontinue: 'x', continue: '||' }, query: { pages: [page(1)] } } }];

    const batch = await queryBatch(API, { generator: 'search' });

    expect(wiki.asked).toHaveLength(12);
    expect(batch.pages).toEqual([page(1)]);
    expect(batch.next).toBeUndefined();
  });
});
