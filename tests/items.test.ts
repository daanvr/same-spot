/**
 * What Wikidata says about items: what they are called, where they are, which
 * items are near a place, and what a category's item is about. Wikidata is a
 * fake here that keeps to the shapes the real one answers in. One of those was
 * not looked up on the real one: that a merged item is answered under the id
 * of the item it became, as the API's documentation has it. The tool reads
 * the answer either way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getItems, itemsNear, topicOf } from '../src/api/wikidata';

interface Known {
  labels?: Record<string, string>;
  descriptions?: Record<string, string>;
  claims?: Record<string, unknown[]>;
  /** The title of its page on Commons. */
  commons?: string;
  /** It was merged into this item. */
  mergedInto?: string;
}

const statement = (value: unknown, rank = 'normal') => ({ mainsnak: { snaktype: 'value', datavalue: { value } }, type: 'statement', rank });
const position = (lat: number, lon: number, globe = 'http://www.wikidata.org/entity/Q2') => ({ latitude: lat, longitude: lon, altitude: null, precision: 1e-5, globe });
const item = (id: string) => ({ 'entity-type': 'item', 'numeric-id': Number(id.slice(1)), id });

class Wikidata {
  items: Record<string, Known> = {};
  near: Array<{ title: string; lat: number; lon: number; dist?: number; ns?: number }> = [];
  asked: URLSearchParams[] = [];
  /** How the request for names in any language ends: an answer, an error, or it is given up. */
  names: 'answer' | 'error' | (() => void) = 'answer';

  fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://www.wikidata.org/w/api.php');
    const q = url.searchParams;
    expect(q.get('origin')).toBe('*');
    this.asked.push(q);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

    if (q.get('action') === 'query' && q.get('list') === 'geosearch') {
      return json({ batchcomplete: true, query: { geosearch: this.near.map((r, i) => ({ pageid: i + 1, ns: 0, primary: true, ...r })) } });
    }
    if (q.get('action') === 'wbgetentities') {
      const ids = (q.get('ids') ?? '').split('|');
      expect(ids.length).toBeLessThanOrEqual(50);
      const props = (q.get('props') ?? '').split('|');
      const languages = q.get('languages')?.split('|');
      if (!languages && q.get('props') === 'labels') {
        // The second question: every name an item has.
        if (this.names === 'error') return json({ error: { code: 'internal_api_error_DBQueryError', info: 'A database query error has occurred.' } });
        if (typeof this.names === 'function') {
          this.names();
          throw new DOMException('Aborted', 'AbortError');
        }
      }
      const terms = (all: Record<string, string> = {}) => Object.fromEntries(
        Object.entries(all).filter(([language]) => !languages || languages.includes(language)).map(([language, value]) => [language, { language, value }]),
      );
      const entities: Record<string, unknown> = {};
      for (const asked of ids) {
        const id = this.items[asked]?.mergedInto ?? asked;
        const known = this.items[id];
        if (!known) {
          entities[asked] = { id: asked, missing: '' };
          continue;
        }
        // A merged item is answered under the id of the item it became.
        entities[id] = {
          type: 'item',
          id,
          ...(id !== asked ? { redirects: { from: asked, to: id } } : {}),
          ...(props.includes('labels') ? { labels: terms(known.labels) } : {}),
          ...(props.includes('descriptions') ? { descriptions: terms(known.descriptions) } : {}),
          ...(props.includes('claims') ? { claims: known.claims ?? {} } : {}),
          ...(props.includes('sitelinks') && known.commons ? { sitelinks: { commonswiki: { site: 'commonswiki', title: known.commons, badges: [] } } } : {}),
        };
      }
      return json({ entities, success: 1 });
    }
    throw new Error(`unexpected request: ${url.search}`);
  };
}

let wikidata: Wikidata;
/** A number no other test has used: what is known about an item is remembered for as long as the tool is open. */
let serial = 1000;
const fresh = () => `Q${++serial}`;

/** Let the tries after an error pass at once. */
async function run<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const result = work.finally(() => { done = true; });
  result.catch(() => {});
  while (!done) await vi.advanceTimersByTimeAsync(250);
  return result;
}

