<script setup lang="ts">
/**
 * Step 1: find files on Commons and pick the ones to work with.
 *
 * Six ways in — what a file depicts (structured data), a category (with its
 * subcategories), a place on the map, an uploader, full-text search, or a
 * pasted list — all feeding the same result grid. The chosen files sit in the
 * tray on the side.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import {
  CdxButton, CdxDialog, CdxIcon, CdxMessage, CdxProgressBar, CdxSearchInput, CdxTab, CdxTabs, CdxTextArea, CdxToggleButtonGroup,
  CdxToggleSwitch, useToast, type ButtonGroupItem, type MenuItemData,
} from '@wikimedia/codex';
import {
  cdxIconArrowNext, cdxIconArrowPrevious, cdxIconClose, cdxIconImageGallery, cdxIconLinkExternal, cdxIconLogoWikidata,
  cdxIconMapPinAdd, cdxIconMapTrail, cdxIconTrash, cdxIconUserAvatar,
} from '@wikimedia/codex-icons';
import WikidataLookup from '../WikidataLookup.vue';
import RemoteLookup from '../RemoteLookup.vue';
import AreaMap from './AreaMap.vue';
import ResultGrid, { type TileBadge } from './ResultGrid.vue';
import FilePreview from './FilePreview.vue';
import { auth } from '@/api/auth';
import {
  categoryDetails, categoryFiles, deepCategoryFiles, depictsFiles, fileName, lookupFiles, parseFileReference, searchFiles,
  suggestCategories, suggestUsers, toFileRef, userFiles, type CategoryDetails, type CommonsFile, type FilePage,
} from '@/api/commons';
import { ApiError, type Params, type RequestOptions } from '@/api/http';
import {
  areaKey, locatedFiles, selectLocated, type Candidate, type LocatedFile, type LocationMode, type PickedPlace,
} from '@/api/located';
import { getItems, itemUrl, type ItemDetails } from '@/api/wikidata';
import { wikiUrl } from '@/api/wikistore';
import { config } from '@/config';
import { boundsOf, boxAreaM2, covers, validArea, type Area, type AreaTool } from '@/lib/area';
import { formatMeters } from '@/lib/geo';
import { clamp, round6, type FileRef, type LatLon, type Spot } from '@/lib/model';
import { addFiles, hasFile, marksOnFile, moveFile, removeFile, renameSet, store } from '@/stores/sets';
import { prefs, radiusAround, ui } from '@/stores/ui';
import { go, setPath } from '@/router';
import { everyLocale, fmtNumber, locale, t } from '@/i18n';

type TabName = 'depicts' | 'category' | 'user' | 'search' | 'list' | 'map';
type Loader = (cont: Params | undefined, opts: RequestOptions) => Promise<FilePage>;

const toast = useToast();
const set = computed(() => store.set!);
const files = computed(() => set.value.files);
const tab = ref<TabName>('depicts');

const describe = (err: unknown) =>
  (err instanceof ApiError && err.code === 'network' ? t('error-network') : (err as Error)?.message || t('error-unknown'));

// ---- Results: one list per source, so switching tabs keeps what was found ------------------------
function createResults() {
  const state = reactive({
    key: '',
    files: [] as CommonsFile[],
    next: undefined as Params | undefined,
    total: undefined as number | undefined,
    /** Files left out because they are not images (audio, video, documents). */
    skipped: 0,
    loading: false,
    error: '',
    loaded: false,
  });
  let loader: Loader | null = null;
  let controller: AbortController | null = null;

  async function load(reset: boolean) {
    if (!loader) return;
    controller?.abort();
    const ctl = (controller = new AbortController());
    state.loading = true;
    state.error = '';
    try {
      const page = await loader(reset ? undefined : state.next, { signal: ctl.signal });
      if (ctl.signal.aborted) return;
      const usable = page.files.filter((f) => f.supported);
      const known = new Set(reset ? [] : state.files.map((f) => f.mid));
      const fresh = usable.filter((f) => !known.has(f.mid));
      state.files = reset ? fresh : [...state.files, ...fresh];
      state.skipped = (reset ? 0 : state.skipped) + (page.skipped ?? 0) + (page.files.length - usable.length);
      state.next = page.next;
      if (page.total !== undefined) state.total = page.total;
      state.loaded = true;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      state.error = describe(err);
    } finally {
      if (controller === ctl) state.loading = false;
    }
  }

  return {
    state,
    run(key: string, next: Loader, total?: number) {
      loader = next;
      Object.assign(state, { key, files: [], next: undefined, total, skipped: 0, loaded: false });
      return load(true);
    },
    more: () => (state.next && !state.loading ? load(false) : undefined),
    retry: () => load(!state.loaded),
    clear() {
      controller?.abort();
      loader = null;
      Object.assign(state, { key: '', files: [], next: undefined, total: undefined, skipped: 0, loading: false, error: '', loaded: false });
    },
  };
}

const results: Record<TabName, ReturnType<typeof createResults>> = {
  depicts: createResults(),
  category: createResults(),
  user: createResults(),
  search: createResults(),
  list: createResults(),
  map: createResults(),
};
const res = computed(() => results[tab.value]);
const state = computed(() => res.value.state);

// ---- Depicts -------------------------------------------------------------------------------------
const EXAMPLE_ITEMS = ['Q3368242', 'Q243', 'Q82425', 'Q9202'];
const examples = ref<ItemDetails[]>([]);
const depicts = reactive({ item: null as ItemDetails | null });

async function pickItem(item: { id: string; label: string; description?: string }) {
  depicts.item = { id: item.id, label: item.label, ...(item.description ? { description: item.description } : {}) };
  void results.depicts.run(`depicts:${item.id}`, (cont, opts) => depictsFiles(item.id, cont, opts));
  try {
    const details = (await getItems([item.id], locale.value)).get(item.id);
    if (details && depicts.item?.id === item.id) depicts.item = details;
  } catch { /* the basic card is enough */ }
}

const itemImage = computed(() => (depicts.item?.image
  ? `${config.commonsWiki}Special:FilePath/${encodeURIComponent(depicts.item.image)}?width=250`
  : ''));

// ---- Categories ----------------------------------------------------------------------------------
const catName = (title: string) => title.replace(/^Category:/, '');
const catLookup = ref<InstanceType<typeof RemoteLookup> | null>(null);
const cat = reactive({
  details: null as CategoryDetails | null,
  loading: false,
  error: '',
  deep: false,
  history: [] as string[],
  showAll: false,
});
const SUBCAT_PREVIEW = 18;
const shownSubcats = computed(() => {
  const all = cat.details?.subcategories ?? [];
  return cat.showAll ? all : all.slice(0, SUBCAT_PREVIEW);
});
let catController: AbortController | null = null;
/** "Include subcategories" only means something for a category that has subcategories. */
const deepActive = computed(() => cat.deep && !!cat.details?.subcats);

