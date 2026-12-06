/**
 * Saving to Commons as the tool does it: what is still to save, the run that
 * saves it, and what is known afterwards. Commons is the fake of
 * tests/fakeCommons.ts; the login and the list of photos are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Commons, depicts, hashOfArea, TOKEN } from './fakeCommons';
import { FakeStorage } from './helpers';
import { WHOLE, type Region } from '../src/lib/region';

const login = vi.hoisted(() => ({ token: null as string | null }));
vi.mock('../src/api/auth', () => ({ getToken: async () => login.token }));
// Of the store that finds the photos, saving only uses what is known of each file.
vi.mock('../src/stores/finder', () => ({ fileData: new Map() }));

const BRIDGE = 'Q1001';
const TOWER = 'Q1002';
const photo = (n: number) => ({ mid: `M${n}`, title: `File:Photo ${n}.jpg`, width: 4000, height: 3000 });
const area = (x: number, y: number, w: number, h: number): Region => ({ x: x / 100, y: y / 100, w: w / 100, h: h / 100 });

let commons: Commons;
let storage: FakeStorage;

/** The tool, freshly loaded. */
async function load() {
  vi.resetModules();
  const work = await import('../src/stores/work');
  const publish = await import('../src/stores/publish');
  const { fileData } = await import('../src/stores/finder');
  fileData.clear(); // the stand-in is the same one for every test
  return { ...work, ...publish, fileData };
}

/** Let the pauses between edits pass at once. */
async function run<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const result = work.finally(() => { done = true; });
  result.catch(() => {});
  while (!done) await vi.advanceTimersByTimeAsync(250);
  return result;
}

