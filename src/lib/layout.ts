/**
 * The gallery's layout: photos in rows, each photo in its own proportions and
 * every photo as high as the user asked for. Rows fill up from the left and
 * are not stretched to the width: a stretched row is no longer the height that
 * was asked for, and the photos would change size in jumps instead of with
 * the slider.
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
/** No photo is laid out lower than this, in px. */
const LOWEST = 20;

/**
 * Photos go into a row, at the height asked for, as long as they fit; the
 * photo that does not fit starts the next row. A photo that is wider than the
 * gallery at that height gets a row of its own and is made as low as it has
 * to be to fit.
 */
export function arrange(photos: readonly Sized[], opts: LayoutOptions): Layout {
  const width = Math.max(1, Math.round(opts.width));
  const gap = Math.max(0, Math.round(opts.gap));
  // As high as asked for, as long as that fits the window.
  const asked = Math.max(LOWEST, Math.round(Math.min(opts.height, opts.maxHeight)));
  const aspect = (i: number) => {
    const a = photos[i].aspect;
    return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, Number.isFinite(a) && a > 0 ? a : 1.5));
  };

  const rows: Row[] = [];
  let y = 0;
  const add = (h: number, items: Placed[]) => {
    rows.push({ y, h, items });
    y += h + opts.caption + gap;
  };

  let i = 0;
  while (i < photos.length) {
    if (Math.round(aspect(i) * asked) > width) {
      add(Math.max(LOWEST, Math.min(asked, Math.round(width / aspect(i)))), [{ index: i, x: 0, w: width }]);
      i++;
      continue;
    }
    const items: Placed[] = [];
    let x = 0;
    for (; i < photos.length; i++) {
      const w = Math.max(1, Math.round(aspect(i) * asked));
      // The first photo of a row is always taken: a row is never empty.
      if (items.length && x + w > width) break;
      items.push({ index: i, x, w });
      x += w + gap;
    }
    add(asked, items);
  }
  return { rows, height: Math.max(0, y - gap) };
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
