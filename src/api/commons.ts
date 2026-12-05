/**
 * Reading from Wikimedia Commons: file details, the ways to find files
 * (structured-data "depicts", categories, uploaders, full-text search, pasted
 * lists) and the autocomplete sources behind them.
 */
import { config } from '../config';
import { api, queryBatch, type Params, type QueryPage, type RequestOptions } from './http';
import type { FileRef, LatLon } from '../lib/model';
import { round6, safeMediaUrl } from '../lib/model';

/** A file as shown in search results: a FileRef plus display-only details. */
export interface CommonsFile extends FileRef {
  mediatype: string;
  description?: string;
  /** Raster and vector images can be marked; audio, video and documents cannot. */
  supported: boolean;
}

export interface FilePage {
  files: CommonsFile[];
  /** Pass back in to load the next page; undefined when there are no more. */
  next?: Params;
  /** Total number of hits, when the source reports it. */
  total?: number;
  /** Files of this page that were left out because they have no picture (audio, for example). */
  skipped?: number;
}

const SUPPORTED_MEDIATYPES = new Set(['BITMAP', 'DRAWING']);
const GRID_THUMB = 330;

const FILE_PROPS: Params = {
  prop: 'imageinfo|coordinates',
  iiprop: 'url|size|mime|mediatype|sha1|timestamp|extmetadata',
  iiextmetadatafilter: 'Artist|LicenseShortName|DateTimeOriginal|ImageDescription',
  iiurlwidth: GRID_THUMB,
  coprimary: 'all',
  coprop: 'type',
  colimit: 'max',
};

let htmlParser: DOMParser | null = null;

