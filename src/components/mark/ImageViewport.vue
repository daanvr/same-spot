<script setup lang="ts">
/**
 * One zoomable, pannable photo with the marks of every spot drawn on top.
 *
 * Interaction model (deliberately modeless):
 *  - drag pans, the wheel (or a pinch) zooms around the pointer;
 *  - a click places the active spot here if it is not on this photo yet, or
 *    starts a new spot when none is active;
 *  - a mark is moved by dragging it, resized by dragging its handle, and
 *    nudged one image pixel at a time with the arrow keys.
 *
 * Marks are stored as fractions of the original image, so what is drawn here
 * is independent of which thumbnail size happens to be loaded.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { isPlaced, markPixels, type FileRef, type PlacedMark, type Spot } from '@/lib/model';
import { pickImage } from '@/lib/thumbs';
import {
  clampView, fitScale, fitView, lerpView, markView, sameView, toImage, toScreen, zoomAt,
  type Size, type View,
} from '@/lib/view';
import { addSpotAt, getSpot, setMark, store } from '@/stores/sets';
import { prefs, setActiveSpot, ui } from '@/stores/ui';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  file: FileRef;
  /** Allow loading the full-size original when zoomed in far enough. */
  allowOriginal?: boolean;
  /** Marks can be placed and edited (false for read-only views). */
  interactive?: boolean;
}>(), { allowOriginal: false, interactive: true });

const emit = defineEmits<{
  /** The active spot was just placed on this photo. */
  (e: 'placed'): void;
}>();

const POINT_RADIUS = 9; // on-screen radius of the ring around an exact point
const root = ref<HTMLElement | null>(null);
const box = reactive<Size>({ w: 0, h: 0 });
const img = computed<Size>(() => ({ w: props.file.width, h: props.file.height }));
const view = shallowRef<View>({ s: 1, tx: 0, ty: 0 });
const ready = computed(() => box.w > 0 && box.h > 0);
/** The user zoomed or panned by hand: stop following the automatic framing. */
let userFramed = false;

// ---- Which marks to draw ----------------------------------------------------------------

interface Drawn {
  spot: Spot;
  mark: PlacedMark;
  x: number;
  y: number;
  /** True radius on screen. */
  r: number;
  /** Radius of the drawn ring (never smaller than the point ring). */
  ring: number;
  active: boolean;
  hover: boolean;
  dim: boolean;
  label: boolean;
  /** Where the label goes, relative to the mark's centre (text baseline, horizontally centred). */
  lx: number;
  ly: number;
}

// ---- Label placement ----------------------------------------------------------------------
// Labels sit above their ring by default. Spots are often close together (a detail inside a
// larger area), so each label takes the first free place around its ring instead.

const LABEL_FONT = "600 12px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
let measureCtx: CanvasRenderingContext2D | null | undefined;
const labelWidths = new Map<string, number>();

function labelWidth(text: string): number {
  let w = labelWidths.get(text);
  if (w === undefined) {
    if (measureCtx === undefined) {
      measureCtx = document.createElement('canvas').getContext('2d');
      if (measureCtx) measureCtx.font = LABEL_FONT;
    }
    w = measureCtx ? measureCtx.measureText(text).width : text.length * 6.8;
    if (labelWidths.size > 500) labelWidths.clear();
    labelWidths.set(text, w);
  }
  return w;
}

interface Rect { x0: number; y0: number; x1: number; y1: number }
const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

