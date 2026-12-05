/**
 * Areas on the map: a circle around a point, or a polygon drawn corner by
 * corner. They say where to look for photos by their location on Commons.
 *
 * Everything here is plain arithmetic on latitudes and longitudes, good for
 * areas up to tens of kilometres. Longitudes are "unwrapped" around the area
 * itself, so an area that lies across the date line (179° and -179° are two
 * degrees apart) works like any other; boxes are wrapped again only when they
 * are sent to the server.
 */
import type { LatLon } from './model';
import { distanceM } from './geo';

export type Area =
  | { kind: 'circle'; center: LatLon; radius: number }
  | { kind: 'polygon'; points: LatLon[] };

/** What the next clicks on the map do: nothing, set the point of a circle, or add corners to a polygon. */
export type AreaTool = 'none' | 'point' | 'polygon';

/**
 * A box of latitudes and longitudes. West is never more than east; a box
 * across the date line has an edge beyond ±180 (see `serverBoxes`).
 */
export interface Box {
  north: number;
  south: number;
  west: number;
  east: number;
}

/** Metres in one degree of latitude. */
const M_PER_DEG = 111_195.08;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const clampLat = (lat: number) => Math.max(-90, Math.min(90, lat));

/** The longitude that means the same place, at most 180° away from `ref`. */
export const unwrap = (lon: number, ref: number) => ref + ((((lon - ref) % 360) + 540) % 360) - 180;

/** A polygon's corners as x (longitude, unwrapped around the first corner) and y (latitude). */
function corners(points: LatLon[]): Array<{ x: number; y: number }> {
  const ref = points[0]?.lon ?? 0;
  return points.map((p) => ({ x: unwrap(p.lon, ref), y: p.lat }));
}

/** Surface of a polygon in square metres (0 for fewer than three corners). */
export function polygonAreaM2(points: LatLon[]): number {
  if (points.length < 3) return 0;
  const c = corners(points);
  const midLat = c.reduce((sum, p) => sum + p.y, 0) / c.length;
  const kx = M_PER_DEG * Math.cos(rad(midLat));
  let twice = 0;
  for (let i = 0; i < c.length; i++) {
    const a = c[i];
    const b = c[(i + 1) % c.length];
    twice += a.x * kx * (b.y * M_PER_DEG) - b.x * kx * (a.y * M_PER_DEG);
  }
  return Math.abs(twice) / 2;
}

/** Whether an area can be searched: a circle with a radius, or a polygon that encloses something. */
export function validArea(area: Area | null | undefined): area is Area {
  if (!area) return false;
  if (area.kind === 'circle') return Number.isFinite(area.radius) && area.radius > 0 && Math.abs(area.center.lat) <= 90;
  return area.points.length >= 3 && polygonAreaM2(area.points) >= 1;
}

/** Surface of an area in square metres. */
export const areaM2 = (area: Area) => (area.kind === 'circle' ? Math.PI * area.radius ** 2 : polygonAreaM2(area.points));

/** The middle of an area: a circle's centre, or the centre of gravity of a polygon. */
export function centerOf(area: Area): LatLon {
  if (area.kind === 'circle') return area.center;
  const c = corners(area.points);
  let twice = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < c.length; i++) {
    const a = c[i];
    const b = c[(i + 1) % c.length];
    const cross = a.x * b.y - b.x * a.y;
    twice += cross;
    x += (a.x + b.x) * cross;
    y += (a.y + b.y) * cross;
  }
  if (Math.abs(twice) < 1e-14) {
    // No surface (a line, or one point): the average of the corners.
    const n = Math.max(1, c.length);
    return { lat: c.reduce((s, p) => s + p.y, 0) / n, lon: unwrap(c.reduce((s, p) => s + p.x, 0) / n, 0) };
  }
  return { lat: y / (3 * twice), lon: unwrap(x / (3 * twice), 0) };
}

