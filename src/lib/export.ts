/**
 * Other shapes for the same data: a flat table for spreadsheets and scripts,
 * and structured-data statements for Commons.
 */
import { isAbsent, isPlaced, markPixels, markRegion, type SpotSet } from './model';

type Cell = string | number | undefined | null;

/** Text from people can start with =, +, - or @, which spreadsheets run as formulas. */
const text = (v: string | undefined): string | undefined => (v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

const cell = (v: Cell): string => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const CSV_COLUMNS = [
  'spot', 'spot_id', 'wikidata_item', 'latitude', 'longitude', 'location_radius_m',
  'file', 'media_id', 'status', 'x', 'y', 'radius', 'x_px', 'y_px', 'radius_px', 'region',
] as const;

/**
 * One row per spot per file it was looked for in. x, y and radius are
 * fractions of the image (radius: of its width); the _px columns are pixels on
 * the original file; region is the same area as a IIIF "pct:" string.
 */
export function toCsv(set: SpotSet): string {
  const rows: Cell[][] = [[...CSV_COLUMNS]];
  for (const spot of set.spots) {
    for (const file of set.files) {
      const mark = spot.marks[file.mid];
      if (!mark) continue;
      const base: Cell[] = [
        text(spot.label), spot.id, spot.item?.id, spot.geo?.lat, spot.geo?.lon, spot.geo?.radius, text(file.title), file.mid,
      ];
      if (isPlaced(mark)) {
        const px = markPixels(mark, file);
        rows.push([...base, 'placed', mark.x, mark.y, mark.r, px.x, px.y, px.r, markRegion(mark, file)]);
      } else if (isAbsent(mark)) {
        rows.push([...base, 'not visible']);
      }
    }
  }
  return `${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

/**
 * "Depicts" statements (P180) with the marked area as qualifier (P2677,
 * relative position within image), one per file a spot with a Wikidata item
 * was marked on, in QuickStatements' tab-separated format.
 */
export function toQuickStatements(set: SpotSet): string {
  const lines: string[] = [];
  for (const spot of set.spots) {
    if (!spot.item) continue;
    for (const file of set.files) {
      const mark = spot.marks[file.mid];
      if (!isPlaced(mark)) continue;
      lines.push([file.mid, 'P180', spot.item.id, 'P2677', `"${markRegion(mark, file)}"`].join('\t'));
    }
  }
  return lines.join('\n');
}