function layoutLabels(marks: Drawn[], frame: Size) {
  const taken: Rect[] = [];
  // A label should not sit on another spot's crosshair either.
  const centres = marks.map((d) => ({ x0: d.x - 11, y0: d.y - 11, x1: d.x + 11, y1: d.y + 11 }));
  // Small marks choose first: their labels have the fewest places to go. The order does not
  // depend on what is highlighted, so labels stay put while the pointer moves over the spots.
  const order = marks.filter((d) => d.label).sort((a, b) => a.ring - b.ring);
  for (const d of order) {
    const w = labelWidth(d.spot.label) * (d.active || d.hover ? 13 / 12 : 1) + 8;
    const half = w / 2;
    // Keep the text inside the frame sideways where there is room for it.
    const mid = frame.w > w + 4 ? Math.min(Math.max(d.x, half + 2), frame.w - half - 2) : d.x;
    const side = d.ring + 7 + half;
    // Places to try, as [centre x, text baseline], in order of preference.
    const places: Array<[number, number]> = [
      [mid, d.y - d.ring - 7], // above the ring
      [mid, d.y + d.ring + 17], // below it
      [d.x + side, d.y + 4], // to the right
      [d.x - side, d.y + 4], // to the left
      [mid, d.y - d.ring - 23], // one line further up
      [mid, d.y + d.ring + 33], // one line further down
    ];
    // A large ring has room inside, along its top or bottom edge.
    if (d.ring >= 44) places.push([mid, d.y - d.ring + 19], [mid, d.y + d.ring - 9]);
    let best = places[0];
    let bestCost = Infinity;
    places.forEach((place, i) => {
      const rect: Rect = { x0: place[0] - half, x1: place[0] + half, y0: place[1] - 12, y1: place[1] + 4 };
      let cost = i; // earlier places are preferred when all else is equal
      if (rect.y0 < 0 || rect.y1 > frame.h || rect.x0 < 0 || rect.x1 > frame.w) cost += 1e6; // cut off by the frame
      for (const other of taken) cost += overlapArea(rect, other) * 4;
      centres.forEach((c, j) => { if (marks[j] !== d) cost += overlapArea(rect, c) * 2; });
      if (cost < bestCost) {
        bestCost = cost;
        best = place;
      }
    });
    d.lx = best[0] - d.x;
    d.ly = best[1] - d.y;
    taken.push({ x0: best[0] - half, x1: best[0] + half, y0: best[1] - 12, y1: best[1] + 4 });
  }
}

const drawn = computed<Drawn[]>(() => {
  const set = store.set;
  if (!set || !ready.value) return [];
  const v = view.value;
  const out: Drawn[] = [];
  const focusId = ui.hoverSpotId || ui.activeSpotId;
  for (const spot of set.spots) {
    const mark = spot.marks[props.file.mid];
    if (!isPlaced(mark)) continue;
    const p = toScreen(v, mark.x * img.value.w, mark.y * img.value.h);
    const r = mark.r * img.value.w * v.s;
    const active = spot.id === ui.activeSpotId;
    const hover = spot.id === ui.hoverSpotId;
    out.push({
      spot, mark, x: p.x, y: p.y, r, ring: Math.max(r, POINT_RADIUS),
      active, hover,
      dim: !!focusId && spot.id !== focusId,
      label: hover || active || prefs.showLabels,
      lx: 0,
      ly: 0,
    });
  }
  layoutLabels(out, box);
  // Draw the active and hovered marks last, so they sit on top.
  return out.sort((a, b) => Number(a.active || a.hover) - Number(b.active || b.hover));
});

/** Where the highlighted spot is when it lies outside the visible part of the photo. */
const offscreen = computed(() => {
  const id = ui.hoverSpotId || ui.activeSpotId;
  const d = drawn.value.find((m) => m.spot.id === id);
  if (!d) return null;
  const pad = 14;
  if (d.x >= 0 && d.x <= box.w && d.y >= 0 && d.y <= box.h) return null;
  const x = Math.min(box.w - pad, Math.max(pad, d.x));
  const y = Math.min(box.h - pad, Math.max(pad, d.y));
  const angle = (Math.atan2(d.y - y, d.x - x) * 180) / Math.PI;
  return { x, y, angle, color: d.spot.color };
});

const activeSpot = computed(() => getSpot(ui.activeSpotId));
const activeMark = computed(() => {
  const m = activeSpot.value?.marks[props.file.mid];
  return isPlaced(m) ? m : null;
});
/** A click here would place something. */
const canPlace = computed(() => props.interactive && (!activeSpot.value || !activeSpot.value.marks[props.file.mid]));

