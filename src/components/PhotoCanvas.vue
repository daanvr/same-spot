<script lang="ts">
/**
 * The largest version of each photo that has been on screen. A new view of the
 * same photo (the one that fills the window, a row that scrolls back in) starts
 * with it while the size it needs itself is loading.
 */
const shownBefore = new Map<string, { url: string; width: number }>();
const REMEMBERED = 600;
</script>

<script setup lang="ts">
/**
 * One photo that can be zoomed, with the area the item is in drawn on it.
 *
 *  - A drag on the photo draws the area: where the button goes down is the
 *    middle of the thing, and the rectangle grows around that middle as far
 *    as the pointer goes, sideways and up or down.
 *  - A drag on the area moves it; a drag on its edge or corner resizes it.
 *  - The wheel zooms around the pointer. Shift+drag, or the middle button,
 *    moves a photo that is zoomed in. On a touch screen two fingers zoom and
 *    move.
 *
 * Areas are fractions of the original image, so what is drawn does not depend
 * on which size of the photo happens to be loaded. A change is shown while it
 * is being made and handed over when the pointer is released.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import type { FileRef } from '@/lib/model';
import {
  aroundCentre, atLeast, isWhole, moved, resized, toPct, type Handle, type Point, type Region,
} from '@/lib/region';
import { pickImage } from '@/lib/thumbs';
import { clampView, fitScale, fitView, lerpView, sameView, toImage, zoomAt, type Size, type View } from '@/lib/view';
import { ui } from '@/stores/ui';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  file: Pick<FileRef, 'mid' | 'title' | 'width' | 'height' | 'thumb' | 'url' | 'mime'>;
  /** The area the user chose, if any. */
  region?: Region | null;
  /** The user said the item is not in this photo. */
  none?: boolean;
  /** The area is on Commons as it is here. */
  saved?: boolean;
  /** Areas Commons has for the item already: shown, not changed. */
  others?: readonly Region[];
  /** The photo the keyboard acts on: it follows the zoom keys, and gives up its zoom when it stops being this. */
  active?: boolean;
  /** An area can be drawn and changed. */
  editable?: boolean;
  /**
   * What the wheel does: 'zoom' always zooms; 'list' zooms too, but lets the
   * list scroll on when there is nothing left to zoom out of; 'off' leaves the
   * wheel to the list (a pinch still zooms).
   */
  wheel?: 'zoom' | 'list' | 'off';
  /** A finger draws and two fingers zoom. Not in the list, where a finger scrolls. */
  touch?: boolean;
  /** Load the original file when zoomed in far enough. */
  allowOriginal?: boolean;
  /** Show the area as numbers, and how far the photo is zoomed in. */
  readout?: boolean;
  /** The size of the box, when the parent knows it; otherwise it is measured. */
  width?: number;
  height?: number;
}>(), {
  region: null, none: false, saved: false, others: () => [], active: false, editable: true, wheel: 'zoom', touch: true,
  allowOriginal: false, readout: false, width: 0, height: 0,
});

const emit = defineEmits<{
  /** An area was drawn, moved or resized. */
  (e: 'update:region', region: Region): void;
  /** The pointer moved over the photo, or pressed on it. */
  (e: 'pointer'): void;
  /** A double click: show this photo large. */
  (e: 'open'): void;
}>();

const root = ref<HTMLElement | null>(null);
const box = reactive<Size>({ w: props.width, h: props.height });
const img = computed<Size>(() => ({ w: props.file.width, h: props.file.height }));
const ready = computed(() => box.w > 0 && box.h > 0);
const view = shallowRef<View>(ready.value ? fitView(img.value, box) : { s: 1, tx: 0, ty: 0 });
/** Zoomed or moved by hand: the photo no longer just fills its box. */
const framed = ref(false);

// ---- The view: fit, zoom, animation --------------------------------------------------------------------
let raf = 0;
function cancelAnimation() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
}

function animateTo(to: View, ms = 200) {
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
    view.value = k >= 1 ? to : lerpView(from, to, 1 - Math.pow(1 - k, 3));
    raf = k < 1 ? requestAnimationFrame(step) : 0;
  };
  raf = requestAnimationFrame(step);
}

/** Show the whole photo again. */
function fit(animate = true) {
  if (!ready.value) return;
  framed.value = false;
  animateTo(fitView(img.value, box), animate ? 200 : 0);
}

