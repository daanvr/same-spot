<script setup lang="ts">
/**
 * The photos that may show the item, in rows, each in its own proportions.
 * The area is drawn straight on a photo here; one photo is "current": the one
 * the keys act on, and it follows the pointer.
 *
 * Only the rows on screen (and a little around them) exist in the page, so
 * the list can be long.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { CdxButton, CdxIcon, CdxProgressIndicator } from '@wikimedia/codex';
import {
  cdxIconBlock, cdxIconCheck, cdxIconClear, cdxIconFullscreen, cdxIconImageLayoutFrameless, cdxIconLinkExternal,
} from '@wikimedia/codex-icons';
import PhotoCanvas from './PhotoCanvas.vue';
import PhotoFull from './PhotoFull.vue';
import { fileName, filePageUrl } from '@/api/commons';
import { areasOf } from '@/api/sdc';
import { arrange, rowsBetween } from '@/lib/layout';
import { isWhole, toPct, WHOLE, type Region } from '@/lib/region';
import { finder, hasMore, retryDetails, showMore, shown, type Shown } from '@/stores/finder';
import { prefs, revealPhoto, ui, viewCommand } from '@/stores/ui';
import { decide, undo, work } from '@/stores/work';
import { allReasons, mainReason } from '@/reasons';
import { t } from '@/i18n';

const GAP = 6;
const CAPTION = 26;
const PAD = 8;
/** Rows this far outside the window are kept ready, in px. */
const AROUND = 700;

const scroller = ref<HTMLElement | null>(null);
const width = ref(0);
const viewH = ref(0);
const scrollTop = ref(0);

// ---- Where every photo goes -------------------------------------------------------------------------------
const layout = computed(() => arrange(
  shown.value.map((s) => ({ aspect: s.file.width / s.file.height })),
  {
    width: Math.max(120, width.value - 2 * PAD),
    height: prefs.tileHeight,
    maxHeight: Math.max(80, viewH.value - CAPTION - 2 * PAD),
    gap: GAP,
    caption: CAPTION,
  },
));

interface Pos { index: number; row: number; x: number; y: number; w: number; h: number }
const positions = computed(() => {
  const out = new Map<string, Pos>();
  layout.value.rows.forEach((row, r) => {
    for (const it of row.items) out.set(shown.value[it.index].mid, { index: it.index, row: r, x: it.x, y: row.y, w: it.w, h: row.h });
  });
  return out;
});

type Kind = 'todo' | 'area' | 'whole' | 'none' | 'saved' | 'commons';
interface Tile extends Pos {
  item: Shown;
  region: Region | null;
  none: boolean;
  saved: boolean;
  /** Areas Commons has for the item, other than the one drawn here. */
  others: Region[];
  kind: Kind;
}

function tileOf(item: Shown, pos: Pos): Tile {
  const decision = work.files[item.mid];
  const region = decision?.region ?? null;
  const mine = region ? toPct(region) : '';
  const onCommons = areasOf(item.data, finder.item);
  const saved = !!region && (decision?.saved === mine || onCommons.some((a) => a.value === mine));
  const others = onCommons.filter((a) => a.region && toPct(a.region) !== mine).map((a) => a.region!);
  const kind: Kind = decision?.none ? 'none'
    : region ? (saved ? 'saved' : isWhole(region) ? 'whole' : 'area')
      : others.length ? 'commons' : 'todo';
  return { ...pos, item, region, none: !!decision?.none, saved, others, kind };
}

/** The photos that are in the page: those on screen and a little around them. */
const tiles = computed<Tile[]>(() => {
  const rows = layout.value.rows;
  const [from, to] = rowsBetween(rows, scrollTop.value - AROUND, scrollTop.value + viewH.value + AROUND, CAPTION);
  const out: Tile[] = [];
  for (let r = from; r < to; r++) {
    for (const it of rows[r].items) {
      const item = shown.value[it.index];
      out.push(tileOf(item, { index: it.index, row: r, x: it.x, y: rows[r].y, w: it.w, h: rows[r].h }));
    }
  }
  return out;
});