// ---- Framing: fit, close-up, animation --------------------------------------------------

function targetView(): View {
  if (ui.closeUp && activeMark.value) return markView(img.value, box, activeMark.value, prefs.context);
  return fitView(img.value, box);
}

let raf = 0;
function cancelAnimation() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
}

function animateTo(to: View, ms = 320) {
  cancelAnimation();
  const from = view.value;
  if (sameView(from, to)) return;
  if (ms <= 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    view.value = to;
    return;
  }
  const start = performance.now();
  const step = (now: number) => {
    const k = Math.min(1, (now - start) / ms);
    const eased = 1 - Math.pow(1 - k, 3);
    view.value = k >= 1 ? to : lerpView(from, to, eased);
    raf = k < 1 ? requestAnimationFrame(step) : 0;
  };
  raf = requestAnimationFrame(step);
}

function frame(animate = true) {
  if (!ready.value) return;
  userFramed = false;
  animateTo(targetView(), animate ? 320 : 0);
}

function setView(v: View) {
  cancelAnimation();
  view.value = clampView(v, img.value, box);
  userFramed = true;
}

// Follow the automatic framing when what it depends on changes.
watch(() => [ui.closeUp, ui.activeSpotId, prefs.context], () => {
  if (ui.closeUp || !userFramed) frame();
});
watch(() => ui.resetViewsTick, () => frame());
watch(() => store.revision, () => { if (!userFramed) frame(false); });
// In close-up, keep following a mark that was just placed (not one being dragged).
watch(activeMark, (now, before) => {
  if (ui.closeUp && now && !before && !gesture) frame();
});

let resizeObserver: ResizeObserver | null = null;

// ---- Image resolution -------------------------------------------------------------------

const src = ref(props.file.thumb);
const loaded = ref(false);
const failed = ref(false);
let loadedWidth = 0;
let pendingUrl = '';
let resTimer: number | undefined;

function ensureResolution() {
  if (!ready.value) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const needed = Math.ceil(Math.min(img.value.w, img.value.w * view.value.s * dpr));
  const pick = pickImage(props.file, needed, props.allowOriginal);
  if (pick.width <= loadedWidth || pick.url === pendingUrl || pick.url === src.value) return;
  pendingUrl = pick.url;
  const loader = new Image();
  loader.decoding = 'async';
  loader.onload = () => {
    if (pendingUrl !== pick.url) return;
    pendingUrl = '';
    loadedWidth = pick.width;
    src.value = pick.url;
    failed.value = false;
  };
  loader.onerror = () => { if (pendingUrl === pick.url) pendingUrl = ''; };
  loader.src = pick.url;
}

watch(view, () => {
  clearTimeout(resTimer);
  resTimer = window.setTimeout(ensureResolution, 140);
});

function onImgLoad(e: Event) {
  loaded.value = true;
  failed.value = false;
  const el = e.target as HTMLImageElement;
  loadedWidth = Math.max(loadedWidth, el.naturalWidth || 0);
}

function retry() {
  failed.value = false;
  loaded.value = false;
  loadedWidth = 0;
  src.value = '';
  requestAnimationFrame(() => { src.value = props.file.thumb; ensureResolution(); });
}

const imgStyle = computed(() => {
  const v = view.value;
  return {
    width: `${img.value.w * v.s}px`,
    height: `${img.value.h * v.s}px`,
    transform: `translate3d(${v.tx}px, ${v.ty}px, 0)`,
    imageRendering: v.s >= 3 ? ('pixelated' as const) : ('auto' as const),
  };
});

// ---- Pointer: pan, pinch, place, move, resize ---------------------------------------------

type Gesture =
  | { kind: 'pan'; x: number; y: number; start: View; moved: boolean }
  | { kind: 'pinch'; dist: number; start: View; cx: number; cy: number }
  | { kind: 'move'; spotId: string; x: number; y: number; dx: number; dy: number; moved: boolean }
  | { kind: 'resize'; spotId: string; moved: boolean };

