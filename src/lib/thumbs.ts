/**
 * Picking image URLs. Wikimedia only serves thumbnails at a fixed ladder of
 * widths, so every URL the tool asks for is derived from the thumbnail URL the
 * API returned by swapping its width for another step of that ladder.
 */
import { config } from '../config';
import type { FileRef } from './model';

type Sizable = Pick<FileRef, 'thumb' | 'url' | 'width' | 'height' | 'mime'>;

/** Formats a browser can show directly (others are only shown as thumbnails). */
const BROWSER_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml']);

const WIDTH_IN_URL = /\/((?:[a-z]+-)*(?:page\d+-)?)(\d+)px-([^/]+)$/;

export function thumbUrl(thumb: string, width: number): string {
  try {
    const u = new URL(thumb);
    if (!WIDTH_IN_URL.test(u.pathname)) return thumb;
    u.pathname = u.pathname.replace(WIDTH_IN_URL, (_m, prefix: string, _w: string, rest: string) => `/${prefix}${width}px-${rest}`);
    return u.href;
  } catch {
    return thumb;
  }
}

export interface PickedImage {
  url: string;
  /** Pixel width of the image at that URL. */
  width: number;
  /** This is the original file, not a thumbnail. */
  original: boolean;
}

/**
 * The smallest image that is at least `needed` device pixels wide.
 * `allowOriginal` permits loading the full-size original when the ladder is
 * exhausted (used by the enlarged viewer, not by the grid tiles).
 */
export function pickImage(file: Sizable, needed: number, allowOriginal = false): PickedImage {
  const vector = file.mime === 'image/svg+xml';
  const steps = config.thumbSteps;
  for (const step of steps) {
    if (step < needed) continue;
    if (!vector && step >= file.width) break; // a thumbnail is never larger than the original
    return { url: thumbUrl(file.thumb, step), width: step, original: false };
  }
  const canShowOriginal = BROWSER_MIMES.has(file.mime) && !vector;
  const smallOriginal = file.width <= steps[steps.length - 1];
  const withinBudget = file.width * file.height <= config.maxOriginalPixels;
  if (canShowOriginal && file.url && (smallOriginal || (allowOriginal && withinBudget))) {
    return { url: file.url, width: file.width, original: true };
  }
  // Largest thumbnail below the original's width (or the top step for vectors).
  let best = steps[0];
  for (const step of steps) if (vector || step < file.width) best = step;
  return { url: thumbUrl(file.thumb, best), width: Math.min(best, vector ? best : file.width), original: false };
}

/** Is the sharpest image we can show still coarser than the original? */
export function resolutionCapped(file: Sizable, allowOriginal: boolean): boolean {
  return pickImage(file, Infinity, allowOriginal).width < file.width && file.mime !== 'image/svg+xml';
}
