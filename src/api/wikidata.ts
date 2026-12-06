/** Reading from Wikidata: item search (autocomplete) and item details. */
import { config } from '../config';
import { api, sleep, type RequestOptions } from './http';
import type { LatLon } from '../lib/model';
import { round6 } from '../lib/model';

/** How many suggestions a search gives at most. */
const SUGGESTIONS = 10;
/** With fewer suggestions by name than this, a description is looked up by its words as well. */
const FEW = 3;
/** From this many words on, what was typed counts as a description rather than a name. */
const DESCRIPTION = 3;
/** How long the typing has to pause before that second, heavier search is asked for (ms). */
const WORDS_AFTER = 250;

export interface ItemSuggestion {
  id: string;
  label: string;
  description?: string;
  /** The alias or other-language label that matched, when it was not the label itself. */
  match?: string;
}

export interface ItemDetails {
  id: string;
  label: string;
  description?: string;
  /** Coordinate location (P625). */
  coord?: LatLon;
  /** File name of the item's image (P18), without the File: prefix. */
  image?: string;
  /** The item's Commons category, as a full title "Category:…". */
  commonsCategory?: string;
}

const ITEM_ID = /^Q[1-9]\d*$/;

/**
 * Items whose name – label or alias, in any language – begins with the text. This is the
 * search behind Wikidata's own search box; an item's id finds the item.
 */
export async function searchItems(text: string, lang: string, opts: RequestOptions = {}): Promise<ItemSuggestion[]> {
  const query = text.trim();
  if (!query) return [];
  const res: any = await api(config.wikidataApi, {
    action: 'wbsearchentities',
    search: query,
    language: lang,
    uselang: lang,
    type: 'item',
    limit: SUGGESTIONS,
    strictlanguage: false,
  }, opts);
  return (res.search || []).map((r: any) => {
    const s: ItemSuggestion = { id: r.id, label: r.label || r.id };
    if (r.description) s.description = r.description;
    if (r.match?.type === 'alias' && r.match.text && r.match.text !== r.label) s.match = r.match.text;
    return s;
  });
}

const pick = (terms: Record<string, { value: string }> | undefined, langs: string[]): string | undefined => {
  if (!terms) return undefined;
  for (const l of langs) if (terms[l]?.value) return terms[l].value;
  return Object.values(terms)[0]?.value;
};

