/** Circles and polygons on the map, and the boxes the location search is asked in. */
import { describe, expect, it } from 'vitest';
import {
  areaM2, boundsOf, boxAreaM2, boxHeightM, boxWidthM, centerOf, contains, covers, padBox, polygonAreaM2, serverBoxes, splitBox,
  tiles, touches, unwrap, validArea, type Area, type Box,
} from '../src/lib/area';
import { destination, distanceM } from '../src/lib/geo';

const DOM = { lat: 52.09066, lon: 5.12139 };
const at = (bearing: number, metres: number, from = DOM) => destination(from, bearing, metres);

/** A square with sides of `side` metres around a point. */
function square(side: number, middle = DOM): Area {
  const half = side / 2;
  const north = at(0, half, middle).lat;
  const south = at(180, half, middle).lat;
  const east = at(90, half, middle).lon;
  const west = at(270, half, middle).lon;
  return { kind: 'polygon', points: [{ lat: north, lon: west }, { lat: north, lon: east }, { lat: south, lon: east }, { lat: south, lon: west }] };
}

describe('longitudes around the date line', () => {
  it('gives the longitude nearest to a reference', () => {
    expect(unwrap(5, 5)).toBe(5);
    expect(unwrap(-179, 179)).toBe(181);
    expect(unwrap(179, -179)).toBe(-181);
    expect(unwrap(365, 0)).toBe(5);
  });
});

describe('what is inside an area', () => {
  it('a circle holds what is within its radius', () => {
    const circle: Area = { kind: 'circle', center: DOM, radius: 100 };
    expect(contains(circle, DOM)).toBe(true);
    expect(contains(circle, at(45, 99))).toBe(true);
    expect(contains(circle, at(45, 101))).toBe(false);
    expect(contains(circle, at(270, 5000))).toBe(false);
  });

  it('a polygon holds what is inside its outline', () => {
    const area = square(200);
    expect(contains(area, DOM)).toBe(true);
    expect(contains(area, at(0, 95))).toBe(true);
    expect(contains(area, at(0, 105))).toBe(false);
    expect(contains(area, at(90, 105))).toBe(false);
    // The corner of a square is further away than its sides.
    expect(contains(area, at(45, 135))).toBe(true);
    expect(contains(area, at(45, 145))).toBe(false);
  });

  it('follows a polygon with a dent', () => {
    // An L: a square of 200 m with its north-east quarter taken out.
    const n = at(0, 100).lat;
    const s = at(180, 100).lat;
    const e = at(90, 100).lon;
    const w = at(270, 100).lon;
    const area: Area = {
      kind: 'polygon',
      points: [
        { lat: n, lon: w }, { lat: n, lon: DOM.lon }, { lat: DOM.lat, lon: DOM.lon },
        { lat: DOM.lat, lon: e }, { lat: s, lon: e }, { lat: s, lon: w },
      ],
    };
    expect(contains(area, at(315, 60))).toBe(true); // north-west
    expect(contains(area, at(135, 60))).toBe(true); // south-east
    expect(contains(area, at(225, 60))).toBe(true); // south-west
    expect(contains(area, at(45, 60))).toBe(false); // the dent
    // The middle of an L is not the middle of the box around it.
    const middle = centerOf(area);
    expect(middle.lat).toBeLessThan(DOM.lat);
    expect(middle.lon).toBeLessThan(DOM.lon);
    expect(contains(area, middle)).toBe(true);
  });

  it('works across the date line', () => {
    const taveuni = { lat: -16.8, lon: 179.999 };
    const circle: Area = { kind: 'circle', center: taveuni, radius: 500 };
    expect(contains(circle, { lat: -16.8, lon: -179.999 })).toBe(true); // about 210 m east
    expect(contains(circle, { lat: -16.8, lon: -179.99 })).toBe(false); // over a kilometre east

    const area = square(1000, taveuni);
    expect(area.kind === 'polygon' && area.points.some((p) => p.lon < 0)).toBe(true);
    expect(contains(area, { lat: -16.8, lon: -179.999 })).toBe(true);
    expect(contains(area, { lat: -16.8, lon: 179.998 })).toBe(true);
    expect(contains(area, { lat: -16.8, lon: -179.98 })).toBe(false);
    expect(contains(area, { lat: -16.8, lon: 0 })).toBe(false);
    const middle = centerOf(area);
    expect(distanceM(middle, taveuni)).toBeLessThan(5);
  });
});

