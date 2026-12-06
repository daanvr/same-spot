/** Which items the photos around a place point at. */
import { describe, expect, it } from 'vitest';
import { destination } from '../src/lib/geo';
import { photosPointingAt } from '../src/lib/pointing';

const THEATRE = { lat: 52.09131, lon: 5.11428 };
const at = (direction: number, metres: number, from = THEATRE) => destination(from, direction, metres);
const item = (id: string, place: { lat: number; lon: number }) => ({ id, at: place });

describe('the items photos point at', () => {
  it('are the ones a photo says its subject is close to', () => {
    const items = [item('Q1', THEATRE), item('Q2', at(90, 200))];
    const subjects = [at(0, 3), at(180, 24), at(90, 26), at(90, 195), at(270, 500)];

    expect(photosPointingAt(items, subjects, 25)).toEqual({ Q1: 2, Q2: 1 });
  });

  it('get each photo once: it points at the nearest item, not at everything around', () => {
    // A building, a statue in front of it and a plaque on its wall.
    const items = [item('Q1', THEATRE), item('Q2', at(90, 12)), item('Q3', at(180, 15))];
    const subjects = [at(90, 1), at(90, 2), at(0, 4), at(90, 10), at(180, 14), at(180, 16)];

    expect(photosPointingAt(items, subjects, 25)).toEqual({ Q1: 3, Q2: 1, Q3: 2 });
  });

  it('share a photo when they stand on the same spot', () => {
    // A museum and the building it is in, with the same coordinates; and a statue a few metres off.
    const items = [item('Q1', THEATRE), item('Q2', at(45, 1)), item('Q3', at(45, 6))];

    expect(photosPointingAt(items, [THEATRE, at(45, 0.4)], 25)).toEqual({ Q1: 2, Q2: 2 });
    expect(photosPointingAt(items, [at(45, 6)], 25)).toEqual({ Q3: 1 });
  });

  it('do not depend on the order of the items', () => {
    const items = [item('Q1', THEATRE), item('Q2', at(90, 12)), item('Q3', at(180, 15)), item('Q4', at(90, 12.5))];
    const subjects = [at(90, 1), at(90, 11), at(180, 14), at(90, 13)];

    const found = photosPointingAt(items, subjects, 25);

    expect(found).toEqual({ Q1: 1, Q2: 2, Q3: 1, Q4: 2 });
    expect(photosPointingAt([...items].reverse(), subjects, 25)).toEqual(found);
  });

  it('are none without photos, without items, or when nothing is close', () => {
    expect(photosPointingAt([item('Q1', THEATRE)], [], 25)).toEqual({});
    expect(photosPointingAt([], [THEATRE], 25)).toEqual({});
    expect(photosPointingAt([item('Q1', THEATRE)], [at(0, 30)], 25)).toEqual({});
  });
});