function setView(v: View) {
  cancelAnimation();
  view.value = clampView(v, img.value, box);
  framed.value = view.value.s > fitScale(img.value, box) * 1.0005;
}

function zoomBy(factor: number) {
  if (!ready.value) return;
  const to = zoomAt(view.value, factor, box.w / 2, box.h / 2, img.value, box);
  framed.value = to.s > fitScale(img.value, box) * 1.0005;
  animateTo(to, 140);
}

const atFit = () => view.value.s <= fitScale(img.value, box) * 1.0005;

function resize(w: number, h: number) {
  if (w === box.w && h === box.h) return;
  const first = !ready.value;
  box.w = w;
  box.h = h;
  if (!w || !h) return;
  cancelAnimation();
  view.value = first || !framed.value ? fitView(img.value, box) : clampView(view.value, img.value, box);
  ensureResolution();
}

watch(() => [props.width, props.height] as const, ([w, h]) => { if (w && h) resize(w, h); });
// A photo keeps its zoom only while it is the one being worked on.
watch(() => props.active, (active) => { if (!active && framed.value && !gesture) fit(); });
watch(() => ui.viewCmd.tick, () => {
  if (!props.active) return;
  if (ui.viewCmd.cmd === 'in') zoomBy(1.5);
  else if (ui.viewCmd.cmd === 'out') zoomBy(1 / 1.5);
  else fit();
});

// ---- Which size of the photo to load ---------------------------------------------------------------------
const neededWidth = () => {
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  return Math.ceil(Math.min(img.value.w, img.value.w * view.value.s * dpr));
};
const first = ready.value ? pickImage(props.file, neededWidth(), props.allowOriginal) : null;
const src = ref(first?.url ?? props.file.thumb);
const loaded = ref(false);
const failed = ref(false);
let loadedWidth = 0;
let pendingUrl = '';
let resTimer: number | undefined;
/** A version of the photo that was on screen before: shown until this view's own has come in. */
const known = shownBefore.get(props.file.mid);
const standIn = known && known.url !== src.value ? known.url : '';
const standInShown = ref(!!standIn);
let standInTimer: number | undefined;

function ensureResolution() {
  if (!ready.value) return;
  const pick = pickImage(props.file, neededWidth(), props.allowOriginal);
  if (pick.width <= loadedWidth || pick.url === pendingUrl || pick.url === src.value) return;
  if (!loaded.value && !failed.value) {
    // Nothing on screen yet: load the right size straight away.
    src.value = pick.url;
    return;
  }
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
  const el = e.target as HTMLImageElement;
  const width = el.naturalWidth || 0;
  loaded.value = true;
  failed.value = false;
  loadedWidth = Math.max(loadedWidth, width);
  // The photo fades in over what stood in for it; after that the stand-in can go.
  if (standInShown.value && standInTimer === undefined) standInTimer = window.setTimeout(() => { standInShown.value = false; }, 260);
  const kept = shownBefore.get(props.file.mid);
  if (!kept || width > kept.width) {
    shownBefore.delete(props.file.mid);
    shownBefore.set(props.file.mid, { url: el.currentSrc || el.src, width });
    if (shownBefore.size > REMEMBERED) shownBefore.delete(shownBefore.keys().next().value!);
  }
}

