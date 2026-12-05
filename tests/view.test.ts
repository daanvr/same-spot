import { describe, expect, it } from 'vitest';
import {
  clampView, fitScale, fitView, lerpView, markView, maxScale, sameView, toImage, toScreen, zoomAt,
} from '../src/lib/view';
import { pickImage, resolutionCapped, thumbUrl } from '../src/lib/thumbs';

const img = { w: 4000, h: 3000 };
const box = { w: 800, h: 800 };

describe('viewer maths', () => {
  it('fits the whole image, centred', () => {
    expect(fitView(img, box)).toEqual({ s: 0.2, tx: 0, ty: 100 });
  });

  it('converts between screen and image positions', () => {
    const v = { s: 1.5, tx: -300, ty: 40 };
    const p = toImage(v, 123, 456);
    const back = toScreen(v, p.x, p.y);
    expect(back.x).toBeCloseTo(123, 9);
    expect(back.y).toBeCloseTo(456, 9);
  });

  it('keeps the point under the pointer in place while zooming', () => {
    const before = fitView(img, box);
    const target = toImage(before, 500, 300);
    const after = zoomAt(before, 3, 500, 300, img, box);
    expect(after.s).toBeCloseTo(0.6, 9);
    const where = toScreen(after, target.x, target.y);
    expect(where.x).toBeCloseTo(500, 6);
    expect(where.y).toBeCloseTo(300, 6);
  });

  it('never zooms out past the whole image or in past the limit', () => {
    const fit = fitView(img, box);
    expect(zoomAt(fit, 0.1, 400, 400, img, box)).toEqual(fit);
    expect(zoomAt(fit, 1e6, 400, 400, img, box).s).toBe(maxScale(img, box));
    expect(maxScale(img, box)).toBe(8);
    // A tiny image may be magnified further, so that it can still fill four times the box.
    expect(maxScale({ w: 40, h: 30 }, box)).toBe(fitScale({ w: 40, h: 30 }, box) * 4);
  });

  it('does not let the image be dragged off screen', () => {
    expect(clampView({ s: 1, tx: 500, ty: 500 }, img, box)).toEqual({ s: 1, tx: 0, ty: 0 });
    expect(clampView({ s: 1, tx: -9999, ty: -9999 }, img, box)).toEqual({ s: 1, tx: -3200, ty: -2200 });
  });

  it('centres a close-up on the mark, with room around it', () => {
    const wide = { w: 800, h: 600 };
    const v = markView(img, wide, { x: 0.5, y: 0.5, r: 0.05 }, 3);
    expect(toScreen(v, 2000, 1500)).toEqual({ x: 400, y: 300 });
    // A 200 px radius drawn at a third of half the box height.
    expect(200 * v.s).toBeCloseTo(100, 9);
  });

  it('shows an exact point with a sensible amount of surroundings', () => {
    const v = markView(img, { w: 800, h: 600 }, { x: 0.5, y: 0.5, r: 0 }, 3);
    expect(v.s).toBeCloseTo(1.25, 9);
  });

  it('keeps a close-up near the edge inside the image', () => {
    const v = markView(img, { w: 800, h: 600 }, { x: 0, y: 0, r: 0.05 }, 3);
    expect(v.tx).toBe(0);
    expect(v.ty).toBe(0);
  });

  it('animates between two views', () => {
    const a = { s: 0.2, tx: 0, ty: 100 };
    const b = { s: 0.8, tx: -400, ty: -300 };
    expect(sameView(lerpView(a, b, 0), a)).toBe(true);
    expect(sameView(lerpView(a, b, 1), b)).toBe(true);
    expect(lerpView(a, b, 0.5).s).toBeCloseTo(0.4, 9); // halfway is the geometric mean
    expect(sameView(a, { ...a, tx: 0.5 })).toBe(false);
  });
});

describe('image sizes', () => {
  const thumb = 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Photo.jpg/330px-Photo.jpg';
  const photo = { thumb, url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.jpg', width: 4000, height: 3000, mime: 'image/jpeg' };

  it('swaps the width in a thumbnail address', () => {
    expect(thumbUrl(thumb, 960)).toBe('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Photo.jpg/960px-Photo.jpg');
    expect(thumbUrl('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Scan.tif/lossy-page1-330px-Scan.tif.jpg', 1280))
      .toBe('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Scan.tif/lossy-page1-1280px-Scan.tif.jpg');
    expect(thumbUrl('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Doc.pdf/page1-330px-Doc.pdf.jpg', 500))
      .toBe('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Doc.pdf/page1-500px-Doc.pdf.jpg');
    expect(thumbUrl(photo.url, 960)).toBe(photo.url);
    expect(thumbUrl('', 960)).toBe('');
  });

  it('asks for the smallest standard width that is wide enough', () => {
    expect(pickImage(photo, 300)).toMatchObject({ width: 330, original: false });
    expect(pickImage(photo, 331)).toMatchObject({ width: 500, original: false });
    expect(pickImage(photo, 1000).url).toContain('/1280px-');
  });

  it('only loads a large original when that is allowed', () => {
    expect(pickImage(photo, 5000)).toMatchObject({ width: 3840, original: false });
    expect(pickImage(photo, 5000, true)).toEqual({ url: photo.url, width: 4000, original: true });
    expect(resolutionCapped(photo, false)).toBe(true);
    expect(resolutionCapped(photo, true)).toBe(false);
  });

  it('uses the original when it is smaller than the thumbnail that would be needed', () => {
    const small = { ...photo, width: 800, height: 600 };
    expect(pickImage(small, 300)).toMatchObject({ width: 330, original: false });
    expect(pickImage(small, 900)).toEqual({ url: small.url, width: 800, original: true });
  });

  it('never loads an enormous original', () => {
    const huge = { ...photo, width: 12000, height: 9000 };
    expect(pickImage(huge, Infinity, true)).toMatchObject({ width: 3840, original: false });
    expect(resolutionCapped(huge, true)).toBe(true);
  });

  it('shows formats a browser cannot read as thumbnails, and vectors at any size', () => {
    const tiff = { ...photo, mime: 'image/tiff', width: 2000, height: 1000 };
    expect(pickImage(tiff, 3000, true)).toMatchObject({ width: 1920, original: false });
    const svg = { ...photo, mime: 'image/svg+xml', width: 100, height: 100 };
    expect(pickImage(svg, 1000)).toMatchObject({ width: 1280, original: false });
    expect(resolutionCapped(svg, false)).toBe(false);
  });
});
