/**
 * The decisions about one item in other shapes: statements for QuickStatements,
 * a table for spreadsheets and scripts, and everything as JSON.
 */
import { regionPixels, toPct, isWhole, type Region } from './region';

export interface ExportFile {
  mid: string;
  title: string;
  width: number;
  height: number;
  region?: Region;
  none?: true;
  /** The area as it was saved to Commons from here. */
  saved?: string;
}

export interface ExportItem {
  id: string;
  label: string;
}

type Cell = string | number | undefined | null;

/** Text from people can start with =, +, - or @, which spreadsheets run as formulas. */
const text = (v: string | undefined): string | undefined => (v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

const cell = (v: Cell): string => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Is the area on Commons as it is here, as far as the tool knows? */
const isSaved = (f: ExportFile) => !!f.region && f.saved === toPct(f.region);

/**
 * "Depicts" statements (P180) with the area as qualifier (P2677, relative
 * position within image), one line per file, in QuickStatements' tab-separated
 * format. Areas that were saved from here already are left out unless asked for.
 */
export function toQuickStatements(item: ExportItem, files: readonly ExportFile[], includeSaved = false): string {
  const lines: string[] = [];
  for (const f of files) {
    if (!f.region || (!includeSaved && isSaved(f))) continue;
    lines.push([f.mid, 'P180', item.id, 'P2677', `"${toPct(f.region)}"`].join('\t'));
  }
  return lines.join('\n');
}

export const CSV_COLUMNS = [
  'wikidata_item', 'item_label', 'file', 'media_id', 'status', 'region', 'x', 'y', 'width', 'height',
  'x_px', 'y_px', 'width_px', 'height_px', 'saved_to_commons',
] as const;

/** What was decided about a file, as one word. */
const statusOf = (f: ExportFile) => (f.none ? 'not depicted' : f.region && isWhole(f.region) ? 'whole image' : 'area');

/**
 * One row per file that was decided about. x, y, width and height are
 * fractions of the image from its top left corner; the _px columns are pixels
 * of the original file; region is the same area as the value of P2677.
 */
export function toCsv(item: ExportItem, files: readonly ExportFile[]): string {
  const rows: Cell[][] = [[...CSV_COLUMNS]];
  const n = (v: number) => Math.round(v * 1e6) / 1e6;
  for (const f of files) {
    const base: Cell[] = [item.id, text(item.label), text(f.title), f.mid, statusOf(f)];
    if (f.region) {
      const r = f.region;
      const px = f.width && f.height ? regionPixels(r, f) : null;
      rows.push([...base, toPct(r), n(r.x), n(r.y), n(r.w), n(r.h), px?.x, px?.y, px?.w, px?.h, isSaved(f) ? 'yes' : 'no']);
    } else {
      rows.push(base);
    }
  }
  return `${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

/** Everything that was decided, for other programs. */
export function toJson(item: ExportItem, files: readonly ExportFile[]): string {
  return JSON.stringify({
    tool: 'Same Spot',
    format: 'depicts-areas',
    version: 1,
    item: { id: item.id, label: item.label },
    property: 'P180',
    qualifier: 'P2677',
    files: files.map((f) => ({
      mid: f.mid,
      title: f.title,
      width: f.width,
      height: f.height,
      status: statusOf(f),
      ...(f.region ? { region: toPct(f.region), area: { x: f.region.x, y: f.region.y, w: f.region.w, h: f.region.h }, saved: isSaved(f) } : {}),
    })),
  }, null, 2);
}
