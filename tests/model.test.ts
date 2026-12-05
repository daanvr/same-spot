import { describe, expect, it } from 'vitest';
import {
  contentKey, InvalidSetError, markPixels, markRegion, markStatus, nextColor, normalizeSet, safeMediaUrl, setSlug,
  slugify, spotProgress, SPOT_COLORS, type Spot, type SpotSet,
} from '../src/lib/model';
import { file, HOSTS, sampleSet } from './helpers';

/** The same value with every object's keys in the opposite order. */
const reversed = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(reversed);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reversed(x)]));
  return v;
};

describe('contentKey', () => {
  it('does not depend on the order the fields were added in', () => {
    const set = sampleSet();
    expect(contentKey(reversed(set) as SpotSet)).toBe(contentKey(set));
  });

  it('ignores when the set was last changed', () => {
    const set = sampleSet();
    expect(contentKey({ ...set, modified: '2031-01-01T00:00:00.000Z' })).toBe(contentKey(set));
  });

  it('treats a field that is undefined like one that is not there', () => {
    const set = sampleSet();
    expect(contentKey({ ...set, description: undefined })).toBe(contentKey(set));
  });

  it('changes with anything that was marked or described', () => {
    const base = contentKey(sampleSet());
    const changed = (mutate: (set: SpotSet) => void) => {
      const set = sampleSet();
      mutate(set);
      return contentKey(set);
    };
    // Sample sets differ in id and creation time, so pin those first.
    const pin = (set: SpotSet) => { set.id = 'fixed'; set.created = '2026-01-01T00:00:00.000Z'; };
    const a = changed(pin);
    expect(a).not.toBe(base);
    expect(changed(pin)).toBe(a);
    expect(changed((s) => { pin(s); (s.spots[0].marks.M1 as { x: number }).x = 0.500001; })).not.toBe(a);
    expect(changed((s) => { pin(s); s.spots[0].marks.M3 = { absent: true }; })).not.toBe(a);
    expect(changed((s) => { pin(s); s.title = 'Tower!'; })).not.toBe(a);
    expect(changed((s) => { pin(s); s.description = 'About'; })).not.toBe(a);
    expect(changed((s) => { pin(s); s.files.pop(); })).not.toBe(a);
    expect(changed((s) => { pin(s); s.spots[0].geo!.radius = 16; })).not.toBe(a);
  });
});

describe('safeMediaUrl', () => {
  it('drops the campaign tags the API appends, and nothing else', () => {
    expect(safeMediaUrl('https://upload.wikimedia.org/a/b.jpg?utm_source=commons.wikimedia.org&utm_campaign=index&utm_content=original', HOSTS))
      .toBe('https://upload.wikimedia.org/a/b.jpg');
    expect(safeMediaUrl('https://upload.wikimedia.org/a/b.jpg?page=2&utm_medium=x#top', HOSTS))
      .toBe('https://upload.wikimedia.org/a/b.jpg?page=2');
  });

  it('only lets https URLs on the media hosts through', () => {
    expect(safeMediaUrl('http://upload.wikimedia.org/a.jpg', HOSTS)).toBe('');
    expect(safeMediaUrl('https://evil.example/a.jpg', HOSTS)).toBe('');
    expect(safeMediaUrl('https://upload.wikimedia.org.evil.example/a.jpg', HOSTS)).toBe('');
    expect(safeMediaUrl('javascript:alert(1)', HOSTS)).toBe('');
    expect(safeMediaUrl('not a url', HOSTS)).toBe('');
    expect(safeMediaUrl(undefined, HOSTS)).toBe('');
    expect(safeMediaUrl({ href: 'https://upload.wikimedia.org/a.jpg' }, HOSTS)).toBe('');
  });
});