async function searchCategories(text: string, signal: AbortSignal): Promise<MenuItemData[]> {
  let query = text.trim();
  // A pasted category link works too.
  const fromUrl = /[/=]Category:([^?#&]+)/i.exec(query);
  if (fromUrl) {
    try { query = decodeURIComponent(fromUrl[1]); } catch { query = fromUrl[1]; }
  }
  query = query.replace(/^Category:/i, '').replace(/_/g, ' ');
  const list = await suggestCategories(query, { signal });
  return list.map((c) => ({
    value: c.title,
    label: catName(c.title),
    description: t('collect-category-counts', c.files, fmtNumber(c.files), c.subcats, fmtNumber(c.subcats)),
  }));
}

function runCategory() {
  const details = cat.details;
  if (!details) return;
  const title = details.title;
  if (deepActive.value) void results.category.run(`deepcat:${title}`, (cont, opts) => deepCategoryFiles(title, cont, opts));
  else void results.category.run(`cat:${title}`, (cont, opts) => categoryFiles(title, cont, opts), details.files);
}

async function openCategory(title: string, opts: { remember?: boolean } = {}) {
  const full = /^Category:/i.test(title) ? title : `Category:${title}`;
  catController?.abort();
  const ctl = (catController = new AbortController());
  if (opts.remember !== false && cat.details && cat.details.title !== full) cat.history.push(cat.details.title);
  cat.loading = true;
  cat.error = '';
  cat.showAll = false;
  tab.value = 'category';
  catLookup.value?.setText(catName(full));
  try {
    const details = await categoryDetails(full, { signal: ctl.signal });
    if (ctl.signal.aborted) return;
    cat.details = details;
    if (details.missing) {
      results.category.clear();
      cat.error = t('collect-category-missing', catName(full));
    } else runCategory();
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    cat.error = describe(err);
  } finally {
    if (catController === ctl) cat.loading = false;
  }
}

function categoryBack() {
  const previous = cat.history.pop();
  if (previous) void openCategory(previous, { remember: false });
}

watch(() => cat.deep, runCategory);

// ---- Uploaders -----------------------------------------------------------------------------------
const user = reactive({ name: '' });
const userLookup = ref<InstanceType<typeof RemoteLookup> | null>(null);

async function searchUsers(text: string, signal: AbortSignal): Promise<MenuItemData[]> {
  const list = await suggestUsers(text, { signal });
  return list.map((u) => ({
    value: u.name,
    label: u.name,
    ...(u.editcount !== undefined ? { description: t('collect-user-edits', u.editcount, fmtNumber(u.editcount)) } : {}),
  }));
}

function openUser(name: string) {
  user.name = name;
  userLookup.value?.setText(name);
  void results.user.run(`user:${name}`, (cont, opts) => userFiles(name, cont, opts));
}

// ---- Full-text search ----------------------------------------------------------------------------
const search = reactive({ text: '', ran: '' });

function runSearch() {
  const text = search.text.trim();
  if (!text) return;
  search.ran = text;
  void results.search.run(`search:${text}`, (cont, opts) => searchFiles(text, cont, opts));
}

// ---- A pasted list -------------------------------------------------------------------------------
const list = reactive({ text: '', notFound: [] as string[], unrecognised: 0 });

function runList() {
  const lines = list.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const refs: { title?: string; pageid?: number }[] = [];
  let unrecognised = 0;
  for (const line of lines) {
    const ref = parseFileReference(line);
    if (ref) refs.push(ref);
    else unrecognised++;
  }
  list.unrecognised = unrecognised;
  list.notFound = [];
  if (!refs.length) {
    results.list.clear();
    return;
  }
  void results.list.run(`list:${Date.now()}`, async (_cont, opts) => {
    const found = await lookupFiles(refs, opts);
    list.notFound = found.notFound;
    return { files: found.files };
  });
}

// ---- By location: the photos around a point, or inside an area drawn on the map -------------------
const MODES: LocationMode[] = ['best', 'object', 'camera'];
/** Which position counts: where the object is and otherwise where the camera stood, or only one of the two. */
const mode = computed<LocationMode>({
  get: () => (MODES.includes(prefs.locateMode as LocationMode) ? (prefs.locateMode as LocationMode) : 'best'),
  set: (v) => { prefs.locateMode = v; },
});
const modeButtons = computed<ButtonGroupItem[]>(() => MODES.map((m) => ({ value: m, label: t(`collect-map-mode-${m}`) })));

const R_MIN = 10;
const R_MAX = config.locateMaxRadius;
const clampRadius = (r: number) => Math.round(clamp(Number.isFinite(r) ? r : 150, R_MIN, R_MAX));
/** The stops of the radius slider: round numbers, each about a quarter more than the one before. */
const RADII = [
  10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300, 400, 500, 600, 800,
  1000, 1200, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000, 10_000,
].filter((r) => r >= R_MIN && r <= R_MAX);

const areaMap = ref<InstanceType<typeof AreaMap> | null>(null);
/** The map is built when its tab is first opened, and kept after that. */
const mapOpened = ref(false);
/** The area as it is on the map, and (a moment later) the area the dots and the list are for. */
const nearArea = shallowRef<Area | null>(null);
const shownArea = shallowRef<Area | null>(null);
/** Every located file fetched for the area, with both its positions: changing which one counts needs no new search. */
const located = shallowRef<LocatedFile[]>([]);
/** The files of the dot under the pointer: they light up in the list. */
const lit = shallowRef<ReadonlySet<string>>(new Set());
const near = reactive({
  tool: 'none' as AreaTool,
  loading: false,
  /** False when the area holds files that were not fetched; `stopped` says why, 'busy' being the server's doing. */
  complete: true,
  stopped: '' as '' | 'budget' | 'crowded' | 'busy',
  tooLarge: false,
  error: '',
  adding: false,
  /** The dot that was clicked, and its photos for the card on the map. */
  picked: null as PickedPlace | null,
  pickedFiles: [] as CommonsFile[],
  pickedLoading: false,
  pickedError: false,
});

/** The files in the area, nearest to its middle first. */
const candidates = computed<Candidate[]>(() => {
  const area = shownArea.value;
  return validArea(area) && !near.tooLarge ? selectLocated(located.value, area, mode.value) : [];
});
const candidateOf = computed(() => new Map(candidates.value.map((c) => [c.mid, c])));
const radius = computed(() => {
  const area = nearArea.value;
  return area?.kind === 'circle' ? area.radius : clampRadius(prefs.locateRadius);
});
const sliderValue = computed(() => {
  const far = (i: number) => Math.abs(Math.log(RADII[i] / radius.value));
  let best = 0;
  for (let i = 1; i < RADII.length; i++) if (far(i) < far(best)) best = i;
  return best;
});
const tooLargeKm = Math.round(Math.sqrt(config.locateMaxBoxKm2));
const locatedSpots = computed(() => set.value.spots.filter((s) => s.geo));

/** Details (thumbnail, size, author) of located files, kept so that each file is asked for once. */
const fileDetails = new Map<string, CommonsFile>();
async function detailsFor(mids: string[], opts: RequestOptions = {}): Promise<CommonsFile[]> {
  const missing = mids.filter((mid) => !fileDetails.has(mid));
  if (missing.length) {
    const { files: fresh } = await lookupFiles(missing.map((mid) => ({ pageid: Number(mid.slice(1)) })), opts);
    for (const f of fresh) fileDetails.set(f.mid, f);
  }
  return mids.map((mid) => fileDetails.get(mid)).filter((f): f is CommonsFile => !!f);
}

/** The list beside the map: the files in the area, their details fetched a page at a time. */
function listLocated() {
  const area = shownArea.value;
  if (!validArea(area) || near.tooLarge || near.error) {
    results.map.clear();
    return;
  }
  const all = candidates.value;
  const key = `near:${areaKey(area)}:${mode.value}:${all.length}`;
  if (results.map.state.key === key) return;
  void results.map.run(key, async (cont, opts) => {
    const offset = Number(cont?.offset ?? 0);
    const page = all.slice(offset, offset + config.searchPageSize);
    const got = await detailsFor(page.map((c) => c.mid), opts);
    const end = offset + page.length;
    return { files: got, total: all.length, skipped: page.length - got.length, ...(end < all.length ? { next: { offset: end } } : {}) };
  }, all.length);
}

/**
 * While the search runs, the nearest photos found so far: something to look at
 * and to pick from. A search around a point gives the nearest first, so these
 * are as a rule the same photos the list starts with when it is over.
 */
const earlyFiles = shallowRef<CommonsFile[]>([]);
let earlyKey = '';
function forgetEarly() {
  earlyFiles.value = [];
  earlyKey = '';
}
watch(candidates, async (all) => {
  if (!near.loading) return;
  const top = all.slice(0, config.searchPageSize).map((c) => c.mid);
  const key = top.join(' ');
  if (!top.length || key === earlyKey) return;
  earlyKey = key;
  try {
    const got = await detailsFor(top);
    if (earlyKey === key && near.loading) earlyFiles.value = got.filter((f) => f.supported);
  } catch { /* the list itself comes when the search is over */ }
});
watch(() => results.map.state.loaded, (loaded) => { if (loaded) forgetEarly(); });

let nearTimer: ReturnType<typeof setTimeout> | undefined;
let nearController: AbortController | null = null;
/** What the last finished search was for, and whether it got everything. */
let fetched: { area: Area; key: string; complete: boolean; stopped: typeof near.stopped } | null = null;

/** Bring the dots and the list in line with the area on the map, asking Commons only for what is not known yet. */
async function refreshNear() {
  clearTimeout(nearTimer);
  nearController?.abort();
  nearController = null;
  const area = nearArea.value;
  near.loading = false;
  near.error = '';
  near.tooLarge = false;
  forgetEarly();
  if (!validArea(area)) {
    shownArea.value = null;
    located.value = [];
    fetched = null;
    near.complete = true;
    near.stopped = '';
    return;
  }
  shownArea.value = area;
  if (boxAreaM2(boundsOf(area)) > config.locateMaxBoxKm2 * 1e6) {
    near.tooLarge = true;
    return;
  }
  const key = areaKey(area);
  // Nothing to ask: the same area again, or an area inside one that was fetched whole.
  if (fetched && (fetched.key === key || (fetched.complete && covers(fetched.area, area)))) {
    near.complete = fetched.complete;
    near.stopped = fetched.stopped;
    return;
  }
  const ctl = (nearController = new AbortController());
  near.loading = true;
  // The list waits for the whole answer; on the map, what was found before stays in view until then.
  results.map.clear();
  const before = located.value;
  try {
    const result = await locatedFiles(area, {
      signal: ctl.signal,
      onProgress: (progress) => {
        if (ctl.signal.aborted) return;
        const all = new Map(before.map((f) => [f.mid, f]));
        for (const f of progress.files) all.set(f.mid, f);
        located.value = [...all.values()];
      },
    });
    if (ctl.signal.aborted) return;
    located.value = result.files;
    near.complete = result.complete;
    near.stopped = result.stopped ?? '';
    // An answer the server cut short is not one to keep to: "Try again" asks for the rest.
    fetched = result.stopped === 'busy' ? null : { area, key, complete: result.complete, stopped: near.stopped };
  } catch (err) {
    if (ctl.signal.aborted || (err as Error).name === 'AbortError') return;
    near.error = describe(err);
  } finally {
    if (nearController === ctl) {
      nearController = null;
      near.loading = false;
    }
  }
}

watch(nearArea, () => {
  // A moment's wait: the radius slider sends a stream of changes.
  clearTimeout(nearTimer);
  nearTimer = setTimeout(() => void refreshNear(), 250);
});
// The dots follow every answer as it comes in; the list starts once, when the search is over.
watch([candidates, () => near.loading, () => near.error, () => near.tooLarge], () => {
  near.picked = null;
  if (!near.loading) listLocated();
});
watch(mode, forgetEarly);

function onArea(area: Area | null) {
  nearArea.value = area;
  // The next point starts with the radius of this one.
  if (area?.kind === 'circle') prefs.locateRadius = area.radius;
}
/** Look around a place: a circle there, brought into view. */
function around(at: LatLon, r: number = prefs.locateRadius) {
  const area: Area = { kind: 'circle', center: { lat: round6(at.lat), lon: round6(at.lon) }, radius: clampRadius(r) };
  near.tool = 'none';
  nearArea.value = area;
  void nextTick(() => areaMap.value?.fit(area));
}
const aroundSpot = (spot: Spot) => { if (spot.geo) around(spot.geo, radiusAround(spot.geo.radius)); };
function clearArea() {
  near.tool = 'none';
  nearArea.value = null;
}
function toggleTool(tool: AreaTool) {
  near.tool = near.tool === tool ? 'none' : tool;
}
function onSlider(index: number) {
  const r = RADII[clamp(Math.round(index), 0, RADII.length - 1)];
  prefs.locateRadius = r;
  const area = nearArea.value;
  if (area?.kind === 'circle') nearArea.value = { ...area, radius: r };
}

/** On a tile from the map: which position put the file in the list, and how far from the point it is. */
function badgeFor(file: CommonsFile): TileBadge | null {
  const c = candidateOf.value.get(file.mid);
  if (!c) return null;
  const by = t(c.by === 'object' ? 'collect-tile-by-object' : 'collect-tile-by-camera');
  if (shownArea.value?.kind !== 'circle') return { by: c.by, text: '', label: by };
  const far = formatMeters(c.distance, locale.value);
  return { by: c.by, text: far, label: `${by}, ${t('collect-tile-distance', far)}` };
}

// A dot and its photos in the list light up together.
function onDotHover(mids: string[] | null) {
  lit.value = new Set(mids ?? []);
}
function onTileHover(mid: string | null) {
  if (tab.value === 'map') ui.hoverMid = mid;
}

/** The most photos the card of a dot shows; the rest are in the list. */
const CARD_MAX = 48;
let pickedToken = 0;
watch(() => near.picked, async (picked) => {
  const token = ++pickedToken;
  near.pickedFiles = [];
  near.pickedError = false;
  near.pickedLoading = !!picked;
  if (!picked) return;
  try {
    const got = await detailsFor(picked.mids.slice(0, CARD_MAX));
    if (token === pickedToken) near.pickedFiles = got.filter((f) => f.supported);
  } catch {
    if (token === pickedToken) near.pickedError = true;
  } finally {
    if (token === pickedToken) near.pickedLoading = false;
  }
});

watch(tab, (now) => {
  if (now === 'map') {
    // The first time, with nothing chosen yet: the next click on the map picks the point.
    if (!mapOpened.value && !nearArea.value) near.tool = 'point';
    mapOpened.value = true;
  } else {
    near.tool = 'none';
    near.picked = null;
    lit.value = new Set();
    ui.hoverMid = null;
  }
});

/**
 * "Find photos near this spot" on a spot leaves a place here. It is taken up
 * once: coming back to this step later starts as usual.
 */
watch(() => ui.near, (place) => {
  if (!place) return;
  ui.near = null;
  mapOpened.value = true;
  tab.value = 'map';
  around(place, place.radius);
}, { immediate: true });

// ---- What the results are, in words --------------------------------------------------------------
const heading = computed(() => {
  switch (tab.value) {
    case 'depicts': return depicts.item ? t('collect-results-depicts', depicts.item.label) : '';
    case 'category': return cat.details ? t(deepActive.value ? 'collect-results-category-deep' : 'collect-results-category', catName(cat.details.title)) : '';
    case 'user': return user.name ? t('collect-results-user', user.name) : '';
    case 'search': return search.ran ? t('collect-results-search', search.ran) : '';
    case 'map': {
      const area = shownArea.value;
      if (!area) return '';
      return area.kind === 'circle' ? t('collect-results-near', formatMeters(area.radius, locale.value)) : t('collect-results-area');
    }
    default: return t('collect-results-list');
  }
});
/** The map is looking, or has something to say instead of results. */
const nearBusy = computed(() => tab.value === 'map' && near.loading);
const nearSilent = computed(() => tab.value === 'map' && (near.loading || !!near.error || near.tooLarge));
/** What the grid shows: the results, or (from the map, until its list is there) the nearest photos found so far. */
const gridFiles = computed(() => {
  const s = state.value;
  if (tab.value === 'map' && (near.loading || (s.loading && !s.files.length)) && earlyFiles.value.length) return earlyFiles.value;
  return s.files;
});

const countLine = computed(() => {
  const s = state.value;
  if (!s.loaded) return '';
  const shown = s.files.length;
  const total = s.total;
  // "13 of 17" only while more can still be loaded: files that are not images never show up.
  if (total !== undefined && total > shown && s.next) return t('collect-results-count-of', fmtNumber(shown), total, fmtNumber(total));
  return t('collect-results-count', shown, fmtNumber(shown));
});

/** A name for the set, taken from what was searched for. */
const sourceLabel = computed(() => {
  if (tab.value === 'depicts') return depicts.item?.label ?? '';
  if (tab.value === 'category') return cat.details ? catName(cat.details.title) : '';
  return '';
});

// ---- Adding and removing -------------------------------------------------------------------------
const room = computed(() => Math.max(0, config.maxFilesPerSet - files.value.length));
const addable = computed(() => state.value.files.filter((f) => !hasFile(f.mid)));
/** From the map every file in the area can be added, not only the ones whose thumbnails are loaded. */
const locatedAddable = computed(() => {
  const chosen = new Set(files.value.map((f) => f.mid));
  return candidates.value.filter((c) => !chosen.has(c.mid));
});
const addAllCount = computed(() => (tab.value === 'map' ? locatedAddable.value.length : addable.value.length));
const addAllLabel = computed(() => {
  const n = addAllCount.value;
  if (tab.value !== 'map') return t('collect-add-all', Math.min(n, room.value));
  return n <= room.value ? t('collect-add-all-located', n) : t('collect-add-some-located', room.value, fmtNumber(n));
});

function add(list: CommonsFile[]) {
  if (!list.length) return;
  const wasEmpty = !files.value.length;
  const added = addFiles(list.map(toFileRef));
  if (added < list.length) toast.warning(t('collect-limit', config.maxFilesPerSet));
  // A fresh set takes its name from what the photos were found by.
  if (added && wasEmpty && sourceLabel.value && everyLocale('set-untitled').includes(set.value.title)) {
    renameSet(sourceLabel.value);
  }
}

const removing = ref<FileRef | null>(null);
const removeOpen = computed({
  get: () => !!removing.value,
  set: (v: boolean) => { if (!v) removing.value = null; },
});

function remove(file: FileRef) {
  // Taking out a photo that has marks would lose them: ask first.
  if (marksOnFile(file.mid)) removing.value = file;
  else removeFile(file.mid);
}
function confirmRemove() {
  if (removing.value) removeFile(removing.value.mid);
  removing.value = null;
}

function toggle(file: CommonsFile) {
  if (hasFile(file.mid)) remove(file);
  else add([file]);
}

async function addAll() {
  if (tab.value !== 'map') {
    add(addable.value);
    return;
  }
  // Nearest first, as many as the set has room for.
  const wanted = locatedAddable.value.slice(0, room.value);
  near.adding = true;
  try {
    add((await detailsFor(wanted.map((c) => c.mid))).filter((f) => f.supported));
  } catch (err) {
    toast.error(describe(err));
  } finally {
    near.adding = false;
  }
}

const preview = ref<CommonsFile | null>(null);

// ---- Reordering the tray (drag, or Alt + arrow keys) ---------------------------------------------
const dragMid = ref<string | null>(null);
const dropIndex = ref<number | null>(null);

function onDragStart(e: DragEvent, mid: string) {
  dragMid.value = mid;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', mid);
  }
}
function onDragOver(e: DragEvent, index: number) {
  if (!dragMid.value) return;
  e.preventDefault();
  dropIndex.value = index;
}
function onDrop(index: number) {
  if (dragMid.value) moveFile(dragMid.value, index);
  onDragEnd();
}
function onDragEnd() {
  dragMid.value = null;
  dropIndex.value = null;
}
function onTrayKey(e: KeyboardEvent, mid: string, index: number) {
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const to = index + (e.key === 'ArrowUp' ? -1 : 1);
  if (to < 0 || to >= files.value.length) return;
  moveFile(mid, to);
  const row = (e.currentTarget as HTMLElement).parentElement?.children[to] as HTMLElement | undefined;
  requestAnimationFrame(() => row?.focus());
}

// ---- Load more when the end of the list scrolls into view ----------------------------------------
const sentinel = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

onMounted(async () => {
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) void res.value.more();
  }, { rootMargin: '600px 0px' });
  if (sentinel.value) observer.observe(sentinel.value);
  try {
    const items = await getItems(EXAMPLE_ITEMS, locale.value);
    examples.value = EXAMPLE_ITEMS.map((id) => items.get(id)).filter((i): i is ItemDetails => !!i);
  } catch { /* examples are optional */ }
});
watch(sentinel, (el, old) => {
  if (old) observer?.unobserve(old);
  if (el) observer?.observe(el);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  catController?.abort();
  clearTimeout(nearTimer);
  nearController?.abort();
  ui.hoverMid = null;
  for (const r of Object.values(results)) r.clear();
});
</script>

