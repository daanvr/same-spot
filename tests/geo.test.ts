import { describe, expect, it } from 'vitest';
import { destination, distanceM, formatLatLon, formatMeters, parseLatLon } from '../src/lib/geo';

const near = (got: { lat: number; lon: number } | null, lat: number, lon: number) => {
  expect(got).not.toBeNull();
  expect(got!.lat).toBeCloseTo(lat, 4);
  expect(got!.lon).toBeCloseTo(lon, 4);
};

describe('parseLatLon', () => {
  it('reads plain decimals', () => {
    near(parseLatLon('52.0907, 5.1214'), 52.0907, 5.1214);
    near(parseLatLon(' 52.0907 5.1214 '), 52.0907, 5.1214);
    near(parseLatLon('52.0907;5.1214'), 52.0907, 5.1214);
    near(parseLatLon('-33.8568, 151.2153'), -33.8568, 151.2153);
    near(parseLatLon('lat 52.0907 lon 5.1214'), 52.0907, 5.1214);
  });

  it('reads decimal commas', () => {
    near(parseLatLon('52,0907 5,1214'), 52.0907, 5.1214);
    near(parseLatLon('52,0907, 5,1214'), 52.0907, 5.1214);
  });

  it('reads hemisphere letters after or before the numbers', () => {
    near(parseLatLon('52.0907 N 5.1214 E'), 52.0907, 5.1214);
    near(parseLatLon('52.0907N, 5.1214E'), 52.0907, 5.1214);
    near(parseLatLon('33.4489 S, 70.6693 W'), -33.4489, -70.6693);
    near(parseLatLon('S 33.4489 W 70.6693'), -33.4489, -70.6693);
    near(parseLatLon('N 52.0907, E 5.1214'), 52.0907, 5.1214);
  });

  it('puts longitude-first input the right way round', () => {
    near(parseLatLon('5.1214 E 52.0907 N'), 52.0907, 5.1214);
    near(parseLatLon('W 70.6693 S 33.4489'), -33.4489, -70.6693);
    near(parseLatLon('Point(5.1214 52.0907)'), 52.0907, 5.1214);
  });

  it('applies a single letter to the number it stands next to', () => {
    near(parseLatLon('52.0907, 5.1214 W'), 52.0907, -5.1214);
    near(parseLatLon('52.0907, W 5.1214'), 52.0907, -5.1214);
    near(parseLatLon('S 33.4489, 151.2'), -33.4489, 151.2);
  });

  it('reads degrees, minutes and seconds', () => {
    near(parseLatLon('52°5′26″N 5°7′17″E'), 52.090556, 5.121389);
    near(parseLatLon('52° 5\' 26" N, 5° 7\' 17" E'), 52.090556, 5.121389);
    near(parseLatLon('33°51′35″S 151°12′40″E'), -33.859722, 151.211111);
    near(parseLatLon('5°7′17″E 52°5′26″N'), 52.090556, 5.121389);
    near(parseLatLon('N 52°5′26″ E 5°7′17″'), 52.090556, 5.121389);
    near(parseLatLon('S 33°26′56″ W 70°40′10″'), -33.448889, -70.669444);
    near(parseLatLon('52.0907° N, 5.1214° E'), 52.0907, 5.1214);
    near(parseLatLon('52°5.433′N 5°7.283′E'), 52.09055, 5.121383);
  });

  it('reads map links and geo: URIs', () => {
    near(parseLatLon('https://www.openstreetmap.org/#map=17/52.0907/5.1214'), 52.0907, 5.1214);
    near(parseLatLon('https://www.openstreetmap.org/?mlat=52.0907&mlon=5.1214'), 52.0907, 5.1214);
    near(parseLatLon('https://www.google.com/maps/@52.0907,5.1214,17z'), 52.0907, 5.1214);
    near(parseLatLon('geo:52.0907,5.1214'), 52.0907, 5.1214);
  });

  it('refuses what is not a position', () => {
    expect(parseLatLon('')).toBeNull();
    expect(parseLatLon('Dom Tower')).toBeNull();
    expect(parseLatLon('52.0907')).toBeNull();
    expect(parseLatLon('1, 2, 3')).toBeNull();
    expect(parseLatLon('95, 5')).toBeNull();
    expect(parseLatLon('52, 200')).toBeNull();
    expect(parseLatLon('52.09 N 5.12 N')).toBeNull();
    expect(parseLatLon('52.09 E 5.12 W')).toBeNull();
  });
});

describe('distances', () => {
  const dom = { lat: 52.0907, lon: 5.1214 };

  it('measures along the globe', () => {
    expect(distanceM(dom, dom)).toBe(0);
    expect(distanceM({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeGreaterThan(111_000);
    expect(distanceM({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeLessThan(111_400);
    // Utrecht to Dam Square in Amsterdam: about 35 km.
    const km = distanceM(dom, { lat: 52.3731, lon: 4.8922 }) / 1000;
    expect(km).toBeGreaterThan(34);
    expect(km).toBeLessThan(36);
  });

  it('finds the point at a bearing and distance', () => {
    for (const bearing of [0, 45, 90, 180, 270]) {
      const there = destination(dom, bearing, 250);
      expect(distanceM(dom, there)).toBeCloseTo(250, 1);
    }
    const north = destination(dom, 0, 1000);
    expect(north.lat).toBeGreaterThan(dom.lat);
    expect(north.lon).toBeCloseTo(dom.lon, 6);
    const east = destination(dom, 90, 1000);
    expect(east.lon).toBeGreaterThan(dom.lon);
  });
});

describe('formatting', () => {
  it('writes coordinates with six decimals', () => {
    expect(formatLatLon({ lat: 52.0907, lon: 5.1214 })).toBe('52.090700, 5.121400');
    expect(formatLatLon({ lat: -33.85678912, lon: 151.2 }, 4)).toBe('-33.8568, 151.2000');
  });

  it('writes distances in metres or kilometres', () => {
    expect(formatMeters(0)).toBe('0 m');
    expect(formatMeters(5.56)).toBe('5.6 m');
    expect(formatMeters(15)).toBe('15 m');
    expect(formatMeters(350.4)).toBe('350 m');
    expect(formatMeters(1200)).toBe('1.2 km');
    expect(formatMeters(25_000)).toBe('25 km');
    expect(formatMeters(1200, 'nl')).toBe('1,2 km');
  });
});
