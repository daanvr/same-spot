/**
 * Finding the photos. For the item that is open: what each side has found
 * (files that say they depict it, files located around it, its category, what
 * a photographer took alongside), the ranked list that follows from that, and
 * the details of the photos that are on screen or about to be.
 *
 * Nothing here is kept: it is all asked from Commons and Wikidata again when
 * an item is opened. What the user decides is in the work store.
 */
import { computed, reactive, shallowReactive, shallowRef, watch } from 'vue';
import { config } from '@/config';
import { ApiError, type Params } from '@/api/http';
import {
  categoryFiles, deepCategoryFiles, depictsFiles, lookupFiles, uploadsAround, type CommonsFile, type FilePage,
} from '@/api/commons';
import { locatedFiles, type LocatedFile } from '@/api/located';
import { areasOf, readFileData, type FileData } from '@/api/sdc';
import { getItems, type ItemDetails } from '@/api/wikidata';
import { rank, type Candidate, type Reason } from '@/lib/candidates';
import { distanceM } from '@/lib/geo';
import type { LatLon } from '@/lib/model';
import { neighboursOf, type Upload } from '@/lib/neighbours';
import { bearing } from '@/lib/sight';
import { toPct } from '@/lib/region';
import { prefs } from './ui';
import { markSaved, nameWork, work } from './work';

type Stopped = '' | 'budget' | 'crowded' | 'busy';

/** A source that comes in pages: so many loaded, perhaps more to get. */
interface Paged {
  busy: boolean;
  /** Why it failed: 'network', or the server's words. */
  error: string;
  loaded: number;
  /** How many there are in all, when the source says. */
  total: number;
  more: boolean;
}
const paged = (): Paged => ({ busy: false, error: '', loaded: 0, total: 0, more: false });

export const finder = reactive({
  /** The item photos are looked for: its Wikidata id, or '' when none is open. */
  item: '',
  lang: 'en',
  details: null as ItemDetails | null,
  itemState: 'idle' as 'idle' | 'loading' | 'ok' | 'missing' | 'error',
  itemError: '',
  depicts: paged(),
  located: { busy: false, error: '', asked: 0, waiting: 0, complete: false, stopped: '' as Stopped, radius: 0 },
  category: { title: '', ...paged() },
  neighbours: { busy: false, error: '', seeds: 0, done: false },
  /** Photos asked which way their camera looked. */
  headings: { busy: false, asked: 0 },
  /** How many of the best photos the gallery shows (as far as their details are in). */
  limit: config.galleryStep as number,
  /** Details of photos are being fetched. */
  loading: false,
  loadError: '',
});

// ---- What was found ----------------------------------------------------------------------------------
/** Changes when another item is opened: answers that come in late are dropped. */
let run = 0;
let depictsNext: Params | undefined;
let categoryNext: Params | undefined;
let categoryKey = '';
let locatedAbort: AbortController | null = null;
let locatedKey = '';
const headingAsked = new Set<string>();

const depictsFound = shallowRef(new Map<string, string>());
const locatedFound = shallowRef<LocatedFile[]>([]);
const categoryFound = shallowRef(new Map<string, { title: string; category: string }>());
const neighbourFound = shallowRef(new Map<string, { title: string; steps: number; minutes?: number }>());
/** The order in which files were found: it settles the order among photos that are equally likely. */
const order = new Map<string, number>();
const seen = (mid: string) => { if (!order.has(mid)) order.set(mid, order.size); };

/** Details of files (size, thumbnail, who and when), as far as they were fetched. */
export const files = shallowReactive(new Map<string, CommonsFile>());
/** Structured data of files (what they depict and where, the camera's direction). */
export const fileData = shallowReactive(new Map<string, FileData>());
/** Files that turned out to be gone, or not pictures. */
const unusable = shallowReactive(new Set<string>());
/**
 * Photos that need nothing more: decided about on an earlier visit, or with
 * the area on Commons already. "To do" leaves them out. A photo decided about
 * now stays where it is until the list is tidied, so that nothing moves under
 * the pointer.
 */
const settled = shallowReactive(new Set<string>());

const problem = (err: unknown): string =>
  (err instanceof ApiError && err.code === 'network' ? 'network' : (err as Error)?.message || 'error');
const aborted = (err: unknown) => (err as Error)?.name === 'AbortError';

// ---- The ranked list ---------------------------------------------------------------------------------