/** Plain text of an HTML fragment (extmetadata values are HTML). Never rendered as HTML. */
export function htmlToText(html: unknown, max = 300): string {
  if (typeof html !== 'string' || !html) return '';
  let text = html;
  if (/[<&]/.test(html)) {
    htmlParser ||= new DOMParser();
    text = htmlParser.parseFromString(html, 'text/html').body.textContent || '';
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The positions Commons has for a file (asked for with coprimary=all and
 * coprop=type). {{Location}} says where the camera stood: the page's primary
 * coordinate, always of type "camera". Anything else says where the subject
 * is: {{Object location}} gives a secondary coordinate of type "object", or of
 * the type its author wrote, such as "landmark"; a few pages carry a primary
 * coordinate of such a type from another template. (Checked against the
 * module behind both templates and against live answers, December 2026.)
 */
export function coordsOf(page: QueryPage): { camera?: LatLon; object?: LatLon } {
  const out: { camera?: LatLon; object?: LatLon } = {};
  for (const c of (page.coordinates || []) as any[]) {
    if (typeof c?.lat !== 'number' || typeof c?.lon !== 'number') continue;
    const p = { lat: round6(c.lat), lon: round6(c.lon) };
    if (c.type === 'camera' || (c.primary && !c.type)) out.camera ||= p;
    else out.object ||= p;
  }
  return out;
}

/** Build a CommonsFile from an action=query page, or null if it is not a usable file. */
export function toCommonsFile(page: QueryPage): CommonsFile | null {
  const ii = page.imageinfo?.[0];
  if (!page.pageid || page.missing || !ii || !ii.width || !ii.height || !ii.url) return null;
  const url = safeMediaUrl(ii.url, config.mediaHosts);
  if (!url) return null;
  const meta = ii.extmetadata || {};
  const { camera, object } = coordsOf(page);
  const file: CommonsFile = {
    mid: `M${page.pageid}`,
    title: page.title,
    width: ii.width,
    height: ii.height,
    mime: ii.mime || 'image/jpeg',
    mediatype: ii.mediatype || 'UNKNOWN',
    url,
    thumb: safeMediaUrl(ii.thumburl, config.mediaHosts) || url,
    supported: SUPPORTED_MEDIATYPES.has(ii.mediatype),
  };
  if (ii.sha1) file.sha1 = ii.sha1;
  if (ii.timestamp) file.timestamp = ii.timestamp;
  const artist = htmlToText(meta.Artist?.value, 120);
  if (artist) file.artist = artist;
  const license = htmlToText(meta.LicenseShortName?.value, 60);
  if (license) file.license = license;
  const date = htmlToText(meta.DateTimeOriginal?.value, 40);
  if (date) file.date = date;
  const description = htmlToText(meta.ImageDescription?.value, 300);
  if (description) file.description = description;
  if (camera) file.camera = camera;
  if (object) file.object = object;
  return file;
}

/** Strip the display-only fields: what is stored in a set. */
export function toFileRef(file: CommonsFile): FileRef {
  const { mediatype: _mediatype, description: _description, supported: _supported, ...ref } = file;
  return ref;
}

export const fileName = (title: string) => title.replace(/^File:/, '');
export const filePageUrl = (title: string) =>
  config.commonsWiki + encodeURIComponent(title.replace(/ /g, '_')).replace(/%3A/g, ':').replace(/%2F/g, '/');

function toFiles(pages: QueryPage[], order: 'index' | 'title' | 'newest' | 'given'): CommonsFile[] {
  const sorted = [...pages];
  if (order === 'index') sorted.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  else if (order === 'title') sorted.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  else if (order === 'newest') sorted.sort((a, b) => String(b.imageinfo?.[0]?.timestamp || '').localeCompare(String(a.imageinfo?.[0]?.timestamp || '')));
  return sorted.map(toCommonsFile).filter((f): f is CommonsFile => !!f);
}

/** How many existing files of a result page could not be used because they have no picture size. */
const withoutPicture = (pages: QueryPage[], files: CommonsFile[]) =>
  Math.max(0, pages.filter((p) => p.pageid && !p.missing).length - files.length);

// ---- Ways to find files ------------------------------------------------------------

/** Full-text search in the File namespace (CirrusSearch syntax is passed through). */
export async function searchFiles(query: string, cont?: Params, opts: RequestOptions = {}): Promise<FilePage> {
  const batch = await queryBatch(config.commonsApi, {
    generator: 'search',
    gsrsearch: `${query} filetype:bitmap|drawing`,
    gsrnamespace: 6,
    gsrlimit: config.searchPageSize,
    gsrinfo: 'totalhits',
    ...FILE_PROPS,
  }, cont, opts);
  return { files: toFiles(batch.pages, 'index'), next: batch.next, total: batch.raw?.query?.searchinfo?.totalhits };
}

/** Files whose structured data says they depict (P180) the given Wikidata item. */
export const depictsFiles = (qid: string, cont?: Params, opts?: RequestOptions) =>
  searchFiles(`haswbstatement:P180=${qid}`, cont, opts);

/** Files in a category and everything below it (CirrusSearch walks the subcategory tree). */
export const deepCategoryFiles = (category: string, cont?: Params, opts?: RequestOptions) =>
  searchFiles(`deepcategory:"${category.replace(/^Category:/, '').replace(/"/g, '')}"`, cont, opts);

/** Files directly in a category. */
export async function categoryFiles(category: string, cont?: Params, opts: RequestOptions = {}): Promise<FilePage> {
  const batch = await queryBatch(config.commonsApi, {
    generator: 'categorymembers',
    gcmtitle: category,
    gcmtype: 'file',
    gcmlimit: config.searchPageSize,
    ...FILE_PROPS,
  }, cont, opts);
  const files = toFiles(batch.pages, 'title');
  return { files, next: batch.next, skipped: withoutPicture(batch.pages, files) };
}

/** Files uploaded by a user, newest first. */
export async function userFiles(username: string, cont?: Params, opts: RequestOptions = {}): Promise<FilePage> {
  const batch = await queryBatch(config.commonsApi, {
    generator: 'allimages',
    gaisort: 'timestamp',
    gaidir: 'descending',
    gaiuser: username,
    gailimit: config.searchPageSize,
    ...FILE_PROPS,
  }, cont, opts);
  const files = toFiles(batch.pages, 'newest');
  return { files, next: batch.next, skipped: withoutPicture(batch.pages, files) };
}

// ---- Categories --------------------------------------------------------------------

export interface CategoryInfo {
  title: string;
  files: number;
  subcats: number;
  missing?: boolean;
}

function toCategoryInfo(page: QueryPage): CategoryInfo {
  const ci = page.categoryinfo || {};
  return { title: page.title, files: ci.files ?? 0, subcats: ci.subcats ?? 0, missing: !!page.missing && !page.categoryinfo };
}

/** Category name autocomplete, with file and subcategory counts. */
export async function suggestCategories(text: string, opts: RequestOptions = {}): Promise<CategoryInfo[]> {
  const res: any = await api(config.commonsApi, {
    action: 'query',
    generator: 'prefixsearch',
    gpssearch: text,
    gpsnamespace: 14,
    gpslimit: 10,
    prop: 'categoryinfo',
  }, opts);
  const pages: QueryPage[] = res.query?.pages || [];
  return pages.sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map(toCategoryInfo);
}

export interface CategoryDetails extends CategoryInfo {
  subcategories: CategoryInfo[];
  parents: string[];
  /** There are more subcategories than were loaded. */
  moreSubcategories: boolean;
}

/** A category with its subcategories (each with counts) and its parent categories. */
export async function categoryDetails(category: string, opts: RequestOptions = {}): Promise<CategoryDetails> {
  const [self, subs] = await Promise.all([
    api<any>(config.commonsApi, {
      action: 'query',
      titles: category,
      prop: 'categoryinfo|categories',
      clshow: '!hidden',
      cllimit: 50,
    }, opts),
    queryBatch(config.commonsApi, {
      generator: 'categorymembers',
      gcmtitle: category,
      gcmtype: 'subcat',
      gcmlimit: 200,
      prop: 'categoryinfo',
    }, undefined, opts),
  ]);
  const page: QueryPage = self.query?.pages?.[0] || { ns: 14, title: category, missing: true };
  return {
    ...toCategoryInfo(page),
    parents: ((page.categories || []) as any[]).map((c) => c.title),
    subcategories: subs.pages.map(toCategoryInfo).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })),
    moreSubcategories: !!subs.next,
  };
}