let gesture: Gesture | null = null;
const pointers = new Map<number, { x: number; y: number }>();
const dragging = ref<null | 'pan' | 'move' | 'resize'>(null);
const cursorPx = ref<{ x: number; y: number } | null>(null);
const loupe = ref<null | { x: number; y: number; ix: number; iy: number; color: string }>(null);

const local = (e: { clientX: number; clientY: number }) => {
  const rect = root.value!.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
};

function onPointerDown(e: PointerEvent) {
  if (!ready.value || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const p = local(e);
  pointers.set(e.pointerId, p);
  root.value!.setPointerCapture(e.pointerId);
  root.value!.focus({ preventScroll: true });
  cancelAnimation();

  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    gesture = { kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, start: view.value, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    dragging.value = 'pan';
    return;
  }

  const target = (e.target as Element).closest<SVGElement>('[data-role]');
  const spotId = target?.dataset.spot;
  if (target && spotId && props.interactive) {
    setActiveSpot(spotId);
    const d = drawn.value.find((m) => m.spot.id === spotId);
    if (target.dataset.role === 'resize') {
      gesture = { kind: 'resize', spotId, moved: false };
    } else if (d) {
      gesture = { kind: 'move', spotId, x: p.x, y: p.y, dx: d.x - p.x, dy: d.y - p.y, moved: false };
    }
    return;
  }
  if (target && spotId) setActiveSpot(spotId);
  gesture = { kind: 'pan', x: p.x, y: p.y, start: view.value, moved: false };
}

function onPointerMove(e: PointerEvent) {
  if (!ready.value) return;
  const p = local(e);
  const ip = toImage(view.value, p.x, p.y);
  cursorPx.value = ip.x >= 0 && ip.y >= 0 && ip.x <= img.value.w && ip.y <= img.value.h
    ? { x: Math.min(img.value.w - 1, Math.floor(ip.x)), y: Math.min(img.value.h - 1, Math.floor(ip.y)) }
    : null;
  if (!pointers.has(e.pointerId) || !gesture) return;
  pointers.set(e.pointerId, p);

  if (gesture.kind === 'pinch') {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    setView(zoomAt(gesture.start, dist / gesture.dist, gesture.cx, gesture.cy, img.value, box));
    return;
  }
  if (gesture.kind === 'pan') {
    const dx = p.x - gesture.x;
    const dy = p.y - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    dragging.value = 'pan';
    setView({ s: gesture.start.s, tx: gesture.start.tx + dx, ty: gesture.start.ty + dy });
    return;
  }
  const spot = getSpot(gesture.spotId);
  const mark = spot?.marks[props.file.mid];
  if (!spot || !isPlaced(mark)) return;
  if (gesture.kind === 'move') {
    if (!gesture.moved && Math.hypot(p.x - gesture.x, p.y - gesture.y) < 3) return;
    gesture.moved = true;
    dragging.value = 'move';
    const at = toImage(view.value, p.x + gesture.dx, p.y + gesture.dy);
    const x = Math.min(1, Math.max(0, at.x / img.value.w));
    const y = Math.min(1, Math.max(0, at.y / img.value.h));
    setMark(spot.id, props.file.mid, { x, y, r: mark.r }, 'move');
    loupe.value = { x: p.x + gesture.dx, y: p.y + gesture.dy, ix: x, iy: y, color: spot.color };
  } else {
    gesture.moved = true;
    dragging.value = 'resize';
    const c = toScreen(view.value, mark.x * img.value.w, mark.y * img.value.h);
    const dist = Math.hypot(p.x - c.x, p.y - c.y);
    // Snap back to an exact point when the handle is pulled into the centre.
    const r = dist < POINT_RADIUS - 2 ? 0 : dist / (img.value.w * view.value.s);
    setMark(spot.id, props.file.mid, { x: mark.x, y: mark.y, r }, 'resize');
  }
}

function onPointerUp(e: PointerEvent) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  try { root.value?.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  const g = gesture;
  if (g?.kind === 'pinch') {
    // One finger left: carry on as a pan from where it is.
    const rest = [...pointers.values()][0];
    gesture = rest ? { kind: 'pan', x: rest.x, y: rest.y, start: view.value, moved: true } : null;
    if (!rest) dragging.value = null;
    return;
  }
  gesture = null;
  dragging.value = null;
  loupe.value = null;
  if (e.type === 'pointercancel' || !g) return;
  if (g.kind === 'pan' && !g.moved) click(local(e));
}

function click(p: { x: number; y: number }) {
  if (!props.interactive) return;
  const at = toImage(view.value, p.x, p.y);
  const x = at.x / img.value.w;
  const y = at.y / img.value.h;
  if (x < 0 || x > 1 || y < 0 || y > 1) return; // outside the photo
  const spot = activeSpot.value;
  if (!spot) {
    const created = addSpotAt(props.file.mid, { x, y, r: 0 });
    if (created) {
      setActiveSpot(created.id);
      emit('placed');
    }
    return;
  }
  if (spot.marks[props.file.mid]) {
    // Already decided for this photo: a stray click must not move it.
    if (activeMark.value) flashHint();
    return;
  }
  setMark(spot.id, props.file.mid, { x, y, r: typicalRadius(spot) });
  emit('placed');
}

/** A new mark starts with the size the spot has on the other photos (a point if it has none). */
function typicalRadius(spot: Spot): number {
  const radii = Object.values(spot.marks).filter(isPlaced).map((m) => m.r).filter((r) => r > 0).sort((a, b) => a - b);
  return radii.length ? radii[Math.floor(radii.length / 2)] : 0;
}

const hint = ref(false);
let hintTimer: number | undefined;
function flashHint() {
  hint.value = true;
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => (hint.value = false), 1600);
}

