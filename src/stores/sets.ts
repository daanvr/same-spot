/**
 * The sets on this device and the one being worked on.
 *
 * Everything is kept in localStorage first (one entry per set plus an index),
 * so nothing is lost on reload and the tool works without signing in. Every
 * change goes through `commit`, which records an undo snapshot and schedules
 * the write. A set can additionally be linked to a page on Commons
 * (`remote`); see stores/sync.ts.
 */
import { computed, reactive } from 'vue';
import { config } from '../config';
import {
  clamp, contentKey, createSet, isPlaced, newId, nextColor, normalizeSet, nowIso, round6,
  type FileRef, type Mark, type Spot, type SpotSet,
} from '../lib/model';

export interface RemoteLink {
  /** Full page title on Commons, "User:Name/Same Spot/slug". */
  pageTitle: string;
  /** Revision the local copy was last in sync with. */
  revid: number;
  savedAt: string;
  /** contentKey() of the set at that moment: tells whether there are unsaved changes. */
  savedKey: string;
  /** Account that owns the page. */
  owner: string;
}

export interface ViewingInfo {
  pageTitle: string;
  owner: string;
  revid: number;
  timestamp: string;
}

export interface SetMeta {
  id: string;
  title: string;
  modified: string;
  files: number;
  spots: number;
  remotePage?: string;
}

const INDEX_KEY = 'samespot:index';
const setKey = (id: string) => `samespot:set:${id}`;
const HISTORY_LIMIT = 150;

export const store = reactive({
  index: [] as SetMeta[],
  set: null as SpotSet | null,
  remote: null as RemoteLink | null,
  /**
   * Set while looking at someone else's saved set: it is shown read-only and
   * is not stored on this device until the user makes a copy.
   */
  viewing: null as ViewingInfo | null,
  /** Files whose current state on Commons differs from what was marked. */
  fileStatus: {} as Record<string, 'missing' | 'changed'>,
  undoCount: 0,
  redoCount: 0,
  /** Set when the browser refuses to store (quota, private mode). */
  storageError: false,
  /** Bumped on undo/redo so views can re-sync derived state. */
  revision: 0,
});

let undoStack: string[] = [];
let redoStack: string[] = [];
let lastMerge: { key: string; at: number } | null = null;
let saveTimer: number | undefined;
/**
 * There are changes in memory that still have to be written. A tab without
 * any never writes: its copy may be older than what another tab stored.
 */
let dirty = false;

export const hasUnsavedRemoteChanges = computed(() =>
  !!store.set && !!store.remote && contentKey(store.set) !== store.remote.savedKey);

// ---- Persistence --------------------------------------------------------------------

function readJson(key: string): any {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    store.storageError = false;
    return true;
  } catch {
    store.storageError = true;
    return false;
  }
}

const metaOf = (set: SpotSet, remote: RemoteLink | null): SetMeta => ({
  id: set.id,
  title: set.title,
  modified: set.modified,
  files: set.files.length,
  spots: set.spots.length,
  ...(remote ? { remotePage: remote.pageTitle } : {}),
});

function writeIndex() {
  writeJson(INDEX_KEY, { v: 1, sets: store.index });
}

function upsertMeta(meta: SetMeta) {
  const i = store.index.findIndex((m) => m.id === meta.id);
  if (i === -1) store.index.unshift(meta);
  else store.index.splice(i, 1, meta);
  store.index.sort((a, b) => b.modified.localeCompare(a.modified));
  writeIndex();
}

/** Write pending changes to the current set now (normally debounced after each change). */
export function flush() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!dirty) return;
  if (!store.set || store.viewing) {
    dirty = false;
    return;
  }
  if (writeJson(setKey(store.set.id), { set: store.set, remote: store.remote })) {
    dirty = false;
    upsertMeta(metaOf(store.set, store.remote));
  }
}

function scheduleSave() {
  dirty = true;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flush, 250);
}

/** Write the current set regardless: it is new here, or its link to Commons changed. */
function persistNow() {
  dirty = true;
  flush();
}

/**
 * Another tab stored (or removed) the set that is open here. Follow it, so
 * that two tabs never drift apart — unless this tab has changes of its own
 * waiting, which are written a moment later and then win.
 */
function followOtherTab() {
  const current = store.set;
  if (!current || store.viewing || dirty) return;
  const stored = readStored(current.id);
  store.set = stored?.set ?? null;
  store.remote = stored?.remote ?? null;
  if (!stored) store.fileStatus = {};
  resetHistory();
  store.revision++;
}

