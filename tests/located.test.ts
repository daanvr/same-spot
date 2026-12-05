/**
 * Finding files by where they are on the map. Commons is played by a fake
 * that answers like the real location search did when this was written (see
 * src/api/located.ts): the files of one box, at most 500, nearest to the
 * middle first, and no next page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coordsOf } from '../src/api/commons';
import { ApiError } from '../src/api/http';
import { areaKey, BOX_LIMIT, forgetLocated, locatedFiles, selectLocated, type LocatedFile } from '../src/api/located';
import { boundsOf, boxAreaM2, type Area, type Box } from '../src/lib/area';
import { destination, distanceM } from '../src/lib/geo';
import type { LatLon } from '../src/lib/model';

const DOM: LatLon = { lat: 52.09066, lon: 5.12139 };
const at = (bearing: number, metres: number, from = DOM) => destination(from, bearing, metres);
const around = (radius: number, center = DOM): Area => ({ kind: 'circle', center, radius });

interface Known {
  id: number;
  title?: string;
  camera?: LatLon;
  object?: LatLon;
}

/** Commons, as far as its location search goes. */
class Commons {
  files: Known[] = [];
  /** Every request, in order. */
  asked: URLSearchParams[] = [];
  /** Answer this many requests with "too busy" before answering properly. */
  busy = 0;
  /** Refuse boxes larger than this (m²), as the real one does above 400 km². */
  largest = 400e6;
  /** Every box is full of files nobody has seen before. */
  endless = false;
  /** Give only the coordinates of this many pages at first; the rest comes with a second request. */
  coordinatesFirst = Infinity;
  /** Called after each answer. */
  afterAnswer: (() => void) | null = null;
  private made = 0;

  boxes(): Box[] {
    return this.asked.filter((q) => !q.get('cocontinue')).map((q) => {
      const [north, west, south, east] = (q.get('ggsbbox') ?? '').split('|').map(Number);
      return { north, west, south, east };
    });
  }

  private page(f: Known, index: number, withCoordinates: boolean) {
    const coordinates = [
      ...(f.camera ? [{ lat: f.camera.lat, lon: f.camera.lon, primary: true, type: 'camera' }] : []),
      ...(f.object ? [{ lat: f.object.lat, lon: f.object.lon, primary: false, type: 'landmark' }] : []),
    ];
    return { pageid: f.id, ns: 6, title: f.title ?? `File:Photo ${f.id}.jpg`, index, ...(withCoordinates ? { coordinates } : {}) };
  }

  fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe('https://commons.wikimedia.org/w/api.php');
    const q = url.searchParams;
    this.asked.push(q);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    try {
      expect(q.get('action')).toBe('query');
      expect(q.get('generator')).toBe('geosearch');
      expect(q.get('ggsnamespace')).toBe('6');
      expect(q.get('ggsprimary')).toBe('all');
      expect(q.get('prop')).toBe('coordinates');
      expect(q.get('coprimary')).toBe('all');
      expect(q.get('coprop')).toBe('type');
      if (this.busy > 0) {
        this.busy--;
        return json({ error: { code: 'cirrussearch-too-busy-error', info: 'Search is currently too busy. Please try again later.' } });
      }
      const [north, west, south, east] = (q.get('ggsbbox') ?? '').split('|').map(Number);
      // The server only knows longitudes that exist, and boxes the right way up.
      expect(north).toBeGreaterThan(south);
      expect(east).toBeGreaterThan(west);
      expect(Math.max(Math.abs(west), Math.abs(east))).toBeLessThanOrEqual(180);
      expect(Math.max(Math.abs(north), Math.abs(south))).toBeLessThanOrEqual(90);
      const size = boxAreaM2({ north, south, west, east });
      if (size < 100 || size > this.largest) return json({ error: { code: 'toobig', info: 'Bounding box is too big' } });

      const limit = Number(q.get('ggslimit'));
      const middle = { lat: (north + south) / 2, lon: (west + east) / 2 };
      let hits: Known[];
      if (this.endless) {
        hits = Array.from({ length: limit }, () => ({ id: ++this.made + 1e6, camera: middle }));
      } else {
        const inside = (p?: LatLon) => !!p && p.lat <= north && p.lat >= south && p.lon >= west && p.lon <= east;
        const nearest = (f: Known) => Math.min(...[f.camera, f.object].filter(inside).map((p) => distanceM(middle, p!)));
        hits = this.files
          .filter((f) => inside(f.camera) || inside(f.object))
          .map((f) => ({ f, d: nearest(f) }))
          .sort((a, b) => a.d - b.d)
          .slice(0, limit)
          .map(({ f }) => f);
      }
      const second = !!q.get('cocontinue');
      const cut = this.coordinatesFirst;
      const pages = hits.map((f, i) => this.page(f, i, second ? i >= cut : i < cut));
      if (!second && hits.length > cut) return json({ continue: { cocontinue: `${hits[cut].id}|1`, continue: '||' }, query: { pages } });
      return json({ batchcomplete: true, query: { pages } });
    } finally {
      this.afterAnswer?.();
    }
  };
}