function onWheel(e: WheelEvent) {
  if (!ready.value) return;
  e.preventDefault();
  const p = local(e);
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 32;
  else if (e.deltaMode === 2) dy *= 400;
  // A trackpad pinch arrives as ctrl+wheel with small deltas.
  const factor = Math.exp(-dy * (e.ctrlKey ? 0.012 : 0.0022));
  setView(zoomAt(view.value, factor, p.x, p.y, img.value, box));
}

function zoomBy(factor: number) {
  if (!ready.value) return;
  const to = zoomAt(view.value, factor, box.w / 2, box.h / 2, img.value, box);
  userFramed = true;
  animateTo(to, 160);
}

// ---- Keyboard ---------------------------------------------------------------------------

function onKeydown(e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const spot = activeSpot.value;
  const mark = activeMark.value;
  const key = e.key;
  const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  if (key in arrows) {
    const [dx, dy] = arrows[key];
    e.preventDefault();
    if (spot && mark && props.interactive) {
      // Nudge by whole image pixels: the finest step there is.
      const step = e.shiftKey ? 10 : 1;
      const x = Math.min(1, Math.max(0, mark.x + (dx * step) / img.value.w));
      const y = Math.min(1, Math.max(0, mark.y + (dy * step) / img.value.h));
      setMark(spot.id, props.file.mid, { x, y, r: mark.r }, 'nudge');
    } else {
      const v = view.value;
      setView({ s: v.s, tx: v.tx - dx * 60, ty: v.ty - dy * 60 });
    }
    return;
  }
  if (key === '+' || key === '=') { e.preventDefault(); zoomBy(1.5); return; }
  if (key === '-' || key === '_') { e.preventDefault(); zoomBy(1 / 1.5); return; }
  if (key === '0') { e.preventDefault(); frame(); return; }
  if (!props.interactive) return;

  if ((key === 'Enter' || key === ' ') && canPlace.value) {
    // Keyboard placement: drop the mark in the middle of what is visible, then nudge.
    e.preventDefault();
    click({ x: box.w / 2, y: box.h / 2 });
    return;
  }
  if (!spot) return;
  if (key === 'Delete' || key === 'Backspace') {
    if (spot.marks[props.file.mid]) {
      e.preventDefault();
      setMark(spot.id, props.file.mid, null);
    }
    return;
  }
  if (key === 'x' || key === 'X') {
    e.preventDefault();
    setMark(spot.id, props.file.mid, spot.marks[props.file.mid] && !mark ? null : { absent: true });
    return;
  }
  if ((key === '[' || key === ']') && mark) {
    e.preventDefault();
    const px = mark.r * img.value.w;
    const next = key === ']' ? Math.max(px + 1, px * 1.15) : Math.max(0, Math.min(px - 1, px / 1.15));
    setMark(spot.id, props.file.mid, { x: mark.x, y: mark.y, r: next < 1 ? 0 : next / img.value.w }, 'radius');
  }
}