/** Where the item is: a place the user chose, else the item's own coordinates. */
export const place = computed<LatLon | null>(() => work.place ?? finder.details?.coord ?? null);

const headings = computed(() => {
  const out = new Map<string, number>();
  for (const [mid, data] of fileData) if (data.heading !== undefined) out.set(mid, data.heading);
  return out;
});

/** Every photo that may show the item, the likely ones first. */
export const candidates = computed<Candidate[]>(() => rank({
  place: place.value,
  radius: prefs.findRadius,
  reach: prefs.findReach,
  use: {
    depicts: prefs.findDepicts,
    near: prefs.findNear,
    sight: prefs.findSight,
    category: prefs.findCategory,
    neighbours: prefs.findNeighbours,
  },
  depicts: depictsFound.value,
  located: locatedFound.value,
  headings: headings.value,
  category: categoryFound.value,
  neighbours: neighbourFound.value,
  order,
}).filter((c) => !unusable.has(c.mid)));

const byMid = computed(() => new Map(candidates.value.map((c) => [c.mid, c])));

const locatedByMid = computed(() => new Map(locatedFound.value.map((f) => [f.mid, f])));

/** Where a photo's camera stood and which way it looked, as far as that is known. */
export function viewOf(mid: string): { camera?: LatLon; object?: LatLon; heading?: number } | null {
  const f = locatedByMid.value.get(mid);
  if (!f) return null;
  const stated = headings.value.get(mid);
  const aimed = f.camera && f.object && distanceM(f.camera, f.object) > 3 ? bearing(f.camera, f.object) : undefined;
  const heading = stated ?? aimed;
  return { ...(f.camera ? { camera: f.camera } : {}), ...(f.object ? { object: f.object } : {}), ...(heading !== undefined ? { heading } : {}) };
}

/** Show the list at least as far as this photo (a dot on the map can be far down the list). */
export function showUntil(mid: string) {
  const at = pool.value.findIndex((c) => c.mid === mid);
  if (at >= finder.limit) finder.limit = (Math.floor(at / config.galleryStep) + 1) * config.galleryStep;
  return at >= 0;
}

/** How many photos each side brought in. */
export const sourceCounts = computed(() => {
  const n = { depicts: 0, near: 0, sight: 0, category: 0, neighbours: 0 };
  const key: Record<Reason['kind'], keyof typeof n> = {
    depicts: 'depicts', object: 'near', camera: 'near', sight: 'sight', category: 'category', neighbour: 'neighbours',
  };
  for (const c of candidates.value) {
    const kinds = new Set(c.reasons.map((r) => key[r.kind]));
    for (const k of kinds) n[k]++;
  }
  return n;
});

/** Photos that were decided about but that no side finds (any more): they still belong to "done" and "all". */
const decidedElsewhere = computed<Candidate[]>(() => {
  const known = byMid.value;
  const out: Candidate[] = [];
  for (const [mid, d] of Object.entries(work.files)) {
    if (!known.has(mid) && !unusable.has(mid)) out.push({ mid, title: d.title, chance: 0, reasons: [] });
  }
  return out;
});

/** Nothing more to do about a photo: decided about here, or with the area on Commons already. */
const isDone = (mid: string) => !!work.files[mid] || settled.has(mid);

/** The photos the gallery goes through, in order, for the filter that is set. */
export const pool = computed<Candidate[]>(() => {
  if (prefs.filter === 'todo') return candidates.value.filter((c) => !settled.has(c.mid));
  const all = decidedElsewhere.value.length ? [...candidates.value, ...decidedElsewhere.value] : candidates.value;
  return prefs.filter === 'done' ? all.filter((c) => isDone(c.mid)) : all;
});

export const listCounts = computed(() => {
  let todo = 0;
  let waiting = 0;
  let done = decidedElsewhere.value.length;
  for (const c of candidates.value) {
    if (isDone(c.mid)) done++;
    if (settled.has(c.mid)) continue;
    if (work.files[c.mid]) waiting++;
    else todo++;
  }
  return {
    /** Still to decide about. */
    todo,
    /** Decided about just now, and still in the "to do" list. */
    waiting,
    /** Decided about, or on Commons already: every photo is either this or still to do. */
    done,
    all: candidates.value.length + decidedElsewhere.value.length,
  };
});

export interface Shown {
  mid: string;
  file: CommonsFile;
  data: FileData;
  candidate: Candidate;
}