<template>
  <div class="collect">
    <main class="collect__main" :class="{ 'collect__main--map': tab === 'map' }">
      <section class="collect__sources">
        <h1 class="collect__title">{{ t('collect-title') }}</h1>
        <cdx-tabs v-model:active="tab" class="collect__tabs">
          <!-- What the files depict -->
          <cdx-tab name="depicts" :label="t('collect-tab-depicts')">
            <p class="collect__help">{{ t('collect-depicts-help') }}</p>
            <WikidataLookup class="collect__field" :placeholder="t('collect-depicts-placeholder')" @select="pickItem" />
            <div v-if="depicts.item" class="collect__context">
              <img v-if="itemImage" class="collect__context-img" :src="itemImage" alt="" />
              <span v-else class="collect__context-img collect__context-img--icon"><cdx-icon :icon="cdxIconLogoWikidata" /></span>
              <div class="collect__context-body">
                <div class="collect__context-title">
                  <strong>{{ depicts.item.label }}</strong>
                  <a :href="itemUrl(depicts.item.id)" target="_blank" rel="noopener">{{ depicts.item.id }}</a>
                </div>
                <p v-if="depicts.item.description" class="collect__muted">{{ depicts.item.description }}</p>
                <p v-if="depicts.item.commonsCategory" class="collect__context-more">
                  {{ t('collect-depicts-also') }}
                  <button type="button" class="collect__linkbtn" @click="openCategory(depicts.item.commonsCategory)">
                    {{ catName(depicts.item.commonsCategory) }}
                  </button>
                </p>
              </div>
            </div>
            <div v-else-if="examples.length" class="collect__chips">
              <span class="collect__muted">{{ t('collect-examples') }}</span>
              <button v-for="ex in examples" :key="ex.id" type="button" class="collect__chip" @click="pickItem(ex)">{{ ex.label }}</button>
            </div>
          </cdx-tab>

          <!-- A category, with or without everything below it -->
          <cdx-tab name="category" :label="t('collect-tab-category')">
            <p class="collect__help">{{ t('collect-category-help') }}</p>
            <RemoteLookup
              ref="catLookup"
              class="collect__field"
              :search="searchCategories"
              :placeholder="t('collect-category-placeholder')"
              @select="(title) => openCategory(title)"
            />
            <cdx-progress-bar v-if="cat.loading" inline :aria-label="t('loading')" />
            <cdx-message v-if="cat.error" type="warning" inline>{{ cat.error }}</cdx-message>
            <div v-if="cat.details && !cat.details.missing" class="collect__cat">
              <div class="collect__cat-head">
                <cdx-button
                  v-if="cat.history.length"
                  v-tooltip="t('collect-category-back')"
                  weight="quiet"
                  size="small"
                  :aria-label="t('collect-category-back')"
                  @click="categoryBack"
                >
                  <cdx-icon :icon="cdxIconArrowPrevious" size="small" />
                </cdx-button>
                <strong>{{ catName(cat.details.title) }}</strong>
                <span class="collect__muted">
                  {{ t('collect-category-counts', cat.details.files, fmtNumber(cat.details.files), cat.details.subcats, fmtNumber(cat.details.subcats)) }}
                </span>
                <a :href="wikiUrl(cat.details.title)" target="_blank" rel="noopener" class="collect__ext">
                  {{ t('collect-on-commons') }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
                </a>
              </div>
              <cdx-toggle-switch v-model="cat.deep" class="collect__deep" :disabled="!cat.details.subcats">
                {{ t('collect-category-deep') }}
                <template #description>{{ t('collect-category-deep-help') }}</template>
              </cdx-toggle-switch>
              <div v-if="cat.details.subcategories.length" class="collect__chips">
                <span class="collect__muted">{{ t('collect-category-subcats') }}</span>
                <button
                  v-for="sub in shownSubcats"
                  :key="sub.title"
                  type="button"
                  class="collect__chip"
                  :title="t('collect-category-counts', sub.files, fmtNumber(sub.files), sub.subcats, fmtNumber(sub.subcats))"
                  @click="openCategory(sub.title)"
                >
                  {{ catName(sub.title) }} <span class="collect__chip-n">{{ fmtNumber(sub.files) }}</span>
                </button>
                <button
                  v-if="cat.details.subcategories.length > SUBCAT_PREVIEW"
                  type="button"
                  class="collect__linkbtn"
                  @click="cat.showAll = !cat.showAll"
                >
                  {{ cat.showAll ? t('collect-category-fewer') : t('collect-category-all', cat.details.subcategories.length) }}
                </button>
              </div>
              <div v-if="cat.details.parents.length" class="collect__chips">
                <span class="collect__muted">{{ t('collect-category-parents') }}</span>
                <button v-for="parent in cat.details.parents" :key="parent" type="button" class="collect__chip collect__chip--up" @click="openCategory(parent)">
                  {{ catName(parent) }}
                </button>
              </div>
            </div>
          </cdx-tab>

          <!-- Where the photos are: around a point, or inside an area -->
          <cdx-tab name="map" :label="t('collect-tab-map')">
            <p class="collect__help">{{ t('collect-map-help') }}</p>
            <div class="collect__near-row">
              <cdx-button
                :action="near.tool === 'point' ? 'progressive' : 'default'"
                :weight="near.tool === 'point' ? 'primary' : 'normal'"
                :aria-pressed="near.tool === 'point'"
                @click="toggleTool('point')"
              >
                <cdx-icon :icon="cdxIconMapPinAdd" /> {{ t('collect-map-tool-point') }}
              </cdx-button>
              <cdx-button
                :action="near.tool === 'polygon' ? 'progressive' : 'default'"
                :weight="near.tool === 'polygon' ? 'primary' : 'normal'"
                :aria-pressed="near.tool === 'polygon'"
                @click="toggleTool('polygon')"
              >
                <cdx-icon :icon="cdxIconMapTrail" /> {{ t('collect-map-tool-area') }}
              </cdx-button>
              <cdx-button v-if="nearArea" weight="quiet" @click="clearArea">
                <cdx-icon :icon="cdxIconTrash" /> {{ t('collect-map-clear') }}
              </cdx-button>
              <label v-if="nearArea?.kind !== 'polygon' && near.tool !== 'polygon'" class="collect__radius">
                <span>{{ t('collect-map-radius') }}</span>
                <input
                  type="range"
                  min="0"
                  :max="RADII.length - 1"
                  step="1"
                  :value="sliderValue"
                  :aria-label="t('collect-map-radius')"
                  :aria-valuetext="formatMeters(radius, locale)"
                  @input="onSlider(Number(($event.target as HTMLInputElement).value))"
                />
                <strong>{{ formatMeters(radius, locale) }}</strong>
              </label>
            </div>
            <div class="collect__near-row" role="group" aria-labelledby="collect-mode-label">
              <span id="collect-mode-label">{{ t('collect-map-mode') }}</span>
              <cdx-toggle-button-group v-model="mode" :buttons="modeButtons" />
              <span class="collect__mode-help">{{ t(`collect-map-mode-${mode}-help`) }}</span>
            </div>
            <div v-if="locatedSpots.length || depicts.item?.coord" class="collect__chips">
              <span class="collect__muted">{{ t('collect-map-around') }}</span>
              <button v-for="s in locatedSpots" :key="s.id" type="button" class="collect__chip" @click="aroundSpot(s)">
                <span class="collect__chip-dot" :style="{ background: s.color }" aria-hidden="true" />{{ s.label }}
              </button>
              <button v-if="depicts.item?.coord" type="button" class="collect__chip" @click="around(depicts.item.coord)">
                <cdx-icon :icon="cdxIconLogoWikidata" size="x-small" />{{ depicts.item.label }}
              </button>
            </div>
          </cdx-tab>

          <!-- Everything one person uploaded -->
          <cdx-tab name="user" :label="t('collect-tab-user')">
            <p class="collect__help">{{ t('collect-user-help') }}</p>
            <RemoteLookup
              ref="userLookup"
              class="collect__field"
              :search="searchUsers"
              :placeholder="t('collect-user-placeholder')"
              @select="(name) => openUser(name)"
            />
            <div class="collect__chips">
              <cdx-button v-if="auth.username && user.name !== auth.username" weight="quiet" action="progressive" @click="openUser(auth.username)">
                <cdx-icon :icon="cdxIconUserAvatar" /> {{ t('collect-user-mine') }}
              </cdx-button>
              <a v-if="user.name" class="collect__ext" :href="wikiUrl(`Special:ListFiles/${user.name}`)" target="_blank" rel="noopener">
                {{ t('collect-user-all', user.name) }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
              </a>
            </div>
          </cdx-tab>

          <!-- Words in names, captions and descriptions -->
          <cdx-tab name="search" :label="t('collect-tab-search')">
            <p class="collect__help">{{ t('collect-search-help') }}</p>
            <cdx-search-input
              v-model="search.text"
              class="collect__field"
              use-button
              :button-label="t('collect-search-button')"
              :placeholder="t('collect-search-placeholder')"
              :aria-label="t('collect-search-placeholder')"
              @submit-click="runSearch"
            />
          </cdx-tab>

          <!-- Files you already know -->
          <cdx-tab name="list" :label="t('collect-tab-list')">
            <p class="collect__help">{{ t('collect-list-help') }}</p>
            <cdx-text-area
              v-model="list.text"
              class="collect__field collect__field--wide"
              rows="4"
              :placeholder="t('collect-list-placeholder')"
              :aria-label="t('collect-tab-list')"
            />
            <div class="collect__chips">
              <cdx-button :disabled="!list.text.trim()" @click="runList">{{ t('collect-list-button') }}</cdx-button>
            </div>
            <cdx-message v-if="list.unrecognised" type="warning" inline>{{ t('collect-list-unrecognised', list.unrecognised) }}</cdx-message>
            <cdx-message v-if="list.notFound.length" type="warning" inline>
              {{ t('collect-list-notfound', list.notFound.length) }} {{ list.notFound.slice(0, 8).join(', ') }}{{ list.notFound.length > 8 ? '…' : '' }}
            </cdx-message>
          </cdx-tab>
        </cdx-tabs>
      </section>

      <div class="collect__body" :class="{ 'collect__body--map': tab === 'map' }">
      <AreaMap
        v-if="mapOpened"
        v-show="tab === 'map'"
        ref="areaMap"
        v-model:tool="near.tool"
        v-model:picked="near.picked"
        class="collect__map"
        :area="nearArea"
        :candidates="candidates"
        :radius="radius"
        :min-radius="R_MIN"
        :max-radius="R_MAX"
        @update:area="onArea"
        @hover="onDotHover"
      >
        <template #card>
          <cdx-progress-bar v-if="near.pickedLoading" inline :aria-label="t('loading')" />
          <p v-else-if="near.pickedError" class="collect__card-note">{{ t('collect-map-card-error') }}</p>
          <template v-else>
            <ResultGrid compact :files="near.pickedFiles" :badge="badgeFor" @toggle="toggle" @preview="preview = $event" @hover="onTileHover" />
            <p v-if="near.picked && near.picked.mids.length > CARD_MAX" class="collect__card-note">
              {{ t('collect-map-card-more', near.picked.mids.length - CARD_MAX) }}
            </p>
          </template>
        </template>
      </AreaMap>

      <section class="collect__results" :aria-busy="state.loading || nearBusy">
        <div v-if="state.key || nearBusy" class="collect__results-head">
          <h2>{{ heading }}</h2>
          <span class="collect__muted" role="status">
            <template v-if="nearBusy">{{ t('collect-map-searching', candidates.length, fmtNumber(candidates.length)) }}</template>
            <template v-else>
              {{ countLine }}<template v-if="state.skipped"> · {{ t('collect-results-skipped', state.skipped) }}</template>
            </template>
          </span>
          <span class="collect__spacer" />
          <cdx-button
            v-if="!nearBusy && addAllCount > 1 && room > 0"
            weight="quiet"
            action="progressive"
            :disabled="near.adding"
            @click="addAll"
          >
            {{ addAllLabel }}
          </cdx-button>
        </div>

        <template v-if="tab === 'map'">
          <cdx-progress-bar v-if="near.loading" inline class="collect__near-bar" :aria-label="t('loading')" />
          <cdx-message v-if="near.error" type="error" :action-button-label="t('retry')" @action-button-click="refreshNear()">
            {{ t('collect-results-error', near.error) }}
          </cdx-message>
          <cdx-message v-else-if="near.tooLarge" type="warning">{{ t('collect-map-too-large', tooLargeKm) }}</cdx-message>
          <cdx-message
            v-else-if="near.stopped === 'busy' && !near.loading"
            type="warning"
            class="collect__notice"
            :action-button-label="t('retry')"
            @action-button-click="refreshNear()"
          >
            {{ t('collect-map-busy') }}
          </cdx-message>
          <cdx-message v-else-if="!near.complete && !near.loading && state.key" type="notice" class="collect__notice">
            {{ t('collect-map-incomplete') }}
          </cdx-message>
        </template>

        <cdx-message
          v-if="state.error"
          type="error"
          :action-button-label="t('retry')"
          @action-button-click="res.retry()"
        >
          {{ t('collect-results-error', state.error) }}
        </cdx-message>

        <ResultGrid
          v-if="gridFiles.length"
          :files="gridFiles"
          :lit="tab === 'map' ? lit : undefined"
          :badge="tab === 'map' ? badgeFor : undefined"
          @toggle="toggle"
          @preview="preview = $event"
          @hover="onTileHover"
        />

        <p v-if="state.loaded && !state.files.length && !state.loading && !state.error" class="collect__none">
          {{ t(tab === 'depicts' ? 'collect-no-results-depicts' : tab === 'map' ? 'collect-no-results-map' : 'collect-no-results') }}
        </p>

        <div v-if="!state.key && !state.loading && !nearSilent" class="collect__start">
          <cdx-icon :icon="cdxIconImageGallery" />
          <p>{{ t(`collect-start-${tab}`) }}</p>
        </div>

        <cdx-progress-bar v-if="state.loading && !nearBusy" class="collect__loading" :aria-label="t('loading')" />
        <div v-else-if="state.next && !nearBusy" class="collect__more">
          <cdx-button @click="res.more()">{{ t('collect-more') }}</cdx-button>
        </div>
        <div ref="sentinel" class="collect__sentinel" aria-hidden="true" />
      </section>
      </div>
    </main>

    <aside class="collect__tray" :aria-label="t('collect-tray-title')">
      <div class="collect__tray-head">
        <h2>{{ t('collect-tray-title') }}</h2>
        <span class="collect__tray-count" :class="{ 'collect__tray-count--full': !room }">{{ files.length }} / {{ config.maxFilesPerSet }}</span>
      </div>

      <p v-if="!files.length" class="collect__tray-empty">{{ t('collect-tray-empty') }}</p>
      <ol v-else class="collect__tray-list">
        <li
          v-for="(f, i) in files"
          :key="f.mid"
          class="collect__item"
          :class="{ 'collect__item--drag': dragMid === f.mid, 'collect__item--drop': dropIndex === i && dragMid !== f.mid }"
          draggable="true"
          tabindex="0"
          :title="t('collect-tray-reorder')"
          @dragstart="onDragStart($event, f.mid)"
          @dragover="onDragOver($event, i)"
          @drop.prevent="onDrop(i)"
          @dragend="onDragEnd"
          @keydown="onTrayKey($event, f.mid, i)"
        >
          <img class="collect__item-img" :src="f.thumb" alt="" loading="lazy" decoding="async" draggable="false" />
          <span class="collect__item-body">
            <span class="collect__item-name">{{ fileName(f.title) }}</span>
            <span v-if="marksOnFile(f.mid)" class="collect__item-marks">{{ t('collect-tray-marks', marksOnFile(f.mid)) }}</span>
          </span>
          <cdx-button weight="quiet" size="small" :aria-label="t('collect-tray-remove', fileName(f.title))" @click="remove(f)">
            <cdx-icon :icon="cdxIconClose" size="small" />
          </cdx-button>
        </li>
      </ol>

      <div class="collect__tray-foot">
        <p class="collect__hint">{{ t(files.length < 2 ? 'collect-hint-few' : 'collect-hint-ready', files.length) }}</p>
        <cdx-button action="progressive" weight="primary" size="large" :disabled="!files.length" @click="go(setPath(set.id, 'mark'))">
          {{ t('collect-continue') }} <cdx-icon :icon="cdxIconArrowNext" />
        </cdx-button>
      </div>
    </aside>

    <FilePreview :file="preview" @close="preview = null" @toggle="toggle" />

    <cdx-dialog
      v-model:open="removeOpen"
      :title="t('remove-file-title')"
      :primary-action="{ label: t('remove-file-confirm'), actionType: 'destructive' }"
      :default-action="{ label: t('cancel') }"
      @primary="confirmRemove"
      @default="removing = null"
    >
      <p v-if="removing">{{ t('remove-file-text', fileName(removing.title), marksOnFile(removing.mid)) }}</p>
    </cdx-dialog>
  </div>
</template>

<style scoped>
.collect { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 320px; }
.collect__main { min-width: 0; min-height: 0; overflow-y: auto; background: var(--background-color-neutral-subtle); }

.collect__sources { padding: 16px 20px 12px; background: var(--background-color-base); border-bottom: 1px solid var(--border-color-subtle); }
.collect__title { margin: 0 0 8px; font-size: 1.25rem; }
.collect__tabs :deep(.cdx-tabs__content) { padding-top: 12px; }
.collect__help { margin: 0 0 8px; color: var(--color-subtle); max-width: 78ch; }
.collect__field { max-width: 560px; }
.collect__field--wide { max-width: 720px; }
.collect__muted { color: var(--color-subtle); }
.collect__spacer { flex: 1 1 auto; }
.collect__ext { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }

.collect__context { display: flex; gap: 12px; margin-top: 12px; max-width: 720px; }
.collect__context-img { flex: none; width: 72px; height: 72px; border-radius: 2px; object-fit: cover; background: var(--background-color-neutral); }
.collect__context-img--icon { display: flex; align-items: center; justify-content: center; color: var(--color-placeholder); }
.collect__context-body { min-width: 0; }
.collect__context-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 1rem; }
.collect__context-body p { margin: 2px 0 0; }
.collect__context-more { color: var(--color-base); }

.collect__chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
.collect__chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 3px 10px;
  border: 1px solid var(--border-color-base);
  border-radius: 16px;
  background: var(--background-color-base);
  color: var(--color-base);
  font: inherit;
  line-height: 1.5;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.collect__chip:hover { border-color: var(--border-color-progressive); color: var(--color-progressive); background: var(--background-color-progressive-subtle); }
.collect__chip:focus-visible, .collect__linkbtn:focus-visible { outline: 2px solid var(--color-progressive); outline-offset: 1px; }
.collect__chip--up::before { content: '↑'; color: var(--color-subtle); }
.collect__chip-n { color: var(--color-subtle); font-size: 0.75rem; }
.collect__linkbtn { padding: 0; border: 0; background: none; color: var(--color-progressive); font: inherit; cursor: pointer; text-align: start; }
.collect__linkbtn:hover { text-decoration: underline; }

.collect__chip-dot { flex: none; width: 10px; height: 10px; border-radius: 50%; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35); }
.collect__chip :deep(.cdx-icon) { color: var(--color-subtle); }

