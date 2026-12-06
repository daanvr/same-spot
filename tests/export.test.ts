/** The decisions about one item in other shapes: for QuickStatements, as a table, and as JSON. */
import { describe, expect, it } from 'vitest';
import { CSV_COLUMNS, toCsv, toJson, toQuickStatements, type ExportFile } from '../src/lib/export';
import { WHOLE, type Region } from '../src/lib/region';

const ITEM = { id: 'Q3368242', label: 'Dom Tower of Utrecht' };
const area = (x: number, y: number, w: number, h: number): Region => ({ x: x / 100, y: y / 100, w: w / 100, h: h / 100 });
const file = (n: number, extra: Partial<ExportFile>): ExportFile => ({ mid: `M${n}`, title: `File:Photo ${n}.jpg`, width: 4000, height: 3000, ...extra });

const FILES: ExportFile[] = [
  file(101, { region: area(10, 20, 30, 40) }),
  file(102, { region: WHOLE }),
  file(103, { none: true }),
  file(104, { region: area(5, 5, 10, 10), saved: 'pct:5,5,10,10' }),
  file(105, { region: area(6, 5, 10, 10), saved: 'pct:5,5,10,10' }), // saved before, moved since
];

/** A table as text, read back the way a spreadsheet does. */
function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += c;
  }
  expect(cell).toBe(''); // the text ends with the end of a line
  expect(row).toEqual([]);
  return rows;
}

describe('statements for QuickStatements', () => {
  it('is one line per area: the file depicts the item, at this position in the image', () => {
    expect(toQuickStatements(ITEM, FILES)).toBe([
      'M101\tP180\tQ3368242\tP2677\t"pct:10,20,30,40"',
      'M102\tP180\tQ3368242\tP2677\t"pct:0,0,100,100"',
      'M105\tP180\tQ3368242\tP2677\t"pct:6,5,10,10"',
    ].join('\n'));
  });

  it('leaves out what was not found in the photo, and what is on Commons already', () => {
    const lines = toQuickStatements(ITEM, FILES).split('\n');

    expect(lines.some((line) => line.startsWith('M103'))).toBe(false);
    expect(lines.some((line) => line.startsWith('M104'))).toBe(false);
  });

  it('has what is on Commons already as well when asked', () => {
    expect(toQuickStatements(ITEM, FILES, true).split('\n').map((line) => line.split('\t')[0])).toEqual(['M101', 'M102', 'M104', 'M105']);
  });

  it('is empty when there is nothing to say', () => {
    expect(toQuickStatements(ITEM, [])).toBe('');
    expect(toQuickStatements(ITEM, [file(1, { none: true })])).toBe('');
  });
});