// ---- Loupe (while dragging a mark) --------------------------------------------------------

const LOUPE = 132;
const loupeStyle = computed(() => {
  const l = loupe.value;
  if (!l) return null;
  // Magnify three times beyond the current view, at least to 1:1.
  const scale = Math.max(view.value.s * 3, 1);
  const above = l.y > LOUPE + 30;
  const left = Math.min(box.w - LOUPE - 6, Math.max(6, l.x - LOUPE / 2));
  const top = above ? l.y - LOUPE - 26 : Math.min(box.h - LOUPE - 6, l.y + 26);
  return {
    frame: { left: `${left}px`, top: `${top}px`, width: `${LOUPE}px`, height: `${LOUPE}px`, borderColor: l.color },
    image: {
      width: `${img.value.w * scale}px`,
      height: `${img.value.h * scale}px`,
      transform: `translate(${LOUPE / 2 - l.ix * img.value.w * scale}px, ${LOUPE / 2 - l.iy * img.value.h * scale}px)`,
      imageRendering: scale >= 3 ? ('pixelated' as const) : ('auto' as const),
    },
  };
});

const zoomPercent = computed(() => Math.round(view.value.s * 100));
const atFit = computed(() => ready.value && Math.abs(view.value.s - fitScale(img.value, box)) < 1e-6);
const activePx = computed(() => (activeMark.value ? markPixels(activeMark.value, props.file) : null));

onMounted(() => {
  const el = root.value!;
  resizeObserver = new ResizeObserver(() => {
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (w === box.w && h === box.h) return;
    const first = !ready.value;
    box.w = w;
    box.h = h;
    if (!w || !h) return;
    if (first || !userFramed) {
      cancelAnimation();
      view.value = targetView();
    } else {
      view.value = clampView(view.value, img.value, box);
    }
    if (first) ensureResolution();
  });
  resizeObserver.observe(el);
  el.addEventListener('wheel', onWheel, { passive: false });
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  root.value?.removeEventListener('wheel', onWheel);
  cancelAnimation();
  clearTimeout(resTimer);
  clearTimeout(hintTimer);
});

defineExpose({ frame, zoomBy, atFit });
</script>

