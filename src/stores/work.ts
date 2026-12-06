/**
 * The work in hand: for one Wikidata item, what the user decided per photo —
 * the area the item is in (which can be the whole photo), or that it is not
 * in the photo at all. It is kept in this browser, per item, until it is
 * saved to Commons or exported; there is nothing else to keep.
 */
import { computed, reactive } from 'vue';
import type { LatLon } from '@/lib/model';
import { toPct, type Region } from '@/lib/region';

const INDEX_KEY = 'samespot:items';
const workKey = (id: string) => `samespot:work:${id}`;
const ITEM_ID = /^Q[1-9]\d*$/;
const MEDIA_ID = /^M[1-9]\d*$/;
const UNDO_STEPS = 200;

export interface Decision {
  /** The file's title, for exports and for the list of what is to be saved. */
  title: string;
  /** The size of the original, for exports in pixels. */
  width: number;
  height: number;
  /** The area the item is in. */
  region?: Region;
  /** The item is not in this photo. */
  none?: true;
  /** When it was decided (epoch ms). */
  at: number;
  /** The area as it was saved to Commons from here: a P2677 value. */
  saved?: string;
}

/** An item that has work in this browser, for the list on the start page. */
export interface WorkSummary {
  id: string;
  label: string;
  description?: string;
  /** When it was last worked on (epoch ms). */
  touched: number;
  toSave: number;
  saved: number;
  none: number;
}

export interface FileLike {
  mid: string;
  title: string;
  width: number;
  height: number;
}

export const work = reactive({
  /** The item being worked on, or '' when none is open. */
  id: '',
  label: '',
  description: '',
  files: {} as Record<string, Decision>,
  /** A place the user chose to look around, for an item that has no coordinates of its own. */
  place: null as LatLon | null,
  /** The browser refused to store the last change. */
  storageError: false,
  undoSteps: 0,
});

export const recent = reactive({ list: [] as WorkSummary[] });

let undoStack: Array<{ mid: string; before: Decision | undefined }> = [];

/** An area still to be saved: decided here, and not saved from here as it is now. */
export const needsSaving = (d: Decision | undefined): d is Decision & { region: Region } =>
  !!d?.region && d.saved !== toPct(d.region);

export const counts = computed(() => {
  let toSave = 0;
  let saved = 0;
  let none = 0;
  for (const d of Object.values(work.files)) {
    if (d.none) none++;
    else if (needsSaving(d)) toSave++;
    else if (d.region) saved++;
  }
  return { toSave, saved, none };
});

// ---- Reading what the browser kept -----------------------------------------------------------------
const num = (v: unknown, lo: number, hi: number): number | null =>
  (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null);

function readRegion(raw: any): Region | undefined {
  const x = num(raw?.x, 0, 1);
  const y = num(raw?.y, 0, 1);
  const w = num(raw?.w, 0, 1);
  const h = num(raw?.h, 0, 1);
  if (x === null || y === null || w === null || h === null) return undefined;
  // What reaches past the image is cut off there; what is left has to be an area.
  const region = { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
  return region.w > 0 && region.h > 0 ? region : undefined;
}

function readDecision(raw: any): Decision | null {
  if (!raw || typeof raw !== 'object' || typeof raw.title !== 'string') return null;
  const region = readRegion(raw.region);
  if (!region && raw.none !== true) return null;
  const d: Decision = {
    title: raw.title.slice(0, 300),
    width: num(raw.width, 1, 1e6) ?? 0,
    height: num(raw.height, 1, 1e6) ?? 0,
    at: num(raw.at, 0, 1e15) ?? 0,
  };
  if (region) d.region = region;
  else d.none = true;
  if (typeof raw.saved === 'string' && raw.saved.length < 80) d.saved = raw.saved;
  return d;
}

function readPlace(raw: any): LatLon | null {
  const lat = num(raw?.lat, -90, 90);
  const lon = num(raw?.lon, -180, 180);
  return lat === null || lon === null ? null : { lat, lon };
}

function summaryOf(): WorkSummary {
  const { toSave, saved, none } = counts.value;
  return {
    id: work.id,
    label: work.label || work.id,
    ...(work.description ? { description: work.description } : {}),
    touched: Date.now(),
    toSave,
    saved,
    none,
  };
}

function readIndex(): WorkSummary[] {
  try {
    const raw = JSON.parse(localStorage.getItem(INDEX_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    const out: WorkSummary[] = [];
    for (const r of raw) {
      if (typeof r?.id !== 'string' || !ITEM_ID.test(r.id)) continue;
      out.push({
        id: r.id,
        label: typeof r.label === 'string' ? r.label.slice(0, 200) : r.id,
        ...(typeof r.description === 'string' ? { description: r.description.slice(0, 300) } : {}),
        touched: num(r.touched, 0, 1e15) ?? 0,
        toSave: num(r.toSave, 0, 1e7) ?? 0,
        saved: num(r.saved, 0, 1e7) ?? 0,
        none: num(r.none, 0, 1e7) ?? 0,
      });
    }
    return out.sort((a, b) => b.touched - a.touched);
  } catch {
    return [];
  }
}

// ---- Writing it -----------------------------------------------------------------------------------
/** Anything worth keeping: a decision, or a place that was chosen. */
const hasContent = () => Object.keys(work.files).length > 0 || !!work.place;

function persist() {
  if (!work.id) return;
  try {
    const others = readIndex().filter((s) => s.id !== work.id);
    if (hasContent()) {
      localStorage.setItem(workKey(work.id), JSON.stringify({
        v: 1,
        id: work.id,
        label: work.label,
        description: work.description,
        files: work.files,
        ...(work.place ? { place: work.place } : {}),
      }));
      recent.list = [summaryOf(), ...others];
    } else {
      localStorage.removeItem(workKey(work.id));
      recent.list = others;
    }
    localStorage.setItem(INDEX_KEY, JSON.stringify(recent.list));
    work.storageError = false;
  } catch {
    work.storageError = true;
  }
}

function load(id: string) {
  work.files = {};
  work.place = null;
  try {
    const raw = JSON.parse(localStorage.getItem(workKey(id)) || 'null');
    if (!raw || typeof raw !== 'object') return;
    if (typeof raw.label === 'string' && !work.label) work.label = raw.label.slice(0, 200);
    if (typeof raw.description === 'string' && !work.description) work.description = raw.description.slice(0, 300);
    const files: Record<string, Decision> = {};
    for (const [mid, d] of Object.entries(raw.files ?? {})) {
      const decision = MEDIA_ID.test(mid) ? readDecision(d) : null;
      if (decision) files[mid] = decision;
    }
    work.files = files;
    work.place = readPlace(raw.place);
  } catch { /* nothing kept, or not readable: start empty */ }
}

// ---- What the rest of the tool calls -----------------------------------------------------------------

/** Start up: the list of items with work, and following what another tab of the tool does. */
export function initWork() {
  recent.list = readIndex();
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === INDEX_KEY || e.key === null) recent.list = readIndex();
    if (work.id && (e.key === workKey(work.id) || e.key === null)) {
      load(work.id);
      undoStack = [];
      work.undoSteps = 0;
    }
  });
}

