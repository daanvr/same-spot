/** Which photos may show the item, and in which order they are offered. */
import { describe, expect, it } from 'vitest';
import { combined, rank, reasonChance, type Candidate, type RankInput, type Reason } from '../src/lib/candidates';
import { destination } from '../src/lib/geo';
import { sightChance } from '../src/lib/sight';

const PLACE = { lat: 52.09066, lon: 5.12139 };
const at = (direction: number, metres: number, from = PLACE) => destination(from, direction, metres);
const title = (n: number) => `File:Photo ${n}.jpg`;

/** What is known when the list is made, with every side switched on and nothing found. */
const input = (over: Partial<RankInput> = {}): RankInput => ({
  place: PLACE,
  radius: 100,
  reach: 500,
  use: { depicts: true, near: true, sight: true, category: true, neighbours: true },
  depicts: new Map(),
  located: [],
  headings: new Map(),
  category: new Map(),
  neighbours: new Map(),
  ...over,
});

const only = (side: keyof RankInput['use']) => ({ depicts: false, near: false, sight: false, category: false, neighbours: false, [side]: true });
const byMid = (list: Candidate[]) => Object.fromEntries(list.map((c) => [c.mid, c]));
const mids = (list: Candidate[]) => list.map((c) => c.mid);

describe('how much one reason counts', () => {
  it('is certain for a file that says it depicts the item', () => {
    expect(reasonChance({ kind: 'depicts' }, 100)).toBe(1);
  });

  it('is nearly certain for a subject right there, and still likely at the edge of the circle', () => {
    expect(reasonChance({ kind: 'object', distance: 0 }, 100)).toBeCloseTo(0.95, 9);
    expect(reasonChance({ kind: 'object', distance: 50 }, 100)).toBeCloseTo(0.775, 9);
    expect(reasonChance({ kind: 'object', distance: 100 }, 100)).toBeCloseTo(0.6, 9);
    expect(reasonChance({ kind: 'object', distance: 400 }, 100)).toBeCloseTo(0.6, 9);
    expect(reasonChance({ kind: 'object', distance: 5 }, 0)).toBeCloseTo(0.6, 9); // no circle to speak of
  });

  it('goes by the view for a camera that looked that way', () => {
    expect(reasonChance({ kind: 'sight', distance: 0, off: 0, by: 'heading', chance: 1 }, 100)).toBeCloseTo(0.85, 9);
    expect(reasonChance({ kind: 'sight', distance: 300, off: 0, by: 'object', chance: 0.5 }, 100)).toBeCloseTo(0.425, 9);
  });

  it('is the same for every file in the category', () => {
    expect(reasonChance({ kind: 'category', category: 'Category:Dom Tower' }, 100)).toBe(0.7);
  });

  it('fades with the minutes, or else with the uploads, between it and a photo that shows the item', () => {
    expect(reasonChance({ kind: 'neighbour', steps: 4, minutes: 0 }, 100)).toBeCloseTo(0.6, 9);
    expect(reasonChance({ kind: 'neighbour', steps: 1, minutes: 10 }, 100)).toBeCloseTo(0.6 / Math.E, 9);
    expect(reasonChance({ kind: 'neighbour', steps: 1 }, 100)).toBeCloseTo(0.5, 9);
    expect(reasonChance({ kind: 'neighbour', steps: 2 }, 100)).toBeCloseTo(0.25, 9);
    expect(reasonChance({ kind: 'neighbour', steps: 0 }, 100)).toBeCloseTo(0.5, 9);
  });

  it('is low for a camera that merely stood nearby', () => {
    expect(reasonChance({ kind: 'camera', distance: 0 }, 100)).toBeCloseTo(0.45, 9);
    expect(reasonChance({ kind: 'camera', distance: 100 }, 100)).toBeCloseTo(0.225, 9);
  });

  it('puts the sides in the order that holds in practice', () => {
    const best: Reason[] = [
      { kind: 'depicts' },
      { kind: 'object', distance: 0 },
      { kind: 'sight', distance: 0, off: 0, by: 'heading', chance: 1 },
      { kind: 'category', category: 'Category:X' },
      { kind: 'neighbour', steps: 1, minutes: 0 },
      { kind: 'camera', distance: 0 },
    ];
    const chances = best.map((r) => reasonChance(r, 100));
    expect([...chances].sort((a, b) => b - a)).toEqual(chances);
    expect(new Set(chances).size).toBe(chances.length);
  });
});