describe('normalizeSet', () => {
  it('leaves a valid set as it is', () => {
    const set = sampleSet();
    expect(normalizeSet(JSON.parse(JSON.stringify(set)), HOSTS)).toEqual(set);
  });

  it('rejects what is not a set, and sets from a newer version', () => {
    expect(() => normalizeSet(null, HOSTS)).toThrow(InvalidSetError);
    expect(() => normalizeSet([], HOSTS)).toThrow(InvalidSetError);
    expect(() => normalizeSet({ files: [], spots: [] }, HOSTS)).toThrow('not-a-set');
    expect(() => normalizeSet({ schema: 'something-else/1' }, HOSTS)).toThrow('not-a-set');
    expect(() => normalizeSet({ schema: 'same-spot/2' }, HOSTS)).toThrow('newer-schema');
  });

  it('cleans media URLs of stored files', () => {
    const raw = JSON.parse(JSON.stringify(sampleSet()));
    raw.files[0].url += '?utm_source=commons.wikimedia.org&utm_campaign=index';
    raw.files[1].thumb = 'https://tracker.example/pixel.gif';
    const set = normalizeSet(raw, HOSTS);
    expect(set.files[0].url).toBe(file(1).url);
    expect(set.files[1].thumb).toBe('');
  });

  it('drops files and marks that cannot be right', () => {
    const raw = JSON.parse(JSON.stringify(sampleSet()));
    raw.files.push({ ...file(1), title: 'File:Duplicate.jpg' }); // same media id twice
    raw.files.push({ ...file(9), mid: 'Q9' }); // not a media id
    raw.files.push({ ...file(8), width: 0 }); // no size
    raw.files.push({ ...file(7), title: 'Template:Not a file' });
    raw.spots[0].marks.M3 = { x: 1.2, y: 0.5, r: 0.1 }; // outside the image
    raw.spots[0].marks.M99 = { x: 0.5, y: 0.5, r: 0 }; // a file that is not in the set
    raw.spots[0].marks.M1 = { x: 0.5, y: 0.25, r: 9 }; // absurd radius
    const set = normalizeSet(raw, HOSTS);
    expect(set.files.map((f) => f.mid)).toEqual(['M1', 'M2', 'M3']);
    expect(Object.keys(set.spots[0].marks).sort()).toEqual(['M1', 'M2']);
    expect(set.spots[0].marks.M1).toEqual({ x: 0.5, y: 0.25, r: 2 });
  });

  it('keeps only well-formed spot details', () => {
    const raw = JSON.parse(JSON.stringify(sampleSet()));
    raw.spots[0].color = 'red; background: url(x)';
    raw.spots[0].item = { id: 'Q42); DROP', label: 'x' };
    raw.spots[0].geo = { lat: 95, lon: 5, radius: 3 };
    raw.spots.push({ ...raw.spots[0], item: { id: 'Q64' }, geo: { lat: 52.5, lon: 13.4, radius: -5 }, label: '' });
    raw.spots.push('nonsense');
    const set = normalizeSet(raw, HOSTS);
    expect(set.spots).toHaveLength(2);
    expect(set.spots[0].color).toBe(SPOT_COLORS[0]);
    expect(set.spots[0].item).toBeUndefined();
    expect(set.spots[0].geo).toBeUndefined();
    expect(set.spots[1].id).not.toBe(set.spots[0].id); // a duplicate id is replaced
    expect(set.spots[1].label).toBe('Spot 2');
    expect(set.spots[1].item).toEqual({ id: 'Q64' });
    expect(set.spots[1].geo).toEqual({ lat: 52.5, lon: 13.4, radius: 0 });
  });
});

describe('marks', () => {
  const photo = { width: 4000, height: 3000 };
  const square = { width: 1000, height: 1000 };

  it('converts fractions to pixels on the original', () => {
    expect(markPixels({ x: 0.5, y: 0.25, r: 0.1 }, photo)).toEqual({ x: 2000, y: 750, r: 400 });
  });

  it('describes the marked area as a region in percent (the P2677 format)', () => {
    // The radius is a fraction of the width, so on a 4:3 photo the box is taller in percent than it is wide.
    expect(markRegion({ x: 0.5, y: 0.25, r: 0.1 }, photo)).toBe('pct:40,11.67,20,26.67');
  });

  it('clips the region to the image', () => {
    expect(markRegion({ x: 0.02, y: 0.98, r: 0.1 }, square)).toBe('pct:0,88,12,12');
    expect(markRegion({ x: 0.5, y: 0.5, r: 2 }, square)).toBe('pct:0,0,100,100');
  });

  it('gives an exact point a small area rather than none', () => {
    expect(markRegion({ x: 0.5, y: 0.5, r: 0 }, square)).toBe('pct:49.6,49.6,0.8,0.8');
  });

  it('tells marked, not visible and still to do apart', () => {
    const spot = sampleSet().spots[0];
    expect(markStatus(spot.marks.M1)).toBe('placed');
    expect(markStatus(spot.marks.M2)).toBe('absent');
    expect(markStatus(spot.marks.M3)).toBe('todo');
  });

  it('counts progress per spot', () => {
    const set = sampleSet();
    expect(spotProgress(set.spots[0], set.files)).toEqual({ placed: 1, absent: 1, todo: 1, total: 3, complete: false });
    set.spots[0].marks.M3 = { x: 0.1, y: 0.1, r: 0 };
    expect(spotProgress(set.spots[0], set.files).complete).toBe(true);
    expect(spotProgress(set.spots[0], []).complete).toBe(false);
  });
});

describe('colours and names', () => {
  it('gives each new spot the least used colour', () => {
    const spot = (color: string): Spot => ({ id: color, label: color, color, marks: {} });
    expect(nextColor([])).toBe(SPOT_COLORS[0]);
    expect(nextColor([spot(SPOT_COLORS[0]), spot(SPOT_COLORS[1])])).toBe(SPOT_COLORS[2]);
    expect(nextColor(SPOT_COLORS.map(spot))).toBe(SPOT_COLORS[0]);
    expect(nextColor([...SPOT_COLORS.map(spot), spot(SPOT_COLORS[0])])).toBe(SPOT_COLORS[1]);
  });

  it('makes page names that are safe in a wiki title', () => {
    expect(slugify('Dom Tower of Utrecht (example)')).toBe('dom-tower-of-utrecht-example');
    expect(slugify('Café Zürich — détail')).toBe('cafe-zurich-detail');
    expect(slugify('  [[x|y]] {{z}} <b> #1 ')).toBe('x-y-z-b-1');
    expect(slugify('a'.repeat(60))).toHaveLength(40);
    expect(slugify('日本')).toBe('');
    expect(setSlug({ id: 'abcdefghij', title: 'Tower' })).toBe('tower-abcdef');
    expect(setSlug({ id: 'abcdefghij', title: '日本' })).toBe('abcdefghij');
  });
});