// ---- Users -------------------------------------------------------------------------

export interface UserSuggestion {
  name: string;
  editcount?: number;
}

/** Username autocomplete (accounts that have edited Commons). */
export async function suggestUsers(text: string, opts: RequestOptions = {}): Promise<UserSuggestion[]> {
  const prefix = text.trim().replace(/^User:/i, '');
  if (!prefix) return [];
  const res: any = await api(config.commonsApi, {
    action: 'query',
    list: 'allusers',
    auprefix: prefix.charAt(0).toUpperCase() + prefix.slice(1),
    auwitheditsonly: true,
    auprop: 'editcount',
    aulimit: 10,
  }, opts);
  return (res.query?.allusers || []).map((u: any) => ({ name: u.name, editcount: u.editcount }));
}

// ---- Looking files up directly -------------------------------------------------------

/**
 * Turn something a person pasted into a lookup key: a file title, a Commons
 * or Wikipedia file-page URL, an upload.wikimedia.org URL, or an M-id.
 */
export function parseFileReference(input: string): { title?: string; pageid?: number } | null {
  let text = input.trim().replace(/^[*#\s]+/, '').replace(/^\[\[|\]\]$/g, '');
  if (!text) return null;
  text = text.split('|')[0].trim();

  const mid = /(?:^|\/)M(\d+)$/.exec(text);
  if (mid) return { pageid: Number(mid[1]) };

  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try { url = new URL(text); } catch { return null; }
    const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
    if (/(^|\.)upload\.wikimedia\.org$|^thumb\.wikimedia\.org$/.test(url.hostname)) {
      // …/commons/a/ab/Name.jpg  or  …/commons/thumb/a/ab/Name.jpg/330px-Name.jpg
      const m = /\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/]+)/.exec(url.pathname);
      return m ? { title: `File:${decode(m[1]).replace(/_/g, ' ')}` } : null;
    }
    const titleParam = url.searchParams.get('title');
    const fromPath = /\/wiki\/(.+)$/.exec(url.pathname)?.[1];
    text = decode(titleParam || fromPath || '');
    if (!text) return null;
    const special = /^Special:(?:FilePath|Redirect\/file)\/(.+)$/i.exec(text);
    if (special) text = `File:${special[1]}`;
  }

  text = text.replace(/_/g, ' ').replace(/#.*$/, '').trim();
  // Any namespace prefix in front of a file name (File:, Image:, Bestand:, Datei:, Fichier:…).
  const ns = /^[^:/]{2,20}:(.+\.[A-Za-z0-9]{2,5})$/.exec(text);
  if (ns) return { title: `File:${ns[1].trim()}` };
  if (/\.[A-Za-z0-9]{2,5}$/.test(text)) return { title: `File:${text}` };
  return null;
}