/** The smallest box around an area. */
export function boundsOf(area: Area): Box {
  if (area.kind === 'circle') {
    const { lat, lon } = area.center;
    const d = area.radius / (M_PER_DEG * (180 / Math.PI)); // the radius as an angle
    const north = lat + deg(d);
    const south = lat - deg(d);
    // Around a pole the circle takes in every longitude.
    if (north >= 90 || south <= -90) return { north: clampLat(north), south: clampLat(south), west: lon - 180, east: lon + 180 };
    const dLon = deg(Math.asin(Math.min(1, Math.sin(d) / Math.cos(rad(lat)))));
    return { north, south, west: lon - dLon, east: lon + dLon };
  }
  const c = corners(area.points);
  return {
    north: Math.max(...c.map((p) => p.y)),
    south: Math.min(...c.map((p) => p.y)),
    west: Math.min(...c.map((p) => p.x)),
    east: Math.max(...c.map((p) => p.x)),
  };
}

/** Whether a position lies inside an area. */
export function contains(area: Area, p: LatLon): boolean {
  if (area.kind === 'circle') return distanceM(area.center, p) <= area.radius;
  const c = corners(area.points);
  if (c.length < 3) return false;
  const x = unwrap(p.lon, c[0].x);
  const y = p.lat;
  // Count the edges a line from the point to the east crosses: odd means inside.
  let inside = false;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const a = c[i];
    const b = c[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Whether one area lies wholly inside another, as far as that is cheap to
 * tell: anything inside a circle. Inside a polygon it says no, since a polygon
 * can have dents; a no only costs a search that was not needed.
 */
export function covers(outer: Area, inner: Area): boolean {
  if (outer.kind !== 'circle') return false;
  if (inner.kind === 'circle') return distanceM(outer.center, inner.center) + inner.radius <= outer.radius;
  return inner.points.length > 0 && inner.points.every((p) => distanceM(outer.center, p) <= outer.radius);
}

// ---- Boxes ----------------------------------------------------------------------------------------

export const boxHeightM = (box: Box) => (box.north - box.south) * M_PER_DEG;
export const boxWidthM = (box: Box) => (box.east - box.west) * M_PER_DEG * Math.cos(rad((box.north + box.south) / 2));
export const boxAreaM2 = (box: Box) => boxHeightM(box) * boxWidthM(box);

/** A box grown around its middle until both sides are at least this long. */
export function padBox(box: Box, minSideM: number): Box {
  const out = { ...box };
  const height = boxHeightM(box);
  if (height < minSideM) {
    const half = minSideM / M_PER_DEG / 2;
    const mid = (box.north + box.south) / 2;
    out.north = clampLat(mid + half);
    out.south = clampLat(mid - half);
  }
  const perDegree = M_PER_DEG * Math.max(0.01, Math.cos(rad((out.north + out.south) / 2)));
  if ((box.east - box.west) * perDegree < minSideM) {
    const half = minSideM / perDegree / 2;
    const mid = (box.east + box.west) / 2;
    out.west = mid - half;
    out.east = mid + half;
  }
  return out;
}

/** A box cut into four equal quarters. */
export function splitBox(box: Box): Box[] {
  const lat = (box.north + box.south) / 2;
  const lon = (box.west + box.east) / 2;
  return [
    { north: box.north, south: lat, west: box.west, east: lon },
    { north: box.north, south: lat, west: lon, east: box.east },
    { north: lat, south: box.south, west: box.west, east: lon },
    { north: lat, south: box.south, west: lon, east: box.east },
  ];
}

/** A box cut into equal tiles, none larger than the given surface. */
export function tiles(box: Box, maxAreaM2: number): Box[] {
  const side = Math.sqrt(maxAreaM2);
  // The widest part of the box decides the columns: the equator, or else its edge nearest to it.
  const nearestEquator = box.south <= 0 && box.north >= 0 ? 0 : Math.min(Math.abs(box.north), Math.abs(box.south));
  const widest = (box.east - box.west) * M_PER_DEG * Math.cos(rad(nearestEquator));
  const rows = Math.max(1, Math.ceil(boxHeightM(box) / side));
  const cols = Math.max(1, Math.ceil(widest / side));
  const out: Box[] = [];
  const dLat = (box.north - box.south) / rows;
  const dLon = (box.east - box.west) / cols;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      out.push({
        north: box.north - r * dLat,
        south: r === rows - 1 ? box.south : box.north - (r + 1) * dLat,
        west: box.west + c * dLon,
        east: c === cols - 1 ? box.east : box.west + (c + 1) * dLon,
      });
    }
  }
  return out;
}

