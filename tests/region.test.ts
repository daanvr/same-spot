/** Where in a photo something is: as a value on Commons, and as the rectangle that is drawn. */
import { describe, expect, it } from 'vitest';
import {
  aroundCentre, atLeast, HANDLES, isWhole, moved, parsePct, PCT_FORMAT, regionPixels, resized, sameRegion, toPct, WHOLE,
  type Region,
} from '../src/lib/region';

/** An area in percent, as a region. */
const area = (x: number, y: number, w: number, h: number): Region => ({ x: x / 100, y: y / 100, w: w / 100, h: h / 100 });

const close = (got: Region | null, want: Region) => {
  expect(got).not.toBeNull();
  for (const key of ['x', 'y', 'w', 'h'] as const) expect(got![key], key).toBeCloseTo(want[key], 9);
};

/** Numbers that are the same every time, between 0 and 1. */
function numbers(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

describe('an area as a value on Commons', () => {
  it('is written in percent of the image, from its top left corner', () => {
    expect(toPct(area(10, 20, 30, 40))).toBe('pct:10,20,30,40');
    expect(toPct({ x: 0.123456, y: 0.5, w: 0.25, h: 0.333333 })).toBe('pct:12.35,50,25,33.33');
    expect(toPct(WHOLE)).toBe('pct:0,0,100,100');
  });

  it('never reaches past the image', () => {
    expect(toPct({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 })).toBe('pct:90,90,10,10');
    expect(toPct({ x: -0.1, y: -5, w: 0.3, h: 6 })).toBe('pct:0,0,20,100');
    // Rounding the corners, not the sizes: 33.335 + 66.665 stays 100.
    expect(toPct({ x: 0.33335, y: 0, w: 0.66665, h: 1 })).toBe('pct:33.34,0,66.66,100');
  });

  it('is never without width or height: too small to say becomes the smallest area there is', () => {
    expect(toPct({ x: 0.5, y: 0.5, w: 0.00001, h: 0 })).toBe('pct:50,50,0.01,0.01');
    expect(toPct({ x: 1, y: 1, w: 0, h: 0 })).toBe('pct:99.99,99.99,0.01,0.01');
    expect(toPct({ x: 2, y: 0.5, w: 0.5, h: 0.25 })).toBe('pct:99.99,50,0.01,25');
    expect(toPct({ x: NaN, y: 0, w: 0.5, h: Infinity })).toMatch(PCT_FORMAT);
  });

  it('is always a value Wikidata takes, whatever the rectangle', () => {
    const next = numbers(7);
    for (let i = 0; i < 2000; i++) {
      // Also rectangles that hang over the edges, and very small ones.
      const r = { x: next() * 1.4 - 0.2, y: next() * 1.4 - 0.2, w: next() ** 4 * 1.2, h: next() ** 4 * 1.2 };
      const value = toPct(r);
      expect(value, JSON.stringify(r)).toMatch(PCT_FORMAT);
      const [x, y, w, h] = value.slice(4).split(',').map(Number);
      expect(x + w, value).toBeLessThanOrEqual(100.000001);
      expect(y + h, value).toBeLessThanOrEqual(100.000001);
      expect(Math.min(w, h), value).toBeGreaterThanOrEqual(0.01);
      // At most two decimals.
      for (const n of [x, y, w, h]) expect(Math.abs(n * 100 - Math.round(n * 100)), value).toBeLessThan(1e-6);
    }
  });

  it('knows the whole image, and the same area, to a hundredth of a percent', () => {
    expect(isWhole(WHOLE)).toBe(true);
    expect(isWhole({ x: 0.00004, y: 0, w: 0.99996, h: 1 })).toBe(true);
    expect(isWhole({ x: 0.0001, y: 0, w: 0.9999, h: 1 })).toBe(false);
    expect(isWhole(area(0, 0, 100, 99.99))).toBe(false);

    expect(sameRegion(area(10, 20, 30, 40), { x: 0.10004, y: 0.2, w: 0.3, h: 0.4 })).toBe(true);
    expect(sameRegion(area(10, 20, 30, 40), area(10.01, 20, 30, 40))).toBe(false);
  });

  it('says which values Wikidata takes for a position in an image', () => {
    for (const ok of ['pct:0,0,100,100', 'pct:49.9398,11.2206,26.2982,33.6188', 'pct:9,10,99.5,0.25', 'pct:99.99,99.99,0.01,0.01']) {
      expect(ok, ok).toMatch(PCT_FORMAT);
    }
    for (const no of [
      'pct:101,0,1,1', 'pct:100.5,0,1,1', 'pct:1,2,3', 'pct:1,2,3,4,5', 'pct: 1,2,3,4', 'pct:01,2,3,4', 'PCT:1,2,3,4',
      'pct:1.,2,3,4', 'pct:-1,2,3,4', '10,20,30,40', 'pct:1,2,3,4 ', 'pct:NaN,0,1,1', '',
    ]) {
      expect(no, no).not.toMatch(PCT_FORMAT);
    }
  });
});

describe('reading an area from Commons', () => {
  it('reads percent of the image, with as many decimals as there are', () => {
    close(parsePct('pct:10,20,30,40'), area(10, 20, 30, 40));
    close(parsePct('pct:49.9398,11.2206,26.2982,33.6188'), { x: 0.499398, y: 0.112206, w: 0.262982, h: 0.336188 });
    close(parsePct('pct:0,0,100,100'), WHOLE);
  });

  it('does not mind spaces or capitals', () => {
    close(parsePct(' pct: 10 , 20 , 30 , 40 '), area(10, 20, 30, 40));
    close(parsePct('PCT:10,20,30,40'), area(10, 20, 30, 40));
  });

  it('cuts off what reaches past the image', () => {
    close(parsePct('pct:90,95,20,20'), area(90, 95, 10, 5));
    close(parsePct('pct:0,0,250,100'), WHOLE);
  });

  it('gives nothing for what is no area', () => {
    for (const no of ['pct:100,0,10,10', 'pct:0,100,10,10', 'pct:10,10,0,10', 'pct:10,10,10,0', 'pct:a,b,c,d', 'pct:1,2,3', 'pct:-1,0,1,1', 'xywh=1,2,3,4', '10,20,30,40', '']) {
      expect(parsePct(no), no).toBeNull();
    }
    for (const no of [42, null, undefined, {}, ['pct:1,2,3,4']]) expect(parsePct(no)).toBeNull();
  });

  it('reads back what was written', () => {
    const next = numbers(11);
    for (let i = 0; i < 500; i++) {
      const value = toPct({ x: next() * 0.9, y: next() * 0.9, w: 0.01 + next() * 0.5, h: 0.01 + next() * 0.5 });
      expect(toPct(parsePct(value)!), value).toBe(value);
    }
  });
});

describe('drawing: one drag out of the middle of the thing', () => {
  it('grows around the point where it began, as far as the pointer went to the side and up or down', () => {
    close(aroundCentre({ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.7 }), { x: 0.4, y: 0.3, w: 0.2, h: 0.4 });
    // Whichever way the pointer went.
    close(aroundCentre({ x: 0.5, y: 0.5 }, { x: 0.4, y: 0.3 }), { x: 0.4, y: 0.3, w: 0.2, h: 0.4 });
    close(aroundCentre({ x: 0.5, y: 0.5 }, { x: 0.6, y: 0.3 }), { x: 0.4, y: 0.3, w: 0.2, h: 0.4 });
  });

  it('keeps the point where it began in its middle', () => {
    const next = numbers(3);
    for (let i = 0; i < 200; i++) {
      const centre = { x: 0.3 + next() * 0.4, y: 0.3 + next() * 0.4 };
      const r = aroundCentre(centre, { x: centre.x + (next() - 0.5) * 0.5, y: centre.y + (next() - 0.5) * 0.5 });
      expect(r.x + r.w / 2).toBeCloseTo(centre.x, 9);
      expect(r.y + r.h / 2).toBeCloseTo(centre.y, 9);
    }
  });

  it('is cut off where it would leave the image', () => {
    close(aroundCentre({ x: 0.1, y: 0.9 }, { x: 0.4, y: 0.5 }), { x: 0, y: 0.5, w: 0.4, h: 0.5 });
    close(aroundCentre({ x: 0.5, y: 0.5 }, { x: 3, y: -2 }), WHOLE);
  });

  it('is nothing yet when the pointer has not moved', () => {
    close(aroundCentre({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }), { x: 0.5, y: 0.5, w: 0, h: 0 });
  });
});

describe('keeping a rectangle workable', () => {
  it('makes one that is too small large enough, around its own middle and inside the image', () => {
    close(atLeast({ x: 0.5, y: 0.5, w: 0, h: 0 }, 0.1, 0.2), { x: 0.45, y: 0.4, w: 0.1, h: 0.2 });
    close(atLeast({ x: 0, y: 0, w: 0, h: 0 }, 0.1, 0.2), { x: 0, y: 0, w: 0.1, h: 0.2 });
    close(atLeast({ x: 1, y: 1, w: 0, h: 0 }, 0.1, 0.2), { x: 0.9, y: 0.8, w: 0.1, h: 0.2 });
    // Wide enough, not high enough.
    close(atLeast({ x: 0.2, y: 0.5, w: 0.3, h: 0.01 }, 0.1, 0.05), { x: 0.2, y: 0.48, w: 0.3, h: 0.05 });
    close(atLeast(area(10, 20, 30, 40), 0.1, 0.1), area(10, 20, 30, 40));
  });

  it('moves one as far as the edge of the image, and keeps its size', () => {
    close(moved(area(10, 10, 20, 20), 0.05, 0.3), area(15, 40, 20, 20));
    close(moved(area(10, 10, 20, 20), -0.5, 0.9), area(0, 80, 20, 20));
    close(moved(area(10, 10, 20, 20), 2, -2), area(80, 0, 20, 20));
    close(moved(WHOLE, 0.3, 0.3), WHOLE);
  });

  it('moves a side or a corner to a point, and leaves the opposite side where it is', () => {
    const r = area(20, 20, 40, 40);
    close(resized(r, 'se', { x: 0.8, y: 0.9 }), area(20, 20, 60, 70));
    close(resized(r, 'nw', { x: 0.1, y: 0.15 }), area(10, 15, 50, 45));
    close(resized(r, 'ne', { x: 0.7, y: 0.1 }), area(20, 10, 50, 50));
    close(resized(r, 'sw', { x: 0.1, y: 0.7 }), area(10, 20, 50, 50));
    // A side moves in one direction only.
    close(resized(r, 'n', { x: 0.99, y: 0.3 }), area(20, 30, 40, 30));
    close(resized(r, 's', { x: 0.01, y: 0.5 }), area(20, 20, 40, 30));
    close(resized(r, 'e', { x: 0.5, y: 0.99 }), area(20, 20, 30, 40));
    close(resized(r, 'w', { x: 0.3, y: 0.01 }), area(30, 20, 30, 40));
  });

  it('does not let a side pass the opposite one, nor leave the image', () => {
    const r = area(20, 20, 40, 40);
    close(resized(r, 'e', { x: 0, y: 0.5 }), { x: 0.2, y: 0.2, w: 0.002, h: 0.4 });
    close(resized(r, 'w', { x: 1, y: 0.5 }), { x: 0.598, y: 0.2, w: 0.002, h: 0.4 });
    close(resized(r, 'n', { x: 0.5, y: 1 }, 0.05), { x: 0.2, y: 0.55, w: 0.4, h: 0.05 });
    close(resized(r, 'se', { x: 1.5, y: -3 }), { x: 0.2, y: 0.2, w: 0.8, h: 0.002 });
    close(resized(r, 'nw', { x: -1, y: -1 }), area(0, 0, 60, 60));
  });

  it('has a handle for every side and every corner', () => {
    expect([...HANDLES].sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
  });
});

describe('an area in pixels of the original', () => {
  it('counts from the top left corner', () => {
    expect(regionPixels(area(10, 20, 30, 40), { width: 4000, height: 3000 })).toEqual({ x: 400, y: 600, w: 1200, h: 1200 });
    expect(regionPixels(WHOLE, { width: 4000, height: 3000 })).toEqual({ x: 0, y: 0, w: 4000, h: 3000 });
  });

  it('stays inside the image and is at least a pixel', () => {
    expect(regionPixels({ x: 0.9, y: 0.9, w: 0.5, h: 0.5 }, { width: 101, height: 99 })).toEqual({ x: 91, y: 89, w: 10, h: 10 });
    expect(regionPixels({ x: 0.5, y: 0.5, w: 0.0001, h: 0.0001 }, { width: 100, height: 100 })).toEqual({ x: 50, y: 50, w: 1, h: 1 });
  });
});