let commons: Commons;

/** Let the pauses between tries pass at once. */
async function withoutThePause<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const result = work.finally(() => { done = true; });
  result.catch(() => {});
  while (!done) await vi.advanceTimersByTimeAsync(250);
  return result;
}

beforeEach(() => {
  commons = new Commons();
  forgetLocated();
  vi.stubGlobal('fetch', commons.fetch);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('which position is which', () => {
  const page = (coordinates: unknown[]) => ({ ns: 6, title: 'File:A.jpg', pageid: 1, coordinates });

  it('takes the type "camera" as where the camera stood, and the rest as where the subject is', () => {
    expect(coordsOf(page([
      { lat: 52.09071288, lon: 5.1150316, primary: true, type: 'camera' },
      { lat: 52.09061867, lon: 5.12141907, primary: false, type: 'landmark' },
    ]))).toEqual({ camera: { lat: 52.090713, lon: 5.115032 }, object: { lat: 52.090619, lon: 5.121419 } });
    expect(coordsOf(page([{ lat: 1, lon: 2, primary: false, type: 'object' }]))).toEqual({ object: { lat: 1, lon: 2 } });
  });

  it('takes a main position of another type as the subject', () => {
    // A page with a general coordinates template: "File:Domplein, Utrecht, NL.jpg" is one.
    expect(coordsOf(page([{ lat: 52.090833, lon: 5.121944, primary: true, type: 'landmark' }])))
      .toEqual({ object: { lat: 52.090833, lon: 5.121944 } });
  });

  it('takes a main position without a type as the camera', () => {
    expect(coordsOf(page([{ lat: 1, lon: 2, primary: true }]))).toEqual({ camera: { lat: 1, lon: 2 } });
    expect(coordsOf(page([{ lat: 1, lon: 2, primary: true, type: null }]))).toEqual({ camera: { lat: 1, lon: 2 } });
  });

  it('skips what is not a position', () => {
    expect(coordsOf(page([{ lat: '1', lon: 2 }, null, {}]))).toEqual({});
    expect(coordsOf({ ns: 6, title: 'File:A.jpg' })).toEqual({});
  });
});

describe('finding the files of an area', () => {
  it('finds files by where the camera stood and by where the subject is', async () => {
    commons.files = [
      { id: 1, camera: at(90, 40) },
      { id: 2, object: at(180, 60) },
      { id: 3, camera: at(270, 3000), object: DOM }, // taken from far away
      { id: 4, camera: at(0, 3000) }, // not here at all
    ];
    const result = await locatedFiles(around(100));
    expect(result.complete).toBe(true);
    expect(result.asked).toBe(1);
    expect(result.files.map((f) => f.mid).sort()).toEqual(['M1', 'M2', 'M3']);
    // Every position of a file comes along, also the one outside the area.
    const far = result.files.find((f) => f.mid === 'M3')!;
    expect(far.object).toEqual({ lat: 52.09066, lon: 5.12139 });
    expect(distanceM(far.camera!, at(270, 3000))).toBeLessThan(1);
    expect(far.title).toBe('File:Photo 3.jpg');
  });

  it('leaves out what is not a picture', async () => {
    commons.files = [
      { id: 1, camera: DOM, title: 'File:Carillon.ogg' },
      { id: 2, camera: DOM, title: 'File:Plan of the tower.pdf' },
      { id: 3, camera: DOM, title: 'File:Tower.JPG' },
      { id: 4, camera: DOM, title: 'File:Tower plan.svg' },
      { id: 5, camera: DOM, title: 'File:Tower.webm' },
    ];
    const result = await locatedFiles(around(50));
    expect(result.files.map((f) => f.title).sort()).toEqual(['File:Tower plan.svg', 'File:Tower.JPG']);
  });

  it('asks the server for one box around the area', async () => {
    await locatedFiles(around(150));
    expect(commons.boxes()).toHaveLength(1);
    const want = boundsOf(around(150));
    const got = commons.boxes()[0];
    for (const side of ['north', 'south', 'west', 'east'] as const) expect(got[side]).toBeCloseTo(want[side], 5);
    expect(commons.asked[0].get('ggslimit')).toBe(String(BOX_LIMIT));
  });

  it('never asks for a box the server finds too small', async () => {
    commons.files = [{ id: 1, camera: DOM }];
    const result = await locatedFiles(around(2)); // 4 by 4 metres
    expect(result.files).toHaveLength(1);
    expect(boxAreaM2(commons.boxes()[0])).toBeGreaterThan(400);
  });

  it('follows the second request for the last coordinates', async () => {
    commons.files = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, camera: at(i * 12, 20 + i) }));
    commons.coordinatesFirst = 20;
    const result = await locatedFiles(around(100));
    expect(commons.asked).toHaveLength(2);
    expect(commons.asked[1].get('cocontinue')).toBeTruthy();
    expect(result.files).toHaveLength(30);
    expect(result.files.every((f) => f.camera)).toBe(true);
  });

  it('skips pages that come without a position', async () => {
    commons.files = [{ id: 1, camera: DOM }, { id: 2 }];
    // A page the search gave but the coordinates did not: it can only be left out.
    const real = commons.fetch;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const res = await real(input, init);
      const body = await res.json();
      body.query.pages.push({ pageid: 2, ns: 6, title: 'File:Photo 2.jpg' });
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const result = await locatedFiles(around(50));
    expect(result.files.map((f) => f.mid)).toEqual(['M1']);
  });

  it('cuts a full box into four and asks again, until it has everything', async () => {
    // 1,200 photos spread over a square kilometre: more than one box can give.
    commons.files = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1,
      camera: { lat: DOM.lat + ((i % 40) - 19.5) * 0.0002, lon: DOM.lon + (Math.floor(i / 40) - 14.5) * 0.0004 },
    }));
    const steps: number[] = [];
    const result = await locatedFiles(around(700), { onProgress: (p) => steps.push(p.files.length) });
    expect(result.complete).toBe(true);
    expect(result.files).toHaveLength(1200);
    expect(result.asked).toBeGreaterThan(1);
    expect(result.asked).toBeLessThanOrEqual(21);
    // What is found grows as the boxes come in, starting with the 500 in the middle.
    expect(steps[0]).toBe(500);
    expect(steps[steps.length - 1]).toBe(1200);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
  });

  it('only asks for boxes that can hold part of the area', async () => {
    // 4,800 photos spread evenly over 1.4 by 1.4 km: the box is full, and so are its quarters (1,200 each).
    commons.files = Array.from({ length: 4800 }, (_, i) => ({
      id: i + 1,
      camera: { lat: DOM.lat + ((i % 80) - 39.5) * 0.0001575, lon: DOM.lon + (Math.floor(i / 80) - 29.5) * 0.000342 },
    }));
    const noLimit = { maxFiles: 1e9 };
    const whole = await locatedFiles({ kind: 'polygon', points: [at(315, 1000), at(45, 1000), at(135, 1000), at(225, 1000)] }, noLimit);
    expect(whole.complete).toBe(true);
    expect(whole.asked).toBe(21); // the box, its four quarters and their sixteen quarters
    // A strip of 35 m from corner to corner: six of the sixteen have nothing of it.
    const strip: Area = { kind: 'polygon', points: [at(315, 1000), at(317, 1000), at(135, 1000), at(137, 1000)] };
    const result = await locatedFiles(strip, noLimit);
    expect(result.complete).toBe(true);
    expect(result.asked).toBe(15);
  });

  it('stops within its budget when the boxes never empty, and says the answer is incomplete', async () => {
    commons.endless = true;
    const result = await locatedFiles(around(500), { maxBoxes: 6, maxFiles: 1e9 });
    expect(result.complete).toBe(false);
    expect(result.stopped).toBe('budget');
    expect(result.asked).toBe(6);
    expect(commons.asked).toHaveLength(6);
    expect(result.files).toHaveLength(6 * BOX_LIMIT);
  });

  it('stops when it has as many files as it may keep', async () => {
    commons.endless = true;
    const result = await locatedFiles(around(500), { maxBoxes: 100, maxFiles: 1500 });
    expect(result.complete).toBe(false);
    expect(result.asked).toBe(3);
    expect(result.files).toHaveLength(1500);
  });

  it('does not cut a small box further: that many photos are at one place', async () => {
    commons.files = Array.from({ length: 600 }, (_, i) => ({ id: i + 1, object: DOM }));
    const result = await locatedFiles(around(30));
    expect(result.complete).toBe(false);
    expect(result.stopped).toBe('crowded');
    expect(result.files).toHaveLength(500);
    expect(result.asked).toBe(5); // the box, and its four quarters of 30 m
  });

  it('asks for a box in parts when the server finds it too large', async () => {
    commons.largest = 20e6; // stricter than this code expects
    commons.files = [{ id: 1, camera: at(45, 4000) }, { id: 2, camera: at(225, 4000) }];
    const result = await locatedFiles(around(5000)); // a box of 100 km²
    expect(result.complete).toBe(true);
    expect(result.files.map((f) => f.mid).sort()).toEqual(['M1', 'M2']);
    expect(result.asked).toBeGreaterThan(4);
  });

  it('cuts a very large area into tiles beforehand', async () => {
    commons.files = [{ id: 1, camera: at(0, 20_000) }];
    const large: Area = { kind: 'polygon', points: [at(315, 30_000), at(45, 30_000), at(135, 30_000), at(225, 30_000)] };
    const result = await locatedFiles(large); // about 42 by 42 km
    expect(result.complete).toBe(true);
    expect(result.files).toHaveLength(1);
    for (const box of commons.boxes()) expect(boxAreaM2(box)).toBeLessThanOrEqual(200e6);
    expect(result.asked).toBeGreaterThanOrEqual(9);
  });

  it('tries again when the search is too busy', async () => {
    commons.files = [{ id: 1, camera: DOM }];
    commons.busy = 2;
    const result = await withoutThePause(locatedFiles(around(100)));
    expect(result.files).toHaveLength(1);
    expect(commons.asked).toHaveLength(3);
    expect(result.asked).toBe(1);
  });

  it('gives up when the search stays too busy', async () => {
    commons.busy = 99;
    const failed = await withoutThePause(locatedFiles(around(100)).catch((err) => err));
    expect(failed).toBeInstanceOf(ApiError);
    expect((failed as ApiError).code).toBe('cirrussearch-too-busy-error');
    expect(commons.asked).toHaveLength(5); // four waits, each longer than the one before
  });

  it('keeps what it found when the search gets too busy part of the way', async () => {
    commons.files = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1,
      camera: { lat: DOM.lat + ((i % 40) - 19.5) * 0.0002, lon: DOM.lon + (Math.floor(i / 40) - 14.5) * 0.0004 },
    }));
    // The first box is answered (two requests would also do); after that the search is busy.
    commons.afterAnswer = () => { if (commons.asked.length === 1) commons.busy = 99; };
    const result = await withoutThePause(locatedFiles(around(700)));
    expect(result.complete).toBe(false);
    expect(result.stopped).toBe('busy');
    expect(result.files).toHaveLength(500);
    expect(result.asked).toBe(2);
  });

  it('picks up where it stopped: a box that was answered is not asked again', async () => {
    commons.files = Array.from({ length: 1200 }, (_, i) => ({
      id: i + 1,
      camera: { lat: DOM.lat + ((i % 40) - 19.5) * 0.0002, lon: DOM.lon + (Math.floor(i / 40) - 14.5) * 0.0004 },
    }));
    commons.afterAnswer = () => { if (commons.asked.length === 3) commons.busy = 99; };
    const first = await withoutThePause(locatedFiles(around(700)));
    expect(first.stopped).toBe('busy');
    const answered = commons.boxes().slice(0, 3).map((b) => JSON.stringify(b));
    commons.afterAnswer = null;
    commons.busy = 0;
    commons.asked = [];
    const second = await locatedFiles(around(700));
    expect(second.complete).toBe(true);
    expect(second.files).toHaveLength(1200);
    for (const box of commons.boxes()) expect(answered).not.toContain(JSON.stringify(box));
    // The same again costs nothing at all, until the answers are forgotten.
    commons.asked = [];
    expect((await locatedFiles(around(700))).files).toHaveLength(1200);
    expect(commons.asked).toHaveLength(0);
    forgetLocated();
    await locatedFiles(around(700));
    expect(commons.asked.length).toBeGreaterThan(0);
  });

  it('stops when it is called off', async () => {
    commons.endless = true;
    const controller = new AbortController();
    commons.afterAnswer = () => { if (commons.asked.length === 2) controller.abort(); };
    const failed = await locatedFiles(around(500), { signal: controller.signal }).catch((err) => err);
    expect((failed as Error).name).toBe('AbortError');
    expect(commons.asked).toHaveLength(2);
  });

  it('stops waiting for a busy search when it is called off', async () => {
    commons.busy = 3;
    const controller = new AbortController();
    const work = locatedFiles(around(100), { signal: controller.signal }).catch((err) => err);
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    const failed = await work;
    expect((failed as Error).name).toBe('AbortError');
    expect(commons.asked).toHaveLength(1);
  });

  it('asks on both sides of the date line', async () => {
    const taveuni = { lat: -16.8, lon: 179.999 };
    commons.files = [{ id: 1, camera: { lat: -16.8, lon: -179.9995 } }, { id: 2, camera: { lat: -16.8, lon: 179.997 } }];
    const result = await locatedFiles(around(500, taveuni));
    expect(result.files.map((f) => f.mid).sort()).toEqual(['M1', 'M2']);
    expect(result.asked).toBe(1);
    const boxes = commons.boxes();
    expect(boxes).toHaveLength(2);
    expect(boxes[0].east).toBe(180);
    expect(boxes[1].west).toBe(-180);
  });
});

