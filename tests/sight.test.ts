/** Could a place be in a photo, going by where the camera stood and which way it looked? */
import { describe, expect, it } from 'vitest';
import { destination } from '../src/lib/geo';
import { angleBetween, bearing, inSight, SIGHT_DEFAULTS, sightChance, sightOf } from '../src/lib/sight';

const DOM = { lat: 52.09066, lon: 5.12139 };
const at = (direction: number, metres: number, from = DOM) => destination(from, direction, metres);

describe('the direction from one place to another', () => {
  it('is 0 to the north, 90 to the east, 180 to the south and 270 to the west', () => {
    expect(bearing(DOM, at(0, 500))).toBeCloseTo(0, 2);
    expect(bearing(DOM, at(90, 500))).toBeCloseTo(90, 2);
    expect(bearing(DOM, at(180, 500))).toBeCloseTo(180, 2);
    expect(bearing(DOM, at(270, 500))).toBeCloseTo(270, 2);
    expect(bearing(DOM, at(33, 80))).toBeCloseTo(33, 2);
  });

  it('is always between 0 and 360', () => {
    for (let direction = 0; direction < 360; direction += 7) {
      const b = bearing(DOM, at(direction, 250));
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThan(360);
      expect(angleBetween(b, direction)).toBeLessThan(0.01);
    }
  });

  it('works on the other half of the world', () => {
    const sydney = { lat: -33.8568, lon: 151.2153 };
    expect(bearing(sydney, at(135, 1000, sydney))).toBeCloseTo(135, 1);
    const fiji = { lat: -16.8, lon: 179.9995 };
    expect(bearing(fiji, at(90, 500, fiji))).toBeCloseTo(90, 1); // across the date line
  });
});

describe('the angle between two directions', () => {
  it('is the short way round', () => {
    expect(angleBetween(10, 350)).toBe(20);
    expect(angleBetween(350, 10)).toBe(20);
    expect(angleBetween(0, 180)).toBe(180);
    expect(angleBetween(90, 90)).toBe(0);
    expect(angleBetween(90, 271)).toBe(179);
  });

  it('takes directions that went round more than once', () => {
    expect(angleBetween(730, 10)).toBe(0);
    expect(angleBetween(-10, 10)).toBe(20);
    expect(angleBetween(-90, 450)).toBe(180);
  });
});

describe('how a place lies in the view of a camera', () => {
  it('says how far it is, and how far off the middle of the view', () => {
    const ahead = sightOf(DOM, 90, at(90, 100));
    expect(ahead.distance).toBeCloseTo(100, 3);
    expect(ahead.off).toBeCloseTo(0, 2);

    const aside = sightOf(DOM, 90, at(120, 200));
    expect(aside.distance).toBeCloseTo(200, 3);
    expect(aside.off).toBeCloseTo(30, 2);

    expect(sightOf(DOM, 350, at(10, 50)).off).toBeCloseTo(20, 2);
    expect(sightOf(DOM, 90, at(270, 50)).off).toBeCloseTo(180, 2);
  });
});

describe('the chance that the place is in the picture', () => {
  it('halves at the distance that was set, in the middle of the view', () => {
    expect(sightChance({ distance: 300, off: 0 })).toBeCloseTo(0.5, 9);
    expect(sightChance({ distance: 100, off: 0 }, { halfAngle: 30, reach: 100 })).toBeCloseTo(0.5, 9);
    expect(sightChance({ distance: 900, off: 0 })).toBeCloseTo(0.25, 9);
  });

  it('is lower the further away the place is', () => {
    let last = 2;
    for (const distance of [10, 20, 50, 100, 300, 1000, 5000]) {
      const chance = sightChance({ distance, off: 10 });
      expect(chance).toBeLessThan(last);
      expect(chance).toBeGreaterThan(0);
      last = chance;
    }
  });

  it('is lower the further off the middle of the view the place is', () => {
    let last = 2;
    for (const off of [0, 5, 10, 20, 30, 45, 90]) {
      const chance = sightChance({ distance: 100, off });
      expect(chance).toBeLessThan(last);
      last = chance;
    }
  });

  it('leaves about a third at the edge of the picture', () => {
    const middle = sightChance({ distance: 100, off: 0 });
    expect(sightChance({ distance: 100, off: SIGHT_DEFAULTS.halfAngle }) / middle).toBeCloseTo(Math.exp(-1.125), 9);
    // With a wider view, more is left at the same angle.
    expect(sightChance({ distance: 100, off: 30 }, { halfAngle: 60, reach: 300 })).toBeGreaterThan(sightChance({ distance: 100, off: 30 }));
  });

  it('is a toss-up for a camera that stands on the spot, whichever way it looks', () => {
    expect(sightChance({ distance: 3, off: 0 })).toBeCloseTo(0.5 / (1 + 3 / 300), 9);
    expect(sightChance({ distance: 3, off: 170 })).toBe(sightChance({ distance: 3, off: 0 }));
  });

  it('never goes outside 0 to 1', () => {
    for (const distance of [0, 7.9, 8, 300, 1e6]) {
      for (const off of [0, 30, 180]) {
        const chance = sightChance({ distance, off });
        expect(chance).toBeGreaterThanOrEqual(0);
        expect(chance).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('whether a photo is offered at all', () => {
  it('is when the place is within one and a half times half the view', () => {
    expect(inSight({ distance: 100, off: 0 })).toBe(true);
    expect(inSight({ distance: 100, off: 45 })).toBe(true);
    expect(inSight({ distance: 100, off: 45.1 })).toBe(false);
    expect(inSight({ distance: 100, off: 60 }, { halfAngle: 45, reach: 300 })).toBe(true);
  });

  it('is for a camera on the spot, whichever way it looks', () => {
    expect(inSight({ distance: 7.9, off: 180 })).toBe(true);
    expect(inSight({ distance: 8, off: 180 })).toBe(false);
  });
});