describe('the size and middle of an area', () => {
  it('measures a polygon', () => {
    expect(polygonAreaM2((square(1000) as any).points)).toBeGreaterThan(0.99e6);
    expect(polygonAreaM2((square(1000) as any).points)).toBeLessThan(1.01e6);
    expect(areaM2({ kind: 'circle', center: DOM, radius: 100 })).toBeCloseTo(Math.PI * 1e4, 3);
    expect(polygonAreaM2([DOM, at(0, 50)])).toBe(0);
  });

  it('finds the middle', () => {
    expect(centerOf({ kind: 'circle', center: DOM, radius: 10 })).toEqual(DOM);
    expect(distanceM(centerOf(square(300)), DOM)).toBeLessThan(1);
    // Corners in a line have no surface: their average will do.
    const line = centerOf({ kind: 'polygon', points: [DOM, at(0, 100), at(0, 200)] });
    expect(distanceM(line, at(0, 100))).toBeLessThan(1);
  });

  it('says which areas can be searched', () => {
    expect(validArea(null)).toBe(false);
    expect(validArea({ kind: 'circle', center: DOM, radius: 50 })).toBe(true);
    expect(validArea({ kind: 'circle', center: DOM, radius: 0 })).toBe(false);
    expect(validArea(square(100))).toBe(true);
    expect(validArea({ kind: 'polygon', points: [DOM, at(0, 100)] })).toBe(false);
    expect(validArea({ kind: 'polygon', points: [DOM, at(0, 100), at(0, 200)] })).toBe(false);
  });
});

describe('the box around an area', () => {
  it('fits a circle', () => {
    const box = boundsOf({ kind: 'circle', center: DOM, radius: 150 });
    expect(boxHeightM(box)).toBeCloseTo(300, 0);
    expect(boxWidthM(box)).toBeCloseTo(300, 0);
    expect((box.north + box.south) / 2).toBeCloseTo(DOM.lat, 6);
    expect((box.west + box.east) / 2).toBeCloseTo(DOM.lon, 6);
  });

  it('fits a polygon', () => {
    const box = boundsOf(square(400));
    expect(boxHeightM(box)).toBeCloseTo(400, 0);
    expect(boxWidthM(box)).toBeCloseTo(400, 0);
  });

  it('takes in every longitude around a pole', () => {
    const box = boundsOf({ kind: 'circle', center: { lat: 89.99, lon: 10 }, radius: 5000 });
    expect(box.north).toBe(90);
    expect(box.east - box.west).toBe(360);
  });

  it('stays in one piece across the date line', () => {
    const box = boundsOf({ kind: 'circle', center: { lat: -16.8, lon: 179.999 }, radius: 500 });
    expect(box.west).toBeLessThan(179.999);
    expect(box.east).toBeGreaterThan(180);
    expect(boxWidthM(box)).toBeCloseTo(1000, 0);
  });
});

describe('boxes for the server', () => {
  const box: Box = { north: 52.1, south: 52.0, west: 5.0, east: 5.2 };

  it('cuts a box into four quarters', () => {
    const parts = splitBox(box);
    expect(parts).toHaveLength(4);
    expect(parts.reduce((sum, b) => sum + boxAreaM2(b), 0)).toBeCloseTo(boxAreaM2(box), -4);
    expect(Math.max(...parts.map((b) => b.north))).toBe(52.1);
    expect(Math.min(...parts.map((b) => b.south))).toBe(52.0);
    expect(Math.min(...parts.map((b) => b.west))).toBe(5.0);
    expect(Math.max(...parts.map((b) => b.east))).toBe(5.2);
  });

  it('cuts a large box into tiles that are small enough', () => {
    const large: Box = { north: 52.4, south: 52.0, west: 5.0, east: 5.6 }; // about 44 by 41 km
    const parts = tiles(large, 200e6);
    expect(parts.length).toBeGreaterThan(8);
    for (const b of parts) expect(boxAreaM2(b)).toBeLessThanOrEqual(200e6);
    expect(parts.reduce((sum, b) => sum + boxAreaM2(b), 0) / boxAreaM2(large)).toBeCloseTo(1, 2);
    expect(Math.min(...parts.map((b) => b.south))).toBe(52.0);
    expect(Math.max(...parts.map((b) => b.east))).toBe(5.6);
    // A small box stays whole.
    expect(tiles(box, 200e6)).toEqual([box]);
  });

  it('counts the equator as the widest part', () => {
    const across: Box = { north: 0.1, south: -0.1, west: 10, east: 10.2 }; // about 22 by 22 km
    for (const b of tiles(across, 200e6)) expect(boxAreaM2(b)).toBeLessThanOrEqual(200e6);
  });

  it('grows a box that is too small', () => {
    const tiny: Box = { north: DOM.lat + 0.00001, south: DOM.lat - 0.00001, west: DOM.lon - 0.00001, east: DOM.lon + 0.00001 };
    const padded = padBox(tiny, 25);
    expect(boxHeightM(padded)).toBeCloseTo(25, 0);
    expect(boxWidthM(padded)).toBeCloseTo(25, 0);
    expect((padded.north + padded.south) / 2).toBeCloseTo(DOM.lat, 7);
    expect(padBox(box, 25)).toEqual(box);
  });

  it('wraps a box across the date line into two', () => {
    expect(serverBoxes(box)).toEqual([box]);
    const parts = serverBoxes({ north: -16.7, south: -16.9, west: 179.9, east: 180.1 });
    expect(parts).toHaveLength(2);
    expect(parts[0].west).toBeCloseTo(179.9, 9);
    expect(parts[0].east).toBe(180);
    expect(parts[1].west).toBe(-180);
    expect(parts[1].east).toBeCloseTo(-179.9, 9);
    // A box that was unwrapped beyond 180 on both sides is just moved back.
    const moved = serverBoxes({ north: 1, south: 0, west: 181, east: 182 });
    expect(moved).toHaveLength(1);
    expect(moved[0].west).toBeCloseTo(-179, 9);
    expect(moved[0].east).toBeCloseTo(-178, 9);
    expect(serverBoxes({ north: 95, south: 89, west: -200, east: 200 })).toEqual([{ north: 90, south: 89, west: -180, east: 180 }]);
  });
});

