/**
 * The work in hand: what was decided per photo for one item, kept in the
 * browser. The browser's storage is one in memory here; a "tab" is a fresh
 * copy of the store that shares it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeStorage } from './helpers';
import { toPct, WHOLE, type Region } from '../src/lib/region';

type Work = typeof import('../src/stores/work');

const BRIDGE = 'Q1001';
const TOWER = 'Q1002';
const photo = (n: number) => ({ mid: `M${n}`, title: `File:Photo ${n}.jpg`, width: 4000, height: 3000 });
const area = (x: number, y: number, w: number, h: number): Region => ({ x: x / 100, y: y / 100, w: w / 100, h: h / 100 });
const START = Date.UTC(2026, 11, 6, 10, 0, 0);

let storage: FakeStorage;

/** What the browser keeps about an item, and the list of items it keeps. */
const kept = (id = BRIDGE) => JSON.parse(storage.getItem(`samespot:work:${id}`) ?? 'null');
const listed = () => JSON.parse(storage.getItem('samespot:items') ?? '[]');

/** A tab with the tool in it: its own copy of the store, the browser's one storage. */
async function openTab() {
  vi.resetModules();
  // No page while the store loads (Vue would take a stand-in for a real one).
  vi.stubGlobal('window', undefined);
  const store: Work = await import('../src/stores/work');
  const listeners: Array<(e: { key: string | null }) => void> = [];
  vi.stubGlobal('window', { addEventListener: (type: string, fn: (e: { key: string | null }) => void) => { if (type === 'storage') listeners.push(fn); } });
  store.initWork();
  /** Another tab changed what the browser keeps under this name (null: everything). */
  const hears = (key: string | null) => { for (const fn of listeners) fn({ key }); };
  return { ...store, hears };
}

beforeEach(() => {
  storage = new FakeStorage();
  vi.stubGlobal('localStorage', storage);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('deciding about photos', () => {
  it('keeps the area the item is in, the whole photo, or that it is not in the photo', async () => {
    const tab = await openTab();
    expect(tab.openWork(BRIDGE)).toBe(true);

    tab.decide(photo(1), area(10, 20, 30, 40));
    tab.decide(photo(2), WHOLE);
    tab.decide(photo(3), 'none');

    expect(tab.work.files).toEqual({
      M1: { title: 'File:Photo 1.jpg', width: 4000, height: 3000, at: START, region: area(10, 20, 30, 40) },
      M2: { title: 'File:Photo 2.jpg', width: 4000, height: 3000, at: START, region: { x: 0, y: 0, w: 1, h: 1 } },
      M3: { title: 'File:Photo 3.jpg', width: 4000, height: 3000, at: START, none: true },
    });
    expect(tab.counts.value).toEqual({ toSave: 2, saved: 0, none: 1 });
    expect(tab.needsSaving(tab.work.files.M1)).toBe(true);
    expect(tab.needsSaving(tab.work.files.M3)).toBe(false);
    expect(tab.needsSaving(undefined)).toBe(false);
  });

  it('replaces an earlier decision about the same photo, and takes one back', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);

    tab.decide(photo(1), area(10, 20, 30, 40));
    tab.decide(photo(1), 'none');
    expect(tab.work.files.M1).toMatchObject({ none: true });
    expect(tab.work.files.M1.region).toBeUndefined();

    tab.decide(photo(1), area(1, 2, 3, 4));
    expect(tab.work.files.M1).toMatchObject({ region: area(1, 2, 3, 4) });
    expect(tab.work.files.M1.none).toBeUndefined();

    tab.decide(photo(1), null);
    expect(tab.work.files).toEqual({});
    expect(tab.counts.value).toEqual({ toSave: 0, saved: 0, none: 0 });
  });

  it('keeps its own copy of an area', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    const drawn = area(10, 20, 30, 40);

    tab.decide(photo(1), drawn);
    drawn.x = 0.9;

    expect(tab.work.files.M1.region).toEqual(area(10, 20, 30, 40));
  });

  it('does nothing without an item, or about something that is not a file', async () => {
    const tab = await openTab();

    tab.decide(photo(1), WHOLE);
    expect(tab.work.files).toEqual({});

    tab.openWork(BRIDGE);
    tab.decide({ ...photo(1), mid: 'Q5' }, WHOLE);
    tab.decide({ ...photo(1), mid: 'M0' }, WHOLE);
    tab.decide({ ...photo(1), mid: '__proto__' }, WHOLE);
    expect(tab.work.files).toEqual({});
    expect(storage.writes).toBe(0);
  });

  it('opens items only', async () => {
    const tab = await openTab();

    expect(tab.openWork('M12')).toBe(false);
    expect(tab.openWork('Q0')).toBe(false);
    expect(tab.openWork('q12')).toBe(false);
    expect(tab.openWork('')).toBe(false);
    expect(tab.work.id).toBe('');
    expect(tab.openWork('Q12')).toBe(true);
    expect(tab.work.id).toBe('Q12');
  });
});

