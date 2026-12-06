/** Photos a photographer took alongside one that shows the item. */
import { describe, expect, it } from 'vitest';
import { MAX_MINUTES, MAX_STEPS, neighboursOf, takenAt, type Upload } from '../src/lib/neighbours';

/** An upload: number n was uploaded n minutes after the first, and perhaps says when it was taken. */
const upload = (n: number, taken?: string): Upload => ({ mid: `M${n}`, title: `File:Photo ${n}.jpg`, uploaded: Date.UTC(2020, 0, 1, 12, n), ...(taken ? { taken } : {}) });
const seeds = (...ns: number[]) => new Set(ns.map((n) => `M${n}`));
const clock = (minutes: number) => `2019-08-11 ${String(14 + Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}:00`;

describe('when a photo was taken', () => {
  it('is read from a date with a time, as people and cameras write it', () => {
    const moment = Date.UTC(2019, 7, 11, 14, 23, 5);

    expect(takenAt('2019-08-11 14:23:05')).toBe(moment);
    expect(takenAt('2019:08:11 14:23:05')).toBe(moment);
    expect(takenAt('2019-08-11T14:23:05Z')).toBe(moment);
    expect(takenAt('2019-08-11T14:23')).toBe(Date.UTC(2019, 7, 11, 14, 23, 0));
    expect(takenAt('taken on 2019-08-11 14:23:05 with a phone')).toBe(moment);
  });

  it('is not known from a date alone: that does not say "right before or after"', () => {
    expect(takenAt('2019-08-11')).toBeNull();
    expect(takenAt('11 August 2019')).toBeNull();
    expect(takenAt('2019')).toBeNull();
    expect(takenAt('')).toBeNull();
    expect(takenAt(undefined)).toBeNull();
  });

  it('is not known from a date or time that does not exist', () => {
    expect(takenAt('2019-13-01 10:00:00')).toBeNull();
    expect(takenAt('2019-00-10 10:00:00')).toBeNull();
    expect(takenAt('2019-08-32 10:00:00')).toBeNull();
    expect(takenAt('2019-08-11 24:00:00')).toBeNull();
    expect(takenAt('2019-08-11 10:60:00')).toBeNull();
  });
});

describe('the photos alongside', () => {
  it('are the uploads right before and after one that shows the item, by how many uploads lie between', () => {
    const uploads = Array.from({ length: 20 }, (_, i) => upload(i + 1));

    const found = neighboursOf(uploads, seeds(10));

    expect(found.map((n) => [n.mid, n.steps])).toEqual([
      ['M9', 1], ['M11', 1], ['M8', 2], ['M12', 2], ['M7', 3], ['M13', 3], ['M6', 4], ['M14', 4], ['M5', 5], ['M15', 5], ['M4', 6], ['M16', 6],
    ]);
    expect(found.every((n) => n.minutes === undefined)).toBe(true);
    expect(MAX_STEPS).toBe(6);
  });

  it('do not include the photos that show the item themselves', () => {
    const found = neighboursOf([upload(1), upload(2), upload(3)], seeds(2, 3));

    expect(found.map((n) => n.mid)).toEqual(['M1']);
  });

  it('count from the nearest photo that shows the item', () => {
    const uploads = Array.from({ length: 12 }, (_, i) => upload(i + 1));

    const found = Object.fromEntries(neighboursOf(uploads, seeds(2, 9)).map((n) => [n.mid, n.steps]));

    expect(found).toEqual({ M1: 1, M3: 1, M4: 2, M5: 3, M6: 3, M7: 2, M8: 1, M10: 1, M11: 2, M12: 3 });
  });

  it('go by the order of uploading, however the list came in', () => {
    const uploads = [upload(5), upload(1), upload(4), upload(2), upload(3)];

    expect(neighboursOf(uploads, seeds(3)).map((n) => [n.mid, n.steps])).toEqual([['M2', 1], ['M4', 1], ['M1', 2], ['M5', 2]]);
    // Uploaded in the same second: by name, numbers as numbers.
    const together = [10, 9, 2].map((n) => ({ ...upload(n), uploaded: 1000 }));
    expect(neighboursOf(together, seeds(2)).map((n) => [n.mid, n.steps])).toEqual([['M9', 1], ['M10', 2]]);
  });

  it('say how many minutes apart they were taken, where both photos say when', () => {
    const uploads = [upload(1, clock(0)), upload(2, clock(3)), upload(3, clock(10)), upload(4), upload(5, clock(12))];

    const found = neighboursOf(uploads, seeds(3));

    expect(found).toEqual([
      { mid: 'M5', title: 'File:Photo 5.jpg', steps: 2, minutes: 2 },
      { mid: 'M2', title: 'File:Photo 2.jpg', steps: 1, minutes: 7 },
      { mid: 'M1', title: 'File:Photo 1.jpg', steps: 2, minutes: 10 },
      { mid: 'M4', title: 'File:Photo 4.jpg', steps: 1 }, // does not say when: after the ones that do
    ]);
  });

  it('round the minutes to a tenth', () => {
    const uploads = [upload(1, '2019-08-11 14:00:00'), upload(2, '2019-08-11 14:01:40')];

    expect(neighboursOf(uploads, seeds(1))[0].minutes).toBe(1.7);
  });

  it('keep a photo that was taken within half an hour, however many uploads away it is', () => {
    const uploads = Array.from({ length: 30 }, (_, i) => upload(i + 1));
    uploads[0] = upload(1, clock(0));
    uploads[19] = upload(20, clock(25));
    uploads[24] = upload(25, clock(31));

    const found = neighboursOf(uploads, seeds(1)).map((n) => n.mid);

    expect(found).toContain('M20'); // 19 uploads later, taken 25 minutes later
    expect(found).not.toContain('M25'); // taken 31 minutes later
    expect(found).not.toContain('M9');
    expect(MAX_MINUTES).toBe(30);
  });

  it('leave out a photo that was taken hours apart, even when it was uploaded right after', () => {
    const uploads = [upload(1, '2019-08-11 09:00:00'), upload(2, '2019-08-11 12:59:00'), upload(3, '2019-08-11 13:01:00'), upload(4, '2019-08-12 09:00:00')];

    expect(neighboursOf(uploads, seeds(1)).map((n) => [n.mid, n.minutes])).toEqual([['M2', 239]]);
  });

  it('are none when no upload shows the item', () => {
    expect(neighboursOf([upload(1), upload(2)], seeds(7))).toEqual([]);
    expect(neighboursOf([], seeds(1))).toEqual([]);
    expect(neighboursOf([upload(1)], seeds(1))).toEqual([]);
  });

  it('do not change the list they were given', () => {
    const uploads = [upload(3), upload(1), upload(2)];

    neighboursOf(uploads, seeds(1));

    expect(uploads.map((u) => u.mid)).toEqual(['M3', 'M1', 'M2']);
  });
});