export function loadIndex() {
  const raw = readJson(INDEX_KEY);
  const sets: SetMeta[] = [];
  for (const m of Array.isArray(raw?.sets) ? raw.sets : []) {
    if (typeof m?.id === 'string' && typeof m?.title === 'string') {
      sets.push({
        id: m.id,
        title: m.title,
        modified: typeof m.modified === 'string' ? m.modified : nowIso(),
        files: Number(m.files) || 0,
        spots: Number(m.spots) || 0,
        ...(typeof m.remotePage === 'string' ? { remotePage: m.remotePage } : {}),
      });
    }
  }
  store.index = sets.sort((a, b) => b.modified.localeCompare(a.modified));
}

function readStored(id: string): { set: SpotSet; remote: RemoteLink | null } | null {
  const raw = readJson(setKey(id));
  if (!raw?.set) return null;
  try {
    const set = normalizeSet(raw.set, config.mediaHosts);
    const r = raw.remote;
    const remote: RemoteLink | null = r && typeof r.pageTitle === 'string' && typeof r.revid === 'number'
      ? { pageTitle: r.pageTitle, revid: r.revid, savedAt: String(r.savedAt || ''), savedKey: String(r.savedKey || ''), owner: String(r.owner || '') }
      : null;
    return { set, remote };
  } catch {
    return null;
  }
}

function resetHistory() {
  undoStack = [];
  redoStack = [];
  lastMerge = null;
  store.undoCount = 0;
  store.redoCount = 0;
}

// ---- Opening, creating, removing sets -------------------------------------------------

export function openSet(id: string): boolean {
  // A shared set that is only being viewed may carry the same id as one stored here.
  if (store.set?.id === id && !store.viewing) return true;
  flush();
  const stored = readStored(id);
  if (!stored) return false;
  store.set = stored.set;
  store.remote = stored.remote;
  store.viewing = null;
  store.fileStatus = {};
  resetHistory();
  return true;
}

/** Show a set that lives elsewhere without storing it here. */
export function viewRemote(set: SpotSet, info: ViewingInfo) {
  flush();
  store.set = set;
  store.remote = null;
  store.viewing = info;
  store.fileStatus = {};
  resetHistory();
}

export function closeSet() {
  flush();
  store.set = null;
  store.remote = null;
  store.viewing = null;
  store.fileStatus = {};
  resetHistory();
}

export function createAndOpen(title: string): SpotSet {
  flush();
  const set = createSet(title);
  store.viewing = null;
  store.set = set;
  store.remote = null;
  store.fileStatus = {};
  resetHistory();
  persistNow();
  return set;
}

/**
 * Take in a set that came from elsewhere (a file, a wiki page, the example).
 * With `asCopy` it always becomes a new local set; otherwise a local set with
 * the same id is replaced.
 */
export function adoptSet(input: SpotSet, opts: { remote?: RemoteLink | null; asCopy?: boolean; title?: string } = {}): SpotSet {
  flush();
  const set: SpotSet = JSON.parse(JSON.stringify(input));
  if (opts.asCopy) {
    set.id = newId();
    set.created = nowIso();
  }
  if (opts.title) set.title = opts.title;
  store.viewing = null;
  store.set = set;
  store.remote = opts.remote ?? null;
  store.fileStatus = {};
  resetHistory();
  persistNow();
  return set;
}

export function deleteSet(id: string) {
  if (store.set?.id === id && !store.viewing) {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    dirty = false;
    store.set = null;
    store.remote = null;
    resetHistory();
  }
  try { localStorage.removeItem(setKey(id)); } catch { /* storage unavailable */ }
  store.index = store.index.filter((m) => m.id !== id);
  writeIndex();
}

export function duplicateSet(id: string, title: string): string | null {
  flush();
  const stored = readStored(id);
  if (!stored) return null;
  const copy: SpotSet = { ...stored.set, id: newId(), title, created: nowIso(), modified: nowIso() };
  writeJson(setKey(copy.id), { set: copy, remote: null });
  upsertMeta(metaOf(copy, null));
  return copy.id;
}

/** A stored set, without opening it (for export from the overview). */
export const peekSet = (id: string): SpotSet | null =>
  (store.set?.id === id && !store.viewing ? store.set : readStored(id)?.set ?? null);

// ---- Changes, with undo ---------------------------------------------------------------

/**
 * Apply a change to the current set. `mergeKey` groups rapid successive
 * changes of the same kind (dragging, typing, nudging) into one undo step.
 */