describe('several reasons together', () => {
  it('each take away part of the doubt the others leave', () => {
    expect(combined([])).toBe(0);
    expect(combined([0.7])).toBeCloseTo(0.7, 9);
    expect(combined([0.5, 0.5])).toBeCloseTo(0.75, 9);
    expect(combined([0.7, 0.45, 0.25])).toBeCloseTo(1 - 0.3 * 0.55 * 0.75, 9);
    expect(combined([1, 0.2])).toBe(1);
  });

  it('never leave 0 to 1', () => {
    expect(combined([1.4])).toBe(1);
    expect(combined([-3, 0.5])).toBeCloseTo(0.5, 9);
  });
});

describe('the photos that are offered', () => {
  it('are the files that say they depict the item', () => {
    const list = rank(input({ depicts: new Map([['M1', title(1)], ['M2', title(2)]]) }));

    expect(list).toEqual([
      { mid: 'M1', title: title(1), chance: 1, reasons: [{ kind: 'depicts' }] },
      { mid: 'M2', title: title(2), chance: 1, reasons: [{ kind: 'depicts' }] },
    ]);
  });

  it('are the files whose subject is within the circle, and then those whose camera is', () => {
    const list = rank(input({
      use: only('near'),
      located: [
        { mid: 'M1', title: title(1), camera: at(90, 30) },
        { mid: 'M2', title: title(2), object: at(0, 80), camera: at(0, 300) },
        { mid: 'M3', title: title(3), object: at(180, 5) },
        { mid: 'M4', title: title(4), camera: at(270, 150) },
        { mid: 'M5', title: title(5), object: at(270, 101) },
      ],
    }));

    // Outside the circle: not offered.
    expect(mids(list)).toEqual(['M3', 'M2', 'M1']);
    const found = byMid(list);
    expect(found.M3.reasons).toEqual([{ kind: 'object', distance: expect.closeTo(5, 3) }]);
    expect(found.M3).toMatchObject({ by: 'object', distance: expect.closeTo(5, 3) });
    expect(found.M3.at).toEqual(at(180, 5));
    expect(found.M1.reasons).toEqual([{ kind: 'camera', distance: expect.closeTo(30, 3) }]);
    expect(found.M1).toMatchObject({ by: 'camera', at: at(90, 30), distance: expect.closeTo(30, 3) });
    expect(found.M3.chance).toBeCloseTo(0.95 - 0.35 * 0.05, 4);
    expect(found.M1.chance).toBeCloseTo(0.45 / 1.3, 4);
  });

  it('count a photo whose subject and camera are both in the circle once: by its subject', () => {
    const [found] = rank(input({ use: only('near'), located: [{ mid: 'M1', title: title(1), camera: at(90, 30), object: at(90, 10) }] }));

    expect(found.reasons).toEqual([{ kind: 'object', distance: expect.closeTo(10, 3) }]);
    expect(found.chance).toBeCloseTo(0.95 - 0.35 * 0.1, 4);
  });

  it('count a camera in the circle when the subject is outside it, and show the photo where its subject is', () => {
    const [found] = rank(input({ use: only('near'), located: [{ mid: 'M1', title: title(1), camera: at(90, 30), object: at(90, 400) }] }));

    expect(found.reasons).toEqual([{ kind: 'camera', distance: expect.closeTo(30, 3) }]);
    expect(found).toMatchObject({ by: 'object', at: at(90, 400), distance: expect.closeTo(400, 2) });
  });

  it('are the files whose camera looked the item\'s way, going by the direction the file gives', () => {
    const camera = at(270, 200); // 200 m to the west
    const list = rank(input({
      use: only('sight'),
      located: [
        { mid: 'M1', title: title(1), camera },
        { mid: 'M2', title: title(2), camera },
        { mid: 'M3', title: title(3), camera },
        { mid: 'M4', title: title(4), camera },
      ],
      // Straight at it, a little to the side, at the edge of what still counts, and away from it.
      headings: new Map([['M1', 90], ['M2', 110], ['M3', 134], ['M4', 270]]),
    }));

    expect(mids(list)).toEqual(['M1', 'M2', 'M3']);
    const [straight, aside] = list;
    expect(straight.reasons).toEqual([{ kind: 'sight', distance: expect.closeTo(200, 2), off: expect.closeTo(0, 1), by: 'heading', chance: expect.any(Number) }]);
    expect(straight.chance).toBeCloseTo(0.85 * sightChance({ distance: 200, off: 0 }), 3);
    expect(aside.chance).toBeCloseTo(0.85 * sightChance({ distance: 200, off: 20 }), 3);
    expect(straight).toMatchObject({ by: 'camera', at: camera, distance: expect.closeTo(200, 2) });
  });

  it('take the direction from the camera to its subject when the file gives none', () => {
    const camera = at(270, 200);
    const list = rank(input({
      radius: 30,
      use: only('sight'),
      located: [
        { mid: 'M1', title: title(1), camera, object: at(270, 50) }, // the subject lies between the camera and the item
        { mid: 'M2', title: title(2), camera, object: at(270, 400) }, // the subject lies behind the camera
        { mid: 'M3', title: title(3), camera, object: at(0, 2, camera) }, // too close to the camera to say which way it looked
        { mid: 'M4', title: title(4), camera }, // no subject, no direction
      ],
    }));

    expect(mids(list)).toEqual(['M1']);
    expect(list[0].reasons).toEqual([{ kind: 'sight', distance: expect.closeTo(200, 2), off: expect.closeTo(0, 1), by: 'object', chance: expect.any(Number) }]);
  });

  it('believe the direction the file gives over the one to its subject', () => {
    const camera = at(270, 200);
    const located = [{ mid: 'M1', title: title(1), camera, object: at(270, 50) }];

    const away = rank(input({ radius: 30, use: only('sight'), located, headings: new Map([['M1', 270]]) }));
    const towards = rank(input({ radius: 30, use: only('sight'), located, headings: new Map([['M1', 90]]) }));

    expect(away).toEqual([]);
    expect(towards[0].reasons[0]).toMatchObject({ kind: 'sight', by: 'heading' });
  });

  it('do not look along the view when the subject is in the circle already, or the camera too far away', () => {
    const list = rank(input({
      located: [
        { mid: 'M1', title: title(1), camera: at(270, 200), object: at(270, 20) },
        { mid: 'M2', title: title(2), camera: at(270, 501) },
        { mid: 'M3', title: title(3), camera: at(270, 499) },
      ],
      headings: new Map([['M1', 90], ['M2', 90], ['M3', 90]]),
    }));

    const found = byMid(list);
    expect(found.M1.reasons.map((r) => r.kind)).toEqual(['object']);
    expect(found.M2).toBeUndefined();
    expect(found.M3.reasons.map((r) => r.kind)).toEqual(['sight']);
  });

  it('count a camera that stands in the circle and looks at the item for both', () => {
    const [found] = rank(input({ located: [{ mid: 'M1', title: title(1), camera: at(270, 60) }], headings: new Map([['M1', 90]]) }));

    expect(found.reasons.map((r) => r.kind)).toEqual(['sight', 'camera']); // the strongest reason first
    const sight = 0.85 * sightChance({ distance: 60, off: 0 });
    const camera = 0.45 / 1.6;
    expect(found.chance).toBeCloseTo(1 - (1 - sight) * (1 - camera), 3);
  });

  it('are the files in the category, and the ones a photographer took alongside', () => {
    const list = rank(input({
      category: new Map([['M1', { title: title(1), category: 'Category:Dom Tower' }]]),
      neighbours: new Map([['M2', { title: title(2), steps: 1, minutes: 2 }], ['M3', { title: title(3), steps: 3 }]]),
    }));

    expect(list).toEqual([
      { mid: 'M1', title: title(1), chance: expect.closeTo(0.7, 9), reasons: [{ kind: 'category', category: 'Category:Dom Tower' }] },
      { mid: 'M2', title: title(2), chance: expect.closeTo(0.6 * Math.exp(-0.2), 9), reasons: [{ kind: 'neighbour', steps: 1, minutes: 2 }] },
      { mid: 'M3', title: title(3), chance: expect.closeTo(0.5 / 3, 9), reasons: [{ kind: 'neighbour', steps: 3 }] },
    ]);
  });

  it('count every reason a photo has, the strongest first', () => {
    const list = rank(input({
      depicts: new Map([['M1', title(1)]]),
      located: [{ mid: 'M1', title: title(1), camera: at(0, 50) }, { mid: 'M2', title: title(2), camera: at(0, 50) }],
      category: new Map([['M1', { title: title(1), category: 'Category:X' }], ['M2', { title: title(2), category: 'Category:X' }]]),
      neighbours: new Map([['M2', { title: title(2), steps: 2 }]]),
    }));

    const found = byMid(list);
    expect(found.M1.reasons.map((r) => r.kind)).toEqual(['depicts', 'category', 'camera']);
    expect(found.M1.chance).toBe(1);
    expect(found.M2.reasons.map((r) => r.kind)).toEqual(['category', 'camera', 'neighbour']);
    expect(found.M2.chance).toBeCloseTo(1 - 0.3 * (1 - 0.45 / 1.5) * 0.75, 4);
    expect(mids(list)).toEqual(['M1', 'M2']);
  });

  it('leave out a side that is switched off', () => {
    const all = {
      depicts: new Map([['M1', title(1)]]),
      located: [{ mid: 'M2', title: title(2), object: at(0, 10) }, { mid: 'M3', title: title(3), camera: at(270, 300) }],
      headings: new Map([['M3', 90]]),
      category: new Map([['M4', { title: title(4), category: 'Category:X' }]]),
      neighbours: new Map([['M5', { title: title(5), steps: 1 }]]),
    };

    expect(mids(rank(input(all)))).toEqual(['M1', 'M2', 'M4', 'M5', 'M3']);
    expect(mids(rank(input({ ...all, use: only('depicts') })))).toEqual(['M1']);
    expect(mids(rank(input({ ...all, use: only('near') })))).toEqual(['M2']);
    expect(mids(rank(input({ ...all, use: only('sight') })))).toEqual(['M3']);
    expect(mids(rank(input({ ...all, use: only('category') })))).toEqual(['M4']);
    expect(mids(rank(input({ ...all, use: only('neighbours') })))).toEqual(['M5']);
    expect(rank(input({ ...all, use: { depicts: false, near: false, sight: false, category: false, neighbours: false } }))).toEqual([]);
  });

  it('find nothing by location for an item that is nowhere', () => {
    const list = rank(input({
      place: null,
      depicts: new Map([['M1', title(1)]]),
      located: [{ mid: 'M2', title: title(2), object: at(0, 10) }],
    }));

    expect(mids(list)).toEqual(['M1']);
  });
});