const currentItem = computed(() => shown.value.find((s) => s.mid === ui.current) ?? null);
const currentTile = computed<Tile | null>(() => {
  const item = currentItem.value;
  const pos = item ? positions.value.get(item.mid) : null;
  return item && pos ? tileOf(item, pos) : null;
});

/** What was decided about a photo, in a word or two. */
const stateText = (kind: Kind) => (kind === 'todo' ? '' : t(`tile-state-${kind}`));

// ---- Scrolling: which rows, and staying in place ------------------------------------------------------------
let scrollFrame = 0;
function onScroll() {
  if (scrollFrame) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    scrollTop.value = scroller.value?.scrollTop ?? 0;
    noteAnchor();
  });
}

/** A photo and where it is in the window: when the layout changes, the list is scrolled so that it stays there. */
let anchor: { mid: string; offset: number } | null = null;
function noteAnchor() {
  const top = scrollTop.value;
  const current = ui.current ? positions.value.get(ui.current) : null;
  if (current && current.y + current.h > top && current.y < top + viewH.value) {
    anchor = { mid: ui.current!, offset: current.y - top };
    return;
  }
  const rows = layout.value.rows;
  const [first] = rowsBetween(rows, top, top, CAPTION);
  const row = rows[first];
  anchor = row ? { mid: shown.value[row.items[0].index].mid, offset: row.y - top } : null;
}

watch(layout, () => {
  const el = scroller.value;
  if (!el) return;
  const pos = anchor ? positions.value.get(anchor.mid) : null;
  if (pos && anchor) {
    const want = Math.max(0, pos.y - anchor.offset);
    if (Math.abs(want - el.scrollTop) > 1) el.scrollTop = want;
  }
  scrollTop.value = el.scrollTop;
}, { flush: 'post' });

function bringIntoView(mid: string) {
  const el = scroller.value;
  const pos = positions.value.get(mid);
  if (!el || !pos) return;
  const top = el.scrollTop;
  const bottom = pos.y + pos.h + CAPTION + 2 * PAD;
  if (pos.y < top) el.scrollTop = Math.max(0, pos.y - GAP);
  else if (bottom > top + el.clientHeight) el.scrollTop = bottom - el.clientHeight + GAP;
  scrollTop.value = el.scrollTop;
  noteAnchor();
}

watch(() => ui.reveal.tick, () => void nextTick(() => bringIntoView(ui.reveal.mid)));

// More of the list, when its end comes near.
watch(() => [scrollTop.value, viewH.value, layout.value.height, hasMore.value, finder.loading] as const, () => {
  if (!hasMore.value || finder.loading || finder.loadError) return;
  if (layout.value.height - (scrollTop.value + viewH.value) < 2 * AROUND) showMore();
}, { immediate: true });

// ---- The current photo ----------------------------------------------------------------------------------
// Always one of the photos that are shown: when it leaves the list, the first that is still to do.
watch(shown, (list) => {
  if (ui.current && list.some((s) => s.mid === ui.current)) return;
  ui.current = (list.find((s) => !work.files[s.mid]) ?? list[0])?.mid ?? null;
  if (!ui.current) ui.fullscreen = false;
}, { immediate: true });

function focusList() {
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body && !active.matches('input, textarea, select, [contenteditable]') && !active.closest('.gal')) {
    scroller.value?.focus({ preventScroll: true });
  }
}

/** The pointer is on a photo: that is the one the keys act on. */
function onPointer(mid: string) {
  ui.current = mid;
  ui.hoverMid = mid;
  focusList();
}

function step(by: 1 | -1) {
  const list = shown.value;
  if (!list.length) return;
  const i = list.findIndex((s) => s.mid === ui.current);
  const next = list[Math.min(list.length - 1, Math.max(0, i + by))];
  if (next) revealPhoto(next.mid);
}

