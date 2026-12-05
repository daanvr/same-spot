import type { FileRef } from '../src/lib/model';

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
