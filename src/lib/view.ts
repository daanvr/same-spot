/**
 * Viewport maths for the zoomable photo viewer.
 *
 * A view maps image pixels (of the original file) to screen pixels inside the
 * viewer:  screen = image * s + (tx, ty).
 */
import type { PlacedMark } from './model';

export interface View {
  /** Screen pixels per original image pixel. */
  s: number;
  tx: number;
  ty: number;
}

export interface Size {
  w: number;
  h: number;
}

/** How far past 1:1 the viewer zooms: at 8× a single image pixel is easy to hit. */
export const MAX_SCALE = 8;

export const fitScale = (img: Size, box: Size) => Math.min(box.w / img.w, box.h / img.h);

export const maxScale = (img: Size, box: Size) => Math.max(MAX_SCALE, fitScale(img, box) * 4);

/** The whole image, centred. */
export function fitView(img: Size, box: Size): View {
  const s = fitScale(img, box);
  return { s, tx: (box.w - img.w * s) / 2, ty: (box.h - img.h * s) / 2 };
}

/** Keep the image on screen: centred when it is smaller than the box, edge-bound when larger. */
export function clampView(v: View, img: Size, box: Size): View {
  const s = Math.min(maxScale(img, box), Math.max(fitScale(img, box), v.s));
  const w = img.w * s;
  const h = img.h * s;
  const tx = w <= box.w ? (box.w - w) / 2 : Math.min(0, Math.max(box.w - w, v.tx));
  const ty = h <= box.h ? (box.h - h) / 2 : Math.min(0, Math.max(box.h - h, v.ty));
  return { s, tx, ty };
}

/** Zoom by `factor`, keeping the screen point (cx, cy) fixed. */
export function zoomAt(v: View, factor: number, cx: number, cy: number, img: Size, box: Size): View {
  const s = Math.min(maxScale(img, box), Math.max(fitScale(img, box), v.s * factor));
  const k = s / v.s;
  return clampView({ s, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k }, img, box);
}

export const toImage = (v: View, sx: number, sy: number) => ({ x: (sx - v.tx) / v.s, y: (sy - v.ty) / v.s });
export const toScreen = (v: View, x: number, y: number) => ({ x: x * v.s + v.tx, y: y * v.s + v.ty });

/**
 * A close-up of a mark: centred on it, scaled so that `context` times its
 * radius fills half of the box. Exact points (r = 0) get a nominal radius.
 */
export function markView(img: Size, box: Size, mark: PlacedMark, context: number): View {
  const radius = Math.max(mark.r * img.w, img.w * 0.012, 12);
  const s = Math.min(box.w, box.h) / 2 / (radius * context);
  const cx = mark.x * img.w;
  const cy = mark.y * img.h;
  return clampView({ s, tx: box.w / 2 - cx * s, ty: box.h / 2 - cy * s }, img, box);
}

export const sameView = (a: View, b: View) =>
  Math.abs(a.s - b.s) < 1e-6 && Math.abs(a.tx - b.tx) < 0.01 && Math.abs(a.ty - b.ty) < 0.01;

export const lerpView = (a: View, b: View, k: number): View => {
  // Interpolate the scale geometrically so zooming feels even.
  const s = a.s * Math.pow(b.s / a.s, k);
  return { s, tx: a.tx + (b.tx - a.tx) * k, ty: a.ty + (b.ty - a.ty) * k };
};