describe('what the browser keeps', () => {
  it('is the work on an item under the item\'s own name, and the item in the list of items', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.nameWork('Example Bridge', 'a bridge');

    tab.decide(photo(1), area(10, 20, 30, 40));
    tab.decide(photo(2), 'none');

    expect(kept()).toEqual({
      v: 1,
      id: BRIDGE,
      label: 'Example Bridge',
      description: 'a bridge',
      files: {
        M1: { title: 'File:Photo 1.jpg', width: 4000, height: 3000, at: START, region: area(10, 20, 30, 40) },
        M2: { title: 'File:Photo 2.jpg', width: 4000, height: 3000, at: START, none: true },
      },
    });
    expect(listed()).toEqual([{ id: BRIDGE, label: 'Example Bridge', description: 'a bridge', touched: START, toSave: 1, saved: 0, none: 1 }]);
    expect(tab.recent.list).toEqual(listed());
  });

  it('is there again in a tab that is opened later', async () => {
    const first = await openTab();
    first.openWork(BRIDGE);
    first.nameWork('Example Bridge', 'a bridge');
    first.decide(photo(1), area(10, 20, 30, 40));
    first.decide(photo(2), 'none');
    first.markSaved('M1', 'pct:10,20,30,40');

    const later = await openTab();

    expect(later.recent.list).toEqual([{ id: BRIDGE, label: 'Example Bridge', description: 'a bridge', touched: START, toSave: 0, saved: 1, none: 1 }]);
    expect(later.work.id).toBe('');
    later.openWork(BRIDGE);
    expect(later.work).toMatchObject({ id: BRIDGE, label: 'Example Bridge', description: 'a bridge', storageError: false, undoSteps: 0 });
    expect(later.work.files).toEqual(first.work.files);
    expect(later.counts.value).toEqual({ toSave: 0, saved: 1, none: 1 });
  });

  it('is nothing for an item about which nothing is left to keep', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), WHOLE);
    expect(kept()).not.toBeNull();

    tab.decide(photo(1), null);

    expect(kept()).toBeNull();
    expect(listed()).toEqual([]);
    expect(tab.recent.list).toEqual([]);
  });

  it('lists the item that was worked on last first', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), WHOLE);
    vi.setSystemTime(START + 60_000);
    tab.openWork(TOWER);
    tab.decide(photo(2), WHOLE);
    expect(tab.recent.list.map((s) => s.id)).toEqual([TOWER, BRIDGE]);

    vi.setSystemTime(START + 120_000);
    tab.openWork(BRIDGE);
    tab.decide(photo(3), 'none');

    expect(tab.recent.list.map((s) => [s.id, s.touched, s.toSave, s.none])).toEqual([[BRIDGE, START + 120_000, 1, 1], [TOWER, START + 60_000, 1, 0]]);
    expect((await openTab()).recent.list.map((s) => s.id)).toEqual([BRIDGE, TOWER]);
  });

  it('takes the name of an item once Wikidata has said it, and lists the item by its number until then', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);

    // Nothing decided yet: a name alone is not worth keeping.
    tab.nameWork('Example Bridge');
    expect(storage.writes).toBe(0);
    expect(tab.work.label).toBe('Example Bridge');

    tab.closeWork();
    tab.openWork(TOWER);
    tab.decide(photo(1), WHOLE);
    expect(listed()[0]).toMatchObject({ id: TOWER, label: TOWER });
    expect(listed()[0].description).toBeUndefined();

    tab.nameWork('Example Tower', 'a tower');
    expect(listed()[0]).toMatchObject({ id: TOWER, label: 'Example Tower', description: 'a tower' });
    expect(kept(TOWER)).toMatchObject({ label: 'Example Tower', description: 'a tower' });

    // Said again: nothing to write.
    const writes = storage.writes;
    tab.nameWork('Example Tower', 'a tower');
    expect(storage.writes).toBe(writes);
  });

  it('keeps the place that was chosen for an item without coordinates', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    const chosen = { lat: 52.09066, lon: 5.12139 };

    tab.setPlace(chosen);
    chosen.lat = 0;

    expect(kept().place).toEqual({ lat: 52.09066, lon: 5.12139 });
    expect(listed().map((s: { id: string }) => s.id)).toEqual([BRIDGE]); // a place alone is worth keeping
    const later = await openTab();
    later.openWork(BRIDGE);
    expect(later.work.place).toEqual({ lat: 52.09066, lon: 5.12139 });

    later.setPlace(null);
    expect(later.work.place).toBeNull();
    expect(kept()).toBeNull();
    expect(listed()).toEqual([]);
  });

  it('says so when the browser will not keep a change, and goes on working', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), WHOLE);
    expect(tab.work.storageError).toBe(false);

    storage.failing = true;
    tab.decide(photo(2), 'none');

    expect(tab.work.storageError).toBe(true);
    expect(Object.keys(tab.work.files)).toEqual(['M1', 'M2']); // still there in this tab
    expect(Object.keys(kept().files)).toEqual(['M1']);

    storage.failing = false;
    tab.decide(photo(3), WHOLE);

    expect(tab.work.storageError).toBe(false);
    expect(Object.keys(kept().files)).toEqual(['M1', 'M2', 'M3']);
  });

  it('starts empty when what was kept cannot be read', async () => {
    storage.setItem(`samespot:work:${BRIDGE}`, '{"v":1,"files":{"M1":');
    storage.setItem('samespot:items', 'not a list');
    const tab = await openTab();

    expect(tab.recent.list).toEqual([]);
    tab.openWork(BRIDGE);
    expect(tab.work.files).toEqual({});
    expect(tab.work.place).toBeNull();

    storage.setItem(`samespot:work:${TOWER}`, '"a text"');
    storage.setItem('samespot:items', '{"id":"Q1"}');
    const other = await openTab();
    expect(other.recent.list).toEqual([]);
    other.openWork(TOWER);
    expect(other.work.files).toEqual({});
  });

  it('takes from what was kept only what is a decision', async () => {
    const good = { title: 'File:Good.jpg', width: 4000, height: 3000, at: START, region: area(10, 20, 30, 40), saved: 'pct:10,20,30,40' };
    storage.setItem(`samespot:work:${BRIDGE}`, JSON.stringify({
      v: 1,
      id: BRIDGE,
      label: 'L'.repeat(500),
      description: 'D'.repeat(500),
      place: { lat: 91, lon: 5 },
      files: {
        M1: good,
        M2: { title: 'File:None.jpg', none: true },
        M3: { title: 'File:Past the edge.jpg', width: 100, height: 100, at: 5, region: { x: 0.9, y: 0.5, w: 0.5, h: 0.9 } },
        M4: { title: 'T'.repeat(400), width: -4, height: 'high', at: 'yesterday', none: true, saved: 'x'.repeat(100) },
        // Not decisions:
        X5: good,
        M06: good,
        M7: { ...good, title: 7 },
        M8: { title: 'File:No decision.jpg' },
        M9: { title: 'File:Outside.jpg', region: { x: 2, y: 0, w: 0.1, h: 0.1 } },
        M10: { title: 'File:No width.jpg', region: { x: 0.1, y: 0.1, w: 0, h: 0.1 } },
        M11: { title: 'File:On the edge.jpg', region: { x: 1, y: 0.1, w: 0.5, h: 0.1 } },
        M12: { title: 'File:Not a number.jpg', region: { x: '0.1', y: 0.1, w: 0.5, h: 0.1 } },
        M13: { title: 'File:Maybe.jpg', none: 'yes' },
        M14: null,
        M15: 'pct:1,2,3,4',
      },
    }));
    const tab = await openTab();

    tab.openWork(BRIDGE);

    expect(tab.work.files).toEqual({
      M1: good,
      M2: { title: 'File:None.jpg', width: 0, height: 0, at: 0, none: true },
      M3: { title: 'File:Past the edge.jpg', width: 100, height: 100, at: 5, region: { x: 0.9, y: 0.5, w: expect.closeTo(0.1, 9), h: 0.5 } },
      M4: { title: 'T'.repeat(300), width: 0, height: 0, at: 0, none: true },
    });
    expect(tab.work.label).toBe('L'.repeat(200));
    expect(tab.work.description).toBe('D'.repeat(300));
    expect(tab.work.place).toBeNull();
    // Whatever is kept can be written as a position in an image.
    for (const d of Object.values(tab.work.files)) if (d.region) expect(toPct(d.region)).toMatch(/^pct:[\d.]+,[\d.]+,[\d.]+,[\d.]+$/);
  });

  it('takes from the list of items only what is an item', async () => {
    storage.setItem('samespot:items', JSON.stringify([
      { id: 'Q5', label: 'Five', touched: 50, toSave: 2, saved: 1, none: 0 },
      { id: 'M5', label: 'A file' },
      { id: 'Q7', label: 7, description: 9, touched: 'now', toSave: -1, saved: 1.5, none: Infinity },
      null,
      'Q9',
      { id: 'Q8', label: 'L'.repeat(300), description: 'D'.repeat(400), touched: 80 },
    ]));

    const tab = await openTab();

    expect(tab.recent.list).toEqual([
      { id: 'Q8', label: 'L'.repeat(200), description: 'D'.repeat(300), touched: 80, toSave: 0, saved: 0, none: 0 },
      { id: 'Q5', label: 'Five', touched: 50, toSave: 2, saved: 1, none: 0 },
      { id: 'Q7', label: 'Q7', touched: 0, toSave: 0, saved: 1.5, none: 0 },
    ]);
  });

  it('follows what another tab does', async () => {
    const here = await openTab();
    here.openWork(BRIDGE);
    here.decide(photo(1), WHOLE);
    expect(here.work.undoSteps).toBe(1);

    const there = await openTab();
    there.openWork(BRIDGE);
    there.decide(photo(2), 'none');
    there.openWork(TOWER);
    there.decide(photo(3), WHOLE);
    // The browser tells the first tab what changed.
    here.hears(`samespot:work:${BRIDGE}`);
    here.hears('samespot:items');

    expect(Object.keys(here.work.files)).toEqual(['M1', 'M2']);
    expect(here.recent.list.map((s) => s.id)).toEqual([TOWER, BRIDGE]);
    // What was done before cannot be taken back over the other tab's change.
    expect(here.work.undoSteps).toBe(0);
    expect(here.undo()).toBeNull();

    // Another item's work is none of this tab's business.
    there.decide(photo(4), WHOLE);
    here.hears(`samespot:work:${TOWER}`);
    expect(Object.keys(here.work.files)).toEqual(['M1', 'M2']);

    // Everything was cleared.
    storage.clear();
    here.hears(null);
    expect(here.work.files).toEqual({});
    expect(here.recent.list).toEqual([]);
  });

  it('forgets an item altogether when asked', async () => {
    const tab = await openTab();
    tab.openWork(TOWER);
    tab.decide(photo(9), WHOLE);
    tab.openWork(BRIDGE);
    tab.decide(photo(1), WHOLE);
    tab.setPlace({ lat: 1, lon: 2 });

    tab.removeWork(BRIDGE);

    expect(kept()).toBeNull();
    expect(listed().map((s: { id: string }) => s.id)).toEqual([TOWER]);
    expect(tab.recent.list.map((s) => s.id)).toEqual([TOWER]);
    expect(tab.work.files).toEqual({});
    expect(tab.work.place).toBeNull();
    expect(tab.work.undoSteps).toBe(0);

    // An item that is not open: the open one stays as it is.
    tab.decide(photo(2), WHOLE);
    tab.removeWork(TOWER);
    expect(Object.keys(tab.work.files)).toEqual(['M2']);
    expect(kept(TOWER)).toBeNull();
    expect(tab.recent.list.map((s) => s.id)).toEqual([BRIDGE]);
  });

  it('has nothing open after closing', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.nameWork('Example Bridge', 'a bridge');
    tab.decide(photo(1), WHOLE);

    tab.closeWork();

    expect(tab.work).toMatchObject({ id: '', label: '', description: '', files: {}, place: null, undoSteps: 0 });
    expect(kept()).not.toBeNull(); // closing is not forgetting
    tab.decide(photo(2), WHOLE);
    expect(tab.work.files).toEqual({});
  });
});