beforeEach(() => {
  commons = new Commons();
  storage = new FakeStorage();
  login.token = TOKEN;
  vi.stubGlobal('fetch', commons.fetch);
  vi.stubGlobal('localStorage', storage);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('what is still to save', () => {
  it('is every area that is not on Commons as it is here', async () => {
    const tool = await load();
    tool.openWork(BRIDGE);
    tool.decide(photo(1), area(10, 20, 30, 40));
    tool.decide(photo(2), 'none');
    tool.decide(photo(3), WHOLE);
    tool.decide(photo(4), area(5, 5, 10, 10));
    tool.markSaved('M4', 'pct:5,5,10,10');
    tool.decide(photo(5), area(5, 5, 10, 10));
    tool.markSaved('M5', 'pct:5,5,10,10');
    tool.decide(photo(5), area(6, 5, 10, 10));

    expect(tool.pending()).toEqual([
      { mid: 'M1', title: 'File:Photo 1.jpg', region: area(10, 20, 30, 40) },
      { mid: 'M3', title: 'File:Photo 3.jpg', region: { x: 0, y: 0, w: 1, h: 1 } },
      // Saved from here before and moved since: the area on Commons that this one comes instead of.
      { mid: 'M5', title: 'File:Photo 5.jpg', region: area(6, 5, 10, 10), replaces: 'pct:5,5,10,10' },
    ]);
  });

  it('is nothing without work', async () => {
    const tool = await load();

    expect(tool.pending()).toEqual([]);
    await tool.saveToCommons();
    expect(commons.asked).toHaveLength(0);

    tool.openWork(BRIDGE);
    tool.decide(photo(1), 'none');
    await tool.saveToCommons();
    expect(commons.asked).toHaveLength(0);
    expect(tool.publish).toMatchObject({ busy: false, total: 0, results: [] });
  });
});

describe('a run', () => {
  it('saves the areas one by one, and knows afterwards that they are on Commons', async () => {
    commons.file('M1');
    commons.file('M3', [depicts('M3', BRIDGE)]);
    commons.file('M5', [depicts('M5', BRIDGE, ['pct:50,50,10,10', 'pct:5,5,10,10'])]);
    const tool = await load();
    tool.openWork(BRIDGE);
    tool.decide(photo(1), area(10, 20, 30, 40));
    tool.decide(photo(3), WHOLE);
    tool.decide(photo(5), area(5, 5, 10, 10));
    tool.markSaved('M5', 'pct:5,5,10,10');
    tool.decide(photo(5), area(6, 5, 10, 10));

    await run(tool.saveToCommons());

    expect(tool.publish).toEqual({
      busy: false,
      item: BRIDGE,
      done: 3,
      total: 3,
      results: [
        { mid: 'M1', title: 'File:Photo 1.jpg', ok: true, did: 'add' },
        { mid: 'M3', title: 'File:Photo 3.jpg', ok: true, did: 'qualify' },
        { mid: 'M5', title: 'File:Photo 5.jpg', ok: true, did: 'replace' },
      ],
      stopped: false,
      error: '',
    });
    // On Commons: the new statement, the area on the statement that was there, and the moved area
    // instead of the one saved before. What someone else put there is as it was.
    expect(commons.areas('M1', BRIDGE)).toEqual(['pct:10,20,30,40']);
    expect(commons.areas('M3', BRIDGE)).toEqual(['pct:0,0,100,100']);
    expect(commons.areas('M5', BRIDGE)).toEqual(['pct:50,50,10,10', 'pct:6,5,10,10']);
    expect(commons.edits.map((e) => e.q.get('snakhash'))).toEqual([null, null, hashOfArea('pct:5,5,10,10')]);
    // Here: nothing left to save.
    expect(tool.pending()).toEqual([]);
    expect(tool.counts.value).toEqual({ toSave: 0, saved: 3, none: 0 });
    expect(tool.work.files.M5.saved).toBe('pct:6,5,10,10');
    // What is known of the files is what Commons has now.
    expect([...tool.fileData.keys()]).toEqual(['M1', 'M3', 'M5']);
    expect(tool.fileData.get('M5')!.depicts[0].areas.map((a) => a.value)).toEqual(['pct:50,50,10,10', 'pct:6,5,10,10']);
    expect(tool.fileData.get('M1')!.revid).toBe(commons.entities.M1.lastrevid);
    // And nothing is left to save after the tool is opened again either.
    const later = await load();
    later.openWork(BRIDGE);
    expect(later.pending()).toEqual([]);
    expect(later.counts.value).toEqual({ toSave: 0, saved: 3, none: 0 });
  });

  it('pauses a second between two edits, and says how far it is', async () => {
    for (const n of [1, 2, 3]) commons.file(`M${n}`);
    const tool = await load();
    tool.openWork(BRIDGE);
    for (const n of [1, 2, 3]) tool.decide(photo(n), WHOLE);

    const going = tool.saveToCommons();
    expect(tool.publish).toMatchObject({ busy: true, item: BRIDGE, done: 0, total: 3 });
    await vi.advanceTimersByTimeAsync(500);
    expect(tool.publish).toMatchObject({ busy: true, done: 1, total: 3 });
    expect(tool.pending().map((f) => f.mid)).toEqual(['M2', 'M3']); // what is saved is known at once
    await run(going);

    expect(tool.publish).toMatchObject({ busy: false, done: 3 });
    const [first, second, third] = commons.edits.map((e) => e.at);
    expect([second - first, third - second]).toEqual([1000, 1000]);
  });

  it('does not start a second time while it is going', async () => {
    commons.file('M1');
    commons.file('M2');
    const tool = await load();
    tool.openWork(BRIDGE);
    tool.decide(photo(1), WHOLE);
    tool.decide(photo(2), WHOLE);

    const going = tool.saveToCommons();
    await tool.saveToCommons();
    tool.clearReport(); // nor is its report cleared half-way
    expect(tool.publish.total).toBe(2);
    await run(going);

    expect(commons.edits).toHaveLength(2);
    expect(commons.of('token')).toHaveLength(1);
  });

  it('leaves what could not be saved to be saved, and says why', async () => {
    commons.file('M1');
    commons.file('M2');
    commons.endings = [{ refuse: 'protectedpage', info: 'This page has been protected to prevent editing.' }];
    const tool = await load();
    tool.openWork(BRIDGE);
    tool.decide(photo(1), WHOLE);
    tool.decide(photo(2), WHOLE);

    await run(tool.saveToCommons());

    expect(tool.publish.results).toEqual([
      { mid: 'M1', title: 'File:Photo 1.jpg', ok: false, error: 'This page has been protected to prevent editing.', code: 'protectedpage' },
      { mid: 'M2', title: 'File:Photo 2.jpg', ok: true, did: 'add' },
    ]);
    expect(tool.pending().map((f) => f.mid)).toEqual(['M1']);
    expect(tool.fileData.has('M1')).toBe(false);
  });

  it('marks an area that Commons turned out to have already as saved, without an edit', async () => {
    commons.file('M1', [depicts('M1', BRIDGE, ['pct:10,20,30,40'])]);
    const tool = await load();
    tool.openWork(BRIDGE);
    tool.decide(photo(1), area(10, 20, 30, 40));

    await run(tool.saveToCommons());

    expect(tool.publish.results).toEqual([{ mid: 'M1', title: 'File:Photo 1.jpg', ok: true, did: 'none' }]);
    expect(commons.edits).toHaveLength(0);
    expect(tool.pending()).toEqual([]);
  });

  it('stops when asked: what was saved is known, the rest is still to save', async () => {
    for (const n of [1, 2, 3]) commons.file(`M${n}`);
    const tool = await load();
    tool.openWork(BRIDGE);
    for (const n of [1, 2, 3]) tool.decide(photo(n), WHOLE);

    const going = tool.saveToCommons();
    await vi.advanceTimersByTimeAsync(500);
    tool.stopSaving();
    await run(going);

    expect(tool.publish).toMatchObject({ busy: false, stopped: true, done: 1, total: 3, error: '' });
    expect(commons.edits).toHaveLength(1);
    expect(tool.pending().map((f) => f.mid)).toEqual(['M2', 'M3']);

    // The next run takes up what is left.
    await run(tool.saveToCommons());
    expect(tool.publish).toMatchObject({ stopped: false, done: 2, total: 2 });
    expect(tool.pending()).toEqual([]);
    expect(commons.edits).toHaveLength(3);
  });

  it('saves nothing without a login, and says so for every photo', async () => {
    commons.file('M1');
    commons.file('M2');
    login.token = null;
    const tool = await load();
    tool.openWork(BRIDGE);
    tool.decide(photo(1), WHOLE);
    tool.decide(photo(2), WHOLE);

    await run(tool.saveToCommons());

    expect(tool.publish.results.map((r) => [r.mid, r.ok, r.code])).toEqual([['M1', false, 'signedout'], ['M2', false, 'signedout']]);
    expect(commons.asked).toHaveLength(0);
    expect(tool.pending()).toHaveLength(2);
  });

  it('does not mark photos of another item that was opened meanwhile', async () => {
    commons.file('M1');
    commons.file('M2');
    const tool = await load();
    // The second photo was decided about for two items.
    tool.openWork(TOWER);
    tool.decide(photo(2), WHOLE);
    tool.openWork(BRIDGE);
    tool.decide(photo(1), WHOLE);
    tool.decide(photo(2), WHOLE);

    const going = tool.saveToCommons();
    await vi.advanceTimersByTimeAsync(500);
    expect(commons.edits).toHaveLength(1);
    tool.openWork(TOWER);
    await run(going);

    // The run went on for the item it was started for.
    expect(tool.publish).toMatchObject({ item: BRIDGE, done: 2, total: 2 });
    expect(commons.areas('M2', BRIDGE)).toEqual(['pct:0,0,100,100']);
    expect(commons.depicting('M2', TOWER)).toEqual([]);
    // The other item's photo is still to save, and what is known of the files is left to that item.
    expect(tool.pending().map((f) => f.mid)).toEqual(['M2']);
    expect([...tool.fileData.keys()]).toEqual(['M1']);
    // What was saved for the first item after it was closed shows when it is opened again: Commons has it.
    tool.openWork(BRIDGE);
    expect(tool.pending().map((f) => f.mid)).toEqual(['M2']);
    await run(tool.saveToCommons());
    expect(tool.publish.results).toEqual([{ mid: 'M2', title: 'File:Photo 2.jpg', ok: true, did: 'none' }]);
    expect(tool.pending()).toEqual([]);
    expect(commons.edits).toHaveLength(2);
  });

  it('forgets how the last run went when its report is closed', async () => {
    commons.file('M1');
    const tool = await load();
    tool.openWork(BRIDGE);
    tool.decide(photo(1), WHOLE);
    await run(tool.saveToCommons());
    expect(tool.publish.results).toHaveLength(1);

    tool.clearReport();

    expect(tool.publish).toEqual({ busy: false, item: '', done: 0, total: 0, results: [], stopped: false, error: '' });
  });
});
