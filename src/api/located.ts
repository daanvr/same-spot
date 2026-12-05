/**
 * Finding files on Commons by where they are on the map.
 *
 * Commons can hold two positions for a file: where the camera stood and where
 * the subject is (see `coordsOf`). Its location search (the GeoData
 * extension's list=geosearch) finds files by either, one box of latitudes and
 * longitudes at a time, and gives at most 500 files per box: the ones nearest
 * to the middle. It has no "next page". So a box that comes back full is cut
 * into four and asked again, until every box is complete or the budget is
 * spent; the answer says whether it is complete.
 *
 * What the server does was tried on Commons itself in December 2026:
 * - a box of 1 km in the centre of Utrecht gives exactly 500 pages, also when
 *   some pages have both positions inside it;
 * - with prop=coordinates the 500 pages need a second request for the last
 *   coordinates (`queryBatch` follows it);
 * - a box under 100 m² or over 400 km² is refused with the code "toobig";
 * - now and then the search answers "cirrussearch-too-busy-error"; a second
 *   try a moment later works, though not always the second or the third.
 *
 * The search is slow in a busy place (two requests a box, one box at a time,
 * as Wikimedia asks of its API's users), so answers are kept for a while: a
 * box that was just asked is not asked again.
 */
import { config } from '../config';
import { ApiError, queryBatch, sleep, type QueryPage, type RequestOptions } from './http';
import { coordsOf } from './commons';
import type { LatLon } from '../lib/model';
import {
  boundsOf, boxAreaM2, boxHeightM, boxWidthM, centerOf, contains, padBox, serverBoxes, splitBox, tiles, touches,
  type Area, type Box,
} from '../lib/area';
import { distanceM } from '../lib/geo';

/** A file and the positions Commons has for it. */
export interface LocatedFile {
  mid: string;
  title: string;
  camera?: LatLon;
  object?: LatLon;
}

/**
 * Which position decides whether a file is in the area:
 * - `best`: where the subject is, and for files that do not say, where the camera stood;
 * - `object`: only where the subject is;
 * - `camera`: only where the camera stood.
 */
export type LocationMode = 'best' | 'object' | 'camera';

/** A file that is in the area, with the position that put it there. */
export interface Candidate {
  mid: string;
  title: string;
  at: LatLon;
  by: 'object' | 'camera';
  /** Metres from the middle of the area. */
  distance: number;
}

/** The files that share one dot on the map. */
export interface PickedPlace {
  at: LatLon;
  mids: string[];
}

export interface LocateProgress {
  files: LocatedFile[];
  /** Boxes asked so far, and boxes still waiting. */
  asked: number;
  waiting: number;
}

export interface LocatedResult {
  files: LocatedFile[];
  /** False when there are files in the area that were not fetched. */
  complete: boolean;
  /**
   * Why not: the budget of boxes or files ran out, one small place holds more
   * files than a box gives, or the search was too busy to answer for part of
   * the area.
   */
  stopped?: 'budget' | 'crowded' | 'busy';
  /** Boxes asked. */
  asked: number;
}

export interface LocateOptions extends RequestOptions {
  onProgress?: (progress: LocateProgress) => void;
  maxBoxes?: number;
  maxFiles?: number;
}

/** The most files the server gives for one box. */
export const BOX_LIMIT = 500;
/** A box that gives this many is taken to be cut off: a little under the limit, to be on the safe side. */
const BOX_FULL = BOX_LIMIT - 10;
/** The server refuses boxes under 100 m²: a box is at least this wide and high, in metres. */
const MIN_BOX_SIDE = 25;
/** The server refuses boxes over 400 km²: larger ones are cut into tiles of at most this, in m². */
const MAX_BOX_AREA = 200e6;
/** A full box no larger than this is not cut again: that many photos are at one place. */
const MIN_SPLIT_SIDE = 40;
/** A refused box is cut up only when it can really have been too large. */
const TOO_BIG_SPLIT_AREA = 1e6;

/** Raster and vector images, by file name: what the tool can mark. */
const PICTURE = /\.(?:jpe?g|png|gif|tiff?|webp|svg|xcf)$/i;

const tooBusy = (err: unknown) => err instanceof ApiError && /too-busy/.test(err.code);
/** How long to wait before each new try when the search says it is too busy, in ms. */
const BUSY_WAITS = [1000, 2000, 4000, 8000];

/** What one box gave: its pictures with their positions, and whether there may be more than these. */
interface Answer {
  at: number;
  files: LocatedFile[];
  full: boolean;
}
/** Answers are kept this long, and at most this many of them. */
const KEEP_MS = 10 * 60_000;
const KEEP_MAX = 150;
const answers = new Map<string, Answer>();

/** Forget the answers kept in memory. */
export function forgetLocated() {
  answers.clear();
}

