<script setup lang="ts">
/**
 * Working on one item: the ways to find photos that may show it (each can be
 * turned on and off), the photos themselves as a gallery to draw on, and,
 * when it helps, a map.
 */
import { computed, defineAsyncComponent } from 'vue';
import {
  CdxButton, CdxIcon, CdxToggleButton, CdxToggleButtonGroup, type ButtonGroupItem,
} from '@wikimedia/codex';
import { cdxIconEyeClosed, cdxIconMap } from '@wikimedia/codex-icons';
import PhotoGallery from './PhotoGallery.vue';
import { formatMeters } from '@/lib/geo';
import {
  finder, listCounts, loadCategory, loadDepicts, loadNeighbours, place, retryItem, retryLocated, sourceCounts, tidy,
} from '@/stores/finder';
import { prefs, RADIUS_STEPS, REACH_STEPS, TILE_MAX, TILE_MIN, type GalleryFilter } from '@/stores/ui';
import { fmtNumber, locale, t } from '@/i18n';

// The map (and Leaflet with it) is only loaded when it is shown.
const WorkMap = defineAsyncComponent(() => import('./WorkMap.vue'));

const hasPlace = computed(() => !!place.value);
/** The map is there when it has something to show, or when it is needed to say where to look. */
const mapShown = computed(() => prefs.showMap && (hasPlace.value || finder.itemState === 'ok'));

const filterButtons = computed<ButtonGroupItem[]>(() => [
  { value: 'todo', label: t('filter-todo', fmtNumber(listCounts.value.todo)) },
  { value: 'done', label: t('filter-done', fmtNumber(listCounts.value.done)) },
  { value: 'all', label: t('filter-all', fmtNumber(listCounts.value.all)) },
]);
const filter = computed({
  get: () => prefs.filter,
  set: (value: GalleryFilter) => { prefs.filter = value; },
});

const meters = (m: number) => formatMeters(m, locale.value);
const failed = (error: string) => (error === 'network' ? t('error-network') : error);

interface Note {
  key: string;
  text: string;
  warn?: boolean;
  action?: { label: string; run: () => void };
}

/** What the search is doing, and what it could not do. */
const notes = computed<Note[]>(() => {
  const out: Note[] = [];
  const retry = t('retry');
  if (finder.itemState === 'error') {
    out.push({ key: 'item', warn: true, text: t('note-item-failed', failed(finder.itemError)), action: { label: retry, run: () => void retryItem() } });
  } else if (finder.itemState === 'missing') {
    out.push({ key: 'item', warn: true, text: t('note-item-missing', finder.item) });
  }

  const d = finder.depicts;
  if (prefs.findDepicts) {
    if (d.error) out.push({ key: 'depicts', warn: true, text: t('note-depicts-failed', failed(d.error)), action: { label: retry, run: () => void loadDepicts() } });
    else if (d.more && !d.busy) {
      out.push({
        key: 'depicts',
        text: t('note-depicts-more', fmtNumber(d.loaded), fmtNumber(Math.max(d.total, d.loaded))),
        action: { label: t('note-load-more'), run: () => void loadDepicts() },
      });
    }
  }

  const L = finder.located;
  if (prefs.findNear || prefs.findSight) {
    if (!hasPlace.value) {
      if (finder.itemState === 'ok') {
        out.push({
          key: 'place',
          warn: true,
          text: t('note-no-place'),
          ...(prefs.showMap ? {} : { action: { label: t('note-show-map'), run: () => { prefs.showMap = true; } } }),
        });
      }
    } else if (L.busy) {
      out.push({ key: 'located', text: t('note-located-busy', fmtNumber(L.asked), fmtNumber(L.waiting)) });
    } else if (L.error) {
      out.push({ key: 'located', warn: true, text: t('note-located-failed', failed(L.error)), action: { label: retry, run: retryLocated } });
    } else if (L.stopped === 'busy') {
      out.push({ key: 'located', warn: true, text: t('note-located-stopped-busy'), action: { label: retry, run: retryLocated } });
    } else if (L.stopped) {
      out.push({ key: 'located', warn: true, text: t(L.stopped === 'crowded' ? 'note-located-stopped-crowded' : 'note-located-stopped-budget') });
    }
  }
  if (prefs.findSight && finder.headings.busy) out.push({ key: 'headings', text: t('note-headings-busy') });

  const c = finder.category;
  if (prefs.findCategory) {
    if (!c.title) {
      if (finder.itemState === 'ok') out.push({ key: 'category', warn: true, text: t('note-category-none') });
    } else if (c.error) {
      out.push({ key: 'category', warn: true, text: t('note-category-failed', failed(c.error)), action: { label: retry, run: () => void loadCategory() } });
    } else if (c.more && !c.busy) {
      out.push({
        key: 'category',
        text: c.total ? t('note-category-more', fmtNumber(c.loaded), fmtNumber(Math.max(c.total, c.loaded))) : t('note-category-more-unknown', fmtNumber(c.loaded)),
        action: { label: t('note-load-more'), run: () => void loadCategory() },
      });
    }
  }

  const n = finder.neighbours;
  if (prefs.findNeighbours) {
    if (n.error) out.push({ key: 'neighbours', warn: true, text: t('note-neighbours-failed', failed(n.error)), action: { label: retry, run: () => void loadNeighbours() } });
    else if (n.busy) out.push({ key: 'neighbours', text: t('note-neighbours-busy') });
    else if (n.done) out.push({ key: 'neighbours', text: t('note-neighbours-done', n.seeds), action: { label: t('note-neighbours-again'), run: () => void loadNeighbours() } });
  }
  return out;
});

