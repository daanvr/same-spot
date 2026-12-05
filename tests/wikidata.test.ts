/**
 * Finding a Wikidata item from ordinary text: by the beginning of a name, and
 * – when that finds little – by the words. Wikidata is played by a fake here;
 * what the real one answers to these queries was tried in the browser when
 * this was written (src/api/wikidata.ts says what came of it).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchItemsByWords, suggestItems, wordsQueries, type ItemSuggestion } from '../src/api/wikidata';

const WITHOUT = '-haswbstatement:P31=Q4167836 -haswbstatement:P31=Q4167410';

/** An item as Wikidata knows it: names and descriptions by language. */
interface Known { labels?: Record<string, string>; descriptions?: Record<string, string> }

/** Wikidata, as far as these searches go. */
class Wikidata {
  /** What the search by the beginning of a name finds. */
  byName: Array<{ id: string; label?: string; description?: string; match?: { type: string; text: string } }> = [];
  /** Titles the full-text search finds for the words as they are, best first. */
  byWords: string[] = [];
  /** Titles it finds when the last word is asked for as a beginning (`word*`). */
  byBeginning: string[] = [];
  items: Record<string, Known> = {};
  /** Answer the full-text search with this instead. */
  wordsAnswer: { status: number; body: unknown } | null = null;
  asked: URLSearchParams[] = [];

  fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://www.wikidata.org/w/api.php');
    const q = url.searchParams;
    this.asked.push(q);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (q.get('action') === 'wbsearchentities') return json({ search: this.byName });
    if (q.get('action') === 'query' && q.get('list') === 'search') {
      if (this.wordsAnswer) return json(this.wordsAnswer.body, this.wordsAnswer.status);
      const titles = /\* -haswbstatement/.test(q.get('srsearch') ?? '') ? this.byBeginning : this.byWords;
      return json({ query: { search: titles.map((title) => ({ ns: 0, title })) } });
    }
    if (q.get('action') === 'wbgetentities') {
      const langs = (q.get('languages') ?? '').split('|');
      const terms = (all: Record<string, string> = {}) => Object.fromEntries(
        langs.filter((l) => all[l] !== undefined).map((l) => [l, { language: l, value: all[l] }]),
      );
      const entities = Object.fromEntries((q.get('ids') ?? '').split('|').map((id) => {
        const item = this.items[id];
        return [id, item ? { id, labels: terms(item.labels), descriptions: terms(item.descriptions) } : { id, missing: '' }];
      }));
      return json({ entities });
    }
    throw new Error(`unexpected request: ${url.search}`);
  };

  /** The requests of one kind, in the order they were made. */
  requests(kind: 'name' | 'words' | 'labels') {
    const action = { name: 'wbsearchentities', words: 'query', labels: 'wbgetentities' }[kind];
    return this.asked.filter((q) => q.get('action') === action);
  }
}

let wikidata: Wikidata;

/** Everything the generator gives, in order. */
async function all(lists: AsyncGenerator<ItemSuggestion[]>): Promise<ItemSuggestion[][]> {
  const out: ItemSuggestion[][] = [];
  for await (const list of lists) out.push(list);
  return out;
}

/** Let the pause before the search by words pass at once. */
async function withoutThePause<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const result = work.finally(() => { done = true; });
  result.catch(() => {});
  while (!done) await vi.advanceTimersByTimeAsync(250);
  return result;
}

const DOM_TOWER = { labels: { en: 'Dom Tower of Utrecht', nl: 'Domtoren' }, descriptions: { en: 'church tower in Utrecht', nl: 'kerktoren in Utrecht' } };
const CLOCK = { labels: { en: 'turret clock of the Dom Tower of Utrecht' }, descriptions: { en: '1859 turret clock' } };