describe('whether a box can hold part of an area', () => {
  const boxAround = (middle: { lat: number; lon: number }, side: number) => boundsOf({ kind: 'circle', center: middle, radius: side / 2 });

  it('for a circle', () => {
    const circle: Area = { kind: 'circle', center: DOM, radius: 100 };
    expect(touches(circle, boxAround(DOM, 20))).toBe(true); // inside the circle
    expect(touches(circle, boxAround(DOM, 5000))).toBe(true); // around the circle
    expect(touches(circle, boxAround(at(90, 140), 100))).toBe(true); // overlaps its east side
    expect(touches(circle, boxAround(at(90, 400), 100))).toBe(false);
    // A box off the corner: its nearest point is its corner, 141 m away diagonally.
    expect(touches(circle, boxAround(at(45, 200), 100))).toBe(false);
    expect(touches(circle, boxAround(at(45, 150), 100))).toBe(true);
  });

  it('for a polygon', () => {
    const area = square(200);
    expect(touches(area, boxAround(DOM, 20))).toBe(true); // the box is inside
    expect(touches(area, boxAround(DOM, 5000))).toBe(true); // the polygon is inside
    expect(touches(area, boxAround(at(90, 140), 100))).toBe(true); // overlap
    expect(touches(area, boxAround(at(90, 400), 100))).toBe(false);
    // A thin diagonal strip crosses a box without either having a corner in the other.
    const strip: Area = { kind: 'polygon', points: [at(315, 500), at(318, 500), at(135, 500), at(138, 500)] };
    expect(touches(strip, boxAround(DOM, 100))).toBe(true);
    expect(touches(strip, boxAround(at(45, 400), 100))).toBe(false);
  });

  it('across the date line', () => {
    const taveuni = { lat: -16.8, lon: 179.999 };
    const area = square(1000, taveuni);
    expect(touches(area, { north: -16.79, south: -16.81, west: -180, east: -179.998 })).toBe(true);
    expect(touches(area, { north: -16.79, south: -16.81, west: 179.99, east: 180 })).toBe(true);
    expect(touches(area, { north: -16.79, south: -16.81, west: -179.9, east: -179.8 })).toBe(false);
    const circle: Area = { kind: 'circle', center: taveuni, radius: 500 };
    expect(touches(circle, { north: -16.79, south: -16.81, west: -180, east: -179.998 })).toBe(true);
    expect(touches(circle, { north: -16.79, south: -16.81, west: -179.9, east: -179.8 })).toBe(false);
  });
});

describe('an area inside another', () => {
  const wide: Area = { kind: 'circle', center: DOM, radius: 500 };

  it('a circle inside a circle', () => {
    expect(covers(wide, { kind: 'circle', center: DOM, radius: 500 })).toBe(true);
    expect(covers(wide, { kind: 'circle', center: at(90, 200), radius: 250 })).toBe(true);
    expect(covers(wide, { kind: 'circle', center: at(90, 200), radius: 350 })).toBe(false); // sticks out
    expect(covers(wide, { kind: 'circle', center: DOM, radius: 501 })).toBe(false);
    expect(covers(wide, { kind: 'circle', center: at(90, 2000), radius: 50 })).toBe(false);
  });

  it('a polygon inside a circle: every corner is in it', () => {
    expect(covers(wide, square(400))).toBe(true); // corners 283 m out
    expect(covers(wide, square(800))).toBe(false); // corners 566 m out
    expect(covers(wide, { kind: 'polygon', points: [DOM, at(0, 100), at(90, 600)] })).toBe(false);
    expect(covers(wide, { kind: 'polygon', points: [] })).toBe(false);
  });

  it('says no for anything inside a polygon: a polygon can have dents', () => {
    expect(covers(square(1000), { kind: 'circle', center: DOM, radius: 10 })).toBe(false);
    expect(covers(square(1000), square(100))).toBe(false);
  });

  it('holds across the date line', () => {
    const taveuni = { lat: -16.8, lon: 179.999 };
    const circle: Area = { kind: 'circle', center: taveuni, radius: 1000 };
    expect(covers(circle, { kind: 'circle', center: { lat: -16.8, lon: -179.998 }, radius: 300 })).toBe(true);
    expect(covers(circle, square(800, { lat: -16.8, lon: -179.999 }))).toBe(true);
  });
});