/** To the photo above or below: the one in the next row that is nearest sideways. */
function stepRow(by: 1 | -1) {
  const pos = ui.current ? positions.value.get(ui.current) : null;
  const rows = layout.value.rows;
  if (!pos) { step(by); return; }
  const row = rows[pos.row + by];
  if (!row) return;
  const middle = pos.x + pos.w / 2;
  let best = row.items[0];
  for (const it of row.items) {
    if (Math.abs(it.x + it.w / 2 - middle) < Math.abs(best.x + best.w / 2 - middle)) best = it;
  }
  revealPhoto(shown.value[best.index].mid);
}

// ---- Deciding ---------------------------------------------------------------------------------------------
let advanceTimer: number | undefined;

/** On to the next photo that is still to do. */
function advance(from: string, pause = 0) {
  if (!prefs.autoAdvance) return;
  clearTimeout(advanceTimer);
  const go = () => {
    if (ui.current !== from) return; // the user went somewhere else meanwhile
    const list = shown.value;
    const i = list.findIndex((s) => s.mid === from);
    for (let j = i + 1; j < list.length; j++) {
      if (!work.files[list[j].mid]) {
        revealPhoto(list[j].mid);
        return;
      }
    }
  };
  if (pause) advanceTimer = window.setTimeout(go, pause);
  else go();
}

function setRegion(item: Shown, region: Region) {
  const adjusting = !!work.files[item.mid]?.region;
  decide(item.file, region);
  ui.current = item.mid;
  // An area that is being adjusted stays in hand; a new one is done. Large on screen, it is shown for a moment first.
  if (!adjusting) advance(item.mid, ui.fullscreen ? 450 : 0);
}

function setWhole(item: Shown | null = currentItem.value) {
  if (!item) return;
  decide(item.file, WHOLE);
  ui.current = item.mid;
  advance(item.mid, ui.fullscreen ? 180 : 0);
}

function setNone(item: Shown | null = currentItem.value) {
  if (!item) return;
  decide(item.file, 'none');
  ui.current = item.mid;
  advance(item.mid, ui.fullscreen ? 180 : 0);
}

function clear(item: Shown | null = currentItem.value) {
  if (!item || !work.files[item.mid]) return;
  clearTimeout(advanceTimer);
  decide(item.file, null);
}

function undoLast() {
  clearTimeout(advanceTimer);
  const mid = undo();
  if (mid && shown.value.some((s) => s.mid === mid)) revealPhoto(mid);
}

function toggleFull(mid?: string) {
  if (mid) ui.current = mid;
  ui.fullscreen = !ui.fullscreen && !!ui.current;
  if (!ui.fullscreen && ui.current) void nextTick(() => bringIntoView(ui.current!));
}

// ---- Keys -------------------------------------------------------------------------------------------------
function onKeydown(e: KeyboardEvent) {
  if (ui.dialog || e.defaultPrevented) return;
  const el = e.target as HTMLElement | null;
  if (el?.closest('input, textarea, select, [contenteditable], .cdx-dialog, .cdx-menu, .cdx-lookup, .cdx-select-vue, .leaflet-container')) return;
  // A menu that is open takes the keys.
  if (el?.closest('[aria-expanded="true"]')) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

  if (e.metaKey || e.ctrlKey) {
    if (key === 'z' && !e.shiftKey && !e.altKey && work.undoSteps) {
      e.preventDefault();
      undoLast();
    }
    return;
  }
  if (e.altKey) return;
  // On a button or a link, Space and Enter press that; everything else is for the photos.
  const onControl = !!el?.closest('button, a, [role="button"]');
  if ((key === ' ' || key === 'Enter') && onControl && !ui.fullscreen) return;

  switch (key) {
    case 'ArrowLeft': case 'a': step(-1); break;
    case 'ArrowRight': case 'd': step(1); break;
    case 'ArrowUp': case 'w': if (ui.fullscreen) step(-1); else stepRow(-1); break;
    case 'ArrowDown': case 's': if (ui.fullscreen) step(1); else stepRow(1); break;
    case ' ': toggleFull(); break;
    case 'Escape': if (!ui.fullscreen) return; ui.fullscreen = false; break;
    case 'e': setWhole(); break;
    case 'q': setNone(); break;
    case 'Backspace': case 'Delete': clear(); break;
    case '+': case '=': viewCommand('in'); break;
    case '-': case '_': viewCommand('out'); break;
    case '0': viewCommand('reset'); break;
    case '?': ui.dialog = 'shortcuts'; break;
    case 'm': prefs.showMap = !prefs.showMap; break;
    default: return;
  }
  e.preventDefault();
}