.collect__near-row { display: flex; align-items: center; gap: 8px 10px; flex-wrap: wrap; margin-top: 10px; }
.collect__radius { display: inline-flex; align-items: center; gap: 8px; min-width: 0; margin-inline-start: 8px; }
.collect__radius input[type='range'] { width: 180px; max-width: 38vw; margin: 0; accent-color: var(--color-progressive); }
.collect__radius strong { min-width: 4.5em; font-variant-numeric: tabular-nums; white-space: nowrap; }
.collect__mode-help { flex: 1 1 28ch; color: var(--color-subtle); font-size: 0.8125rem; line-height: 1.4; }

.collect__map { height: min(56vh, 460px); min-height: 280px; border-bottom: 1px solid var(--border-color-subtle); }
.collect__card-note { margin: 6px 0 0; color: var(--color-subtle); font-size: 0.75rem; }
.collect__notice { margin-bottom: 10px; }
.collect__near-bar { margin-bottom: 10px; }

.collect__cat { margin-top: 12px; }
.collect__cat-head { display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap; font-size: 1rem; }
.collect__cat-head .collect__muted, .collect__cat-head .collect__ext { font-size: 0.875rem; }
.collect__deep { margin-top: 10px; }

.collect__results { padding: 12px 20px 32px; }
.collect__results-head { display: flex; align-items: baseline; gap: 4px 12px; flex-wrap: wrap; margin-bottom: 10px; min-height: 32px; }
.collect__results-head h2 { margin: 0; font-size: 1rem; }
.collect__none { margin: 24px 0; text-align: center; color: var(--color-subtle); }
.collect__start { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 48px 16px; text-align: center; color: var(--color-subtle); }
.collect__start :deep(.cdx-icon) { width: 40px; height: 40px; color: var(--color-placeholder); }
.collect__start p { margin: 0; max-width: 52ch; }
.collect__loading { margin-top: 12px; }
.collect__more { display: flex; justify-content: center; margin-top: 16px; }
.collect__sentinel { height: 1px; }

