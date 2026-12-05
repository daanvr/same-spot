/**
 * The sets store, including what happens when the tool is open in two tabs.
 *
 * Each "tab" is a fresh instance of the store module; both share one fake
 * localStorage, and `storage` events are delivered by hand, the way a browser
 * tells a tab that another tab wrote something.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSet } from '../src/lib/model';
import { file } from './helpers';

class FakeStorage {
  private data = new Map<string, string>();
  writes = 0;
  failing = false;
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) {
    if (this.failing) throw new Error('QuotaExceededError');
    this.writes++;
    this.data.set(key, String(value));
  }
  removeItem(key: string) { this.data.delete(key); }
  clear() { this.data.clear(); }
}

function fakeWindow() {
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  return {
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    emit(type: string, ev: unknown = {}) {
      for (const fn of listeners.get(type) ?? []) fn(ev);
    },
  };
}

async function openTab() {
  vi.resetModules();
  // No page while the modules load (Vue would take the stand-ins for a real DOM); one of its own afterwards.
  vi.stubGlobal('window', undefined);
  vi.stubGlobal('document', undefined);
  const sets = await import('../src/stores/sets');
  const win = fakeWindow();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', { addEventListener: () => {}, visibilityState: 'visible' });
  sets.initStore();
  return { ...sets, win };
}

let storage: FakeStorage;
const setKey = (id: string) => `samespot:set:${id}`;
const stored = (id: string) => JSON.parse(storage.getItem(setKey(id))!);
const labels = (tab: { store: { set: { spots: { label: string }[] } | null } }) => tab.store.set!.spots.map((s) => s.label);

beforeEach(() => {
  storage = new FakeStorage();
  vi.stubGlobal('localStorage', storage);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('keeping sets in the browser', () => {
  it('stores a new set at once and later changes after a short pause', async () => {
    const tab = await openTab();
    const id = tab.createAndOpen('Tower').id;
    expect(stored(id).set.title).toBe('Tower');

    tab.addSpot({ label: 'Clock' });
    expect(stored(id).set.spots).toHaveLength(0);
    vi.advanceTimersByTime(300);
    expect(stored(id).set.spots).toHaveLength(1);
    expect(tab.store.index[0]).toMatchObject({ id, title: 'Tower', spots: 1, files: 0 });
  });

  it('finds everything again after a reload', async () => {
    const first = await openTab();
    const id = first.createAndOpen('Tower').id;
    first.addFiles([file(1), file(2)]);
    const spot = first.addSpot({ label: 'Clock' })!;
    first.setMark(spot.id, 'M1', { x: 0.5, y: 0.25, r: 0.1 });
    first.setMark(spot.id, 'M2', { absent: true });
    first.win.emit('beforeunload');

    const second = await openTab();
    expect(second.store.index.map((m) => m.id)).toEqual([id]);
    expect(second.openSet(id)).toBe(true);
    expect(second.store.set!.files.map((f) => f.mid)).toEqual(['M1', 'M2']);
    expect(second.store.set!.spots[0].marks).toEqual({ M1: { x: 0.5, y: 0.25, r: 0.1 }, M2: { absent: true } });
    expect(second.openSet('nosuchset')).toBe(false);
  });

  it('says so when the browser refuses to store, and recovers', async () => {
    const tab = await openTab();
    storage.failing = true;
    const id = tab.createAndOpen('Tower').id;
    expect(tab.store.storageError).toBe(true);
    expect(storage.getItem(setKey(id))).toBeNull();

    storage.failing = false;
    tab.addSpot();
    vi.advanceTimersByTime(300);
    expect(tab.store.storageError).toBe(false);
    expect(stored(id).set.spots).toHaveLength(1);
  });

  it('does not store a set that is only being viewed, until a copy is made', async () => {
    const tab = await openTab();
    const theirs = createSet('Theirs');
    tab.viewRemote(theirs, { pageTitle: 'User:Other/Same Spot/theirs', owner: 'Other', revid: 7, timestamp: '2026-01-01T00:00:00Z' });
    tab.addSpot({ label: 'Ignored' });
    vi.advanceTimersByTime(300);
    expect(tab.store.set!.spots).toHaveLength(0);
    expect(storage.length).toBe(0);

    const copy = tab.adoptSet(tab.store.set!, { asCopy: true });
    expect(copy.id).not.toBe(theirs.id);
    expect(tab.store.viewing).toBeNull();
    expect(stored(copy.id).set.title).toBe('Theirs');
  });
});

describe('two tabs on the same set', () => {
  it('never writes from a tab that changed nothing', async () => {
    const a = await openTab();
    const id = a.createAndOpen('Tower').id;
    const b = await openTab();
    b.openSet(id);
    b.addSpot({ label: 'Clock' });
    b.flush();

    // Tab A still holds the older copy. Closing it must not bring that copy back.
    const writes = storage.writes;
    a.win.emit('beforeunload');
    a.flush();
    expect(storage.writes).toBe(writes);
    expect(stored(id).set.spots).toHaveLength(1);
  });

  it('follows a change made in the other tab', async () => {
    const a = await openTab();
    const id = a.createAndOpen('Tower').id;
    a.addSpot({ label: 'Old' });
    a.flush();
    const b = await openTab();
    b.openSet(id);
    b.addSpot({ label: 'New' });
    b.flush();

    a.win.emit('storage', { key: setKey(id) });
    expect(labels(a)).toEqual(['Old', 'New']);
    // What was undone here no longer applies to what is on screen.
    expect(a.store.undoCount).toBe(0);
    a.win.emit('storage', { key: 'samespot:index' });
    expect(a.store.index[0].spots).toBe(2);
  });

  it('keeps its own change when both tabs change something at the same moment', async () => {
    const a = await openTab();
    const id = a.createAndOpen('Tower').id;
    const b = await openTab();
    b.openSet(id);

    a.addSpot({ label: 'Mine' }); // not written yet
    b.addSpot({ label: 'Theirs' });
    b.flush();
    a.win.emit('storage', { key: setKey(id) });
    expect(labels(a)).toEqual(['Mine']);

    vi.advanceTimersByTime(300);
    expect(stored(id).set.spots.map((s: { label: string }) => s.label)).toEqual(['Mine']);
  });

  it('ignores what the other tab does to other sets', async () => {
    const a = await openTab();
    const id = a.createAndOpen('Tower').id;
    const b = await openTab();
    const other = b.createAndOpen('Bridge').id;

    a.win.emit('storage', { key: setKey(other) });
    expect(a.store.set!.id).toBe(id);
    a.win.emit('storage', { key: 'samespot:index' });
    expect(a.store.index.map((m) => m.title).sort()).toEqual(['Bridge', 'Tower']);
  });

  it('notices that the set was deleted in the other tab, and does not bring it back', async () => {
    const a = await openTab();
    const id = a.createAndOpen('Tower').id;
    const b = await openTab();
    b.deleteSet(id);

    a.win.emit('storage', { key: setKey(id) });
    a.win.emit('storage', { key: 'samespot:index' });
    expect(a.store.set).toBeNull();
    expect(a.store.index).toEqual([]);
    a.flush();
    expect(storage.getItem(setKey(id))).toBeNull();
  });
});

describe('undo and redo', () => {
  it('steps back and forth one action at a time', async () => {
    const tab = await openTab();
    tab.createAndOpen('Tower');
    tab.addSpot({ label: 'One' });
    tab.addSpot({ label: 'Two' });
    expect(tab.store.undoCount).toBe(2);

    tab.undo();
    expect(labels(tab)).toEqual(['One']);
    expect(tab.store.redoCount).toBe(1);
    tab.redo();
    expect(labels(tab)).toEqual(['One', 'Two']);

    tab.undo();
    tab.addSpot({ label: 'Three' });
    expect(labels(tab)).toEqual(['One', 'Three']);
    expect(tab.store.redoCount).toBe(0);
  });

  it('treats typing or dragging as one step, until there is a pause', async () => {
    const tab = await openTab();
    tab.createAndOpen('Tower');
    const spot = tab.addSpot({ label: 'A' })!;
    tab.updateSpot(spot.id, { label: 'Ab' }, 'label');
    tab.updateSpot(spot.id, { label: 'Abc' }, 'label');
    expect(tab.store.undoCount).toBe(2);
    tab.undo();
    expect(labels(tab)).toEqual(['A']);

    tab.updateSpot(spot.id, { label: 'B' }, 'label');
    vi.advanceTimersByTime(2000);
    tab.updateSpot(spot.id, { label: 'Bc' }, 'label');
    expect(tab.store.undoCount).toBe(3);
  });

  it('changes title and description together', async () => {
    const tab = await openTab();
    tab.createAndOpen('Tower');
    tab.setDetails('  The tower ', ' Seen from four sides ');
    expect(tab.store.set).toMatchObject({ title: 'The tower', description: 'Seen from four sides' });
    expect(tab.store.undoCount).toBe(1);

    tab.setDetails('The tower', '');
    expect(tab.store.set!.description).toBeUndefined();
    tab.setDetails('', '');
    expect(tab.store.set!.title).toBe('The tower');
    expect(tab.store.undoCount).toBe(2);

    tab.undo();
    tab.undo();
    expect(tab.store.set!.title).toBe('Tower');
  });

  it('removes the marks of a photo together with the photo', async () => {
    const tab = await openTab();
    tab.createAndOpen('Tower');
    tab.addFiles([file(1), file(2)]);
    expect(tab.addFiles([file(2), file(3)])).toBe(1); // already there: skipped
    const spot = tab.addSpotAt('M1', { x: 0.5, y: 0.5, r: 0 })!;
    tab.setMark(spot.id, 'M2', { x: 0.25, y: 0.25, r: 0.05 });
    expect(tab.marksOnFile('M2')).toBe(1);

    tab.removeFile('M2');
    expect(tab.store.set!.files.map((f) => f.mid)).toEqual(['M1', 'M3']);
    expect(Object.keys(tab.store.set!.spots[0].marks)).toEqual(['M1']);
    tab.undo();
    expect(Object.keys(tab.store.set!.spots[0].marks).sort()).toEqual(['M1', 'M2']);
  });
});

describe('spot names', () => {
  it('numbers new spots, in the interface language, skipping names in use', async () => {
    const tab = await openTab();
    tab.createAndOpen('Tower');
    tab.addFiles([file(1)]);
    const first = tab.addSpot()!;
    expect(first.label).toBe('Spot 1');

    tab.setSpotNamer((n) => `Plek ${n}`);
    expect(tab.addSpot()!.label).toBe('Plek 2');
    expect(tab.addSpotAt('M1', { x: 0.5, y: 0.5, r: 0 })!.label).toBe('Plek 3');

    tab.removeSpot(first.id);
    expect(tab.addSpot()!.label).toBe('Plek 4'); // "Plek 3" is taken
    expect(tab.addSpot({ label: '  Clock ' })!.label).toBe('Clock');

    // A name that is cleared falls back to the default one.
    const spot = tab.store.set!.spots[0];
    tab.updateSpot(spot.id, { label: '' });
    expect(tab.store.set!.spots[0].label).toBe('Plek 1');
  });
});

describe('the link to a page on Commons', () => {
  it('knows whether there are changes that were not saved to Commons', async () => {
    const tab = await openTab();
    const id = tab.createAndOpen('Tower').id;
    expect(tab.hasUnsavedRemoteChanges.value).toBe(false);

    tab.markSynced('User:Example/Same Spot/tower', 10, 'Example');
    expect(tab.hasUnsavedRemoteChanges.value).toBe(false);
    tab.addSpot();
    expect(tab.hasUnsavedRemoteChanges.value).toBe(true);
    tab.undo(); // the same content as what was saved
    expect(tab.hasUnsavedRemoteChanges.value).toBe(false);
    tab.flush();

    const again = await openTab();
    again.openSet(id);
    expect(again.store.remote).toMatchObject({ pageTitle: 'User:Example/Same Spot/tower', revid: 10, owner: 'Example' });
    expect(again.hasUnsavedRemoteChanges.value).toBe(false);
    expect(again.store.index[0].remotePage).toBe('User:Example/Same Spot/tower');

    again.setRemote(null);
    expect(stored(id).remote).toBeNull();
  });

  it('keeps the link when a set is renamed, and drops it from a copy', async () => {
    const tab = await openTab();
    const id = tab.createAndOpen('Tower').id;
    tab.markSynced('User:Example/Same Spot/tower', 10, 'Example');
    tab.renameSet('Tall tower');
    tab.flush();
    expect(stored(id).remote.pageTitle).toBe('User:Example/Same Spot/tower');

    const copyId = tab.duplicateSet(id, 'Copy of Tall tower')!;
    expect(stored(copyId).remote).toBeNull();
    expect(stored(copyId).set.title).toBe('Copy of Tall tower');
    expect(tab.store.index.map((m) => m.title).sort()).toEqual(['Copy of Tall tower', 'Tall tower']);
  });
});

describe('a shared set with the same id as one stored here', () => {
  const shared = { pageTitle: 'User:Other/Same Spot/tower', owner: 'Other', revid: 7, timestamp: '2026-01-01T00:00:00Z' };

  it('gives your own copy back, editable, after you looked at the shared one', async () => {
    const tab = await openTab();
    const mine = tab.createAndOpen('Tower');
    tab.addSpot({ label: 'Mine' });
    tab.flush();

    tab.viewRemote({ ...createSet('Tower, as someone else saved it'), id: mine.id }, shared);
    expect(tab.store.set!.title).toBe('Tower, as someone else saved it');
    // The overview still downloads and compares the stored one.
    expect(tab.peekSet(mine.id)!.title).toBe('Tower');

    expect(tab.openSet(mine.id)).toBe(true);
    expect(tab.store.viewing).toBeNull();
    expect(tab.store.set!.title).toBe('Tower');
    tab.addSpot({ label: 'Still editable' });
    expect(labels(tab)).toEqual(['Mine', 'Still editable']);
    tab.flush();
    expect(stored(mine.id).set.spots).toHaveLength(2);
  });

  it('leaves the shared set on screen when your own copy is deleted', async () => {
    const tab = await openTab();
    const mine = tab.createAndOpen('Tower');
    tab.viewRemote({ ...createSet('Theirs'), id: mine.id }, shared);
    tab.deleteSet(mine.id);
    expect(storage.getItem(setKey(mine.id))).toBeNull();
    expect(tab.store.set!.title).toBe('Theirs');
    expect(tab.store.viewing).toEqual(shared);
  });
});

describe('the question which version to keep', () => {
  const question = { pageTitle: 'User:Example/Same Spot/a', revid: 12, timestamp: '2026-01-01T00:00:00Z' };

  async function openTabWithSync() {
    const tab = await openTab();
    const { sync } = await import('../src/stores/sync');
    const a = tab.createAndOpen('A').id;
    const b = tab.createAndOpen('B').id;
    tab.openSet(a);
    return { tab, sync, a, b };
  }

  it('stays while the set it is about is open, also when that set takes other content', async () => {
    const { tab, sync, a } = await openTabWithSync();
    sync.conflict = question;
    tab.addSpot();
    tab.adoptSet({ ...tab.store.set!, title: 'A, as saved on Commons' });
    expect(tab.store.set!.id).toBe(a);
    expect(sync.conflict).toEqual(question);
  });

  it('goes when another set is opened, so that the answer cannot land there', async () => {
    const { tab, sync, b } = await openTabWithSync();
    sync.conflict = question;
    sync.error = 'Saving failed';
    tab.openSet(b);
    expect(sync.conflict).toBeNull();
    expect(sync.error).toBe('');
  });

  it('goes when the set is closed, deleted or replaced by a shared one', async () => {
    const { tab, sync, a } = await openTabWithSync();
    sync.conflict = question;
    tab.closeSet();
    expect(sync.conflict).toBeNull();

    tab.openSet(a);
    sync.conflict = question;
    tab.viewRemote({ ...createSet('Theirs'), id: a }, { pageTitle: 'User:Other/Same Spot/a', owner: 'Other', revid: 3, timestamp: '2026-01-01T00:00:00Z' });
    expect(sync.conflict).toBeNull();

    tab.openSet(a);
    sync.conflict = question;
    tab.deleteSet(a);
    expect(sync.conflict).toBeNull();
  });

  it('can be asked right after a set was opened', async () => {
    const { tab, sync, b } = await openTabWithSync();
    tab.openSet(b);
    sync.conflict = question; // as when a page is opened whose content differs from the local copy
    await Promise.resolve();
    vi.advanceTimersByTime(300);
    expect(sync.conflict).toEqual(question);
  });

  it('is never answered for a set that is only being viewed', async () => {
    const { tab, sync } = await openTabWithSync();
    const { saveToCommons, takeRemoteVersion } = await import('../src/stores/sync');
    const { auth } = await import('../src/api/auth');
    const request = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', request);
    auth.username = 'Example';

    tab.viewRemote(createSet('Theirs'), { pageTitle: 'User:Other/Same Spot/theirs', owner: 'Other', revid: 3, timestamp: '2026-01-01T00:00:00Z' });
    sync.conflict = question; // cannot happen through the interface; the store refuses all the same
    expect(await saveToCommons(true)).toBe('error');
    expect(await takeRemoteVersion()).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(tab.store.set!.title).toBe('Theirs');
  });
});
