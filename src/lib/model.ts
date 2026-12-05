/**
 * The Same Spot data model.
 *
 * A *set* is a handful of Commons files plus the *spots* marked on them. One
 * spot is one real-world place — a crack in a wall, a window, a whole building
 * — and carries, per file, the position where that place shows up.
 *
 * Positions are stored as fractions of the original image (x of its width, y of
 * its height, radius of its WIDTH), never thumbnail pixels: they stay valid at
 * every zoom level and survive a re-upload at another resolution. The file's
 * dimensions and sha1 at marking time are kept alongside, so pixel values can
 * be derived and an overwritten file can be detected.
 */

export const SCHEMA = 'same-spot/1';

export interface LatLon {
  lat: number;
  lon: number;
}

export interface FileRef {
  /** MediaInfo entity id: "M" + page id. Stable across file renames. */
  mid: string;
  /** Full page title, "File:Example.jpg". */
  title: string;
  /** Dimensions of the original the marks refer to. */
  width: number;
  height: number;
  mime: string;
  /** Identifies the file version that was marked (files can be overwritten). */
  sha1?: string;
  timestamp?: string;
  /** URL of the original file. */
  url: string;
  /** A thumbnail URL at one of the standard widths; other widths are derived. */
  thumb: string;
  artist?: string;
  license?: string;
  date?: string;
  /** Camera position recorded on Commons, if any. */
  camera?: LatLon | null;
  /** Object position recorded on Commons, if any. */
  object?: LatLon | null;
}

/** The spot is visible in the file at (x, y), covering roughly radius r. */
export interface PlacedMark {
  /** Fraction of the image width, 0–1. */
  x: number;
  /** Fraction of the image height, 0–1. */
  y: number;
  /** Radius as a fraction of the image WIDTH. 0 = an exact point. */
  r: number;
}

/** The spot was checked and is not visible in this file. */
export interface AbsentMark {
  absent: true;
}

export type Mark = PlacedMark | AbsentMark;

export interface SpotItem {
  /** Wikidata item id, "Q42". */
  id: string;
  label?: string;
  description?: string;
}

export interface SpotGeo {
  lat: number;
  lon: number;
  /** Radius in metres: how coarse the location is. 0 = an exact point. */
  radius: number;
}

export interface Spot {
  id: string;
  label: string;
  note?: string;
  /** Display colour, "#rrggbb". */
  color: string;
  item?: SpotItem;
  geo?: SpotGeo;
  /** Keyed by FileRef.mid. A missing key means "not placed yet". */
  marks: Record<string, Mark>;
}

export interface SpotSet {
  schema: typeof SCHEMA;
  id: string;
  title: string;
  description?: string;
  files: FileRef[];
  spots: Spot[];
  created: string;
  modified: string;
}

export type MarkStatus = 'placed' | 'absent' | 'todo';

export const isPlaced = (m: Mark | undefined | null): m is PlacedMark =>
  !!m && !('absent' in m) && Number.isFinite((m as PlacedMark).x);

export const isAbsent = (m: Mark | undefined | null): m is AbsentMark => !!m && 'absent' in m;

export const markStatus = (m: Mark | undefined | null): MarkStatus =>
  isPlaced(m) ? 'placed' : isAbsent(m) ? 'absent' : 'todo';

/** High-contrast categorical colours that hold up on top of photographs. */
export const SPOT_COLORS = [
  '#ff3366', '#00b3ff', '#ffb300', '#2fd27a', '#b46bff',
  '#ff7a1a', '#00d6c9', '#f255e3', '#c6e60f', '#7f95ff',
] as const;

export function newId(length = 10): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

export const nowIso = () => new Date().toISOString();

export function createSet(title: string): SpotSet {
  const now = nowIso();
  return { schema: SCHEMA, id: newId(), title, files: [], spots: [], created: now, modified: now };
}

export function nextColor(spots: Spot[]): string {
  const used = new Map<string, number>();
  for (const s of spots) used.set(s.color, (used.get(s.color) || 0) + 1);
  let best: string = SPOT_COLORS[0];
  let bestCount = Infinity;
  for (const c of SPOT_COLORS) {
    const n = used.get(c) || 0;
    if (n < bestCount) { best = c; bestCount = n; }
  }
  return best;
}

