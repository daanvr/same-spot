/**
 * Which items do the photos around a place point at? A photo that says where
 * its subject is points at the item nearest to that position, when one is
 * close by. Each photo counts for one place only: where a building, a statue
 * in front of it and a plaque on its wall are all close to a photo's subject,
 * the photo says something about the nearest of them, not about all three.
 */
import { distanceM } from './geo';
import type { LatLon } from './model';

/** Items this close together stand on the same spot, as far as coordinates can tell: a photo points at all of them. */
const SAME_SPOT = 2;

/**
 * Per item, how many photos point at it; items no photo points at are left
 * out. `close` is how far, in metres, a photo's subject may be from an item
 * to say anything about it.
 */
export function photosPointingAt(
  items: ReadonlyArray<{ id: string; at: LatLon }>,
  subjects: readonly LatLon[],
  close: number,
): Record<string, number> {
  const count: Record<string, number> = {};
  for (const subject of subjects) {
    let nearest: { id: string; at: LatLon } | null = null;
    let least = Infinity;
    for (const item of items) {
      const d = distanceM(subject, item.at);
      if (d <= close && d < least) {
        nearest = item;
        least = d;
      }
    }
    if (!nearest) continue;
    for (const item of items) {
      if (item === nearest || distanceM(item.at, nearest.at) <= SAME_SPOT) count[item.id] = (count[item.id] ?? 0) + 1;
    }
  }
  return count;
}