/** The photos to show: the first of the list, as far as their details are in. */
export const shown = computed<Shown[]>(() => {
  const out: Shown[] = [];
  for (const c of pool.value.slice(0, finder.limit)) {
    const file = files.get(c.mid);
    const data = fileData.get(c.mid);
    if (file && data) out.push({ mid: c.mid, file, data, candidate: c });
  }
  return out;
});

/** There is more of the list than is shown. */
export const hasMore = computed(() => pool.value.length > finder.limit);

/** Show a further part of the list (the gallery asks when its end comes into view). */
export function showMore() {
  if (hasMore.value) finder.limit += config.galleryStep;
}

/** Take what was decided about out of "to do". */
export function tidy() {
  for (const mid of Object.keys(work.files)) settled.add(mid);
}

// ---- Details of the photos that are shown --------------------------------------------------------------

/** Structured data came in for a file: remember it, and see what it means for the list. */
function take(mid: string, data: FileData) {
  fileData.set(mid, data);
  const areas = areasOf(data, finder.item);
  const decision = work.files[mid];
  if (decision?.region) {
    // Commons has the very area that was drawn here (saved some other way): nothing left to save.
    const value = toPct(decision.region);
    if (decision.saved !== value && areas.some((a) => a.value === value || (a.region && toPct(a.region) === value))) markSaved(mid, value);
  } else if (!decision && areas.length) {
    settled.add(mid); // Commons says where already
  }
}

let ensuring = false;
async function ensureDetails() {
  if (ensuring) return;
  ensuring = true;
  const mine = run;
  try {
    for (;;) {
      if (mine !== run || !finder.item) break;
      const want = pool.value.slice(0, finder.limit).filter((c) => !files.has(c.mid) || !fileData.has(c.mid)).slice(0, 50);
      if (!want.length) break;
      finder.loading = true;
      finder.loadError = '';
      const noDetails = want.filter((c) => !files.has(c.mid));
      if (noDetails.length) {
        const got = await lookupFiles(noDetails.map((c) => ({ pageid: Number(c.mid.slice(1)) })));
        if (mine !== run) break;
        for (const f of got.files) files.set(f.mid, f);
      }
      const noData = want.filter((c) => !fileData.has(c.mid));
      const data = noData.length ? await readFileData(noData.map((c) => c.mid)) : new Map<string, FileData>();
      if (mine !== run) break;
      for (const c of want) {
        const file = files.get(c.mid);
        const d = fileData.get(c.mid) ?? data.get(c.mid);
        // Gone meanwhile, or not a picture after all.
        if (!file || !file.supported || !d) unusable.add(c.mid);
        else if (!fileData.has(c.mid)) take(c.mid, d);
      }
    }
  } catch (err) {
    if (mine === run) finder.loadError = problem(err);
  } finally {
    ensuring = false;
    if (mine === run) finder.loading = false;
    else void ensureDetails(); // another item was opened meanwhile: its photos now
  }
}

/** Try once more after details could not be fetched. */
export function retryDetails() {
  finder.loadError = '';
  void ensureDetails();
}

// ---- Files that say they depict the item ---------------------------------------------------------------

function keep(page: FilePage): CommonsFile[] {
  const usable = page.files.filter((f) => f.supported);
  for (const f of usable) {
    files.set(f.mid, f);
    seen(f.mid);
  }
  return usable;
}

/** Load pages of a source until a further batch is in, or there are no more. */
async function loadPages(
  state: Paged,
  fetchPage: (cont?: Params) => Promise<FilePage>,
  next: { get: () => Params | undefined; set: (n: Params | undefined) => void },
  add: (found: CommonsFile[]) => void,
  still: () => boolean,
) {
  if (state.busy) return;
  state.busy = true;
  state.error = '';
  try {
    const goal = state.loaded + config.sourceFirstLoad;
    do {
      const page = await fetchPage(next.get());
      if (!still()) return;
      next.set(page.next);
      const usable = keep(page);
      add(usable);
      state.loaded += usable.length;
      if (page.total !== undefined) state.total = page.total;
      state.more = !!page.next;
    } while (state.more && state.loaded < goal);
  } catch (err) {
    if (still()) state.error = problem(err);
  } finally {
    if (still()) state.busy = false;
  }
}