export function commit(mutate: (set: SpotSet) => void, mergeKey?: string) {
  const set = store.set;
  if (!set || store.viewing) return;
  const now = Date.now();
  const merge = !!mergeKey && lastMerge?.key === mergeKey && now - lastMerge.at < 1200;
  if (!merge) {
    undoStack.push(JSON.stringify(set));
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack = [];
  }
  lastMerge = mergeKey ? { key: mergeKey, at: now } : null;
  mutate(set);
  set.modified = nowIso();
  store.undoCount = undoStack.length;
  store.redoCount = redoStack.length;
  scheduleSave();
}

function restore(from: string[], to: string[]) {
  const snapshot = from.pop();
  if (!snapshot || !store.set) return;
  to.push(JSON.stringify(store.set));
  store.set = JSON.parse(snapshot);
  lastMerge = null;
  store.undoCount = undoStack.length;
  store.redoCount = redoStack.length;
  store.revision++;
  scheduleSave();
}

export const undo = () => restore(undoStack, redoStack);
export const redo = () => restore(redoStack, undoStack);

// ---- Set details ----------------------------------------------------------------------

export function renameSet(title: string) {
  const clean = title.trim().slice(0, 200);
  if (!clean || clean === store.set?.title) return;
  commit((s) => { s.title = clean; }, 'rename');
}

/** Title and description together, as one undo step. */
export function setDetails(title: string, description: string) {
  const set = store.set;
  if (!set) return;
  const cleanTitle = title.trim().slice(0, 200) || set.title;
  const cleanDescription = description.trim().slice(0, 2000);
  if (cleanTitle === set.title && cleanDescription === (set.description ?? '')) return;
  commit((s) => {
    s.title = cleanTitle;
    if (cleanDescription) s.description = cleanDescription;
    else delete s.description;
  });
}

// ---- Files ----------------------------------------------------------------------------

export const hasFile = (mid: string) => !!store.set?.files.some((f) => f.mid === mid);

/** Add files (duplicates are skipped). Returns how many were added. */
export function addFiles(files: FileRef[]): number {
  const set = store.set;
  if (!set) return 0;
  const have = new Set(set.files.map((f) => f.mid));
  const room = config.maxFilesPerSet - set.files.length;
  const fresh = files.filter((f) => !have.has(f.mid) && (have.add(f.mid), true)).slice(0, Math.max(0, room));
  if (!fresh.length) return 0;
  commit((s) => { s.files.push(...fresh.map((f) => ({ ...f }))); });
  return fresh.length;
}

/** Marks that would be lost by removing this file. */
export const marksOnFile = (mid: string) => store.set?.spots.filter((s) => s.marks[mid]).length ?? 0;

export function removeFile(mid: string) {
  commit((s) => {
    s.files = s.files.filter((f) => f.mid !== mid);
    for (const spot of s.spots) delete spot.marks[mid];
  });
}

export function moveFile(mid: string, toIndex: number) {
  commit((s) => {
    const from = s.files.findIndex((f) => f.mid === mid);
    if (from === -1) return;
    const [f] = s.files.splice(from, 1);
    s.files.splice(clamp(toIndex, 0, s.files.length), 0, f);
  });
}

/** Take over fresh details from Commons (URLs, licence, coordinates) without touching marks. */
export function refreshFileDetails(fresh: Map<string, FileRef>, stillMissing: string[]) {
  const set = store.set;
  if (!set) return;
  const status: Record<string, 'missing' | 'changed'> = {};
  for (const mid of stillMissing) status[mid] = 'missing';
  let changed = false;
  const next = set.files.map((f) => {
    const now = fresh.get(f.mid);
    if (!now) return f;
    // The file was overwritten after it was marked: the marks may no longer line up.
    if (f.sha1 && now.sha1 && f.sha1 !== now.sha1) status[f.mid] = 'changed';
    const merged: FileRef = {
      ...now,
      // Marks refer to the dimensions and version they were made on.
      width: f.width, height: f.height, sha1: f.sha1 ?? now.sha1, timestamp: f.timestamp ?? now.timestamp,
    };
    if (JSON.stringify(merged) !== JSON.stringify(f)) changed = true;
    return merged;
  });
  store.fileStatus = status;
  if (changed) {
    // Housekeeping, not a user edit: no undo step, and it must not look like an unsaved change.
    const wasInSync = !!store.remote && contentKey(set) === store.remote.savedKey;
    set.files = next;
    if (wasInSync && store.remote) store.remote.savedKey = contentKey(set);
    scheduleSave();
  }
}

/** Accept the current version of an overwritten file as the one the marks refer to. */
export function acceptFileVersion(mid: string, now: FileRef) {
  commit((s) => {
    const i = s.files.findIndex((f) => f.mid === mid);
    if (i !== -1) s.files.splice(i, 1, { ...now });
  });
  delete store.fileStatus[mid];
}

