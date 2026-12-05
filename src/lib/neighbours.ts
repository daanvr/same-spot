/**
 * Photos taken alongside one that shows the item. A photographer who uploads
 * a photo of something has often uploaded more of it, right before or after:
 * the same outing, a few steps further. Two things say how close two photos
 * are: how many uploads lie between them, and (where both files say when they
 * were taken) how many minutes.
 */
export interface Upload {
  mid: string;
  title: string;
  /** When it was uploaded (epoch ms). */
  uploaded: number;
  /** When it was taken, as the file says it. */
  taken?: string;
}

export interface Neighbour {
  mid: string;
  title: string;
  /** How many uploads it is from the nearest photo that shows the item. */
  steps: number;
  /** How many minutes it was taken from the nearest such photo, where both say when. */
  minutes?: number;
}

/** A photo this many uploads away, or taken this many minutes away, is still offered. */
export const MAX_STEPS = 6;
export const MAX_MINUTES = 30;

/**
 * The moment a photo was taken, from the text a file gives ("2019-08-11
 * 14:23:05", or with colons as cameras write it). Null when there is no time
 * of day in it: a date alone does not say "right before or after".
 */
export function takenAt(text: string | undefined): number | null {
  const m = /(\d{4})[-:](\d{2})[-:](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text ?? '');
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map((n) => Number(n ?? 0));
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  // Cameras do not say which time zone: the same clock for both photos is what matters.
  const at = Date.UTC(year, month - 1, day, hour, minute, second || 0);
  return Number.isNaN(at) ? null : at;
}

/**
 * Of one photographer's uploads, the ones close to a photo that shows the
 * item (a "seed"), nearest first. The seeds themselves are left out.
 */
export function neighboursOf(uploads: readonly Upload[], seeds: ReadonlySet<string>): Neighbour[] {
  const sorted = [...uploads].sort((a, b) => a.uploaded - b.uploaded || a.title.localeCompare(b.title, undefined, { numeric: true }));
  const seedAt: number[] = [];
  const seedTaken: number[] = [];
  sorted.forEach((u, i) => {
    if (!seeds.has(u.mid)) return;
    seedAt.push(i);
    const taken = takenAt(u.taken);
    if (taken !== null) seedTaken.push(taken);
  });
  if (!seedAt.length) return [];
  const out: Neighbour[] = [];
  sorted.forEach((u, i) => {
    if (seeds.has(u.mid)) return;
    const steps = Math.min(...seedAt.map((at) => Math.abs(at - i)));
    const taken = takenAt(u.taken);
    const minutes = taken !== null && seedTaken.length
      ? Math.min(...seedTaken.map((at) => Math.abs(at - taken))) / 60_000
      : undefined;
    if (steps > MAX_STEPS && !(minutes !== undefined && minutes <= MAX_MINUTES)) return;
    // Taken hours apart: the uploads were next to each other, the photos were not.
    if (minutes !== undefined && minutes > MAX_MINUTES * 8) return;
    out.push({ mid: u.mid, title: u.title, steps, ...(minutes !== undefined ? { minutes: Math.round(minutes * 10) / 10 } : {}) });
  });
  return out.sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity) || a.steps - b.steps);
}
