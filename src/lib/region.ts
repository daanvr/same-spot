/**
 * Where in a photo something is: a rectangle, in fractions of the image's
 * width and height, measured from its top left corner.
 *
 * On Commons this is the qualifier "relative position within image" (P2677)
 * of a "depicts" (P180) statement, written as an IIIF region in percent:
 * pct:x,y,w,h. Its format on Wikidata (checked December 2026) allows 0 to 99
 * with decimals, or exactly 100, for each of the four numbers.
 */
export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

/** The whole image: "it is the subject of the photo", not somewhere in it. */
export const WHOLE: Region = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** What Wikidata accepts as a value of P2677. */
export const PCT_FORMAT = /^pct:(?:(?:100|[1-9]?\d(?:\.\d+)?),){3}(?:100|[1-9]?\d(?:\.\d+)?)$/;

/**
 * The four numbers of a region in hundredths of a percent. The corners are
 * rounded, so that it never reaches past the image; and it is never without
 * width or height: what is too small to say becomes the smallest area there
 * is, inside the image.
 */
function hundredths(r: Region): [number, number, number, number] {
  const side = (from: number, size: number): [number, number] => {
    let a = Math.round(clamp01(from) * 10000);
    let b = Math.round(clamp01(from + size) * 10000);
    if (b <= a) {
      a = Math.min(a, 9999);
      b = a + 1;
    }
    return [a, b - a];
  };
  const [x, w] = side(r.x, r.w);
  const [y, h] = side(r.y, r.h);
  return [x, y, w, h];
}

/** As the value of P2677: pct:x,y,w,h, in percent with at most two decimals. */
export function toPct(r: Region): string {
  return `pct:${hundredths(r).map((n) => String(n / 100)).join(',')}`;
}

/** Covers the whole image, as far as a P2677 value can tell. */
export const isWhole = (r: Region) => toPct(r) === 'pct:0,0,100,100';

/** The same area, as far as a P2677 value can tell. */
export const sameRegion = (a: Region, b: Region) => toPct(a) === toPct(b);

/**
 * Read a P2677 value. Lenient about spaces and about an area that reaches a
 * little past the image (it is cut off there); null when it is no area at all.
 */
export function parsePct(value: unknown): Region | null {
  if (typeof value !== 'string') return null;
  const m = /^\s*pct:\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*$/i.exec(value);
  if (!m) return null;
  const [x, y, w, h] = m.slice(1).map((n) => Number(n) / 100);
  if (x >= 1 || y >= 1 || w <= 0 || h <= 0) return null;
  return { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
}

/**
 * The rectangle one drag draws: it starts in the middle of the thing and
 * grows around that middle, as wide as the pointer is to the side of it and
 * as high as the pointer is above or below it. Where it would leave the image
 * it is cut off.
 */
export function aroundCentre(centre: Point, to: Point): Region {
  const halfW = Math.abs(to.x - centre.x);
  const halfH = Math.abs(to.y - centre.y);
  const x0 = clamp01(centre.x - halfW);
  const y0 = clamp01(centre.y - halfH);
  return { x: x0, y: y0, w: clamp01(centre.x + halfW) - x0, h: clamp01(centre.y + halfH) - y0 };
}

/** At least this wide and high, grown around its own middle and kept inside the image. */
export function atLeast(r: Region, minW: number, minH: number): Region {
  const w = Math.min(1, Math.max(r.w, minW));
  const h = Math.min(1, Math.max(r.h, minH));
  const x = Math.min(1 - w, Math.max(0, r.x + (r.w - w) / 2));
  const y = Math.min(1 - h, Math.max(0, r.y + (r.h - h) / 2));
  return { x, y, w, h };
}

/** Moved by a distance, kept inside the image. */
export function moved(r: Region, dx: number, dy: number): Region {
  return {
    x: Math.min(1 - r.w, Math.max(0, r.x + dx)),
    y: Math.min(1 - r.h, Math.max(0, r.y + dy)),
    w: r.w,
    h: r.h,
  };
}

/** The sides and corners a rectangle can be resized by. */
export type Handle = 'n' | 'e' | 's' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** One side or corner dragged to a point; the opposite side stays where it is. */
export function resized(r: Region, handle: Handle, to: Point, min = 0.002): Region {
  let x0 = r.x;
  let y0 = r.y;
  let x1 = r.x + r.w;
  let y1 = r.y + r.h;
  const px = clamp01(to.x);
  const py = clamp01(to.y);
  if (handle.includes('w')) x0 = Math.max(0, Math.min(px, x1 - min));
  if (handle.includes('e')) x1 = Math.min(1, Math.max(px, x0 + min));
  if (handle.includes('n')) y0 = Math.max(0, Math.min(py, y1 - min));
  if (handle.includes('s')) y1 = Math.min(1, Math.max(py, y0 + min));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The region in pixels of the original file: left, top, width, height. */
export function regionPixels(r: Region, size: { width: number; height: number }) {
  const x = Math.round(clamp01(r.x) * size.width);
  const y = Math.round(clamp01(r.y) * size.height);
  return {
    x,
    y,
    w: Math.max(1, Math.round(clamp01(r.x + r.w) * size.width) - x),
    h: Math.max(1, Math.round(clamp01(r.y + r.h) * size.height) - y),
  };
}