describe('taking a decision back', () => {
  it('goes back one decision at a time, and says which photo it was about', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), area(10, 20, 30, 40));
    tab.decide(photo(1), 'none');
    tab.decide(photo(2), WHOLE);
    expect(tab.work.undoSteps).toBe(3);

    expect(tab.undo()).toBe('M2');
    expect(Object.keys(tab.work.files)).toEqual(['M1']);
    expect(Object.keys(kept().files)).toEqual(['M1']);

    expect(tab.undo()).toBe('M1');
    expect(tab.work.files.M1).toMatchObject({ region: area(10, 20, 30, 40) });
    expect(tab.work.files.M1.none).toBeUndefined();
    expect(kept().files.M1.region).toEqual(area(10, 20, 30, 40));

    expect(tab.undo()).toBe('M1');
    expect(tab.work.files).toEqual({});
    expect(kept()).toBeNull();
    expect(tab.work.undoSteps).toBe(0);

    expect(tab.undo()).toBeNull();
  });

  it('brings back a decision that was taken back', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), area(10, 20, 30, 40));
    tab.decide(photo(1), null);

    expect(tab.undo()).toBe('M1');

    expect(tab.work.files.M1.region).toEqual(area(10, 20, 30, 40));
  });

  it('remembers the last two hundred decisions', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    for (let n = 1; n <= 205; n++) tab.decide(photo(n), WHOLE);

    expect(tab.work.undoSteps).toBe(200);
    for (let n = 0; n < 200; n++) tab.undo();

    expect(tab.undo()).toBeNull();
    expect(Object.keys(tab.work.files)).toEqual(['M1', 'M2', 'M3', 'M4', 'M5']);
  });

  it('starts anew for every item that is opened', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), WHOLE);

    tab.openWork(TOWER);

    expect(tab.work.undoSteps).toBe(0);
    expect(tab.undo()).toBeNull();
    expect(Object.keys(kept().files)).toEqual(['M1']);
  });
});