let observer: ResizeObserver | null = null;
onMounted(() => {
  const el = scroller.value!;
  const measure = () => {
    width.value = el.clientWidth;
    viewH.value = el.clientHeight;
  };
  observer = new ResizeObserver(measure);
  observer.observe(el);
  measure();
  window.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener('keydown', onKeydown);
  clearTimeout(advanceTimer);
  if (scrollFrame) cancelAnimationFrame(scrollFrame);
  ui.fullscreen = false;
});

const position = computed(() => {
  const i = shown.value.findIndex((s) => s.mid === ui.current);
  return { at: i + 1, of: shown.value.length };
});
</script>

<template>
  <div class="gal">
    <div
      ref="scroller"
      class="gal__scroll"
      tabindex="0"
      role="group"
      :aria-label="t('gallery-aria')"
      @scroll.passive="onScroll"
      @pointerleave="ui.hoverMid = null"
    >
      <div class="gal__rows" role="list" :style="{ height: `${layout.height}px` }">
        <div
          v-for="tile in tiles"
          :key="tile.item.mid"
          class="tile"
          :class="[`tile--${tile.kind}`, { 'tile--current': tile.item.mid === ui.current, 'tile--hover': tile.item.mid === ui.hoverMid && tile.item.mid !== ui.current }]"
          :style="{ left: `${tile.x}px`, top: `${tile.y}px`, width: `${tile.w}px`, height: `${tile.h + CAPTION}px` }"
          role="listitem"
          :aria-current="tile.item.mid === ui.current ? 'true' : undefined"
          :data-mid="tile.item.mid"
        >
          <div class="tile__photo" :style="{ height: `${tile.h}px` }">
            <PhotoCanvas
              :file="tile.item.file"
              :region="tile.region"
              :none="tile.none"
              :saved="tile.saved"
              :others="tile.others"
              :active="tile.item.mid === ui.current && !ui.fullscreen"
              :wheel="prefs.wheelZoom ? 'list' : 'off'"
              :touch="false"
              :width="tile.w"
              :height="tile.h"
              @update:region="setRegion(tile.item, $event)"
              @pointer="onPointer(tile.item.mid)"
              @open="toggleFull(tile.item.mid)"
            />
          </div>
          <div class="tile__cap" :title="`${fileName(tile.item.file.title)}\n${allReasons(tile.item.candidate)}`">
            <span v-if="tile.kind !== 'todo'" class="tile__state" :class="`tile__state--${tile.kind}`">
              <cdx-icon :icon="tile.kind === 'none' ? cdxIconBlock : cdxIconCheck" size="x-small" />
              <span class="tile__state-text">{{ stateText(tile.kind) }}</span>
            </span>
            <span class="tile__why">{{ mainReason(tile.item.candidate) }}</span>
            <span v-if="tile.item.mid === ui.current" class="tile__acts">
              <button type="button" class="tile__act" :title="t('act-whole-key')" :aria-label="t('act-whole')" @click="setWhole(tile.item)">
                <cdx-icon :icon="cdxIconImageLayoutFrameless" size="x-small" />
              </button>
              <button type="button" class="tile__act" :title="t('act-none-key')" :aria-label="t('act-none')" @click="setNone(tile.item)">
                <cdx-icon :icon="cdxIconBlock" size="x-small" />
              </button>
              <button
                v-if="tile.region || tile.none"
                type="button"
                class="tile__act"
                :title="t('act-clear-key')"
                :aria-label="t('act-clear')"
                @click="clear(tile.item)"
              >
                <cdx-icon :icon="cdxIconClear" size="x-small" />
              </button>
              <button type="button" class="tile__act tile__act--full" :title="t('act-full-key')" :aria-label="t('act-full')" @click="toggleFull(tile.item.mid)">
                <cdx-icon :icon="cdxIconFullscreen" size="x-small" />
              </button>
              <a
                class="tile__act tile__act--page"
                :href="filePageUrl(tile.item.file.title)"
                target="_blank"
                rel="noopener"
                :title="t('act-page')"
                :aria-label="t('act-page')"
              >
                <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
              </a>
            </span>
          </div>
        </div>
      </div>

      <div class="gal__end" role="status">
        <template v-if="finder.loadError">
          <span>{{ finder.loadError === 'network' ? t('error-network') : t('gallery-load-failed', finder.loadError) }}</span>
          <cdx-button size="small" @click="retryDetails">{{ t('retry') }}</cdx-button>
        </template>
        <cdx-progress-indicator v-else-if="finder.loading || hasMore" show-label>{{ t('gallery-loading') }}</cdx-progress-indicator>
        <slot v-else name="end" :count="shown.length" />
      </div>
    </div>

    <PhotoFull
      v-if="ui.fullscreen && currentTile"
      :tile="currentTile"
      :at="position.at"
      :of="position.of"
      @region="setRegion(currentTile.item, $event)"
      @whole="setWhole()"
      @none="setNone()"
      @clear="clear()"
      @step="step"
      @close="toggleFull()"
    />
  </div>