describe('which files are inside the area', () => {
  const files: LocatedFile[] = [
    { mid: 'M1', title: 'File:Camera near.jpg', camera: at(90, 40) },
    { mid: 'M2', title: 'File:Subject here.jpg', object: at(180, 10) },
    { mid: 'M3', title: 'File:From far away.jpg', camera: at(270, 3000), object: at(0, 5) },
    { mid: 'M4', title: 'File:Looking elsewhere.jpg', camera: at(0, 20), object: at(45, 2000) },
    { mid: 'M5', title: 'File:Outside.jpg', camera: at(0, 500) },
  ];
  const mids = (list: { mid: string }[]) => list.map((c) => c.mid);

  it('goes by the subject where that is known, and otherwise by the camera', () => {
    const found = selectLocated(files, around(100), 'best');
    // M4 was taken here, but of something two kilometres away.
    expect(mids(found)).toEqual(['M3', 'M2', 'M1']);
    expect(found.map((c) => c.by)).toEqual(['object', 'object', 'camera']);
    expect(found[0].distance).toBeCloseTo(5, 0);
    expect(distanceM(found[2].at, at(90, 40))).toBeLessThan(0.01);
  });

  it('goes by the subject only', () => {
    const found = selectLocated(files, around(100), 'object');
    expect(mids(found)).toEqual(['M3', 'M2']);
    expect(found.every((c) => c.by === 'object')).toBe(true);
  });

  it('goes by the camera only', () => {
    const found = selectLocated(files, around(100), 'camera');
    expect(mids(found)).toEqual(['M4', 'M1']);
    expect(found.every((c) => c.by === 'camera')).toBe(true);
  });

  it('keeps to the outline of a polygon', () => {
    // A triangle north of the tower: the box around it holds more than it does.
    const triangle: Area = { kind: 'polygon', points: [at(0, 100), at(60, 100), at(300, 100)] };
    const here: LocatedFile[] = [
      { mid: 'M1', title: 'File:In.jpg', camera: at(0, 60) },
      { mid: 'M2', title: 'File:In the box, not in the triangle.jpg', camera: at(50, 40) },
      { mid: 'M3', title: 'File:South.jpg', camera: at(180, 20) },
    ];
    expect(mids(selectLocated(here, triangle, 'best'))).toEqual(['M1']);
  });

  it('puts the nearest first, and files at one place in the order of their names', () => {
    const here: LocatedFile[] = [
      { mid: 'M1', title: 'File:Tower 10.jpg', object: DOM },
      { mid: 'M2', title: 'File:Tower 2.jpg', object: DOM },
      { mid: 'M3', title: 'File:Nearer.jpg', camera: at(0, 1) },
      { mid: 'M4', title: 'File:Far.jpg', camera: at(0, 90) },
    ];
    expect(mids(selectLocated(here, around(100, at(0, 1)), 'best'))).toEqual(['M3', 'M2', 'M1', 'M4']);
  });
});

describe('an area as a text', () => {
  it('is the same for the same area, and different for another', () => {
    expect(areaKey(around(100))).toBe(areaKey({ kind: 'circle', center: { ...DOM }, radius: 100 }));
    expect(areaKey(around(100))).not.toBe(areaKey(around(101)));
    const polygon: Area = { kind: 'polygon', points: [at(0, 100), at(120, 100), at(240, 100)] };
    expect(areaKey(polygon)).toMatch(/^polygon:/);
    expect(areaKey(polygon)).not.toBe(areaKey({ kind: 'polygon', points: [at(0, 100), at(120, 100), at(240, 101)] }));
  });
});