describe('a table', () => {
  it('has a row for every photo that was decided about, under a row of names', () => {
    const rows = readCsv(toCsv(ITEM, FILES));

    expect(rows[0]).toEqual([...CSV_COLUMNS]);
    expect(rows).toHaveLength(6);
    for (const row of rows.slice(1)) {
      expect(row[0]).toBe('Q3368242');
      expect(row[1]).toBe('Dom Tower of Utrecht');
    }
    expect(rows.slice(1).map((row) => [row[2], row[3], row[4]])).toEqual([
      ['File:Photo 101.jpg', 'M101', 'area'],
      ['File:Photo 102.jpg', 'M102', 'whole image'],
      ['File:Photo 103.jpg', 'M103', 'not depicted'],
      ['File:Photo 104.jpg', 'M104', 'area'],
      ['File:Photo 105.jpg', 'M105', 'area'],
    ]);
  });

  it('gives an area as a value for Commons, in parts of the image and in pixels of the original', () => {
    const [, first, whole, none, saved, moved] = readCsv(toCsv(ITEM, FILES));

    expect(first.slice(5)).toEqual(['pct:10,20,30,40', '0.1', '0.2', '0.3', '0.4', '400', '600', '1200', '1200', 'no']);
    expect(whole.slice(5)).toEqual(['pct:0,0,100,100', '0', '0', '1', '1', '0', '0', '4000', '3000', 'no']);
    expect(none).toHaveLength(5); // nothing to say about where
    expect(saved[14]).toBe('yes');
    expect(moved[14]).toBe('no');
  });

  it('has no pixels for a file whose size is not known', () => {
    const [, row] = readCsv(toCsv(ITEM, [file(1, { width: 0, height: 0, region: area(10, 20, 30, 40) })]));

    expect(row.slice(5)).toEqual(['pct:10,20,30,40', '0.1', '0.2', '0.3', '0.4', '', '', '', '', 'no']);
  });

  it('keeps commas, quotes and line ends in names where they are', () => {
    const title = 'File:Dom, "the tower"\nby night.jpg';
    const text = toCsv({ id: 'Q1', label: 'Tower, "Dom"' }, [file(1, { title, none: true })]);

    const [, row] = readCsv(text);
    expect(row[1]).toBe('Tower, "Dom"');
    expect(row[2]).toBe(title);
    expect(text).toContain('"File:Dom, ""the tower""\nby night.jpg"');
  });

  it('does not let a name be run as a formula by a spreadsheet', () => {
    const rows = readCsv(toCsv({ id: 'Q1', label: '=1+1' }, [
      file(1, { title: '=HYPERLINK("https://example.org")', none: true }),
      file(2, { title: '+1', none: true }),
      file(3, { title: '-1', none: true }),
      file(4, { title: '@SUM(A1)', none: true }),
      file(5, { title: 'File:=fine.jpg', none: true }),
    ]));

    expect(rows.slice(1).map((row) => row[2])).toEqual(["'=HYPERLINK(\"https://example.org\")", "'+1", "'-1", "'@SUM(A1)", 'File:=fine.jpg']);
    expect(rows[1][1]).toBe("'=1+1");
  });

  it('ends every line the way spreadsheets expect', () => {
    const text = toCsv(ITEM, FILES);

    expect(text.endsWith('\r\n')).toBe(true);
    expect(text.split('\r\n')).toHaveLength(7); // six lines, and nothing after the last
    expect(toCsv(ITEM, [])).toBe(`${CSV_COLUMNS.join(',')}\r\n`);
  });
});

describe('everything as JSON', () => {
  it('says what it is, which item it is about, and what was decided per photo', () => {
    const data = JSON.parse(toJson(ITEM, FILES));

    expect(data).toEqual({
      tool: 'Same Spot',
      format: 'depicts-areas',
      version: 1,
      item: { id: 'Q3368242', label: 'Dom Tower of Utrecht' },
      property: 'P180',
      qualifier: 'P2677',
      files: [
        { mid: 'M101', title: 'File:Photo 101.jpg', width: 4000, height: 3000, status: 'area', region: 'pct:10,20,30,40', area: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, saved: false },
        { mid: 'M102', title: 'File:Photo 102.jpg', width: 4000, height: 3000, status: 'whole image', region: 'pct:0,0,100,100', area: { x: 0, y: 0, w: 1, h: 1 }, saved: false },
        { mid: 'M103', title: 'File:Photo 103.jpg', width: 4000, height: 3000, status: 'not depicted' },
        { mid: 'M104', title: 'File:Photo 104.jpg', width: 4000, height: 3000, status: 'area', region: 'pct:5,5,10,10', area: { x: 0.05, y: 0.05, w: 0.1, h: 0.1 }, saved: true },
        { mid: 'M105', title: 'File:Photo 105.jpg', width: 4000, height: 3000, status: 'area', region: 'pct:6,5,10,10', area: { x: 0.06, y: 0.05, w: 0.1, h: 0.1 }, saved: false },
      ],
    });
  });

  it('is laid out for people to read as well', () => {
    expect(toJson(ITEM, [])).toBe('{\n  "tool": "Same Spot",\n  "format": "depicts-areas",\n  "version": 1,\n  "item": {\n    "id": "Q3368242",\n    "label": "Dom Tower of Utrecht"\n  },\n  "property": "P180",\n  "qualifier": "P2677",\n  "files": []\n}');
  });
});
