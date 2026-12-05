/**
 * The few things every part of the tool shares: a place on Earth, a file on
 * Commons, and some arithmetic.
 */

export interface LatLon {
  lat: number;
  lon: number;
}

export interface FileRef {
  /** MediaInfo entity id: "M" + page id. Stable across file renames. */
  mid: string;
  /** Full page title, "File:Example.jpg". */
  title: string;
  /** Dimensions of the original: areas are fractions of these. */
  width: number;
  height: number;
  mime: string;
  sha1?: string;
  /** When this version of the file was uploaded. */
  timestamp?: string;
  /** Who uploaded it. */
  user?: string;
  /** URL of the original file. */
  url: string;
  /** A thumbnail URL at one of the standard widths; other widths are derived. */
  thumb: string;
  artist?: string;
  license?: string;
  /** When the photo was taken, as the file says it. */
  date?: string;
  /** Camera position recorded on Commons, if any. */
  camera?: LatLon | null;
  /** Object position recorded on Commons, if any. */
  object?: LatLon | null;
}

export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * https URL on one of the allowed media hosts, or ''. The campaign tags the
 * API appends to image URLs ("utm_…") are dropped: they are not part of the address.
 */
export function safeMediaUrl(v: unknown, hosts: readonly string[]): string {
  if (typeof v !== 'string') return '';
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || !hosts.includes(u.hostname)) return '';
    for (const key of [...u.searchParams.keys()]) if (key.startsWith('utm_')) u.searchParams.delete(key);
    u.hash = '';
    return u.href;
  } catch {
    return '';
  }
}