function retry() {
  failed.value = false;
  loaded.value = false;
  loadedWidth = 0;
  src.value = '';
  requestAnimationFrame(() => { src.value = pickImage(props.file, neededWidth(), props.allowOriginal).url; });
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

// ---- The areas, on screen ------------------------------------------------------------------------------
/** The area as it is being changed, until the pointer is released. */
const draft = ref<Region | null>(null);
/** The middle the area being drawn grows around. */
const centre = ref<Point | null>(null);

interface Rect { x: number; y: number; w: number; h: number }
const onScreen = (r: Region): Rect => {
  const v = view.value;
  return { x: v.tx + r.x * img.value.w * v.s, y: v.ty + r.y * img.value.h * v.s, w: r.w * img.value.w * v.s, h: r.h * img.value.h * v.s };
};
/** A point of the box as a place in the image, in fractions (outside 0..1 when it is beside the photo). */
const inImage = (p: { x: number; y: number }): Point => {
  const at = toImage(view.value, p.x, p.y);
  return { x: at.x / img.value.w, y: at.y / img.value.h };
};

const mine = computed(() => draft.value ?? (props.none ? null : props.region));
const mineRect = computed(() => (ready.value && mine.value ? onScreen(mine.value) : null));
const mineWhole = computed(() => !!mine.value && isWhole(mine.value));
const otherRects = computed(() => (ready.value ? props.others.map(onScreen) : []));
const photoRect = computed(() => (ready.value ? onScreen({ x: 0, y: 0, w: 1, h: 1 }) : null));
const centreAt = computed(() => {
  if (!centre.value) return null;
  const v = view.value;
  return { x: v.tx + centre.value.x * img.value.w * v.s, y: v.ty + centre.value.y * img.value.h * v.s };
});

const HANDLE_SPOTS: Record<Handle, [number, number]> = {
  nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5],
};
const CURSORS: Record<Handle, string> = {
  nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize',
};
/** The area can be moved and resized (the whole photo cannot: there is nowhere to go). */
const adjustable = computed(() => props.editable && !!mineRect.value && !mineWhole.value);
const handles = computed(() => {
  const r = mineRect.value;
  if (!r || !adjustable.value || !props.active) return [];
  // A small area gets its corners only: the handles of its sides would cover it.
  const names: Handle[] = r.w < 44 || r.h < 44 ? ['nw', 'ne', 'se', 'sw'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  return names.map((name) => ({ name, x: r.x + HANDLE_SPOTS[name][0] * r.w, y: r.y + HANDLE_SPOTS[name][1] * r.h }));
});

/** What a press at a point of the box would take hold of. */
function hit(p: { x: number; y: number }): { kind: 'resize'; handle: Handle } | { kind: 'move' } | { kind: 'draw' } | null {
  const r = props.editable && !draft.value && !props.none && props.region && !isWhole(props.region) ? onScreen(props.region) : null;
  if (r) {
    const near = 8;
    const inX = p.x >= r.x - near && p.x <= r.x + r.w + near;
    const inY = p.y >= r.y - near && p.y <= r.y + r.h + near;
    if (inX && inY) {
      const west = Math.abs(p.x - r.x) <= near;
      const east = Math.abs(p.x - (r.x + r.w)) <= near;
      const north = Math.abs(p.y - r.y) <= near;
      const south = Math.abs(p.y - (r.y + r.h)) <= near;
      // A tiny area: its inside is for moving it; only its corners resize.
      const tiny = r.w < 28 || r.h < 28;
      const inside = p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h;
      const handle = `${north ? 'n' : south ? 's' : ''}${west ? 'w' : east ? 'e' : ''}` as Handle | '';
      if (handle && !(tiny && inside && handle.length < 2)) return { kind: 'resize', handle };
      if (inside) return { kind: 'move' };
    }
  }
  return props.editable ? { kind: 'draw' } : null;
}

// ---- Pointer: draw, move, resize, pan, pinch -------------------------------------------------------------
type Gesture =
  | { kind: 'draw'; centre: Point; x: number; y: number; moved: boolean }
  | { kind: 'move'; from: Region; x: number; y: number; moved: boolean }
  | { kind: 'resize'; handle: Handle; from: Region; moved: boolean }
  | { kind: 'pan'; x: number; y: number; start: View }
  | { kind: 'pinch'; dist: number; start: View; cx: number; cy: number };

let gesture: Gesture | null = null;
const pointers = new Map<number, { x: number; y: number }>();
const doing = ref<Gesture['kind'] | null>(null);
const cursor = ref('');

const local = (e: { clientX: number; clientY: number }) => {
  const rect = root.value!.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
};
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** The smallest area a drag gives: a few pixels on screen, and not next to nothing of the image. */
function minimum(): { w: number; h: number } {
  const v = view.value;
  return { w: Math.max(0.004, 6 / (img.value.w * v.s)), h: Math.max(0.004, 6 / (img.value.h * v.s)) };
}

function onEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !gesture) return;
  // Call off what is being drawn or changed; the key does nothing else this time.
  e.stopPropagation();
  e.preventDefault();
  endGesture(false);
}

function begin(g: Gesture) {
  gesture = g;
  doing.value = g.kind;
  window.addEventListener('keydown', onEscape, true);
}