// ---- Spots ----------------------------------------------------------------------------

export const getSpot = (id: string | null | undefined): Spot | undefined =>
  id ? store.set?.spots.find((s) => s.id === id) : undefined;

/** The name a new spot gets ("Spot 3"). The app replaces this with one in the interface language. */
let spotName = (n: number) => `Spot ${n}`;
export function setSpotNamer(namer: (n: number) => string) {
  spotName = namer;
}

function freeSpotName(set: SpotSet): string {
  const used = new Set(set.spots.map((s) => s.label));
  let n = set.spots.length + 1;
  while (used.has(spotName(n))) n++;
  return spotName(n);
}

export function addSpot(init: Partial<Pick<Spot, 'label' | 'item' | 'geo' | 'note'>> = {}): Spot | null {
  const set = store.set;
  if (!set) return null;
  const label = init.label?.trim() || freeSpotName(set);
  const spot: Spot = { id: newId(8), label, color: nextColor(set.spots), marks: {} };
  if (init.item) spot.item = { ...init.item };
  if (init.geo) spot.geo = { ...init.geo };
  if (init.note) spot.note = init.note;
  commit((s) => { s.spots.push(spot); });
  return getSpot(spot.id) ?? null;
}

/** Start a new spot directly from a click on a photo: one undo step. */
export function addSpotAt(mid: string, mark: { x: number; y: number; r: number }): Spot | null {
  const set = store.set;
  if (!set) return null;
  const spot: Spot = {
    id: newId(8),
    label: freeSpotName(set),
    color: nextColor(set.spots),
    marks: { [mid]: { x: round6(clamp(mark.x, 0, 1)), y: round6(clamp(mark.y, 0, 1)), r: round6(clamp(mark.r, 0, 2)) } },
  };
  commit((s) => { s.spots.push(spot); });
  return getSpot(spot.id) ?? null;
}

export function updateSpot(id: string, patch: Partial<Omit<Spot, 'id' | 'marks'>>, mergeKey?: string) {
  commit((s) => {
    const spot = s.spots.find((x) => x.id === id);
    if (!spot) return;
    for (const [k, v] of Object.entries(patch) as [keyof typeof patch, any][]) {
      if (v === undefined || v === null || v === '') delete (spot as any)[k];
      else (spot as any)[k] = v;
    }
    if (!spot.label) spot.label = spotName(s.spots.indexOf(spot) + 1);
  }, mergeKey ? `${mergeKey}:${id}` : undefined);
}

export function removeSpot(id: string) {
  commit((s) => { s.spots = s.spots.filter((x) => x.id !== id); });
}

export function moveSpot(id: string, toIndex: number) {
  commit((s) => {
    const from = s.spots.findIndex((x) => x.id === id);
    if (from === -1) return;
    const [spot] = s.spots.splice(from, 1);
    s.spots.splice(clamp(toIndex, 0, s.spots.length), 0, spot);
  });
}

/** Place, move, resize or clear (mark = null) a spot's mark on one file. */
export function setMark(spotId: string, mid: string, mark: Mark | null, mergeKey?: string) {
  commit((s) => {
    const spot = s.spots.find((x) => x.id === spotId);
    if (!spot) return;
    if (!mark) delete spot.marks[mid];
    else if (isPlaced(mark)) {
      spot.marks[mid] = { x: round6(clamp(mark.x, 0, 1)), y: round6(clamp(mark.y, 0, 1)), r: round6(clamp(mark.r, 0, 2)) };
    } else spot.marks[mid] = { absent: true };
  }, mergeKey ? `${mergeKey}:${spotId}:${mid}` : undefined);
}

// ---- Remote link ----------------------------------------------------------------------

export function setRemote(remote: RemoteLink | null) {
  store.remote = remote;
  persistNow();
}

/** Mark the current content as being in sync with the given revision. */
export function markSynced(pageTitle: string, revid: number, owner: string, savedAt = nowIso()) {
  if (!store.set) return;
  setRemote({ pageTitle, revid, owner, savedAt, savedKey: contentKey(store.set) });
}

// ---- Start-up -------------------------------------------------------------------------

export function initStore() {
  loadIndex();
  window.addEventListener('beforeunload', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  // Another tab changed the list of sets, or the set that is open here: keep up with it.
  window.addEventListener('storage', (ev) => {
    if (ev.key === INDEX_KEY) loadIndex();
    else if (store.set && ev.key === setKey(store.set.id)) followOtherTab();
  });
}
