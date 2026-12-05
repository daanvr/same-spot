/**
 * Which photos may show the item, and how likely that is.
 *
 * Photos come from several sides: files that already say they depict the
 * item, files whose subject or camera is located near it, files whose camera
 * looked its way, files in a category, and files a photographer took around
 * the same time as one that shows it. Every side gives a reason; a photo's
 * reasons together give its chance, and the list goes by that: the likely
 * ones first.
 *
 * The numbers are not measured probabilities. They put the sides in an order
 * that holds in practice: stated outright, then the subject right there, then
 * in view, in the category, taken alongside, and last a camera that merely
 * stood nearby.
 */
import type { LatLon } from './model';
import { distanceM } from './geo';
import { bearing, inSight, sightChance, sightOf, type SightOptions } from './sight';

export type Reason =
  /** The file says it depicts the item. */
  | { kind: 'depicts' }
  /** Its subject is located this many metres from the item. */
  | { kind: 'object'; distance: number }
  /** Its camera stood this many metres from the item. */
  | { kind: 'camera'; distance: number }
  /** Its camera looked the item's way: so far off the middle of the view (degrees), from so far (metres). */
  | { kind: 'sight'; distance: number; off: number; by: 'object' | 'heading'; chance: number }
  /** It is in this category. */
  | { kind: 'category'; category: string }
  /** The same uploader's file, so many uploads (and perhaps minutes) from one that shows the item. */
  | { kind: 'neighbour'; steps: number; minutes?: number };

export interface Located {
  mid: string;
  title: string;
  camera?: LatLon;
  object?: LatLon;
}

export interface Candidate {
  mid: string;
  title: string;
  /** From 0 to 1: how likely the item is in the photo. */
  chance: number;
  /** Why it is offered, the strongest reason first. */
  reasons: Reason[];
  /** Where it is on the map: its subject if that is known, else its camera. */
  at?: LatLon;
  by?: 'object' | 'camera';
  /** Metres from the item to that position. */
  distance?: number;
}

export interface Sources {
  depicts: boolean;
  near: boolean;
  sight: boolean;
  category: boolean;
  neighbours: boolean;
}

export interface RankInput {
  /** Where the item is; without it the two sides that go by location give nothing. */
  place: LatLon | null;
  /** "Near": within this many metres of the item. */
  radius: number;
  /** "In view": cameras up to this far away. */
  reach: number;
  use: Sources;
  /** Files that say they depict the item: M-id to title. */
  depicts: ReadonlyMap<string, string>;
  /** Files with a location around the item. */
  located: readonly Located[];
  /** The direction a camera looked, in degrees, where a file says so. */
  headings: ReadonlyMap<string, number>;
  category: ReadonlyMap<string, { title: string; category: string }>;
  neighbours: ReadonlyMap<string, { title: string; steps: number; minutes?: number }>;
  sight?: SightOptions;
  /**
   * The order in which the files were found. Among photos that are equally
   * likely it decides, so that a list that is still growing does not reshuffle
   * what is already on screen.
   */
  order?: ReadonlyMap<string, number>;
}

/** A subject this far from the camera or less says nothing about the direction of the view. */
const TOO_CLOSE_TO_AIM = 3;

/** How much one reason counts, from 0 to 1. */
export function reasonChance(reason: Reason, radius: number): number {
  switch (reason.kind) {
    case 'depicts':
      return 1;
    case 'object':
      // Right there: almost certain. At the edge of the circle: still likely.
      return 0.95 - 0.35 * Math.min(1, reason.distance / Math.max(1, radius));
    case 'sight':
      return 0.85 * reason.chance;
    case 'category':
      return 0.7;
    case 'neighbour':
      return reason.minutes !== undefined ? 0.6 * Math.exp(-reason.minutes / 10) : 0.5 / Math.max(1, reason.steps);
    case 'camera':
      // A camera right next to it looks at it, or away from it: who knows.
      return 0.45 / (1 + reason.distance / 100);
  }
}

/** Several reasons together: each takes away part of the doubt the others leave. */
export const combined = (chances: number[]) => 1 - chances.reduce((doubt, p) => doubt * (1 - Math.min(1, Math.max(0, p))), 1);

/** The photos that may show the item, the likely ones first. */
export function rank(input: RankInput): Candidate[] {
  const { place, radius, reach, use } = input;
  const found = new Map<string, Candidate>();
  const get = (mid: string, title: string): Candidate => {
    let c = found.get(mid);
    if (!c) found.set(mid, (c = { mid, title, chance: 0, reasons: [] }));
    return c;
  };

  if (use.depicts) for (const [mid, title] of input.depicts) get(mid, title).reasons.push({ kind: 'depicts' });

  if (place && (use.near || use.sight)) {
    for (const f of input.located) {
      const reasons: Reason[] = [];
      const toObject = f.object ? distanceM(f.object, place) : Infinity;
      const toCamera = f.camera ? distanceM(f.camera, place) : Infinity;
      if (use.near) {
        if (toObject <= radius) reasons.push({ kind: 'object', distance: toObject });
        else if (toCamera <= radius) reasons.push({ kind: 'camera', distance: toCamera });
      }
      if (use.sight && f.camera && toCamera <= reach && toObject > radius) {
        // The direction: what the file says, else from the camera to its subject.
        const stated = input.headings.get(f.mid);
        const aimed = f.object && distanceM(f.camera, f.object) > TOO_CLOSE_TO_AIM ? bearing(f.camera, f.object) : undefined;
        const heading = stated ?? aimed;
        if (heading !== undefined) {
          const sight = sightOf(f.camera, heading, place);
          if (inSight(sight, input.sight)) {
            reasons.push({ kind: 'sight', distance: sight.distance, off: sight.off, by: stated !== undefined ? 'heading' : 'object', chance: sightChance(sight, input.sight) });
          }
        }
      }
      if (!reasons.length) continue;
      const c = get(f.mid, f.title);
      c.reasons.push(...reasons);
      if (f.object) {
        c.at = f.object;
        c.by = 'object';
        c.distance = toObject;
      } else if (f.camera) {
        c.at = f.camera;
        c.by = 'camera';
        c.distance = toCamera;
      }
    }
  }

  if (use.category) for (const [mid, hit] of input.category) get(mid, hit.title).reasons.push({ kind: 'category', category: hit.category });
  if (use.neighbours) {
    for (const [mid, hit] of input.neighbours) {
      get(mid, hit.title).reasons.push({ kind: 'neighbour', steps: hit.steps, ...(hit.minutes !== undefined ? { minutes: hit.minutes } : {}) });
    }
  }

  const out = [...found.values()];
  for (const c of out) {
    c.reasons.sort((a, b) => reasonChance(b, radius) - reasonChance(a, radius));
    c.chance = combined(c.reasons.map((r) => reasonChance(r, radius)));
  }
  const seen = (mid: string) => input.order?.get(mid) ?? Infinity;
  // Infinity minus Infinity is no number, and a sort that is told so loses its way.
  const diff = (x: number, y: number) => (x === y ? 0 : x - y);
  return out.sort((a, b) =>
    b.chance - a.chance
    || diff(seen(a.mid), seen(b.mid))
    || diff(a.distance ?? Infinity, b.distance ?? Infinity)
    || a.title.localeCompare(b.title, undefined, { numeric: true }));
}