function endGesture(commit: boolean) {
  const g = gesture;
  const result = draft.value;
  gesture = null;
  doing.value = null;
  draft.value = null;
  centre.value = null;
  window.removeEventListener('keydown', onEscape, true);
  for (const id of pointers.keys()) {
    try { root.value?.releasePointerCapture(id); } catch { /* already released */ }
  }
  pointers.clear();
  if (!commit || !g || !result) return;
  if ((g.kind === 'draw' || g.kind === 'move' || g.kind === 'resize') && g.moved) {
    const min = minimum();
    const final = g.kind === 'move' ? result : atLeast(result, min.w, min.h);
    if (!props.region || props.none || toPct(final) !== toPct(props.region)) emit('update:region', final);
  }
}

function onPointerDown(e: PointerEvent) {
  if (!ready.value) return;
  const touch = e.pointerType === 'touch';
  emit('pointer');
  if (touch && !props.touch) return; // in the list a finger scrolls
  const p = local(e);

  if (touch && pointers.size === 1 && gesture) {
    // A second finger: zoom and move instead of what the first one had begun.
    const [a] = [...pointers.values()];
    draft.value = null;
    centre.value = null;
    pointers.set(e.pointerId, p);
    root.value!.setPointerCapture(e.pointerId);
    gesture = { kind: 'pinch', dist: Math.hypot(a.x - p.x, a.y - p.y) || 1, start: view.value, cx: (a.x + p.x) / 2, cy: (a.y + p.y) / 2 };
    doing.value = 'pinch';
    return;
  }
  if (gesture) return;

  const pan = !touch && (e.button === 1 || (e.button === 0 && e.shiftKey));
  if (!pan && !touch && e.button !== 0) return;
  cancelAnimation();
  pointers.set(e.pointerId, p);
  root.value!.setPointerCapture(e.pointerId);
  if (pan) {
    e.preventDefault(); // no autoscroll from the middle button
    begin({ kind: 'pan', x: p.x, y: p.y, start: view.value });
    return;
  }
  const at = hit(p);
  if (!at) {
    begin({ kind: 'pan', x: p.x, y: p.y, start: view.value });
  } else if (at.kind === 'resize') {
    begin({ kind: 'resize', handle: at.handle, from: props.region!, moved: false });
  } else if (at.kind === 'move') {
    begin({ kind: 'move', from: props.region!, x: p.x, y: p.y, moved: false });
  } else {
    const c = inImage(p);
    begin({ kind: 'draw', centre: { x: clamp01(c.x), y: clamp01(c.y) }, x: p.x, y: p.y, moved: false });
  }
}

function onPointerMove(e: PointerEvent) {
  if (!ready.value) return;
  const p = local(e);
  if (!gesture) {
    // A pointer that really moved (a list that scrolls under a still pointer also reports "moves").
    if (e.pointerType !== 'touch' && (e.movementX || e.movementY)) {
      emit('pointer');
      const at = hit(p);
      cursor.value = !at ? '' : at.kind === 'resize' ? CURSORS[at.handle] : at.kind === 'move' ? 'move' : 'crosshair';
    }
    return;
  }
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, p);
  const g = gesture;

  if (g.kind === 'pinch') {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const zoomed = zoomAt(g.start, dist / g.dist, g.cx, g.cy, img.value, box);
    // Two fingers also move the photo: by as far as their middle has moved.
    setView({ s: zoomed.s, tx: zoomed.tx + (a.x + b.x) / 2 - g.cx, ty: zoomed.ty + (a.y + b.y) / 2 - g.cy });
    return;
  }
  if (g.kind === 'pan') {
    setView({ s: g.start.s, tx: g.start.tx + p.x - g.x, ty: g.start.ty + p.y - g.y });
    return;
  }
  if (g.kind === 'draw') {
    if (!g.moved && Math.hypot(p.x - g.x, p.y - g.y) < 4) return;
    g.moved = true;
    centre.value = g.centre;
    draft.value = aroundCentre(g.centre, inImage(p));
    return;
  }
  if (g.kind === 'move') {
    if (!g.moved && Math.hypot(p.x - g.x, p.y - g.y) < 3) return;
    g.moved = true;
    const v = view.value;
    draft.value = moved(g.from, (p.x - g.x) / (img.value.w * v.s), (p.y - g.y) / (img.value.h * v.s));
    return;
  }
  g.moved = true;
  const min = minimum();
  draft.value = resized(g.from, g.handle, inImage(p), Math.min(min.w, min.h));
}