describe('what was saved to Commons', () => {
  it('is no longer to be saved', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), area(10, 20, 30, 40));
    tab.decide(photo(2), WHOLE);

    tab.markSaved('M1', 'pct:10,20,30,40');

    expect(tab.needsSaving(tab.work.files.M1)).toBe(false);
    expect(tab.needsSaving(tab.work.files.M2)).toBe(true);
    expect(tab.counts.value).toEqual({ toSave: 1, saved: 1, none: 0 });
    expect(kept().files.M1.saved).toBe('pct:10,20,30,40');
    expect(listed()[0]).toMatchObject({ toSave: 1, saved: 1 });
  });

  it('is to be saved again once the area is moved, and which area was saved stays known', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), area(10, 20, 30, 40));
    tab.markSaved('M1', 'pct:10,20,30,40');

    tab.decide(photo(1), area(12, 20, 30, 40));

    expect(tab.needsSaving(tab.work.files.M1)).toBe(true);
    expect(tab.work.files.M1.saved).toBe('pct:10,20,30,40');
    expect(tab.counts.value).toEqual({ toSave: 1, saved: 0, none: 0 });

    // Drawn back to where it was: nothing to save after all.
    tab.decide(photo(1), { x: 0.10001, y: 0.2, w: 0.3, h: 0.4 });
    expect(tab.needsSaving(tab.work.files.M1)).toBe(false);
  });

  it('stays known when the photo is marked as not showing the item, and when that is taken back', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);
    tab.decide(photo(1), area(10, 20, 30, 40));
    tab.markSaved('M1', 'pct:10,20,30,40');

    tab.decide(photo(1), 'none');
    expect(tab.work.files.M1).toMatchObject({ none: true, saved: 'pct:10,20,30,40' });
    expect(tab.counts.value).toEqual({ toSave: 0, saved: 0, none: 1 });

    tab.undo();
    expect(tab.work.files.M1).toMatchObject({ region: area(10, 20, 30, 40), saved: 'pct:10,20,30,40' });
    expect(tab.needsSaving(tab.work.files.M1)).toBe(false);
  });

  it('says nothing about a photo without a decision', async () => {
    const tab = await openTab();
    tab.openWork(BRIDGE);

    tab.markSaved('M1', 'pct:10,20,30,40');

    expect(tab.work.files).toEqual({});
    expect(storage.writes).toBe(0);
  });
});