/** Open the work on an item (empty when there is none yet). */
export function openWork(id: string) {
  if (!ITEM_ID.test(id)) return false;
  work.id = id;
  const known = recent.list.find((s) => s.id === id);
  work.label = known?.label && known.label !== id ? known.label : '';
  work.description = known?.description ?? '';
  work.storageError = false;
  undoStack = [];
  work.undoSteps = 0;
  load(id);
  return true;
}

export function closeWork() {
  work.id = '';
  work.label = '';
  work.description = '';
  work.files = {};
  work.place = null;
  undoStack = [];
  work.undoSteps = 0;
}

/** What the item is called, once Wikidata has said so. */
export function nameWork(label: string, description = '') {
  if (!work.id || (work.label === label && work.description === description)) return;
  work.label = label;
  work.description = description;
  if (hasContent()) persist();
}

function remember(mid: string) {
  undoStack.push({ mid, before: work.files[mid] ? { ...work.files[mid] } : undefined });
  if (undoStack.length > UNDO_STEPS) undoStack.shift();
  work.undoSteps = undoStack.length;
}

/**
 * Decide about a photo: the area the item is in, 'none' for "not in this
 * photo", or null to take the decision back.
 */
export function decide(file: FileLike, what: Region | 'none' | null) {
  if (!work.id || !MEDIA_ID.test(file.mid)) return;
  const before = work.files[file.mid];
  remember(file.mid);
  if (what === null) {
    delete work.files[file.mid];
  } else {
    const d: Decision = { title: file.title, width: file.width, height: file.height, at: Date.now() };
    if (what === 'none') d.none = true;
    else d.region = { x: what.x, y: what.y, w: what.w, h: what.h };
    // What was saved from here stays known: drawing the same area again is not a new change.
    if (before?.saved) d.saved = before.saved;
    work.files[file.mid] = d;
  }
  persist();
}

/** Take back the last decision. */
export function undo(): string | null {
  const step = undoStack.pop();
  work.undoSteps = undoStack.length;
  if (!step) return null;
  if (step.before) work.files[step.mid] = step.before;
  else delete work.files[step.mid];
  persist();
  return step.mid;
}

/** An area was saved to Commons (or Commons turned out to have it already). */
export function markSaved(mid: string, value: string) {
  const d = work.files[mid];
  if (!d) return;
  d.saved = value;
  persist();
}

/** The place to look around, for an item without coordinates; null to forget it. */
export function setPlace(place: LatLon | null) {
  if (!work.id) return;
  work.place = place ? { lat: place.lat, lon: place.lon } : null;
  persist();
}

/** Forget the work on an item altogether. */
export function removeWork(id: string) {
  try {
    localStorage.removeItem(workKey(id));
    recent.list = readIndex().filter((s) => s.id !== id);
    localStorage.setItem(INDEX_KEY, JSON.stringify(recent.list));
  } catch { /* storage unavailable: nothing was kept anyway */ }
  if (work.id === id) {
    work.files = {};
    work.place = null;
    undoStack = [];
    work.undoSteps = 0;
  }
}