/** The pictures of one box, from memory or from the server. */
async function askBox(box: Box, opts: RequestOptions): Promise<Answer> {
  const n = (v: number) => v.toFixed(6);
  const bbox = `${n(box.north)}|${n(box.west)}|${n(box.south)}|${n(box.east)}`;
  const kept = answers.get(bbox);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept;
  for (let attempt = 0; ; attempt++) {
    try {
      const batch = await queryBatch(config.commonsApi, {
        generator: 'geosearch',
        ggsbbox: bbox,
        ggsnamespace: 6,
        ggslimit: BOX_LIMIT,
        ggsprimary: 'all',
        prop: 'coordinates',
        coprimary: 'all',
        coprop: 'type',
        colimit: 'max',
      }, undefined, opts);
      const files: LocatedFile[] = [];
      for (const page of batch.pages as QueryPage[]) {
        if (!page.pageid || page.ns !== 6 || !PICTURE.test(page.title)) continue;
        const { camera, object } = coordsOf(page);
        if (!camera && !object) continue;
        files.push({ mid: `M${page.pageid}`, title: page.title, ...(camera ? { camera } : {}), ...(object ? { object } : {}) });
      }
      const answer: Answer = { at: Date.now(), files, full: batch.pages.length >= BOX_FULL };
      answers.delete(bbox);
      answers.set(bbox, answer);
      for (const oldest of answers.keys()) {
        if (answers.size <= KEEP_MAX) break;
        answers.delete(oldest);
      }
      return answer;
    } catch (err) {
      if (!tooBusy(err) || attempt >= BUSY_WAITS.length) throw err;
      await sleep(BUSY_WAITS[attempt], opts.signal);
    }
  }
}

/**
 * Every picture on Commons that has a position in the box around an area,
 * with all its positions. Use `selectLocated` to keep the ones that are
 * really inside the area.
 */
export async function locatedFiles(area: Area, opts: LocateOptions = {}): Promise<LocatedResult> {
  const { onProgress, maxBoxes = config.locateMaxBoxes, maxFiles = config.locateMaxFiles, ...request } = opts;
  const middle = centerOf(area);
  const boxMiddle = (b: Box): LatLon => ({ lat: (b.north + b.south) / 2, lon: (b.west + b.east) / 2 });
  const queue = tiles(padBox(boundsOf(area), MIN_BOX_SIDE), MAX_BOX_AREA)
    .filter((b) => touches(area, b))
    // From the middle outwards: what is nearest comes first.
    .sort((a, b) => distanceM(middle, boxMiddle(a)) - distanceM(middle, boxMiddle(b)));

  const found = new Map<string, LocatedFile>();
  let stopped: LocatedResult['stopped'];
  let asked = 0;

  while (queue.length) {
    if (request.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (asked >= maxBoxes || found.size >= maxFiles) {
      stopped = 'budget';
      break;
    }
    const box = queue.shift()!;
    const parts = () => splitBox(box).filter((b) => touches(area, b));
    asked++;
    let full = false;
    try {
      for (const part of serverBoxes(padBox(box, MIN_BOX_SIDE))) {
        const answer = await askBox(part, request);
        if (answer.full) full = true;
        for (const f of answer.files) {
          const file: LocatedFile = found.get(f.mid) ?? { mid: f.mid, title: f.title };
          if (f.camera) file.camera = f.camera;
          if (f.object) file.object = f.object;
          found.set(f.mid, file);
        }
      }
    } catch (err) {
      // Too large after all (the server measures a box its own way): ask for it in parts.
      if (err instanceof ApiError && err.code === 'toobig' && boxAreaM2(box) > TOO_BIG_SPLIT_AREA) {
        queue.push(...parts());
        continue;
      }
      // Too busy for too long: what came in before that is still worth having.
      if (tooBusy(err) && found.size) {
        stopped = 'busy';
        break;
      }
      throw err;
    }
    if (full) {
      if (Math.max(boxHeightM(box), boxWidthM(box)) > MIN_SPLIT_SIDE) queue.push(...parts());
      else stopped ??= 'crowded';
    }
    onProgress?.({ files: [...found.values()], asked, waiting: queue.length });
  }

  return { files: [...found.values()], complete: !stopped, ...(stopped ? { stopped } : {}), asked };
}

/**
 * The files that are inside an area, nearest to its middle first. `mode` says
 * which of a file's positions counts.
 */
export function selectLocated(files: LocatedFile[], area: Area, mode: LocationMode): Candidate[] {
  const middle = centerOf(area);
  const out: Candidate[] = [];
  for (const f of files) {
    const by: Candidate['by'] = mode === 'camera' ? 'camera' : mode === 'object' || f.object ? 'object' : 'camera';
    const at = by === 'object' ? f.object : f.camera;
    if (!at || !contains(area, at)) continue;
    out.push({ mid: f.mid, title: f.title, at, by, distance: distanceM(middle, at) });
  }
  return out.sort((a, b) => a.distance - b.distance || a.title.localeCompare(b.title, undefined, { numeric: true }));
}

/** An area as a short text: the same area always gives the same text. */
export function areaKey(area: Area): string {
  const n = (v: number) => v.toFixed(6);
  return area.kind === 'circle'
    ? `circle:${n(area.center.lat)},${n(area.center.lon)},${area.radius.toFixed(1)}`
    : `polygon:${area.points.map((p) => `${n(p.lat)},${n(p.lon)}`).join(';')}`;
}