/** More of the files that say they depict the item. */
export async function loadDepicts() {
  const item = finder.item;
  const mine = run;
  if (!item || !prefs.findDepicts) return;
  await loadPages(
    finder.depicts,
    (cont) => depictsFiles(item, cont),
    { get: () => depictsNext, set: (n) => { depictsNext = n; } },
    (found) => {
      const map = new Map(depictsFound.value);
      for (const f of found) map.set(f.mid, f.title);
      depictsFound.value = map;
    },
    () => mine === run,
  );
}

// ---- Files located around the item ----------------------------------------------------------------------

function noteLocated(found: LocatedFile[]) {
  for (const f of found) seen(f.mid);
  locatedFound.value = found;
}

async function loadLocated() {
  const at = place.value;
  const L = finder.located;
  if (!finder.item || !at || !(prefs.findNear || prefs.findSight)) {
    // What was found stays: turning the side back on is then instant.
    return;
  }
  const radius = prefs.findSight ? Math.max(prefs.findRadius, prefs.findReach) : prefs.findRadius;
  const key = `${finder.item}:${at.lat},${at.lon}`;
  // Searched already, or being searched: this circle, or a wider one that was searched in full.
  if (key === locatedKey && !L.error && (radius === L.radius || (radius < L.radius && (L.busy || L.complete)))) return;

  locatedAbort?.abort();
  const controller = (locatedAbort = new AbortController());
  const mine = run;
  if (key !== locatedKey) noteLocated([]);
  locatedKey = key;
  Object.assign(L, { busy: true, error: '', asked: 0, waiting: 0, complete: false, stopped: '', radius });
  const current = () => controller === locatedAbort && mine === run;
  try {
    const result = await locatedFiles({ kind: 'circle', center: at, radius }, {
      signal: controller.signal,
      onProgress: (p) => {
        if (!current()) return;
        noteLocated(p.files);
        L.asked = p.asked;
        L.waiting = p.waiting;
      },
    });
    if (!current()) return;
    noteLocated(result.files);
    L.complete = result.complete;
    L.stopped = result.stopped ?? '';
  } catch (err) {
    if (aborted(err) || !current()) return;
    L.error = problem(err);
  } finally {
    if (current()) L.busy = false;
  }
}

/** Search the surroundings again (after it failed, or stopped half way). */
export function retryLocated() {
  finder.located.error = '';
  finder.located.radius = 0;
  void loadLocated();
}

// ---- Which way the cameras looked -----------------------------------------------------------------------

/**
 * For "in view": ask the photos whose camera stood within reach, and whose own
 * subject does not say where it looked, for the direction they state. Nearest
 * first, and not more than a fixed number per item.
 */
async function scanHeadings() {
  const H = finder.headings;
  const at = place.value;
  if (!prefs.findSight || H.busy || !at || !finder.item) return;
  const mine = run;
  H.busy = true;
  try {
    for (;;) {
      const left = config.headingScanMax - headingAsked.size;
      if (left <= 0 || mine !== run || !prefs.findSight) break;
      const batch = locatedFound.value
        .filter((f) => f.camera && !f.object && !fileData.has(f.mid) && !headingAsked.has(f.mid) && distanceM(f.camera, at) <= prefs.findReach)
        .sort((a, b) => distanceM(a.camera!, at) - distanceM(b.camera!, at))
        .slice(0, Math.min(50, left));
      if (!batch.length) break;
      for (const f of batch) headingAsked.add(f.mid);
      const data = await readFileData(batch.map((f) => f.mid));
      if (mine !== run) break;
      for (const f of batch) {
        const d = data.get(f.mid);
        if (d) take(f.mid, d);
        else unusable.add(f.mid);
      }
      H.asked = headingAsked.size;
    }
  } catch {
    /* Without a stated direction these photos are simply not offered as "in view". */
  } finally {
    if (mine === run) H.busy = false;
  }
}

// ---- The category ---------------------------------------------------------------------------------------

/** More of the files in the category. `restart` when the category or how deep it counts has changed. */
export async function loadCategory(onlyIfNew = false) {
  const item = finder.item;
  const title = finder.category.title;
  const mine = run;
  if (!item || !title || !prefs.findCategory) return;
  const deep = prefs.findDeep;
  const key = `${item}|${title}|${deep}`;
  if (key !== categoryKey) {
    categoryKey = key;
    categoryNext = undefined;
    categoryFound.value = new Map();
    Object.assign(finder.category, { ...paged(), title });
  } else if (onlyIfNew) {
    return;
  }
  const still = () => mine === run && key === categoryKey;
  await loadPages(
    finder.category,
    (cont) => (deep ? deepCategoryFiles(title, cont) : categoryFiles(title, cont)),
    { get: () => categoryNext, set: (n) => { categoryNext = n; } },
    (found) => {
      const map = new Map(categoryFound.value);
      for (const f of found) map.set(f.mid, { title: f.title, category: title });
      categoryFound.value = map;
    },
    still,
  );
}