/** The words in a text, in lower case, without punctuation. */
const wordsIn = (text: string): string[] => text
  .toLowerCase()
  .split(/[^\p{L}\p{N}'’-]+/u)
  .map((word) => word.replace(/^[-'’]+|[-'’]+$/g, ''))
  .filter(Boolean);

/**
 * What was typed, as queries for Wikidata's full-text search, in the order to try them.
 *
 * First the words as they are: each has to be there, in a name or a description, in any
 * language. That finds nothing while the last word is still being typed, so a second query
 * takes the last word for a beginning ("utr" finds Utrecht) – unless a space ended it or it
 * is too short to say much. Tried on the live search: the beginning alone ranks worse and
 * misses items that have the word in a description only ("eiffel tower par*" has no Eiffel
 * Tower); both in one query, `utr OR utr*`, brought in items without the word.
 *
 * The words are in lower case and without punctuation, so that nothing typed is taken for
 * search syntax. Items that stand for a Wikimedia category or a disambiguation page are left
 * out: no photo shows one. No query when there is no word to look for.
 */
export function wordsQueries(text: string): string[] {
  const words = wordsIn(text);
  if (!words.length) return [];
  const without = '-haswbstatement:P31=Q4167836 -haswbstatement:P31=Q4167410';
  const queries = [`${words.join(' ')} ${without}`];
  const last = words[words.length - 1];
  if (!/\s$/.test(text) && [...last].length >= 3) queries.push(`${words.join(' ')}* ${without}`);
  return queries;
}

/**
 * Items that have the words somewhere in a name or description, in whatever order:
 * "dom tower utrecht" finds "Dom Tower of Utrecht", which the search by the beginning of a
 * name does not. Best match first; an item without a name in the user's language, English or
 * no language in particular is left out, as a bare id says nothing in a list of suggestions.
 */
export async function searchItemsByWords(text: string, lang: string, opts: RequestOptions = {}): Promise<ItemSuggestion[]> {
  let ids: string[] = [];
  for (const srsearch of wordsQueries(text)) {
    const found: any = await api(config.wikidataApi, {
      action: 'query',
      list: 'search',
      srsearch,
      srnamespace: 0,
      srlimit: SUGGESTIONS,
      srinfo: '',
      srprop: '',
    }, opts);
    ids = (found.query?.search || [])
      .map((r: any) => r?.title)
      .filter((title: unknown): title is string => typeof title === 'string' && ITEM_ID.test(title));
    if (ids.length) break;
  }
  if (!ids.length) return [];
  // The search says which items; what they are called in the user's language is asked separately.
  const langs = [...new Set([lang, 'en', 'mul'])];
  const named: any = await api(config.wikidataApi, {
    action: 'wbgetentities',
    ids: ids.join('|'),
    props: 'labels|descriptions',
    languages: langs.join('|'),
    languagefallback: true,
  }, opts);
  const out: ItemSuggestion[] = [];
  for (const id of ids) {
    const e = named.entities?.[id];
    const label = e && e.missing === undefined ? pick(e.labels, langs) : undefined;
    if (!label) continue;
    const s: ItemSuggestion = { id, label };
    const description = pick(e.descriptions, langs);
    if (description) s.description = description;
    out.push(s);
  }
  return out;
}

/**
 * Autocomplete: type ordinary text, get matching Wikidata items, as they come.
 *
 * First the items whose name begins with the text. When there is none – the text is not the
 * beginning of a name, as in "eiffel tower paris" – the items that have the words are looked
 * for, once the typing has paused. The same happens when a description of three words or more
 * finds only a name or two: the items with the words are then added below those. A word or two
 * that does find a name is left at that; the words alone would bring in too much that is beside
 * the point ("dom tower" also finds every tower with the Slavic word for house in a name).
 *
 * Every list replaces the one before; the last one is final, and there always is one.
 */
export async function* suggestItems(text: string, lang: string, opts: RequestOptions = {}): AsyncGenerator<ItemSuggestion[]> {
  const byName = await searchItems(text, lang, opts);
  const query = text.trim();
  const words = wordsIn(text);
  const askForWords = words.length > 0
    && [...query].length >= 3
    && !ITEM_ID.test(query.toUpperCase())
    && (byName.length === 0 || (byName.length < FEW && words.length >= DESCRIPTION));
  if (!askForWords) {
    yield byName;
    return;
  }
  if (byName.length) yield byName;
  await sleep(WORDS_AFTER, opts.signal);
  let byWords: ItemSuggestion[] = [];
  try {
    byWords = await searchItemsByWords(text, lang, opts);
  } catch (err) {
    // With names found, those stand on their own; with nothing to show, say that it failed.
    if ((err as Error)?.name === 'AbortError' || !byName.length) throw err;
  }
  const known = new Set(byName.map((item) => item.id));
  yield [...byName, ...byWords.filter((item) => !known.has(item.id))].slice(0, SUGGESTIONS);
}

const firstValue = (claims: any, prop: string): any => {
  const list = claims?.[prop];
  if (!Array.isArray(list)) return undefined;
  const best = list.find((c: any) => c.rank === 'preferred') || list.find((c: any) => c.rank !== 'deprecated');
  return best?.mainsnak?.datavalue?.value;
};

const cache = new Map<string, ItemDetails>();

/** Labels, descriptions, coordinates, image and Commons category for items. */
export async function getItems(ids: string[], lang: string, opts: RequestOptions = {}): Promise<Map<string, ItemDetails>> {
  const out = new Map<string, ItemDetails>();
  const wanted = [...new Set(ids.filter((id) => ITEM_ID.test(id)))];
  const todo: string[] = [];
  for (const id of wanted) {
    const hit = cache.get(`${lang}:${id}`);
    if (hit) out.set(id, hit);
    else todo.push(id);
  }
  const langs = [...new Set([lang, 'en', 'mul'])];
  const nameless = new Map<string, ItemDetails>();
  for (let i = 0; i < todo.length; i += 50) {
    const chunk = todo.slice(i, i + 50);
    const res: any = await api(config.wikidataApi, {
      action: 'wbgetentities',
      ids: chunk.join('|'),
      props: 'labels|descriptions|claims|sitelinks',
      languages: langs.join('|'),
      languagefallback: true,
      sitefilter: 'commonswiki',
    }, opts);
    for (const [asked, e] of Object.entries<any>(res.entities || {})) {
      if (!e || e.missing !== undefined) continue;
      // A redirected (merged) item comes back as its target: use the target's id.
      const id = typeof e.id === 'string' && ITEM_ID.test(e.id) ? e.id : asked;
      const label = pick(e.labels, langs);
      const details: ItemDetails = { id, label: label || id };
      if (!label) nameless.set(id, details);
      const description = pick(e.descriptions, langs);
      if (description) details.description = description;
      const coord = firstValue(e.claims, 'P625');
      if (coord && typeof coord.latitude === 'number' && typeof coord.longitude === 'number' && /Q2$/.test(coord.globe || 'Q2')) {
        details.coord = { lat: round6(coord.latitude), lon: round6(coord.longitude) };
      }
      const image = firstValue(e.claims, 'P18');
      if (typeof image === 'string') details.image = image;
      const sitelink = e.sitelinks?.commonswiki?.title;
      const p373 = firstValue(e.claims, 'P373');
      if (typeof sitelink === 'string' && sitelink.startsWith('Category:')) details.commonsCategory = sitelink;
      else if (typeof p373 === 'string') details.commonsCategory = `Category:${p373}`;
      const from = typeof e.redirects?.from === 'string' ? e.redirects.from : asked;
      for (const key of new Set([asked, from, id])) {
        cache.set(`${lang}:${key}`, details);
        if (wanted.includes(key)) out.set(key, details);
      }
    }
  }
  await nameInAnyLanguage(nameless, opts);
  return out;
}

/**
 * Items without a name in the languages asked for get the name they have in
 * another language: a local statue is often named in the local language only,
 * and any name says more than a number. Without this the number stays.
 */
async function nameInAnyLanguage(nameless: Map<string, ItemDetails>, opts: RequestOptions) {
  const ids = [...nameless.keys()];
  if (!ids.length) return;
  const own = typeof navigator !== 'undefined' && Array.isArray(navigator.languages)
    ? navigator.languages.map((code) => code.toLowerCase().split('-')[0])
    : [];
  const answered = new Set<string>();
  try {
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const res: any = await api(config.wikidataApi, { action: 'wbgetentities', ids: chunk.join('|'), props: 'labels' }, opts);
      for (const e of Object.values<any>(res.entities || {})) {
        const details = nameless.get(e?.id);
        if (!details || !e.labels || typeof e.labels !== 'object') continue;
        const names = Object.values<any>(e.labels).filter((l) => typeof l?.value === 'string' && l.value);
        const name = own.map((code) => names.find((l) => l.language === code)).find(Boolean) ?? names[0];
        if (name) details.label = name.value;
      }
      for (const id of chunk) answered.add(id);
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    // The number will do for now.
  } finally {
    // No answer about these: they are not kept, so that the next time asks again.
    const unanswered = new Set(ids.filter((id) => !answered.has(id)).map((id) => nameless.get(id)));
    if (unanswered.size) {
      for (const [key, details] of cache) if (unanswered.has(details)) cache.delete(key);
    }
  }
}

/** An item that has coordinates near a place. */
export interface NearbyItem {
  id: string;
  at: LatLon;
  /** Metres from the place asked about. */
  distance: number;
}

/**
 * Items whose coordinates are within so many metres of a place, the nearest
 * first: Wikidata's own location search (list=geosearch, which takes a radius
 * of 10 m to 10 km and gives at most 500 items).
 */
export async function itemsNear(at: LatLon, radius: number, opts: RequestOptions = {}, limit = 200): Promise<NearbyItem[]> {
  const res: any = await api(config.wikidataApi, {
    action: 'query',
    list: 'geosearch',
    gscoord: `${at.lat}|${at.lon}`,
    gsradius: Math.round(Math.min(10_000, Math.max(10, radius))),
    gslimit: Math.min(500, Math.max(1, limit)),
    gsnamespace: 0,
  }, opts);
  const out: NearbyItem[] = [];
  for (const r of res.query?.geosearch || []) {
    if (typeof r?.title !== 'string' || !ITEM_ID.test(r.title) || typeof r.lat !== 'number' || typeof r.lon !== 'number') continue;
    out.push({ id: r.title, at: { lat: round6(r.lat), lon: round6(r.lon) }, distance: typeof r.dist === 'number' ? r.dist : 0 });
  }
  return out.sort((a, b) => a.distance - b.distance);
}

/** "Wikimedia category": an item that stands for a category page, not for the thing itself. */
const CATEGORY_ITEM = 'Q4167836';

/**
 * The thing an item is about, for the item a Commons category is linked to.
 * Such an item is often one for the category page itself; its "category's
 * main topic" (P301) is then the thing. Otherwise the item is the thing.
 */
export async function topicOf(id: string, opts: RequestOptions = {}): Promise<string | null> {
  if (!ITEM_ID.test(id)) return null;
  const res: any = await api(config.wikidataApi, { action: 'wbgetentities', ids: id, props: 'claims' }, opts);
  // An item that was merged into another comes back as that other one, and may stand under its id.
  const e = res.entities?.[id] ?? Object.values<any>(res.entities ?? {})[0];
  if (!e || e.missing !== undefined) return null;
  const own = typeof e.id === 'string' && ITEM_ID.test(e.id) ? e.id : id;
  const isCategory = (e.claims?.P31 ?? []).some((c: any) => c?.mainsnak?.datavalue?.value?.id === CATEGORY_ITEM);
  const topic = firstValue(e.claims, 'P301')?.id;
  if (typeof topic === 'string' && ITEM_ID.test(topic)) return topic;
  return isCategory ? null : own;
}

export const itemUrl = (id: string) => `${config.wikidataWiki}${id}`;