beforeEach(() => {
  wikidata = new Wikidata();
  vi.stubGlobal('fetch', wikidata.fetch);
  vi.stubGlobal('navigator', { languages: ['nl-NL', 'en-GB', 'en'] });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what an item is called', () => {
  it('is its name and description in the user\'s language, and otherwise in English or in no language in particular', async () => {
    const [tower, clock, church] = [fresh(), fresh(), fresh()];
    wikidata.items = {
      [tower]: { labels: { en: 'Dom Tower of Utrecht', nl: 'Domtoren' }, descriptions: { en: 'church tower in Utrecht', nl: 'kerktoren in Utrecht' } },
      [clock]: { labels: { en: 'turret clock' }, descriptions: { en: '1859 turret clock' } },
      [church]: { labels: { mul: 'Sagrada Família', ja: 'サグラダ・ファミリア' } },
    };

    const found = await getItems([tower, clock, church], 'nl');

    expect([...found.values()]).toEqual([
      { id: tower, label: 'Domtoren', description: 'kerktoren in Utrecht' },
      { id: clock, label: 'turret clock', description: '1859 turret clock' },
      { id: church, label: 'Sagrada Família' },
    ]);
    expect(wikidata.asked).toHaveLength(1);
    expect(Object.fromEntries(wikidata.asked[0])).toMatchObject({
      action: 'wbgetentities',
      ids: [tower, clock, church].join('|'),
      props: 'labels|descriptions|claims|sitelinks',
      languages: 'nl|en|mul',
      sitefilter: 'commonswiki',
    });
  });

  it('is a name it has in another language when it has none in those: any name says more than a number', async () => {
    const [muse, statue, other] = [fresh(), fresh(), fresh()];
    wikidata.items = {
      [muse]: { labels: { fr: 'Muse (fr)', de: 'Muse' }, descriptions: { en: 'statue in Utrecht' } },
      [statue]: { labels: { ja: '像', ko: '동상' } },
      [other]: { labels: { en: 'Named' } },
    };
    vi.stubGlobal('navigator', { languages: ['nl-NL', 'de-AT', 'fr'] });

    const found = await getItems([muse, statue, other], 'nl');

    // The language the browser asks pages in comes first; otherwise whichever name there is.
    expect(found.get(muse)).toEqual({ id: muse, label: 'Muse', description: 'statue in Utrecht' });
    expect(found.get(statue)).toEqual({ id: statue, label: '像' });
    expect(found.get(other)).toEqual({ id: other, label: 'Named' });
    // Asked for the two without a name only.
    expect(wikidata.asked).toHaveLength(2);
    expect(Object.fromEntries(wikidata.asked[1])).toMatchObject({ action: 'wbgetentities', ids: `${muse}|${statue}`, props: 'labels' });
    expect(wikidata.asked[1].has('languages')).toBe(false);
  });

  it('is its number when it has no name at all, and that is not asked again', async () => {
    const nameless = fresh();
    wikidata.items = { [nameless]: { descriptions: { en: 'something' } } };

    expect((await getItems([nameless], 'en')).get(nameless)).toEqual({ id: nameless, label: nameless, description: 'something' });
    expect(wikidata.asked).toHaveLength(2);

    expect((await getItems([nameless], 'en')).get(nameless)!.label).toBe(nameless);
    expect(wikidata.asked).toHaveLength(2);
  });

  it('is its number for now when asking for other names fails, and is asked again the next time', async () => {
    const muse = fresh();
    wikidata.items = { [muse]: { labels: { de: 'Muse' } } };
    wikidata.names = 'error';

    const first = await run(getItems([muse], 'en'));
    expect(first.get(muse)).toEqual({ id: muse, label: muse });

    wikidata.names = 'answer';
    const second = await run(getItems([muse], 'en'));
    expect(second.get(muse)).toEqual({ id: muse, label: 'Muse' });
  });

  it('is not remembered as a number when the asking was given up half-way', async () => {
    const muse = fresh();
    wikidata.items = { [muse]: { labels: { de: 'Muse' } } };
    const stop = new AbortController();
    wikidata.names = () => stop.abort();

    await expect(getItems([muse], 'en', { signal: stop.signal })).rejects.toMatchObject({ name: 'AbortError' });

    wikidata.names = 'answer';
    expect((await getItems([muse], 'en')).get(muse)).toEqual({ id: muse, label: 'Muse' });
  });
});