<template>
  <div
    ref="root"
    class="vp"
    :class="{
      'vp--place': canPlace && !dragging,
      'vp--panning': dragging === 'pan',
      'vp--editing': dragging === 'move' || dragging === 'resize',
    }"
    tabindex="0"
    role="application"
    :aria-label="t('viewport-aria', file.title.replace(/^File:/, ''))"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @pointerleave="cursorPx = null"
    @keydown="onKeydown"
  >
    <img
      v-if="src && !failed"
      class="vp__img"
      :class="{ 'vp__img--loaded': loaded }"
      :src="src"
      :style="imgStyle"
      :alt="file.title.replace(/^File:/, '')"
      draggable="false"
      decoding="async"
      @load="onImgLoad"
      @error="failed = true"
    />
    <div v-if="failed" class="vp__error">
      <span>{{ t('viewport-load-error') }}</span>
      <button type="button" class="vp__retry" @click.stop="retry" @pointerdown.stop>{{ t('retry') }}</button>
    </div>

    <svg v-if="ready" class="vp__marks" :width="box.w" :height="box.h" aria-hidden="true">
      <g
        v-for="d in drawn"
        :key="d.spot.id"
        class="mark"
        :class="{ 'mark--active': d.active, 'mark--hover': d.hover, 'mark--dim': d.dim, 'mark--area': d.mark.r > 0 }"
        :style="{ '--c': d.spot.color }"
        :transform="`translate(${d.x} ${d.y})`"
      >
        <circle v-if="d.hover || d.active" class="mark__pulse" :r="d.ring" />
        <circle v-if="d.mark.r > 0" class="mark__area" :r="d.ring" />
        <circle class="mark__halo" :r="d.ring" />
        <circle
          class="mark__ring"
          :r="d.ring"
          data-role="move"
          :data-spot="d.spot.id"
          @pointerenter="ui.hoverSpotId = d.spot.id"
          @pointerleave="ui.hoverSpotId === d.spot.id && (ui.hoverSpotId = null)"
        />
        <path class="mark__cross-halo" d="M-10 0H-3M3 0H10M0 -10V-3M0 3V10" />
        <path class="mark__cross" d="M-10 0H-3M3 0H10M0 -10V-3M0 3V10" />
        <circle
          class="mark__hit"
          :r="Math.min(Math.max(d.ring - 2, 11), 20)"
          data-role="move"
          :data-spot="d.spot.id"
          @pointerenter="ui.hoverSpotId = d.spot.id"
          @pointerleave="ui.hoverSpotId === d.spot.id && (ui.hoverSpotId = null)"
        />
        <text v-if="d.label" class="mark__label" :x="d.lx" :y="d.ly" text-anchor="middle">{{ d.spot.label }}</text>
        <g
          v-if="d.active && interactive"
          class="mark__handle"
          :transform="`translate(${d.ring * 0.7071} ${d.ring * 0.7071})`"
          data-role="resize"
          :data-spot="d.spot.id"
        >
          <circle r="11" class="mark__handle-hit" />
          <circle r="5.5" class="mark__handle-dot" />
        </g>
      </g>
      <g v-if="offscreen" class="offscreen" :transform="`translate(${offscreen.x} ${offscreen.y}) rotate(${offscreen.angle})`" :style="{ '--c': offscreen.color }">
        <path d="M-7 -7L7 0L-7 7Z" />
      </g>
    </svg>

    <div v-if="loupeStyle" class="vp__loupe" :style="loupeStyle.frame">
      <img :src="src" :style="loupeStyle.image" alt="" draggable="false" />
      <span class="vp__loupe-cross" />
    </div>

    <div v-if="hint" class="vp__hint">{{ t('viewport-hint-drag') }}</div>

    <div v-if="ready && (cursorPx || activePx)" class="vp__readout">
      <template v-if="dragging === 'move' || dragging === 'resize' ? activePx : cursorPx">
        <span v-if="(dragging === 'move' || dragging === 'resize') && activePx">
          x {{ activePx.x }} · y {{ activePx.y }}<template v-if="activePx.r"> · r {{ activePx.r }}</template> px
        </span>
        <span v-else-if="cursorPx">x {{ cursorPx.x }} · y {{ cursorPx.y }} px</span>
      </template>
      <span class="vp__zoom">{{ zoomPercent }}%</span>
    </div>
  </div>
</template>

