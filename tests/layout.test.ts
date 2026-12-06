/** The gallery's layout: rows that fill the width, every photo in its own proportions. */
import { describe, expect, it } from 'vitest';
import { justify, rowsBetween, type LayoutOptions, type Row, type Sized } from '../src/lib/layout';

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
  const { rows, height } = justify(list, opts);
  // Every photo once, in the order of the list.
  expect(rows.flatMap((r) => r.items.map((i) => i.index))).toEqual(list.map((_, i) => i));
  const cap = Math.max(40, Math.min(opts.maxHeight, opts.height * 1.6));
  let y = 0;
  rows.forEach((row, n) => {
    const last = n === rows.length - 1;
    expect(row.y).toBe(y);
    expect(Number.isInteger(row.h)).toBe(true);
    expect(row.h).toBeGreaterThanOrEqual(20);
    expect(row.h).toBeLessThanOrEqual(Math.round(cap));
    expect(row.items[0].x).toBe(0);
    row.items.forEach((item, i) => {
      expect(Number.isInteger(item.x) && Number.isInteger(item.w)).toBe(true);
      expect(item.w).toBeGreaterThanOrEqual(1);
      expect(item.x + item.w).toBeLessThanOrEqual(opts.width);
      // The same room between all photos of a row.
      if (i > 0) expect(item.x - (row.items[i - 1].x + row.items[i - 1].w)).toBe(opts.gap);
    });
    const end = row.items.at(-1)!;
    // A row is as wide as the gallery, unless it is the last one or its photos may not be made higher.
    if (!last && row.h < Math.round(cap)) expect(end.x + end.w).toBe(opts.width);
    y += row.h + opts.caption + opts.gap;
  });
  expect(height).toBe(rows.length ? y - opts.gap : 0);
  return rows;
}

describe('rows that fill the width', () => {
  it('puts photos side by side until the row is as high as asked for, and makes it fit exactly', () => {
    const rows = check(photos(1.5, 1.5, 1.5, 1.5, 1.5, 1.5, 1.5), OPTIONS);

    // Three photos of 3:2 with two gaps fill 1000 px at a height of 218.67.
    expect(rows.map((r) => r.items.length)).toEqual([3, 3, 1]);
    expect(rows[0]).toEqual({ y: 0, h: 219, items: [{ index: 0, x: 0, w: 328 }, { index: 1, x: 336, w: 328 }, { index: 2, x: 672, w: 328 }] });
    expect(rows[1].y).toBe(219 + 24 + 8);
  });

  it('does not stretch the last row', () => {
    const rows = check(photos(1.5, 1.5, 1.5, 1.5), OPTIONS);

    expect(rows[1]).toEqual({ y: 251, h: 200, items: [{ index: 3, x: 0, w: 300 }] });
  });

  it('takes the choice that brings a row closest to the height asked for', () => {
    // Four squares fill the width at 244 px, five at 194: five is closer to 200.
    expect(check(photos(1, 1, 1, 1, 1, 1), OPTIONS).map((r) => r.items.length)).toEqual([5, 1]);
    // Asked for 240: four is closer.
    expect(check(photos(1, 1, 1, 1, 1, 1), { ...OPTIONS, height: 240 }).map((r) => r.items.length)).toEqual([4, 2]);
  });

  it('gives each photo its own proportions', () => {
    const [row] = check(photos(2, 1, 0.5, 1.5, 1, 1.5), { ...OPTIONS, height: 160 });

    const h = (1000 - 4 * 8) / 6; // the first five fill the width at this height: their proportions add up to 6
    expect(row.h).toBe(Math.round(h));
    expect(row.items.map((i) => i.w)).toEqual([323, 161, 81, 242, 161]);
    for (const [i, aspect] of [2, 1, 0.5, 1.5, 1].entries()) expect(Math.abs(row.items[i].w - aspect * h)).toBeLessThanOrEqual(1);
  });

  it('keeps a single row at the height asked for', () => {
    const [row] = check(photos(2, 1, 0.5, 1.5, 1), { ...OPTIONS, height: 160 });

    expect(row.h).toBe(160);
    expect(row.items.map((i) => i.w)).toEqual([320, 160, 80, 240, 160]);
  });

  it('follows the height that is asked for', () => {
    const list = photos(...Array.from({ length: 40 }, (_, i) => [1.5, 0.67, 1.33, 1.78][i % 4]));

    const low = check(list, { ...OPTIONS, height: 120 });
    const high = check(list, { ...OPTIONS, height: 360 });

    // Lower rows hold more photos, so there are fewer of them.
    expect(low.length).toBeLessThan(high.length);
    for (const row of low.slice(0, -1)) expect(Math.abs(row.h - 120)).toBeLessThan(40);
    for (const row of high.slice(0, -1)) expect(Math.abs(row.h - 360)).toBeLessThan(140);
  });

  it('never makes a photo higher than fits the window', () => {
    const rows = check(photos(0.5, 0.5, 0.5), { ...OPTIONS, height: 500, maxHeight: 300 });

    for (const row of rows) expect(row.h).toBeLessThanOrEqual(300);
  });

  it('lets a panorama or a tall strip not take a row hostage', () => {
    const [panorama] = check(photos(20), OPTIONS);
    // Laid out as 6:1: as high as 1000 px of width allows for that.
    expect(panorama.h).toBe(Math.round(1000 / 6));
    expect(panorama.items).toEqual([{ index: 0, x: 0, w: 1000 }]);

    const [strip] = check(photos(0.02), OPTIONS);
    expect(strip.items[0].w).toBe(60); // 0.3 of 200
  });

  it('takes a photo whose proportions are not known for an ordinary one', () => {
    const rows = check(photos(NaN, 0, -1, Infinity), OPTIONS);

    expect(rows[0].items.slice(0, 3).map((i) => i.w)).toEqual([328, 328, 328]);
  });

  it('gives a photo that is wider than the gallery a row of its own', () => {
    const rows = check(photos(3, 3, 3), { ...OPTIONS, width: 320 });

    expect(rows.map((r) => r.items)).toEqual([[{ index: 0, x: 0, w: 320 }], [{ index: 1, x: 0, w: 320 }], [{ index: 2, x: 0, w: 320 }]]);
    expect(rows.map((r) => r.h)).toEqual([107, 107, 107]);
  });

  it('lets a tall photo share a row with a wide one when that comes closest to the height asked for', () => {
    const rows = check(photos(3, 0.5, 3), { ...OPTIONS, width: 320 });

    expect(rows.map((r) => r.items.length)).toEqual([1, 2]);
    expect(rows[1].h).toBe(89);
    expect(rows[1].items.map((i) => i.w)).toEqual([45, 267]);
  });

  it('has nothing to lay out when there are no photos', () => {
    expect(justify([], OPTIONS)).toEqual({ rows: [], height: 0 });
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