/**
 * A box as the server wants it: longitudes between -180 and 180. A box across
 * the date line becomes two.
 */
export function serverBoxes(box: Box): Box[] {
  const north = clampLat(box.north);
  const south = clampLat(box.south);
  if (box.east - box.west >= 360) return [{ north, south, west: -180, east: 180 }];
  // Move the box so that its west edge is a longitude that exists.
  const west = unwrap(box.west, 0);
  const east = west + (box.east - box.west);
  if (east <= 180) return [{ north, south, west, east }];
  return [{ north, south, west, east: 180 }, { north, south, west: -180, east: east - 360 }];
}

/** Whether two line pieces cross or touch. */
function segmentsMeet(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }, d: { x: number; y: number }): boolean {
  const side = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) =>
    Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const within = (p: { x: number; y: number }, q: { x: number; y: number }, r: { x: number; y: number }) =>
    Math.min(p.x, q.x) <= r.x && r.x <= Math.max(p.x, q.x) && Math.min(p.y, q.y) <= r.y && r.y <= Math.max(p.y, q.y);
  const s1 = side(a, b, c);
  const s2 = side(a, b, d);
  const s3 = side(c, d, a);
  const s4 = side(c, d, b);
  if (s1 !== s2 && s3 !== s4) return true;
  return (s1 === 0 && within(a, b, c)) || (s2 === 0 && within(a, b, d)) || (s3 === 0 && within(c, d, a)) || (s4 === 0 && within(c, d, b));
}

/**
 * Whether a box and an area have anything in common. Used to leave out boxes
 * that cannot hold a photo of the area; when in doubt it says yes.
 */
export function touches(area: Area, box: Box): boolean {
  if (area.kind === 'circle') {
    const lon = unwrap(area.center.lon, (box.west + box.east) / 2);
    const nearest = {
      lat: Math.max(box.south, Math.min(box.north, area.center.lat)),
      lon: Math.max(box.west, Math.min(box.east, lon)),
    };
    // A little slack: the nearest point of a box is not exactly its nearest corner or edge on a globe.
    return distanceM({ lat: area.center.lat, lon }, nearest) <= area.radius * 1.02 + 5;
  }
  const c = corners(area.points);
  if (c.length < 3) return false;
  const shift = unwrap((box.west + box.east) / 2, c[0].x) - (box.west + box.east) / 2;
  const b = { north: box.north, south: box.south, west: box.west + shift, east: box.east + shift };
  const boxCorners = [
    { x: b.west, y: b.north }, { x: b.east, y: b.north }, { x: b.east, y: b.south }, { x: b.west, y: b.south },
  ];
  // A corner of the polygon inside the box.
  if (c.some((p) => p.x >= b.west && p.x <= b.east && p.y >= b.south && p.y <= b.north)) return true;
  // A corner of the box inside the polygon.
  if (boxCorners.some((p) => contains(area, { lat: p.y, lon: p.x }))) return true;
  // An edge of one crossing an edge of the other.
  for (let i = 0; i < c.length; i++) {
    const p = c[i];
    const q = c[(i + 1) % c.length];
    for (let k = 0; k < 4; k++) {
      if (segmentsMeet(p, q, boxCorners[k], boxCorners[(k + 1) % 4])) return true;
    }
  }
  return false;
}
