/** The gallery's layout: rows of photos, every photo in its own proportions and as high as asked for. */
import { describe, expect, it } from 'vitest';
import { arrange, rowsBetween, type LayoutOptions, type Row, type Sized } from '../src/lib/layout';

const OPTIONS: LayoutOptions = { width: 1000, height: 200, maxHeight: 600, gap: 8, caption: 24 };
const photos = (...aspects: number[]): Sized[] => aspects.map((aspect) => ({ aspect }));

/** Numbers that are the same every time, between 0 and 1. */
function numbers(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** What holds for every layout. */
function check(list: Sized[], opts: LayoutOptions) {
  const { rows, height } = arrange(list, opts);
  // Every photo once, in the order of the list.
  expect(rows.flatMap((r) => r.items.map((i) => i.index))).toEqual(list.map((_, i) => i));
  const asked = Math.max(20, Math.round(Math.min(opts.height, opts.maxHeight)));
  let y = 0;
  rows.forEach((row, n) => {
    expect(row.y).toBe(y);
    expect(Number.isInteger(row.h)).toBe(true);
    expect(row.items.length).toBeGreaterThan(0);
    expect(row.items[0].x).toBe(0);
    row.items.forEach((item, i) => {
      expect(Number.isInteger(item.x) && Number.isInteger(item.w)).toBe(true);
      expect(item.w).toBeGreaterThanOrEqual(1);
      expect(item.x + item.w).toBeLessThanOrEqual(opts.width);
      // The same room between all photos of a row.
      if (i > 0) expect(item.x - (row.items[i - 1].x + row.items[i - 1].w)).toBe(opts.gap);
    });
    const alone = row.items.length === 1 && row.items[0].w === opts.width;
    // As high as asked for. Only a photo that is too wide for the gallery is lower: alone, over the whole width.
    if (!alone) expect(row.h).toBe(asked);
    expect(row.h).toBeLessThanOrEqual(asked);
    expect(row.h).toBeGreaterThanOrEqual(20);
    // A row ends where the next photo no longer fits beside the others.
    const next = rows[n + 1];
    if (next) {
      const end = row.items.at(-1)!;
      const first = next.items[0];
      const wide = next.items.length === 1 && first.w === opts.width;
      if (!wide) expect(end.x + end.w + opts.gap + first.w).toBeGreaterThan(opts.width);
    }
    y += row.h + opts.caption + opts.gap;
  });
  expect(height).toBe(rows.length ? y - opts.gap : 0);
  return rows;
}

describe('rows of photos', () => {
  it('puts photos side by side at the height asked for, as many as fit', () => {
    const rows = check(photos(1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5), OPTIONS);

    // 3:2 at 200 px high is 300 wide: three fit in 1000 px with two gaps, four do not.
    expect(rows.map((r) => r.items.length)).toEqual([3, 3, 1]);
    expect(rows[0]).toEqual({ y: 0, h: 200, items: [{ index: 0, x: 0, w: 300 }, { index: 1, x: 308, w: 300 }, { index: 2, x: 616, w: 300 }] });
    expect(rows[1].y).toBe(200 + 24 + 8);
    expect(rows[2]).toEqual({ y: 464, h: 200, items: [{ index: 6, x: 0, w: 300 }] });
  });

  it('does not stretch a row to the width: the photos keep the height asked for', () => {
    const [row] = check(photos(1.5, 1.5, 1.5, 1.5), OPTIONS);

    const end = row.items.at(-1)!;
    expect(end.x + end.w).toBe(916);
    expect(row.h).toBe(200);
  });

  it('gives each photo its own proportions', () => {
    const rows = check(photos(2, 1, 0.5, 1.5, 1, 1.5), { ...OPTIONS, height: 160 });

    expect(rows[0].items.map((i) => i.w)).toEqual([320, 160, 80, 240, 160]);
    expect(rows[0].items.map((i) => i.x)).toEqual([0, 328, 496, 584, 832]);
    // The sixth would end at 1240.
    expect(rows[1].items).toEqual([{ index: 5, x: 0, w: 240 }]);
  });

  it('follows the height that is asked for, to the pixel', () => {
    const list = photos(...Array.from({ length: 40 }, (_, i) => [1.5, 0.67, 1.33, 1.78][i % 4]));
    let before = { rows: 0, first: Infinity };

    for (let height = 90; height <= 500; height += 10) {
      const rows = check(list, { ...OPTIONS, height });

      for (const row of rows) expect(row.h).toBe(height);
      // Higher photos are wider: never more of them in a row, never fewer rows.
      expect(rows.length).toBeGreaterThanOrEqual(before.rows);
      expect(rows[0].items.length).toBeLessThanOrEqual(before.first);
      before = { rows: rows.length, first: rows[0].items.length };
    }
    // From a wall of small ones to a few large ones.
    expect(check(list, { ...OPTIONS, height: 90 })[0].items.length).toBe(7);
    expect(check(list, { ...OPTIONS, height: 500 })[0].items.length).toBe(1);
  });

  it('takes a height that is not a whole number of pixels as the nearest one', () => {
    expect(check(photos(1, 1), { ...OPTIONS, height: 205.4 })[0]).toEqual({ y: 0, h: 205, items: [{ index: 0, x: 0, w: 205 }, { index: 1, x: 213, w: 205 }] });
  });

  it('never makes a photo higher than fits the window', () => {
    const rows = check(photos(0.5, 0.5, 0.5), { ...OPTIONS, height: 500, maxHeight: 300 });

    expect(rows).toEqual([{ y: 0, h: 300, items: [{ index: 0, x: 0, w: 150 }, { index: 1, x: 158, w: 150 }, { index: 2, x: 316, w: 150 }] }]);
  });

  it('lets a panorama or a tall strip not take a row hostage', () => {
    const [panorama] = check(photos(20), OPTIONS);
    // Laid out as 6:1: as high as 1000 px of width allows for that.
    expect(panorama.h).toBe(Math.round(1000 / 6));
    expect(panorama.items).toEqual([{ index: 0, x: 0, w: 1000 }]);

    const [strip] = check(photos(0.02), OPTIONS);
    expect(strip.items[0].w).toBe(60); // 0.3 of 200
    expect(strip.h).toBe(200);
  });

  it('takes a photo whose proportions are not known for an ordinary one', () => {
    const rows = check(photos(NaN, 0, -1, Infinity), OPTIONS);

    expect(rows[0].items.map((i) => i.w)).toEqual([300, 300, 300]);
    expect(rows[1].items.map((i) => i.w)).toEqual([300]);
  });

  it('gives a photo that is wider than the gallery a row of its own, as low as it has to be', () => {
    const rows = check(photos(3, 3, 3), { ...OPTIONS, width: 320 });

    expect(rows.map((r) => r.items)).toEqual([[{ index: 0, x: 0, w: 320 }], [{ index: 1, x: 0, w: 320 }], [{ index: 2, x: 0, w: 320 }]]);
    expect(rows.map((r) => r.h)).toEqual([107, 107, 107]);
  });

  it('keeps the photos around such a wide one at the height asked for', () => {
    const rows = check(photos(0.5, 0.5, 3, 0.5, 3), { ...OPTIONS, width: 320 });

    expect(rows.map((r) => r.items.length)).toEqual([2, 1, 1, 1]);
    expect(rows.map((r) => r.h)).toEqual([200, 107, 200, 107]);
    expect(rows[2].items).toEqual([{ index: 3, x: 0, w: 100 }]);
  });

  it('lets a photo that is exactly as wide as the gallery fit', () => {
    expect(check(photos(1.5, 1.5), { ...OPTIONS, width: 300 }).map((r) => [r.h, r.items])).toEqual([
      [200, [{ index: 0, x: 0, w: 300 }]],
      [200, [{ index: 1, x: 0, w: 300 }]],
    ]);
    // One pixel less, and it is made to fit.
    expect(check(photos(1.5), { ...OPTIONS, width: 299 })[0]).toEqual({ y: 0, h: 199, items: [{ index: 0, x: 0, w: 299 }] });
  });

  it('lets a row end exactly at the edge', () => {
    // Five squares of 200 are 1000 wide when nothing is between them; with room between them only four fit.
    expect(check(photos(1, 1, 1, 1, 1, 1), { ...OPTIONS, gap: 0 }).map((r) => r.items.length)).toEqual([5, 1]);
    expect(check(photos(1, 1, 1, 1, 1, 1), OPTIONS).map((r) => r.items.length)).toEqual([4, 2]);
  });

  it('makes no photo lower than can be pointed at', () => {
    // A panorama in a sliver of a gallery: 60 px wide, and still 20 high.
    expect(check(photos(20), { ...OPTIONS, width: 60 })[0]).toEqual({ y: 0, h: 20, items: [{ index: 0, x: 0, w: 60 }] });
  });

  it('has nothing to lay out when there are no photos', () => {
    expect(arrange([], OPTIONS)).toEqual({ rows: [], height: 0 });
  });

  it('holds for any list, any width and any height', () => {
    const next = numbers(42);
    for (let run = 0; run < 300; run++) {
      const list = photos(...Array.from({ length: Math.floor(next() * 60) }, () => 0.2 + next() ** 2 * 7));
      check(list, { width: 200 + Math.floor(next() * 2400), height: 60 + Math.floor(next() * 500), maxHeight: 200 + Math.floor(next() * 900), gap: Math.floor(next() * 12), caption: Math.floor(next() * 40) });
    }
  });
});

describe('the rows that are in view', () => {
  const rows: Row[] = [0, 100, 200, 300].map((y) => ({ y, h: 70, items: [] }));
  const CAPTION = 20; // a row is 90 high in all, and the next begins 10 further

  it('are the ones between two heights, also when only partly', () => {
    expect(rowsBetween(rows, 0, 50, CAPTION)).toEqual([0, 1]);
    expect(rowsBetween(rows, 0, 100, CAPTION)).toEqual([0, 2]);
    expect(rowsBetween(rows, 89, 150, CAPTION)).toEqual([0, 2]); // the caption of the first is still in view
    expect(rowsBetween(rows, 95, 150, CAPTION)).toEqual([1, 2]);
    expect(rowsBetween(rows, 150, 320, CAPTION)).toEqual([1, 4]);
    expect(rowsBetween(rows, -500, 5000, CAPTION)).toEqual([0, 4]);
  });

  it('are none above the first or below the last', () => {
    expect(rowsBetween(rows, 500, 900, CAPTION)).toEqual([4, 4]);
    expect(rowsBetween(rows, -900, -500, CAPTION)).toEqual([0, 0]);
    expect(rowsBetween([], 0, 100, CAPTION)).toEqual([0, 0]);
  });

  it('are found in a long list as well', () => {
    const many: Row[] = Array.from({ length: 5000 }, (_, i) => ({ y: i * 100, h: 70, items: [] }));

    expect(rowsBetween(many, 123_456, 123_999, CAPTION)).toEqual([1234, 1240]);
  });
});