/** Details for specific files, by title and/or page id. Results keep the order asked for. */
export async function lookupFiles(refs: { title?: string; pageid?: number }[], opts: RequestOptions = {}): Promise<{ files: CommonsFile[]; notFound: string[] }> {
  const files: CommonsFile[] = [];
  const notFound: string[] = [];
  const titles = [...new Set(refs.map((r) => r.title).filter((t): t is string => !!t))];
  const ids = [...new Set(refs.map((r) => r.pageid).filter((n): n is number => !!n))];

  const run = async (params: Params, asked: string[]) => {
    const res: any = await api(config.commonsApi, { action: 'query', redirects: true, ...params, ...FILE_PROPS }, opts);
    const pages: QueryPage[] = res.query?.pages || [];
    const found = new Set<string>();
    for (const page of pages) {
      const file = toCommonsFile(page);
      if (file) { files.push(file); found.add(page.title); found.add(String(page.pageid)); }
    }
    // Map what was asked for (after normalisation and redirects) to what came back.
    const alias = new Map<string, string>();
    for (const n of [...(res.query?.normalized || []), ...(res.query?.redirects || [])]) alias.set(n.from, n.to);
    for (const a of asked) {
      let key = a;
      for (let i = 0; i < 3 && alias.has(key); i++) key = alias.get(key)!;
      if (!found.has(key)) notFound.push(a);
    }
  };

  for (let i = 0; i < titles.length; i += 50) {
    const chunk = titles.slice(i, i + 50);
    await run({ titles: chunk.join('|') }, chunk);
  }
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    await run({ pageids: chunk.join('|') }, chunk.map(String));
  }

  // Deduplicate and restore the requested order as well as possible.
  const byMid = new Map(files.map((f) => [f.mid, f]));
  const order = new Map<string, number>();
  refs.forEach((r, i) => {
    if (r.pageid) order.set(`M${r.pageid}`, i);
    if (r.title) order.set(r.title, i);
  });
  const rank = (f: CommonsFile) => order.get(f.mid) ?? order.get(f.title) ?? Number.MAX_SAFE_INTEGER;
  return { files: [...byMid.values()].sort((a, b) => rank(a) - rank(b)), notFound };
}

/** Current details for files already in a set, keyed by M-id (missing files are absent). */
export async function refreshFiles(mids: string[], opts: RequestOptions = {}): Promise<Map<string, CommonsFile>> {
  const { files } = await lookupFiles(mids.map((m) => ({ pageid: Number(m.slice(1)) })), opts);
  return new Map(files.map((f) => [f.mid, f]));
}

// ---- Structured data ------------------------------------------------------------------

/** The Wikidata items each file depicts (P180), keyed by M-id. */
export async function depictsOf(mids: string[], opts: RequestOptions = {}): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < mids.length; i += 50) {
    const chunk = mids.slice(i, i + 50);
    const res: any = await api(config.commonsApi, { action: 'wbgetentities', ids: chunk.join('|'), props: 'claims' }, opts);
    for (const [mid, entity] of Object.entries<any>(res.entities || {})) {
      const statements = entity?.statements;
      const p180 = statements && !Array.isArray(statements) ? statements.P180 : null;
      if (!Array.isArray(p180)) continue;
      const ids = p180
        .filter((s: any) => s?.rank !== 'deprecated')
        .map((s: any) => s?.mainsnak?.datavalue?.value?.id)
        .filter((id: unknown): id is string => typeof id === 'string' && /^Q\d+$/.test(id));
      if (ids.length) out.set(mid, [...new Set<string>(ids)]);
    }
  }
  return out;
}
