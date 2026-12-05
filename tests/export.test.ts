import { describe, expect, it } from 'vitest';
import { CSV_COLUMNS, toCsv, toQuickStatements } from '../src/lib/export';
import { sampleSet } from './helpers';

describe('CSV export', () => {
  it('has one row per spot per photo it was looked for in', () => {
    const lines = toCsv(sampleSet()).split('\r\n');
    expect(lines[0]).toBe(CSV_COLUMNS.join(','));
    expect(lines[1]).toBe('Clock,spot1,Q42,52.09,5.12,15,File:Photo 1.jpg,M1,placed,0.5,0.25,0.1,2000,750,400,"pct:40,11.67,20,26.67"');
    expect(lines[2]).toBe('Clock,spot1,Q42,52.09,5.12,15,File:Photo 2.jpg,M2,not visible');
    // The third photo has not been looked at yet: no row. The file ends with a line break.
    expect(lines.slice(3)).toEqual(['']);
  });

  it('quotes what needs quoting', () => {
    const set = sampleSet();
    set.spots[0].label = 'Door, "left"\nside';
    expect(toCsv(set)).toContain('"Door, ""left""\nside",spot1');
  });

  it('keeps a spreadsheet from running text as a formula', () => {
    const set = sampleSet();
    set.spots[0].label = '=HYPERLINK("https://example.org")';
    set.files[0].title = '@File:Odd.jpg';
    const csv = toCsv(set);
    expect(csv).toContain('"\'=HYPERLINK(""https://example.org"")"');
    expect(csv).toContain("'@File:Odd.jpg");
  });
});

describe('depicts statements', () => {
  it('writes one statement per photo a spot with an item is marked on', () => {
    expect(toQuickStatements(sampleSet())).toBe('M1\tP180\tQ42\tP2677\t"pct:40,11.67,20,26.67"');
  });

  it('skips spots without an item and photos where the spot is not visible', () => {
    const set = sampleSet();
    set.spots[0].marks.M3 = { x: 0.5, y: 0.5, r: 0 };
    set.spots.push({ id: 'spot2', label: 'Crack', color: '#00b3ff', marks: { M1: { x: 0.1, y: 0.1, r: 0 } } });
    expect(toQuickStatements(set).split('\n')).toEqual([
      'M1\tP180\tQ42\tP2677\t"pct:40,11.67,20,26.67"',
      'M3\tP180\tQ42\tP2677\t"pct:49.6,49.47,0.8,1.07"',
    ]);
    delete set.spots[0].item;
    expect(toQuickStatements(set)).toBe('');
  });
});