const searching = computed(() => finder.itemState === 'loading' || finder.depicts.busy || finder.located.busy || finder.category.busy || finder.neighbours.busy);
const noSource = computed(() => !(prefs.findDepicts || prefs.findNear || prefs.findSight || prefs.findCategory || prefs.findNeighbours));
</script>

<template>
  <main class="work">
    <div class="work__bar">
      <div class="work__row" role="group" :aria-label="t('sources-aria')">
        <span class="work__lead">{{ t('sources-lead') }}</span>

        <cdx-toggle-button v-model="prefs.findDepicts" v-tooltip="t('source-depicts-help')" class="work__src">
          {{ t('source-depicts') }} <span class="work__n">{{ fmtNumber(sourceCounts.depicts) }}</span>
        </cdx-toggle-button>

        <span class="work__pair">
          <cdx-toggle-button v-model="prefs.findNear" v-tooltip="t('source-near-help')" class="work__src" :disabled="!hasPlace && finder.itemState !== 'ok'">
            {{ t('source-near') }} <span class="work__n">{{ fmtNumber(sourceCounts.near) }}</span>
          </cdx-toggle-button>
          <select v-if="prefs.findNear" v-model.number="prefs.findRadius" class="work__select" :aria-label="t('source-near-distance')">
            <option v-for="m in RADIUS_STEPS" :key="m" :value="m">{{ meters(m) }}</option>
          </select>
        </span>

        <span class="work__pair">
          <cdx-toggle-button v-model="prefs.findSight" v-tooltip="t('source-sight-help')" class="work__src" :disabled="!hasPlace && finder.itemState !== 'ok'">
            {{ t('source-sight') }} <span class="work__n">{{ fmtNumber(sourceCounts.sight) }}</span>
          </cdx-toggle-button>
          <select v-if="prefs.findSight" v-model.number="prefs.findReach" class="work__select" :aria-label="t('source-sight-distance')">
            <option v-for="m in REACH_STEPS" :key="m" :value="m">{{ meters(m) }}</option>
          </select>
        </span>

        <span class="work__pair">
          <cdx-toggle-button v-model="prefs.findCategory" v-tooltip="finder.category.title || t('source-category-help')" class="work__src">
            {{ t('source-category') }} <span class="work__n">{{ fmtNumber(sourceCounts.category) }}</span>
          </cdx-toggle-button>
          <label v-if="prefs.findCategory" class="work__check">
            <input v-model="prefs.findDeep" type="checkbox" /> {{ t('source-category-deep') }}
          </label>
        </span>

        <cdx-toggle-button v-model="prefs.findNeighbours" v-tooltip="t('source-neighbours-help')" class="work__src">
          {{ t('source-neighbours') }} <span class="work__n">{{ fmtNumber(sourceCounts.neighbours) }}</span>
        </cdx-toggle-button>
      </div>

      <div class="work__row">
        <cdx-toggle-button-group v-model="filter" class="work__filter" :buttons="filterButtons" :aria-label="t('filter-aria')" />
        <cdx-button v-if="prefs.filter === 'todo' && listCounts.waiting" v-tooltip="t('tidy-help')" @click="tidy">
          <cdx-icon :icon="cdxIconEyeClosed" /> {{ t('tidy-done', fmtNumber(listCounts.waiting)) }}
        </cdx-button>

        <span class="work__spacer" />

        <label class="work__size">
          <span>{{ t('size-label') }}</span>
          <input v-model.number="prefs.tileHeight" type="range" :min="TILE_MIN" :max="TILE_MAX" step="10" :aria-valuetext="`${prefs.tileHeight} px`" />
        </label>
        <cdx-toggle-button v-model="prefs.showMap" v-tooltip="t('map-toggle-help')" :aria-label="t('map-toggle')">
          <cdx-icon :icon="cdxIconMap" /> <span class="work__map-word">{{ t('map-toggle') }}</span>
        </cdx-toggle-button>
      </div>

      <ul v-if="notes.length" class="work__notes" aria-live="polite">
        <li v-for="note in notes" :key="note.key" :class="{ 'work__note--warn': note.warn }">
          {{ note.text }}
          <button v-if="note.action" type="button" class="work__link" @click="note.action.run">{{ note.action.label }}</button>
        </li>
      </ul>
    </div>

    <div class="work__body">
      <PhotoGallery>
        <template #end="{ count }">
          <span v-if="searching">{{ t('gallery-searching') }}</span>
          <span v-else-if="noSource">{{ t('gallery-no-source') }}</span>
          <template v-else-if="!count && prefs.filter === 'todo' && listCounts.all">
            <span>{{ t('gallery-all-done') }}</span>
            <cdx-button size="small" @click="prefs.filter = 'all'">{{ t('gallery-show-all') }}</cdx-button>
          </template>
          <span v-else-if="!count">{{ t(prefs.filter === 'done' ? 'gallery-none-done' : 'gallery-none-found') }}</span>
          <span v-else>{{ t('gallery-end', fmtNumber(count)) }}</span>
        </template>
      </PhotoGallery>
      <WorkMap v-if="mapShown" class="work__map" />
    </div>
  </main>
