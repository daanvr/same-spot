import { createSet, type FileRef, type SpotSet } from '../src/lib/model';

export const HOSTS = ['upload.wikimedia.org'];

export const file = (n: number, extra: Partial<FileRef> = {}): FileRef => ({
  mid: `M${n}`,
  title: `File:Photo ${n}.jpg`,
  width: 4000,
  height: 3000,
  mime: 'image/jpeg',
  url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo_${n}.jpg`,
  thumb: `https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Photo_${n}.jpg/330px-Photo_${n}.jpg`,
  ...extra,
});

/** Three photos and one spot: marked on the first, not visible in the second, still to do on the third. */
export function sampleSet(): SpotSet {
  const set = createSet('Tower');
  set.files.push(file(1), file(2), file(3));
  set.spots.push({
    id: 'spot1',
    label: 'Clock',
    color: '#ff3366',
    item: { id: 'Q42', label: 'Clock' },
    geo: { lat: 52.09, lon: 5.12, radius: 15 },
    marks: { M1: { x: 0.5, y: 0.25, r: 0.1 }, M2: { absent: true } },
  });
  return set;
}

/** localStorage or sessionStorage of a browser, in memory. */
export class FakeStorage {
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
  /** What a newly opened window starts with: its own copy. */
  copy() {
    const twin = new FakeStorage();
    for (const [key, value] of this.data) twin.data.set(key, value);
    return twin;
  }
}