.collect__tray { min-height: 0; display: flex; flex-direction: column; background: var(--background-color-base); border-inline-start: 1px solid var(--border-color-subtle); }
.collect__tray-head { flex: none; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 14px 16px 8px; }
.collect__tray-head h2 { margin: 0; font-size: 1rem; }
.collect__tray-count { color: var(--color-subtle); font-size: 0.8125rem; font-variant-numeric: tabular-nums; }
.collect__tray-count--full { color: var(--color-warning); font-weight: 700; }
.collect__tray-empty { flex: 1 1 auto; margin: 0; padding: 8px 16px; color: var(--color-subtle); }
.collect__tray-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; list-style: none; margin: 0; padding: 0 8px 8px; }
.collect__item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px;
  border-radius: 2px;
  border-top: 2px solid transparent;
  cursor: grab;
}
.collect__item:hover { background: var(--background-color-interactive-subtle); }
.collect__item:focus-visible { outline: 2px solid var(--color-progressive); outline-offset: -2px; }
.collect__item--drag { opacity: 0.4; }
.collect__item--drop { border-top-color: var(--color-progressive); }
.collect__item-img { flex: none; width: 64px; height: 48px; border-radius: 2px; object-fit: cover; background: var(--background-color-neutral); }
.collect__item-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; line-height: 1.35; }
.collect__item-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.8125rem; }
.collect__item-marks { color: var(--color-subtle); font-size: 0.75rem; }
.collect__tray-foot { flex: none; display: flex; flex-direction: column; gap: 8px; padding: 12px 16px 16px; border-top: 1px solid var(--border-color-subtle); }
.collect__tray-foot :deep(.cdx-button) { flex: none; justify-content: center; }
.collect__hint { margin: 0; color: var(--color-subtle); font-size: 0.8125rem; line-height: 1.45; }