beforeEach(() => {
  wikidata = new Wikidata();
  vi.stubGlobal('fetch', wikidata.fetch);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what was typed, as full-text queries', () => {
  it('asks for the words as they are, and then for the last word as the beginning of one', () => {
    expect(wordsQueries('dom tower utr')).toEqual([`dom tower utr ${WITHOUT}`, `dom tower utr* ${WITHOUT}`]);
    expect(wordsQueries('Eiffel Tower Paris')).toEqual([`eiffel tower paris ${WITHOUT}`, `eiffel tower paris* ${WITHOUT}`]);
  });

  it('asks once when a space has ended the last word, or when it is very short', () => {
    expect(wordsQueries('dom tower ')).toEqual([`dom tower ${WITHOUT}`]);
    expect(wordsQueries('route 66')).toEqual([`route 66 ${WITHOUT}`]);
    expect(wordsQueries('kerk in')).toEqual([`kerk in ${WITHOUT}`]);
  });

  it('leaves out everything that the search could take for syntax', () => {
    expect(wordsQueries('St. John\'s: "church" -inn insource:/x/ (foo)')).toEqual([
      `st john's church inn insource x foo ${WITHOUT}`,
      `st john's church inn insource x foo* ${WITHOUT}`,
    ]);
    expect(wordsQueries('Bonnie AND Clyde ')).toEqual([`bonnie and clyde ${WITHOUT}`]);
    expect(wordsQueries('notre-dame ~paris* ')).toEqual([`notre-dame paris ${WITHOUT}`]);
    expect(wordsQueries("-'tower'- ")).toEqual([`tower ${WITHOUT}`]);
  });

  it('keeps words of every script', () => {
    expect(wordsQueries('東京タワー')).toEqual([`東京タワー ${WITHOUT}`, `東京タワー* ${WITHOUT}`]);
    expect(wordsQueries('Köln Dom ')).toEqual([`köln dom ${WITHOUT}`]);
    expect(wordsQueries('Öl')).toEqual([`öl ${WITHOUT}`]);
  });

  it('asks nothing when there is no word', () => {
    expect(wordsQueries('')).toEqual([]);
    expect(wordsQueries('   ')).toEqual([]);
    expect(wordsQueries('?! -- ()')).toEqual([]);
  });
});

describe('searching by the words', () => {
  it('asks the full-text search for items only, and then what they are called', async () => {
    wikidata.byWords = ['Q3368242', 'Q140523301'];
    wikidata.items = { Q3368242: DOM_TOWER, Q140523301: CLOCK };

    const found = await searchItemsByWords('dom tower utrecht', 'en');

    expect(found).toEqual([
      { id: 'Q3368242', label: 'Dom Tower of Utrecht', description: 'church tower in Utrecht' },
      { id: 'Q140523301', label: 'turret clock of the Dom Tower of Utrecht', description: '1859 turret clock' },
    ]);
    const [search] = wikidata.requests('words');
    expect(search.get('list')).toBe('search');
    expect(search.get('srsearch')).toBe(`dom tower utrecht ${WITHOUT}`);
    expect(search.get('srnamespace')).toBe('0');
    expect(search.get('srlimit')).toBe('10');
    expect(search.get('origin')).toBe('*'); // an anonymous request any site may make
    const [labels] = wikidata.requests('labels');
    expect(labels.get('ids')).toBe('Q3368242|Q140523301');
    expect(labels.get('props')).toBe('labels|descriptions');
    expect(wikidata.asked).toHaveLength(2);
  });

  it("names the items in the user's language, then English, and leaves out what it cannot name", async () => {
    wikidata.byWords = ['Q1', 'Q2', 'Q3', 'Q4'];
    wikidata.items = {
      Q1: DOM_TOWER,
      Q2: CLOCK,
      Q3: { labels: { mul: 'Sagrada Família' } },
      Q4: {},
    };

    const found = await searchItemsByWords('toren', 'nl');

    expect(wikidata.requests('labels')[0].get('languages')).toBe('nl|en|mul');
    expect(found).toEqual([
      { id: 'Q1', label: 'Domtoren', description: 'kerktoren in Utrecht' },
      { id: 'Q2', label: 'turret clock of the Dom Tower of Utrecht', description: '1859 turret clock' },
      { id: 'Q3', label: 'Sagrada Família' }, // a name that belongs to no language in particular
    ]);
  });

  it('keeps the order of the search, and leaves out what is not an item or is gone', async () => {
    wikidata.byWords = ['Q2', 'Property:P18', 'Q999', 'Q1'];
    wikidata.items = { Q1: DOM_TOWER, Q2: CLOCK };

    const found = await searchItemsByWords('dom tower', 'en');

    expect(found.map((item) => item.id)).toEqual(['Q2', 'Q1']);
    expect(wikidata.requests('labels')[0].get('ids')).toBe('Q2|Q999|Q1');
  });

  it('takes the last word for a beginning when the words as they are find nothing', async () => {
    wikidata.byBeginning = ['Q3368242'];
    wikidata.items = { Q3368242: DOM_TOWER };

    const found = await searchItemsByWords('dom tower utr', 'en');

    expect(found.map((item) => item.label)).toEqual(['Dom Tower of Utrecht']);
    expect(wikidata.requests('words').map((q) => q.get('srsearch'))).toEqual([`dom tower utr ${WITHOUT}`, `dom tower utr* ${WITHOUT}`]);
  });

  it('leaves it at the words as they are when those find something', async () => {
    wikidata.byWords = ['Q140523301'];
    wikidata.byBeginning = ['Q3368242'];
    wikidata.items = { Q3368242: DOM_TOWER, Q140523301: CLOCK };

    const found = await searchItemsByWords('dom tower clock', 'en');

    expect(found.map((item) => item.id)).toEqual(['Q140523301']);
    expect(wikidata.requests('words')).toHaveLength(1);
  });

  it('asks nothing when there is no word, and not what the items are called when there are none', async () => {
    expect(await searchItemsByWords(' ?! ', 'en')).toEqual([]);
    expect(wikidata.asked).toHaveLength(0);

    expect(await searchItemsByWords('nothing like this', 'en')).toEqual([]);
    expect(wikidata.requests('words')).toHaveLength(2);
    expect(wikidata.requests('labels')).toHaveLength(0);

    wikidata.byBeginning = ['Q3368242']; // not asked for: the space ends the word
    expect(await searchItemsByWords('nothing like this ', 'en')).toEqual([]);
    expect(wikidata.requests('words')).toHaveLength(3);
  });
});