<style scoped>
.vp {
  position: relative;
  overflow: hidden;
  width: 100%;
  height: 100%;
  background: #17181a;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  cursor: grab;
  outline: none;
  contain: strict;
}
.vp--place { cursor: crosshair; }
.vp--panning { cursor: grabbing; }
.vp--editing { cursor: none; }
.vp:focus-visible { box-shadow: inset 0 0 0 2px var(--color-progressive, #36c); }

.vp__img {
  position: absolute;
  top: 0;
  left: 0;
  max-width: none;
  transform-origin: 0 0;
  opacity: 0;
  transition: opacity 0.2s;
  pointer-events: none;
}
.vp__img--loaded { opacity: 1; }

.vp__error {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: center;
  justify-content: center;
  color: #c8ccd1;
  font-size: 0.8125rem;
  text-align: center;
  padding: 12px;
}
.vp__retry {
  font: inherit;
  color: #fff;
  background: rgba(255, 255, 255, 0.14);
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: 2px;
  padding: 2px 10px;
  cursor: pointer;
}

.vp__marks {
  position: absolute;
  inset: 0;
  overflow: visible;
  pointer-events: none;
}

.mark { transition: opacity 0.12s; }
.mark--dim { opacity: 0.45; }
.mark__halo { fill: none; stroke: rgba(0, 0, 0, 0.6); stroke-width: 4.5; }
.mark__ring {
  fill: none;
  stroke: var(--c);
  stroke-width: 2.25;
  pointer-events: stroke;
  cursor: move;
}
.mark--active .mark__ring { stroke-width: 3; }
.mark--active .mark__halo { stroke: rgba(255, 255, 255, 0.92); stroke-width: 6; }
.mark__area { fill: var(--c); fill-opacity: 0.13; stroke: none; }
.mark--active .mark__area, .mark--hover .mark__area { fill-opacity: 0.2; }
.mark__cross-halo { stroke: rgba(0, 0, 0, 0.7); stroke-width: 4; stroke-linecap: round; fill: none; }
.mark__cross { stroke: #fff; stroke-width: 1.75; stroke-linecap: round; fill: none; }
.mark--area .mark__cross-halo, .mark--area .mark__cross { opacity: 0.85; }
.mark__hit { fill: transparent; pointer-events: all; cursor: move; }
.mark__label {
  fill: #fff;
  font: 600 12px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  paint-order: stroke;
  stroke: rgba(0, 0, 0, 0.82);
  stroke-width: 3.5px;
  stroke-linejoin: round;
  pointer-events: none;
}
.mark--active .mark__label, .mark--hover .mark__label { font-size: 13px; }

.mark__pulse {
  fill: none;
  stroke: var(--c);
  stroke-width: 3;
  opacity: 0;
  transform-box: fill-box;
  transform-origin: center;
}
.mark--hover .mark__pulse { animation: mark-pulse 1.1s ease-out infinite; }
@keyframes mark-pulse {
  0% { transform: scale(1); opacity: 0.95; }
  100% { transform: scale(2.4); opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .mark--hover .mark__pulse { animation: none; opacity: 0.6; transform: scale(1.4); }
}

.mark__handle { pointer-events: all; cursor: nwse-resize; }
.mark__handle-hit { fill: transparent; }
.mark__handle-dot { fill: #fff; stroke: var(--c); stroke-width: 2.5; filter: drop-shadow(0 0 1.5px rgba(0, 0, 0, 0.8)); }

.offscreen path { fill: var(--c); stroke: #fff; stroke-width: 1.5; filter: drop-shadow(0 0 2px rgba(0, 0, 0, 0.8)); }

.vp__loupe {
  position: absolute;
  overflow: hidden;
  border-radius: 50%;
  border: 3px solid #fff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 6px 18px rgba(0, 0, 0, 0.55);
  background: #000;
  pointer-events: none;
  z-index: 3;
}
.vp__loupe img { position: absolute; top: 0; left: 0; max-width: none; transform-origin: 0 0; }
.vp__loupe-cross {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(#fff, #fff) center / 1px 22px no-repeat,
    linear-gradient(#fff, #fff) center / 22px 1px no-repeat;
  mix-blend-mode: difference;
}

.vp__hint {
  position: absolute;
  left: 50%;
  bottom: 30px;
  transform: translateX(-50%);
  background: rgba(0, 0, 0, 0.8);
  color: #fff;
  font-size: 0.75rem;
  padding: 4px 10px;
  border-radius: 2px;
  white-space: nowrap;
  pointer-events: none;
  z-index: 2;
}

.vp__readout {
  position: absolute;
  left: 0;
  bottom: 0;
  display: flex;
  gap: 8px;
  padding: 2px 6px;
  background: rgba(0, 0, 0, 0.62);
  color: #eaecf0;
  font: 11px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  border-top-right-radius: 2px;
  pointer-events: none;
  z-index: 2;
}
.vp__zoom { color: #a2a9b1; }
</style>