export interface SpotProgress {
  placed: number;
  absent: number;
  todo: number;
  total: number;
  /** Every file is either marked or explicitly "not visible". */
  complete: boolean;
}

export function spotProgress(spot: Spot, files: FileRef[]): SpotProgress {
  let placed = 0;
  let absent = 0;
  for (const f of files) {
    const m = spot.marks[f.mid];
    if (isPlaced(m)) placed++;
    else if (isAbsent(m)) absent++;
  }
  const total = files.length;
  const todo = total - placed - absent;
  return { placed, absent, todo, total, complete: total > 0 && todo === 0 };
}

export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Pixel position of a mark on the original file. */
export function markPixels(mark: PlacedMark, file: Pick<FileRef, 'width' | 'height'>) {
  return {
    x: Math.round(mark.x * file.width),
    y: Math.round(mark.y * file.height),
    r: Math.round(mark.r * file.width),
  };
}

/**
 * The mark as a IIIF-style region, the value format of Wikidata property
 * P2677 ("relative position within image"): pct:x,y,w,h in percent.
 */
export function markRegion(mark: PlacedMark, file: Pick<FileRef, 'width' | 'height'>): string {
  const rx = Math.max(mark.r, 0.004);
  const ry = rx * (file.width / file.height);
  const x0 = clamp(mark.x - rx, 0, 1);
  const y0 = clamp(mark.y - ry, 0, 1);
  const x1 = clamp(mark.x + rx, 0, 1);
  const y1 = clamp(mark.y + ry, 0, 1);
  const pct = (n: number) => String(Math.round(n * 10000) / 100);
  return `pct:${pct(x0)},${pct(y0)},${pct(x1 - x0)},${pct(y1 - y0)}`;
}

export function slugify(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

/** Page-name part for saving a set on the wiki: readable, unique, title-safe. */
export function setSlug(set: Pick<SpotSet, 'id' | 'title'>): string {
  const base = slugify(set.title);
  return base ? `${base}-${set.id.slice(0, 6)}` : set.id;
}

// ---------------------------------------------------------------------------
// Validation. Sets come from localStorage, imported files and wiki pages
// anyone can edit — nothing in them is trusted.
// ---------------------------------------------------------------------------

export class InvalidSetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidSetError';
  }
}

const str = (v: unknown, max = 500): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

function latLon(v: any): LatLon | null {
  const lat = num(v?.lat);
  const lon = num(v?.lon);
  if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: round6(lat), lon: round6(lon) };
}

/**
 * https URL on one of the allowed media hosts, or ''. The campaign tags the
 * API appends to image URLs ("utm_…") are dropped: they are not part of the address.
 */
export function safeMediaUrl(v: unknown, hosts: readonly string[]): string {
  if (typeof v !== 'string') return '';
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || !hosts.includes(u.hostname)) return '';
    for (const key of [...u.searchParams.keys()]) if (key.startsWith('utm_')) u.searchParams.delete(key);
    u.hash = '';
    return u.href;
  } catch {
    return '';
  }
}

function normalizeFile(raw: any, hosts: readonly string[]): FileRef | null {
  const mid = str(raw?.mid, 20);
  const title = str(raw?.title, 300);
  const width = num(raw?.width);
  const height = num(raw?.height);
  if (!mid || !/^M[1-9]\d*$/.test(mid) || !title || !/^File:.+/.test(title) || !width || !height || width < 1 || height < 1) {
    return null;
  }
  const file: FileRef = {
    mid,
    title,
    width: Math.round(width),
    height: Math.round(height),
    mime: str(raw.mime, 80) || 'image/jpeg',
    url: safeMediaUrl(raw.url, hosts),
    thumb: safeMediaUrl(raw.thumb, hosts),
  };
  const sha1 = str(raw.sha1, 64);
  if (sha1 && /^[0-9a-f]+$/i.test(sha1)) file.sha1 = sha1;
  for (const k of ['timestamp', 'artist', 'license', 'date'] as const) {
    const v = str(raw[k], 200);
    if (v) file[k] = v;
  }
  const camera = latLon(raw.camera);
  if (camera) file.camera = camera;
  const object = latLon(raw.object);
  if (object) file.object = object;
  return file;
}