describe('what else is known of an item', () => {
  it('is where it is, its image and its category on Commons', async () => {
    const [tower, statue, gallery, moon] = [fresh(), fresh(), fresh(), fresh()];
    wikidata.items = {
      [tower]: {
        labels: { en: 'Dom Tower' },
        claims: { P625: [statement(position(52.09066123, 5.12138987))], P18: [statement('Domtoren Utrecht.jpg')], P373: [statement('Dom Tower (old name)')] },
        commons: 'Category:Dom Tower, Utrecht',
      },
      [statue]: { labels: { en: 'Statue' }, claims: { P373: [statement('Statues in Utrecht')] } },
      // Linked to a gallery page on Commons, not to a category.
      [gallery]: { labels: { en: 'Gallery' }, commons: 'Utrecht' },
      [moon]: { labels: { en: 'Crater' }, claims: { P625: [statement(position(10, 20, 'http://www.wikidata.org/entity/Q405'))] } },
    };

    const found = await getItems([tower, statue, gallery, moon], 'en');

    expect(found.get(tower)).toEqual({
      id: tower, label: 'Dom Tower', coord: { lat: 52.090661, lon: 5.12139 }, image: 'Domtoren Utrecht.jpg', commonsCategory: 'Category:Dom Tower, Utrecht',
    });
    expect(found.get(statue)).toEqual({ id: statue, label: 'Statue', commonsCategory: 'Category:Statues in Utrecht' });
    expect(found.get(gallery)).toEqual({ id: gallery, label: 'Gallery' });
    expect(found.get(moon)).toEqual({ id: moon, label: 'Crater' }); // not a place on Earth
  });

  it('takes the statement that is preferred, and none that is marked as wrong', async () => {
    const id = fresh();
    wikidata.items = {
      [id]: {
        labels: { en: 'Moved' },
        claims: {
          P625: [statement(position(1, 1), 'deprecated'), statement(position(2, 2)), statement(position(3, 3), 'preferred')],
          P18: [statement('Wrong.jpg', 'deprecated')],
        },
      },
    };

    expect((await getItems([id], 'en')).get(id)).toEqual({ id, label: 'Moved', coord: { lat: 3, lon: 3 } });
  });

  it('follows an item that was merged to the one it became', async () => {
    const [old, target] = [fresh(), fresh()];
    wikidata.items = { [old]: { mergedInto: target }, [target]: { labels: { en: 'The one that stayed' } } };

    const found = await getItems([old], 'en');

    expect(found.get(old)).toEqual({ id: target, label: 'The one that stayed' });
    // Known under both numbers from now on.
    expect((await getItems([target], 'en')).get(target)).toEqual({ id: target, label: 'The one that stayed' });
    expect(wikidata.asked).toHaveLength(1);
  });

  it('leaves out an item that does not exist, and what is not an item', async () => {
    const id = fresh();
    wikidata.items = { [id]: { labels: { en: 'There' } } };

    const found = await getItems([id, 'Q999999999', 'P31', 'q5', '', id], 'en');

    expect([...found.keys()]).toEqual([id]);
    expect(wikidata.asked[0].get('ids')).toBe(`${id}|Q999999999`);
  });

  it('asks once per item and language', async () => {
    const id = fresh();
    wikidata.items = { [id]: { labels: { en: 'Tower', nl: 'Toren' } } };

    expect((await getItems([id], 'en')).get(id)!.label).toBe('Tower');
    expect((await getItems([id], 'en')).get(id)!.label).toBe('Tower');
    expect(wikidata.asked).toHaveLength(1);

    expect((await getItems([id], 'nl')).get(id)!.label).toBe('Toren');
    expect(wikidata.asked).toHaveLength(2);
  });

  it('asks for fifty items at a time', async () => {
    const ids = Array.from({ length: 120 }, fresh);
    wikidata.items = Object.fromEntries(ids.map((id) => [id, { labels: { en: `Item ${id}` } }]));

    const found = await getItems(ids, 'en');

    expect(found.size).toBe(120);
    expect(wikidata.asked.map((q) => q.get('ids')!.split('|').length)).toEqual([50, 50, 20]);
  });
});