// ---- What the same photographer took alongside -------------------------------------------------------------

/** At most this many photographers, and this many requests, per search. */
const NEIGHBOUR_UPLOADERS = 12;
const NEIGHBOUR_REQUESTS = 40;
/** Uploads further apart than this are not one outing. */
const SESSION_GAP_MS = 6 * 3600_000;

/**
 * Photos by the same uploader, uploaded right before or after one that shows
 * the item. The photos that show it: those that say so, and those an area was
 * drawn on here.
 */
export async function loadNeighbours() {
  const N = finder.neighbours;
  const mine = run;
  if (!finder.item || !prefs.findNeighbours || N.busy) return;
  N.busy = true;
  N.error = '';
  try {
    const seedMids = new Set<string>([...depictsFound.value.keys()]);
    for (const [mid, d] of Object.entries(work.files)) if (d.region) seedMids.add(mid);
    const byUser = new Map<string, Upload[]>();
    for (const mid of seedMids) {
      const f = files.get(mid);
      const at = f?.timestamp ? Date.parse(f.timestamp) : NaN;
      if (!f?.user || Number.isNaN(at)) continue;
      const list = byUser.get(f.user) ?? [];
      list.push({ mid, title: f.title, uploaded: at, taken: f.date });
      byUser.set(f.user, list);
    }
    N.seeds = [...byUser.values()].reduce((sum, list) => sum + list.length, 0);
    const found = new Map<string, { title: string; steps: number; minutes?: number }>();
    let requests = 0;
    // The photographers with the most photos of the item first.
    const users = [...byUser.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, NEIGHBOUR_UPLOADERS);
    for (const [user, seeds] of users) {
      seeds.sort((a, b) => a.uploaded - b.uploaded);
      // One search per outing: seeds uploaded close together share it.
      let i = 0;
      while (i < seeds.length && requests + 2 <= NEIGHBOUR_REQUESTS) {
        let j = i;
        while (j + 1 < seeds.length && seeds[j + 1].uploaded - seeds[j].uploaded < SESSION_GAP_MS) j++;
        const from = new Date(seeds[i].uploaded).toISOString();
        const before = await uploadsAround(user, from, 'descending', 8);
        const after = await uploadsAround(user, from, 'ascending', 50);
        requests += 2;
        if (mine !== run) return;
        const uploads = new Map<string, Upload>();
        for (const f of [...before, ...after]) {
          if (!f.supported || !f.timestamp) continue;
          files.set(f.mid, f);
          uploads.set(f.mid, { mid: f.mid, title: f.title, uploaded: Date.parse(f.timestamp), taken: f.date });
        }
        for (const hit of neighboursOf([...uploads.values()], new Set(seeds.map((s) => s.mid)))) {
          const known = found.get(hit.mid);
          if (!known || hit.steps < known.steps) found.set(hit.mid, { title: hit.title, steps: hit.steps, ...(hit.minutes !== undefined ? { minutes: hit.minutes } : {}) });
        }
        i = j + 1;
      }
    }
    for (const mid of found.keys()) seen(mid);
    neighbourFound.value = found;
    N.done = true;
  } catch (err) {
    if (mine === run) N.error = problem(err);
  } finally {
    if (mine === run) N.busy = false;
  }
}

// ---- Opening an item ---------------------------------------------------------------------------------

function reset() {
  run++;
  locatedAbort?.abort();
  locatedAbort = null;
  locatedKey = '';
  categoryKey = '';
  depictsNext = undefined;
  categoryNext = undefined;
  headingAsked.clear();
  order.clear();
  depictsFound.value = new Map();
  locatedFound.value = [];
  categoryFound.value = new Map();
  neighbourFound.value = new Map();
  files.clear();
  fileData.clear();
  unusable.clear();
  settled.clear();
  Object.assign(finder, {
    item: '',
    details: null,
    itemState: 'idle',
    itemError: '',
    depicts: paged(),
    located: { busy: false, error: '', asked: 0, waiting: 0, complete: false, stopped: '', radius: 0 },
    category: { title: '', ...paged() },
    neighbours: { busy: false, error: '', seeds: 0, done: false },
    headings: { busy: false, asked: 0 },
    limit: config.galleryStep,
    loading: false,
    loadError: '',
  });
}

