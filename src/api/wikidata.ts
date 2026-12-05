/** Reading from Wikidata: item search (autocomplete) and item details. */
import { config } from '../config';
import { api, type RequestOptions } from './http';
import type { LatLon } from '../lib/model';
import { round6 } from '../lib/model';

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

/** Autocomplete: type ordinary text, get matching Wikidata items. */
export async function searchItems(text: string, lang: string, opts: RequestOptions = {}): Promise<ItemSuggestion[]> {
  const query = text.trim();
  if (!query) return [];
  const res: any = await api(config.wikidataApi, {
    action: 'wbsearchentities',
    search: query,
    language: lang,
    uselang: lang,
    type: 'item',
    limit: 10,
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
  const wanted = [...new Set(ids.filter((id) => /^Q[1-9]\d*$/.test(id)))];
  const todo: string[] = [];
  for (const id of wanted) {
    const hit = cache.get(`${lang}:${id}`);
    if (hit) out.set(id, hit);
    else todo.push(id);
  }
  const langs = [...new Set([lang, 'en', 'mul'])];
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
      const id = typeof e.id === 'string' && /^Q[1-9]\d*$/.test(e.id) ? e.id : asked;
      const details: ItemDetails = { id, label: pick(e.labels, langs) || id };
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
  return out;
}

export const itemUrl = (id: string) => `${config.wikidataWiki}${id}`;