describe('the items near a place', () => {
  const DOM = { lat: 52.09066, lon: 5.12139 };

  it('are asked from Wikidata\'s own search by location, and come nearest first', async () => {
    wikidata.near = [
      { title: 'Q3', lat: 52.0912345678, lon: 5.1223456789, dist: 80.4 },
      { title: 'Q1', lat: 52.09066, lon: 5.12139, dist: 0 },
      { title: 'Q2', lat: 52.0908, lon: 5.1215, dist: 17.2 },
    ];

    const found = await itemsNear(DOM, 150);

    expect(found).toEqual([
      { id: 'Q1', at: { lat: 52.09066, lon: 5.12139 }, distance: 0 },
      { id: 'Q2', at: { lat: 52.0908, lon: 5.1215 }, distance: 17.2 },
      { id: 'Q3', at: { lat: 52.091235, lon: 5.122346 }, distance: 80.4 },
    ]);
    expect(Object.fromEntries(wikidata.asked[0])).toMatchObject({
      action: 'query', list: 'geosearch', gscoord: '52.09066|5.12139', gsradius: '150', gslimit: '200', gsnamespace: '0',
    });
  });

  it('keep to what that search takes: ten metres to ten kilometres, at most five hundred items', async () => {
    await itemsNear(DOM, 3);
    await itemsNear(DOM, 50_000, {}, 9000);
    await itemsNear(DOM, 120.6, {}, 0);

    expect(wikidata.asked.map((q) => [q.get('gsradius'), q.get('gslimit')])).toEqual([['10', '200'], ['10000', '500'], ['121', '1']]);
  });

  it('leave out what is not an item or has no position', async () => {
    wikidata.near = [
      { title: 'Property:P625', lat: 1, lon: 1, dist: 1 },
      { title: 'Q5', lat: 52.1, lon: 5.1 },
      { title: 'Q6', lat: 'north' as unknown as number, lon: 5.1, dist: 3 },
    ];

    expect(await itemsNear(DOM, 100)).toEqual([{ id: 'Q5', at: { lat: 52.1, lon: 5.1 }, distance: 0 }]);
    wikidata.near = [];
    expect(await itemsNear(DOM, 100)).toEqual([]);
  });
});

describe('what the item of a category is about', () => {
  it('is the main topic of an item that stands for the category page', async () => {
    wikidata.items = { Q10: { claims: { P31: [statement(item('Q4167836'))], P301: [statement(item('Q20'))] } } };

    expect(await topicOf('Q10')).toBe('Q20');
    expect(Object.fromEntries(wikidata.asked[0])).toMatchObject({ action: 'wbgetentities', ids: 'Q10', props: 'claims' });
  });

  it('is the item itself when it is about a thing', async () => {
    wikidata.items = { Q20: { claims: { P31: [statement(item('Q570116'))] } }, Q21: {} };

    expect(await topicOf('Q20')).toBe('Q20');
    expect(await topicOf('Q21')).toBe('Q21');
  });

  it('is nothing for a category page that names no topic: no photo shows a category', async () => {
    wikidata.items = { Q10: { claims: { P31: [statement(item('Q4167836'))] } } };

    expect(await topicOf('Q10')).toBeNull();
  });

  it('is the item a merged one became', async () => {
    wikidata.items = { Q30: { mergedInto: 'Q31' }, Q31: {}, Q32: { mergedInto: 'Q33' }, Q33: { claims: { P301: [statement(item('Q34'))] } } };

    expect(await topicOf('Q30')).toBe('Q31');
    expect(await topicOf('Q32')).toBe('Q34');
  });

  it('is nothing for an item that does not exist, and is not asked for what is no item', async () => {
    expect(await topicOf('Q999')).toBeNull();
    expect(wikidata.asked).toHaveLength(1);

    expect(await topicOf('Category:Dom Tower')).toBeNull();
    expect(await topicOf('')).toBeNull();
    expect(wikidata.asked).toHaveLength(1);
  });
});