</template>

<style scoped>
.work { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.work__bar {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  background: var(--background-color-base);
  border-bottom: 1px solid var(--border-color-subtle);
}
.work__row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; min-width: 0; }
.work__lead { color: var(--color-subtle); font-size: 0.8125rem; }
.work__pair { display: inline-flex; align-items: center; gap: 4px; }
.work__n {
  margin-inline-start: 4px;
  padding: 0 6px;
  border-radius: 9px;
  font-size: 0.75rem;
  font-weight: 400;
  color: var(--color-subtle);
  background: var(--background-color-interactive);
  font-variant-numeric: tabular-nums;
}
.work__src.cdx-toggle-button--toggled-on .work__n, .cdx-toggle-button--toggled-on .work__n { color: var(--color-base); background: var(--background-color-base); }
.work__select {
  height: 32px;
  padding: 0 6px;
  border: 1px solid var(--border-color-interactive, var(--border-color-base));
  border-radius: 2px;
  background: var(--background-color-base);
  color: var(--color-base);
  font: inherit;
}
.work__check { display: inline-flex; align-items: center; gap: 4px; font-size: 0.8125rem; white-space: nowrap; }
.work__spacer { flex: 1 1 0; }
.work__size { display: inline-flex; align-items: center; gap: 6px; font-size: 0.8125rem; color: var(--color-subtle); }
.work__size input { width: clamp(90px, 16vw, 200px); accent-color: var(--color-progressive); }

.work__notes {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 18px;
  font-size: 0.8125rem;
  color: var(--color-subtle);
}
.work__note--warn { color: var(--color-warning, #886425); }
.work__link {
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-progressive);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}
.work__link:hover { color: var(--color-progressive--hover); }

.work__body { flex: 1 1 auto; min-height: 0; display: flex; }
.work__map { flex: 0 0 clamp(280px, 34%, 560px); border-inline-start: 1px solid var(--border-color-subtle); }

@media (max-width: 860px) {
  /* The map goes above the photos. */
  .work__body { flex-direction: column-reverse; }
  .work__map { flex: 0 0 220px; border-inline-start: 0; border-bottom: 1px solid var(--border-color-subtle); }
  .work__spacer { display: none; }
}
@media (max-width: 480px) {
  .work__lead { display: none; }
  .work__map-word { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
</style>