/** A category to look in, for an item that is about to be opened: it was found through that category. */
let wanted: { item: string; title: string } | null = null;
export function wantCategory(item: string, title: string) {
  wanted = { item, title };
}

/** Start looking for photos of an item. What it is called comes from Wikidata, in the language given. */
export async function openItem(id: string, lang: string) {
  reset();
  const mine = run;
  finder.item = id;
  finder.lang = lang;
  finder.itemState = 'loading';
  const chosen = wanted?.item === id ? wanted.title : '';
  wanted = null;
  if (chosen) {
    finder.category.title = chosen;
    prefs.findCategory = true;
  }
  // An item opens with what is to do. "Done" would be empty at first: which photos Commons has
  // an area for already only shows when their structured data is read, and that goes list by list.
  prefs.filter = 'todo';
  tidy(); // what was decided on an earlier visit is done
  void loadDepicts();
  try {
    const details = (await getItems([id], lang)).get(id);
    if (mine !== run) return;
    if (!details) {
      finder.itemState = 'missing';
      return;
    }
    finder.details = details;
    finder.itemState = 'ok';
    if (!finder.category.title) finder.category.title = details.commonsCategory ?? '';
    if (details.id === id) nameWork(details.label, details.description ?? '');
  } catch (err) {
    if (mine !== run) return;
    finder.itemState = 'error';
    finder.itemError = problem(err);
  }
}

/** The interface language changed: what the item is called, in that language. */
export async function relabelItem(lang: string) {
  const id = finder.item;
  const mine = run;
  finder.lang = lang;
  if (!id || finder.itemState !== 'ok') return;
  try {
    const details = (await getItems([id], lang)).get(id);
    if (mine !== run || !details) return;
    finder.details = details;
    if (details.id === id) nameWork(details.label, details.description ?? '');
  } catch { /* the name in the other language stays */ }
}

/** Ask Wikidata about the item once more. */
export async function retryItem() {
  const id = finder.item;
  const mine = run;
  if (!id) return;
  finder.itemState = 'loading';
  finder.itemError = '';
  try {
    const details = (await getItems([id], finder.lang)).get(id);
    if (mine !== run) return;
    if (!details) {
      finder.itemState = 'missing';
      return;
    }
    finder.details = details;
    finder.itemState = 'ok';
    if (!finder.category.title) finder.category.title = details.commonsCategory ?? '';
    if (details.id === id) nameWork(details.label, details.description ?? '');
  } catch (err) {
    if (mine !== run) return;
    finder.itemState = 'error';
    finder.itemError = problem(err);
  }
}

export function closeItem() {
  reset();
}

// ---- Following what changes ------------------------------------------------------------------------------
const later = (fn: () => void, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
};

watch(() => [pool.value, finder.limit, finder.item] as const, () => void ensureDetails());

watch(() => [finder.item, prefs.findDepicts] as const, () => {
  if (prefs.findDepicts && !finder.depicts.loaded && !finder.depicts.busy && !finder.depicts.error) void loadDepicts();
});

// A slider that is being dragged does not start a search at every step.
const locateSoon = later(() => void loadLocated(), 300);
watch(
  () => [finder.item, place.value?.lat, place.value?.lon, prefs.findNear, prefs.findSight, prefs.findRadius, prefs.findReach] as const,
  locateSoon,
);

const scanSoon = later(() => void scanHeadings(), 400);
watch(() => [prefs.findSight, prefs.findReach, locatedFound.value, finder.headings.busy] as const, scanSoon);

watch(() => [finder.item, finder.category.title, prefs.findCategory, prefs.findDeep] as const, () => void loadCategory(true));

watch(() => [finder.item, prefs.findNeighbours, finder.depicts.loaded] as const, () => {
  if (prefs.findNeighbours && !finder.neighbours.done && !finder.neighbours.busy && !finder.neighbours.error && finder.depicts.loaded) void loadNeighbours();
});

// Another filter is another list: from its start, and without what was just decided.
watch(() => prefs.filter, (filter) => {
  finder.limit = config.galleryStep;
  if (filter === 'todo') tidy();
});