</template>

<style scoped>
.gal { position: relative; flex: 1 1 auto; min-width: 0; min-height: 0; display: flex; }
.gal__scroll {
  flex: 1 1 auto;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px;
  outline: none;
  overscroll-behavior: contain;
  background: var(--background-color-neutral-subtle);
}
.gal__scroll:focus-visible { box-shadow: inset 0 0 0 2px var(--color-progressive); }
.gal__rows { position: relative; }

.tile {
  position: absolute;
  container-type: inline-size;
  border-radius: 2px;
  background: var(--background-color-base);
  outline: 2px solid transparent;
  outline-offset: 1px;
}
.tile--current { outline-color: var(--color-progressive); z-index: 1; }
.tile--hover { outline: 2px dashed var(--color-progressive); }
.tile__photo { border-radius: 2px 2px 0 0; overflow: hidden; }

.tile__cap {
  height: 26px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 4px 0 6px;
  font-size: 0.75rem;
  line-height: 26px;
  color: var(--color-subtle);
  white-space: nowrap;
  overflow: hidden;
}
.tile__why { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.tile__state { flex: none; display: inline-flex; align-items: center; gap: 3px; font-weight: 700; }
.tile__state :deep(.cdx-icon) { color: inherit; }
.tile__state--area, .tile__state--whole { color: var(--color-warning, #886425); }
.tile__state--saved { color: var(--color-success, #177860); }
.tile__state--none { color: var(--color-error, #bf3c2c); }
.tile__state--commons { color: var(--color-subtle); }

.tile__acts { flex: none; display: inline-flex; align-items: center; gap: 1px; }
.tile__act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: var(--color-base);
  cursor: pointer;
}
.tile__act:hover { background: var(--background-color-interactive); }
.tile__act :deep(.cdx-icon) { color: inherit; }

/* A narrow photo: first the words go, then what is least needed. */
@container (max-width: 230px) {
  .tile__state-text { display: none; }
}
@container (max-width: 180px) {
  .tile--current .tile__why { display: none; }
  .tile__acts { margin-inline-start: auto; }
}
@container (max-width: 130px) {
  .tile__act--page { display: none; }
}
@container (max-width: 104px) {
  .tile__act--full { display: none; }
}

.gal__end {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 56px;
  padding: 16px 8px 24px;
  color: var(--color-subtle);
  text-align: center;
}
</style>