function onPointerUp(e: PointerEvent) {
  if (!pointers.has(e.pointerId)) return;
  const g = gesture;
  if (g?.kind === 'pinch') {
    pointers.delete(e.pointerId);
    try { root.value?.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    // One finger left: it moves the photo on from where it is.
    const rest = [...pointers.values()][0];
    if (rest) gesture = { kind: 'pan', x: rest.x, y: rest.y, start: view.value };
    else endGesture(false);
    return;
  }
  endGesture(e.type !== 'pointercancel');
}

let zoomedAt = 0;
function onWheel(e: WheelEvent) {
  if (!ready.value) return;
  const pinch = e.ctrlKey; // a pinch on a trackpad arrives as ctrl+wheel
  if (!pinch && (props.wheel === 'off' || e.shiftKey)) return;
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 32;
  else if (e.deltaMode === 2) dy *= 400;
  if (!dy) return;
  if (!pinch && props.wheel === 'list' && dy > 0 && atFit()) {
    // Nothing left to zoom out of: the list scrolls on. Not in the same breath as the zooming
    // out, though: a wheel that was spun a little too far should not lose the place in the list.
    if (performance.now() - zoomedAt < 450) e.preventDefault();
    return;
  }
  e.preventDefault();
  const p = local(e);
  setView(zoomAt(view.value, Math.exp(-dy * (pinch ? 0.012 : 0.0022)), p.x, p.y, img.value, box));
  zoomedAt = performance.now();
}

// ---- Numbers ---------------------------------------------------------------------------------------------
const zoomPercent = computed(() => Math.round(view.value.s * 100));
const pct = computed(() => (mine.value ? toPct(mine.value) : ''));

let observer: ResizeObserver | null = null;
onMounted(() => {
  const el = root.value!;
  if (!props.width || !props.height) {
    observer = new ResizeObserver(() => resize(el.clientWidth, el.clientHeight));
    observer.observe(el);
    resize(el.clientWidth, el.clientHeight);
  }
  el.addEventListener('wheel', onWheel, { passive: false });
});

onBeforeUnmount(() => {
  observer?.disconnect();
  root.value?.removeEventListener('wheel', onWheel);
  window.removeEventListener('keydown', onEscape, true);
  cancelAnimation();
  clearTimeout(resTimer);
  clearTimeout(standInTimer);
});

defineExpose({ fit, zoomBy });
</script>

<template>
  <div
    ref="root"
    class="pc"
    :class="{
      'pc--touch': touch,
      'pc--busy': doing === 'pan' || doing === 'pinch',
      'pc--none': none && !draft,
    }"
    :style="doing === 'pan' || doing === 'pinch' ? undefined : { cursor: cursor || undefined }"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @dblclick="emit('open')"
    @dragstart.prevent
  >
    <img v-if="standIn && standInShown && !failed" class="pc__img pc__img--loaded" :src="standIn" :style="imgStyle" alt="" draggable="false" />
    <img
      v-if="src && !failed"
      class="pc__img"
      :class="{ 'pc__img--loaded': loaded }"
      :src="src"
      :style="imgStyle"
      :alt="file.title.replace(/^File:/, '')"
      draggable="false"
      decoding="async"
      @load="onImgLoad"
      @error="failed = true"
    />
    <div v-if="failed" class="pc__error">
      <span>{{ t('photo-load-error') }}</span>
      <button type="button" class="pc__retry" @click.stop="retry" @pointerdown.stop>{{ t('retry') }}</button>
    </div>

    <svg v-if="ready" class="pc__areas" :width="box.w" :height="box.h" aria-hidden="true">
      <g v-for="(r, i) in otherRects" :key="i" class="pc__other">
        <rect class="pc__halo" :x="r.x" :y="r.y" :width="Math.max(1, r.w)" :height="Math.max(1, r.h)" />
        <rect class="pc__line" :x="r.x" :y="r.y" :width="Math.max(1, r.w)" :height="Math.max(1, r.h)" />
      </g>
      <g
        v-if="mineRect"
        class="pc__mine"
        :class="{ 'pc__mine--saved': saved && !draft, 'pc__mine--whole': mineWhole, 'pc__mine--draft': !!draft }"
      >
        <template v-if="mineWhole && photoRect">
          <rect class="pc__halo" :x="photoRect.x + 3" :y="photoRect.y + 3" :width="Math.max(1, photoRect.w - 6)" :height="Math.max(1, photoRect.h - 6)" />
          <rect class="pc__line" :x="photoRect.x + 3" :y="photoRect.y + 3" :width="Math.max(1, photoRect.w - 6)" :height="Math.max(1, photoRect.h - 6)" />
        </template>
        <template v-else>
          <rect class="pc__fill" :x="mineRect.x" :y="mineRect.y" :width="Math.max(1, mineRect.w)" :height="Math.max(1, mineRect.h)" />
          <rect class="pc__halo" :x="mineRect.x" :y="mineRect.y" :width="Math.max(1, mineRect.w)" :height="Math.max(1, mineRect.h)" />
          <rect class="pc__line" :x="mineRect.x" :y="mineRect.y" :width="Math.max(1, mineRect.w)" :height="Math.max(1, mineRect.h)" />
        </template>
        <rect v-for="h in handles" :key="h.name" class="pc__handle" :x="h.x - 4.5" :y="h.y - 4.5" width="9" height="9" />
      </g>
      <g v-if="centreAt" class="pc__centre" :transform="`translate(${centreAt.x} ${centreAt.y})`">
        <path class="pc__centre-halo" d="M-7 0H7M0 -7V7" />
        <path class="pc__centre-line" d="M-7 0H7M0 -7V7" />
      </g>
    </svg>

    <div v-if="readout && ready" class="pc__readout">
      <span v-if="pct">{{ pct }}</span>
      <span class="pc__zoom">{{ zoomPercent }}%</span>
    </div>
  </div>