/* A wide window: the map stays where it is and the photos scroll beside it. */
@media (min-width: 1100px) {
  .collect__main--map { display: flex; flex-direction: column; }
  .collect__main--map .collect__sources { flex: none; }
  .collect__body--map {
    flex: 1 0 460px;
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(0, 11fr) minmax(0, 9fr);
    grid-template-rows: minmax(0, 1fr);
  }
  .collect__body--map .collect__map { height: auto; min-height: 0; border-bottom: 0; border-inline-end: 1px solid var(--border-color-subtle); }
  .collect__body--map .collect__results { min-height: 0; overflow-y: auto; }
}

@media (max-width: 900px) {
  .collect { display: flex; flex-direction: column; }
  .collect__main { flex: 1 1 auto; }
  .collect__tray { flex: none; max-height: 42vh; border-inline-start: 0; border-top: 1px solid var(--border-color-base); }
  .collect__tray-list { display: flex; gap: 6px; overflow-x: auto; overflow-y: hidden; padding: 0 12px 8px; }
  .collect__item { flex: none; border-top: 0; border-inline-start: 2px solid transparent; }
  .collect__item--drop { border-inline-start-color: var(--color-progressive); }
  .collect__item-body { display: none; }
  .collect__tray-empty { flex: none; }
  .collect__tray-foot { flex-direction: row; align-items: center; padding: 8px 12px 12px; }
  .collect__hint { flex: 1 1 auto; }
  .collect__sources, .collect__results { padding-inline: 12px; }
}
</style>