function normalizeMark(raw: any): Mark | null {
  if (raw?.absent === true) return { absent: true };
  const x = num(raw?.x);
  const y = num(raw?.y);
  const r = num(raw?.r) ?? 0;
  if (x === undefined || y === undefined || x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x: round6(x), y: round6(y), r: round6(clamp(r, 0, 2)) };
}

function normalizeSpot(raw: any, mids: Set<string>, index: number, usedIds: Set<string>): Spot | null {
  if (!raw || typeof raw !== 'object') return null;
  let id = str(raw.id, 40) || newId();
  if (usedIds.has(id)) id = newId();
  usedIds.add(id);
  const color = str(raw.color, 9);
  const spot: Spot = {
    id,
    label: str(raw.label, 200) || `Spot ${index + 1}`,
    color: color && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : SPOT_COLORS[index % SPOT_COLORS.length],
    marks: {},
  };
  const note = str(raw.note, 2000);
  if (note) spot.note = note;
  const itemId = str(raw.item?.id, 20);
  if (itemId && /^Q[1-9]\d*$/.test(itemId)) {
    spot.item = { id: itemId };
    const label = str(raw.item.label, 250);
    const description = str(raw.item.description, 500);
    if (label) spot.item.label = label;
    if (description) spot.item.description = description;
  }
  const geo = latLon(raw.geo);
  if (geo) spot.geo = { ...geo, radius: Math.round(clamp(num(raw.geo.radius) ?? 0, 0, 1_000_000) * 10) / 10 };
  if (raw.marks && typeof raw.marks === 'object') {
    for (const [mid, m] of Object.entries(raw.marks)) {
      if (!mids.has(mid)) continue;
      const mark = normalizeMark(m);
      if (mark) spot.marks[mid] = mark;
    }
  }
  return spot;
}

/**
 * Turn untrusted JSON into a valid SpotSet (or throw InvalidSetError).
 * Unknown fields are dropped, numbers are range-checked, media URLs are
 * restricted to Wikimedia's upload hosts.
 */
export function normalizeSet(raw: unknown, hosts: readonly string[]): SpotSet {
  const r = raw as any;
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new InvalidSetError('not-an-object');
  if (typeof r.schema !== 'string' || !r.schema.startsWith('same-spot/')) throw new InvalidSetError('not-a-set');
  const major = Number(r.schema.split('/')[1]);
  if (!Number.isFinite(major) || major > 1) throw new InvalidSetError('newer-schema');

  const files: FileRef[] = [];
  const mids = new Set<string>();
  for (const f of Array.isArray(r.files) ? r.files : []) {
    const file = normalizeFile(f, hosts);
    if (file && !mids.has(file.mid)) {
      mids.add(file.mid);
      files.push(file);
    }
  }
  const spots: Spot[] = [];
  const usedIds = new Set<string>();
  for (const s of Array.isArray(r.spots) ? r.spots : []) {
    const spot = normalizeSpot(s, mids, spots.length, usedIds);
    if (spot) spots.push(spot);
  }
  const now = nowIso();
  const isoOr = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : now);
  const set: SpotSet = {
    schema: SCHEMA,
    id: str(r.id, 40)?.replace(/[^a-z0-9]/gi, '') || newId(),
    title: str(r.title, 200) || 'Untitled set',
    files,
    spots,
    created: isoOr(r.created),
    modified: isoOr(r.modified),
  };
  const description = str(r.description, 2000);
  if (description) set.description = description;
  return set;
}

/** 53-bit string hash (cyrb53): plenty to tell two versions of a set apart. */
function hash53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The same value with object keys in a fixed order, so that equal content serialises equally. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonical(v);
    }
    return out;
  }
  return value;
}

/**
 * Short fingerprint of a set's content, for "has this changed?" comparisons.
 * The modification time is left out (only what was marked counts), and so is
 * the order in which fields happen to have been added.
 */
export function contentKey(set: SpotSet): string {
  const { modified: _modified, ...rest } = set;
  const json = JSON.stringify(canonical(rest));
  return `${json.length.toString(36)}-${hash53(json)}`;
}