</template>

<style scoped>
.pc {
  position: relative;
  overflow: hidden;
  width: 100%;
  height: 100%;
  background: #17181a;
  user-select: none;
  -webkit-user-select: none;
  cursor: crosshair;
  contain: strict;
}
/* Where a finger draws, the browser must not take the gesture for scrolling. */
.pc--touch { touch-action: none; }
.pc--busy { cursor: grabbing; }

.pc__img {
  position: absolute;
  top: 0;
  left: 0;
  max-width: none;
  transform-origin: 0 0;
  opacity: 0;
  transition: opacity 0.2s, filter 0.2s;
  pointer-events: none;
}
.pc__img--loaded { opacity: 1; }
/* "Not in this photo": out of the way, still recognisable. */
.pc--none .pc__img--loaded { opacity: 0.32; filter: grayscale(1); }

.pc__error {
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
.pc__retry {
  font: inherit;
  color: #fff;
  background: rgba(255, 255, 255, 0.14);
  border: 1px solid rgba(255, 255, 255, 0.35);
  border-radius: 2px;
  padding: 2px 10px;
  cursor: pointer;
}

.pc__areas { position: absolute; inset: 0; overflow: visible; pointer-events: none; }
.pc__halo { fill: none; stroke: rgba(0, 0, 0, 0.62); stroke-width: 4.5; }
.pc__line { fill: none; stroke-width: 2; }
.pc__fill { stroke: none; }

/* On Commons already: a dashed line. */
.pc__other .pc__line { stroke: #fff; stroke-dasharray: 6 4; }
.pc__other .pc__halo { stroke-width: 4; }

/* Drawn here and not saved yet: amber. Saved: green. */
.pc__mine { --c: #ffcc33; }
.pc__mine--saved { --c: #3ddc97; }
.pc__mine .pc__line { stroke: var(--c); }
.pc__mine .pc__fill { fill: var(--c); fill-opacity: 0.1; }
.pc__mine--draft .pc__fill { fill-opacity: 0.18; }
.pc__mine--whole .pc__line { stroke-width: 4; }
.pc__mine--whole .pc__halo { stroke-width: 7; }
.pc__handle { fill: #fff; stroke: #202122; stroke-width: 1.25; }

.pc__centre-halo { stroke: rgba(0, 0, 0, 0.7); stroke-width: 4; stroke-linecap: round; fill: none; }
.pc__centre-line { stroke: #fff; stroke-width: 1.5; stroke-linecap: round; fill: none; }

.pc__readout {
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
.pc__zoom { color: #a2a9b1; }
</style>