describe('the order of the list', () => {
  it('is by how likely the item is in the photo', () => {
    const list = rank(input({
      located: [
        { mid: 'M1', title: title(1), camera: at(0, 90) },
        { mid: 'M2', title: title(2), object: at(0, 90) },
        { mid: 'M3', title: title(3), object: at(0, 10) },
      ],
      category: new Map([['M4', { title: title(4), category: 'Category:X' }]]),
      depicts: new Map([['M5', title(5)]]),
    }));

    expect(mids(list)).toEqual(['M5', 'M3', 'M4', 'M2', 'M1']);
    const chances = list.map((c) => c.chance);
    expect([...chances].sort((a, b) => b - a)).toEqual(chances);
  });

  it('keeps equally likely photos in the order they were found, so that a growing list does not reshuffle', () => {
    const depicts = new Map([['M30', title(30)], ['M10', title(10)], ['M20', title(20)]]);
    const order = new Map([['M30', 0], ['M10', 1], ['M20', 2]]);

    expect(mids(rank(input({ depicts, order })))).toEqual(['M30', 'M10', 'M20']);

    // More arrive: what was there stays where it was.
    depicts.set('M5', title(5));
    depicts.set('M25', title(25));
    order.set('M5', 3).set('M25', 4);
    expect(mids(rank(input({ depicts, order })))).toEqual(['M30', 'M10', 'M20', 'M5', 'M25']);
  });

  it('puts what was found before what was not, then the nearest, then by name with numbers as numbers', () => {
    const list = rank(input({
      depicts: new Map([['M1', title(10)], ['M2', title(2)], ['M3', title(1)], ['M4', title(7)], ['M5', title(3)]]),
      located: [{ mid: 'M1', title: title(10), object: at(0, 40) }, { mid: 'M2', title: title(2), object: at(0, 20) }],
      order: new Map([['M4', 0]]),
    }));

    // All certain. M4 was seen first; M2 and M1 are located, nearest first; then Photo 1, Photo 3.
    expect(mids(list)).toEqual(['M4', 'M2', 'M1', 'M3', 'M5']);
    expect(rank(input({ depicts: new Map([['M1', title(10)], ['M2', title(2)], ['M3', title(1)]]) })).map((c) => c.title))
      .toEqual([title(1), title(2), title(10)]);
  });

  it('is the same however the files came in', () => {
    const located = [
      { mid: 'M1', title: title(1), camera: at(0, 90) },
      { mid: 'M2', title: title(2), object: at(0, 90) },
      { mid: 'M3', title: title(3), object: at(0, 10) },
      { mid: 'M4', title: title(4), camera: at(45, 20) },
    ];

    expect(mids(rank(input({ located })))).toEqual(mids(rank(input({ located: [...located].reverse() }))));
  });
});
