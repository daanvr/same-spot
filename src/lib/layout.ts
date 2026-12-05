/**
 * The gallery's layout: photos in rows that fill the width, each photo in its
 * own proportions, every row about as high as the user asked for.
 */
export interface Sized {
  /** Width divided by height. */
  aspect: number;
}

export interface Placed {
  /** Which photo: its place in the list that was laid out. */
  index: number;
  x: number;
  w: number;
}

export interface Row {
  y: number;
  /** The height of the photos in this row (without the caption under them). */
  h: number;
  items: Placed[];
}

export interface LayoutOptions {
  /** The width to fill, in px. */
  width: number;
  /** The row height asked for, in px. */
  height: number;
  /** A photo is never higher than this: it has to fit the window. */
  maxHeight: number;
  /** Room between photos, and between rows. */
  gap: number;
  /** Room under each row for the captions. */
  caption: number;
}

export interface Layout {
  rows: Row[];
  /** The height of everything together. */
  height: number;
}

/** Panoramas and tall strips are laid out as if they were a little less extreme, so that one photo cannot take a row hostage. */
const MIN_ASPECT = 0.3;
const MAX_ASPECT = 6;

/**
 * Photos go into a row until it is full. Whether the photo that makes it
 * overflow still belongs to it depends on which choice brings the row's height
 * closest to what was asked for; the row is then scaled to fill the width
 * exactly. The last row keeps the height asked for.
 */
export function justify(photos: readonly Sized[], opts: LayoutOptions): Layout {
  const width = Math.max(1, opts.width);
  const cap = Math.max(40, Math.min(opts.maxHeight, opts.height * 1.6));
  const target = Math.min(opts.height, cap);
  const aspect = (i: number) => {
    const a = photos[i].aspect;
    return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, Number.isFinite(a) && a > 0 ? a : 1.5));
  };
  /** The height at which photos with these proportions fill the width together. */
  const filling = (sum: number, n: number) => (width - opts.gap * (n - 1)) / sum;

  const rows: Row[] = [];
  let y = 0;
  let start = 0;
  let sum = 0;

  const close = (end: number, total: number, last: boolean) => {
    const n = end - start;
    if (n <= 0) return;
    const fill = filling(total, n);
    // The last row is not stretched, and no row is made higher than a photo may be.
    const exact = Math.max(20, last ? Math.min(target, fill) : Math.min(cap, fill));
    const h = Math.round(exact);
    const items: Placed[] = [];
    let x = 0;
    for (let i = start; i < end; i++) {
      // Whole pixels, from edges that are rounded: no gaps that differ by one, no blurred borders.
      const left = Math.round(x);
      const right = Math.min(width, Math.round(x + aspect(i) * exact));
      items.push({ index: i, x: left, w: Math.max(1, right - left) });
      x += aspect(i) * exact + opts.gap;
    }
    rows.push({ y, h, items });
    y += h + opts.caption + opts.gap;
  };

  for (let i = 0; i < photos.length; i++) {
    const a = aspect(i);
    const n = i - start;
    const withIt = filling(sum + a, n + 1);
    if (withIt > target) {
      // Still too high with this photo in it: the row takes more.
      sum += a;
      continue;
    }
    // With this photo the row is lower than asked for. Without it, it is higher. Take what is closest.
    const without = n > 0 ? filling(sum, n) : Infinity;
    if (n > 0 && Math.min(without, cap) - target < target - withIt) {
      close(i, sum, false);
      start = i;
      sum = a;
      // A photo that fills a row all by itself.
      if (filling(a, 1) <= target) {
        close(i + 1, a, false);
        start = i + 1;
        sum = 0;
      }
    } else {
      close(i + 1, sum + a, false);
      start = i + 1;
      sum = 0;
    }
  }
  close(photos.length, sum, true);
  return { rows, height: Math.max(0, y - opts.gap) };
}

/** The rows that are (partly) between two heights: the first one and one past the last. */
export function rowsBetween(rows: readonly Row[], top: number, bottom: number, caption: number): [number, number] {
  let lo = 0;
  let hi = rows.length;
  // The first row that ends below the top.
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].y + rows[mid].h + caption < top) lo = mid + 1;
    else hi = mid;
  }
  let end = lo;
  while (end < rows.length && rows[end].y <= bottom) end++;
  return [lo, end];
}