describe('suggestions while typing', () => {
  const names = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `Q${i + 1}`, label: `Tower ${i + 1}`, description: 'a tower' }));

  it('gives the items whose name begins like this, and leaves it at that when there are enough', async () => {
    wikidata.byName = names(3);

    expect(await all(suggestItems('tower', 'en'))).toEqual([names(3)]);
    expect(await all(suggestItems('tower by the sea', 'en'))).toEqual([names(3)]); // a description, too
    expect(wikidata.requests('words')).toHaveLength(0);
  });

  it('says which other name of an item matched', async () => {
    wikidata.byName = [...names(2), { id: 'Q3368242', label: 'Dom Tower of Utrecht', match: { type: 'alias', text: 'Utrecht Dom Tower' } }];

    const [list] = await all(suggestItems('utrecht dom', 'en'));

    expect(list[2]).toEqual({ id: 'Q3368242', label: 'Dom Tower of Utrecht', match: 'Utrecht Dom Tower' });
  });

  it('finds "dom tower utrecht", which is not the beginning of any name, by its words', async () => {
    wikidata.byWords = ['Q3368242', 'Q140523301'];
    wikidata.items = { Q3368242: DOM_TOWER, Q140523301: CLOCK };

    const lists = await withoutThePause(all(suggestItems('dom tower utrecht', 'en')));

    expect(lists).toHaveLength(1); // no empty list first: the field stays busy until this one
    expect(lists[0].map((item) => item.label)).toEqual(['Dom Tower of Utrecht', 'turret clock of the Dom Tower of Utrecht']);
  });

  it('leaves a word or two that finds a name at that', async () => {
    wikidata.byName = names(1);
    wikidata.byWords = ['Q140523301'];
    wikidata.items = { Q140523301: CLOCK };

    expect(await all(suggestItems('dom tower', 'en'))).toEqual([names(1)]);
    expect(await all(suggestItems('tower', 'en'))).toEqual([names(1)]);
    expect(wikidata.requests('words')).toHaveLength(0);
  });

  it('looks for a word or two by the words when no name begins like that', async () => {
    wikidata.byWords = ['Q140523301'];
    wikidata.items = { Q140523301: CLOCK };

    const lists = await withoutThePause(all(suggestItems('clock utrecht', 'en')));

    expect(lists).toEqual([[{ id: 'Q140523301', label: 'turret clock of the Dom Tower of Utrecht', description: '1859 turret clock' }]]);
  });

  it('shows the few names a description finds at once, and adds the items with the words below them, each item once', async () => {
    wikidata.byName = [{ id: 'Q3368242', label: 'Dom Tower of Utrecht', description: 'church tower in Utrecht' }];
    wikidata.byWords = ['Q140523301', 'Q3368242'];
    wikidata.items = { Q3368242: DOM_TOWER, Q140523301: CLOCK };

    const lists = suggestItems('utrecht dom tower', 'en');
    const first = await lists.next();
    expect(first.value.map((item: ItemSuggestion) => item.id)).toEqual(['Q3368242']);

    const rest = await withoutThePause(all(lists));
    expect(rest).toHaveLength(1);
    expect(rest[0].map((item) => item.id)).toEqual(['Q3368242', 'Q140523301']);
  });

  it('waits for a pause in the typing before it asks for the words', async () => {
    wikidata.byWords = ['Q3368242'];
    wikidata.items = { Q3368242: DOM_TOWER };

    const lists = suggestItems('dom tower utrecht', 'en');
    const first = lists.next();
    await vi.advanceTimersByTimeAsync(249);
    expect(wikidata.requests('name')).toHaveLength(1);
    expect(wikidata.requests('words')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect((await first).value).toHaveLength(1);
    expect(wikidata.requests('words')).toHaveLength(1);
  });

  it('never asks for the words when the typing goes on', async () => {
    const typing = new AbortController();
    const lists = suggestItems('dom tower utrecht', 'en', { signal: typing.signal });
    const first = lists.next();
    first.catch(() => {});
    await vi.advanceTimersByTimeAsync(100);
    typing.abort();

    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(wikidata.requests('words')).toHaveLength(0);
  });

  it('gives at most ten suggestions, names first', async () => {
    wikidata.byName = names(2);
    wikidata.byWords = Array.from({ length: 10 }, (_, i) => `Q${i + 100}`);
    wikidata.items = Object.fromEntries(wikidata.byWords.map((id) => [id, { labels: { en: `Item ${id}` } }]));

    const lists = await withoutThePause(all(suggestItems('tower by the sea', 'en')));

    const last = lists.at(-1)!;
    expect(last).toHaveLength(10);
    expect(last.slice(0, 3).map((item) => item.id)).toEqual(['Q1', 'Q2', 'Q100']);
  });

  it('ends with an empty list when nothing is found either way', async () => {
    const lists = await withoutThePause(all(suggestItems('zzzz qqqq', 'en')));

    expect(lists).toEqual([[]]);
    expect(wikidata.requests('words')).toHaveLength(2); // the words as they are, and the last one as a beginning
  });

  it('does not look for words in an item id, in a letter or two, or in punctuation', async () => {
    expect(await all(suggestItems('q999999999', 'en'))).toEqual([[]]); // an item that does not exist
    expect(await all(suggestItems(' Q999999999 ', 'en'))).toEqual([[]]);
    expect(await all(suggestItems('do', 'en'))).toEqual([[]]);
    expect(await all(suggestItems('?!?!', 'en'))).toEqual([[]]);
    expect(await all(suggestItems('  ', 'en'))).toEqual([[]]);

    expect(wikidata.requests('words')).toHaveLength(0);
  });

  it('keeps the names it has when the search by words fails', async () => {
    wikidata.byName = names(1);
    wikidata.wordsAnswer = { status: 200, body: { error: { code: 'cirrussearch-too-busy-error', info: 'Search is currently too busy.' } } };

    const lists = await withoutThePause(all(suggestItems('tower number one', 'en')));

    expect(lists).toEqual([names(1), names(1)]);
  });

  it('says that it failed when the search by words fails and there is nothing to show', async () => {
    wikidata.wordsAnswer = { status: 400, body: {} };

    const outcome = withoutThePause(all(suggestItems('dom tower utrecht', 'en')));

    await expect(outcome).rejects.toMatchObject({ name: 'ApiError', code: 'http', status: 400 });
  });
});
