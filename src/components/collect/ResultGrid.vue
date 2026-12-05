<script lang="ts">
/** A small label on a tile: which of a file's positions put it in the list, and how far away that is. */
export interface TileBadge {
  by: 'object' | 'camera';
  /** Shown on the tile, next to the icon. May be empty. */
  text: string;
  /** The same in words, for the tooltip and for screen readers. */
  label: string;
}
</script>

<script setup lang="ts">
/**
 * Search results as a justified grid of thumbnails. A click adds a file to
 * the set or takes it out again; the corner button opens a larger preview.
 *
 * For results that come from the map, a tile can carry a badge with the
 * position that was used, it says which file is under the pointer (so the map
 * can show where it is), and it can light up the files of a place on the map.
 */
import { computed } from 'vue';
import { CdxIcon } from '@wikimedia/codex';
import { cdxIconCamera, cdxIconCheck, cdxIconEye, cdxIconMapPin } from '@wikimedia/codex-icons';
import { fileName, type CommonsFile } from '@/api/commons';
import { clamp } from '@/lib/model';
import { hasFile } from '@/stores/sets';
import { t } from '@/i18n';

const props = defineProps<{
  files: CommonsFile[];
  /** Files to light up. */
  lit?: ReadonlySet<string>;
  badge?: (file: CommonsFile) => TileBadge | null;
  /** Smaller tiles, for a short list in a small space. */
  compact?: boolean;
}>();
const emit = defineEmits<{
  (e: 'toggle', file: CommonsFile): void;
  (e: 'preview', file: CommonsFile): void;
  /** The file under the pointer or with the keyboard focus, or null. */
  (e: 'hover', mid: string | null): void;
}>();

const ratio = (f: CommonsFile) => clamp(f.width / f.height, 0.55, 2.6);
const badges = computed(() => new Map(props.files.map((f) => [f.mid, props.badge?.(f) ?? null])));

function pickLabel(file: CommonsFile): string {
  const text = t(hasFile(file.mid) ? 'collect-tile-remove' : 'collect-tile-add', fileName(file.title));
  const badge = badges.value.get(file.mid);
  return badge ? `${text} (${badge.label})` : text;
}
</script>

<template>
  <ul class="results" :class="{ 'results--compact': compact }">
    <li
      v-for="file in files"
      :key="file.mid"
      class="results__tile"
      :class="{ 'results__tile--on': hasFile(file.mid), 'results__tile--lit': lit?.has(file.mid) }"
      :style="{ '--ar': ratio(file) }"
      @mouseenter="emit('hover', file.mid)"
      @mouseleave="emit('hover', null)"
    >
      <button
        type="button"
        class="results__pick"
        :aria-pressed="hasFile(file.mid)"
        :aria-label="pickLabel(file)"
        @click="emit('toggle', file)"
        @focus="emit('hover', file.mid)"
        @blur="emit('hover', null)"
      >
        <img :src="file.thumb" alt="" loading="lazy" decoding="async" draggable="false" />
        <span class="results__caption" :class="{ 'results__caption--badged': badges.get(file.mid) }">
          <span v-if="badges.get(file.mid)" class="results__badge" :title="badges.get(file.mid)!.label">
            <cdx-icon :icon="badges.get(file.mid)!.by === 'camera' ? cdxIconCamera : cdxIconMapPin" size="x-small" />
            <template v-if="badges.get(file.mid)!.text">{{ badges.get(file.mid)!.text }}</template>
          </span>
          <cdx-icon v-else-if="file.camera || file.object" :icon="cdxIconMapPin" size="x-small" :title="t('collect-tile-has-location')" />
          <span class="results__name">{{ fileName(file.title) }}</span>
        </span>
        <span class="results__check" aria-hidden="true"><cdx-icon :icon="cdxIconCheck" size="small" /></span>
      </button>
      <button
        v-tooltip="t('collect-tile-preview')"
        type="button"
        class="results__preview"
        :aria-label="t('collect-tile-preview-of', fileName(file.title))"
        @click="emit('preview', file)"
      >
        <cdx-icon :icon="cdxIconEye" size="small" />
      </button>
    </li>
  </ul>
</template>

<style scoped>
.results { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 6px; }
.results::after { content: ''; flex-grow: 1000; }
.results__tile {
  --h: 156px;
  position: relative;
  height: var(--h);
  flex: var(--ar) 1 calc(var(--ar) * var(--h));
  min-width: 80px;
  max-width: calc(var(--ar) * var(--h) * 1.7);
  border-radius: 2px;
  background: var(--background-color-neutral);
}
.results__pick {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 2px;
  overflow: hidden;
  background: transparent;
  cursor: pointer;
  position: relative;
}
.results__pick img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform 0.12s ease, opacity 0.12s; }
.results__pick:focus-visible { outline: 2px solid var(--color-progressive); outline-offset: 2px; }
.results__tile--on .results__pick { box-shadow: 0 0 0 3px var(--color-progressive); }
.results__tile--on .results__pick img { transform: scale(0.94); }

.results__caption {
  position: absolute;
  inset: auto 0 0 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 18px 6px 4px;
  color: #fff;
  font-size: 0.75rem;
  line-height: 1.3;
  text-align: start;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.72), rgba(0, 0, 0, 0));
  opacity: 0;
  transition: opacity 0.12s;
}
.results__caption :deep(.cdx-icon) { color: #fff; flex: none; }
.results__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.results__tile:hover .results__caption, .results__pick:focus-visible .results__caption { opacity: 1; }

/* With a badge the caption is always there: the badge shows, the name comes on hover as before. */
.results__caption--badged { opacity: 1; background: none; padding: 4px; }
.results__caption--badged .results__name { opacity: 0; transition: opacity 0.12s; }
.results__tile:hover .results__caption--badged, .results__pick:focus-visible .results__caption--badged {
  padding: 18px 6px 4px 4px;
  background: linear-gradient(to top, rgba(0, 0, 0, 0.72), rgba(0, 0, 0, 0));
}
.results__tile:hover .results__caption--badged .results__name, .results__pick:focus-visible .results__caption--badged .results__name { opacity: 1; }
.results__badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px 0 3px;
  border-radius: 2px;
  background: rgba(0, 0, 0, 0.72);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* The files of the place under the pointer on the map. */
.results__tile--lit .results__pick { outline: 3px solid var(--color-base); outline-offset: 2px; }

.results__check {
  position: absolute;
  top: 6px;
  inset-inline-start: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 2px solid #fff;
  background: rgba(0, 0, 0, 0.35);
  color: transparent;
  opacity: 0;
  transition: opacity 0.12s;
}
.results__check :deep(.cdx-icon) { color: inherit; }
.results__tile:hover .results__check, .results__pick:focus-visible .results__check { opacity: 1; }
.results__tile--on .results__check { opacity: 1; background: var(--color-progressive); color: #fff; }

.results__preview {
  position: absolute;
  top: 6px;
  inset-inline-end: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: rgba(0, 0, 0, 0.6);
  color: #fff;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.12s;
}
.results__preview :deep(.cdx-icon) { color: #fff; }
.results__tile:hover .results__preview, .results__preview:focus-visible { opacity: 1; }
.results__preview:hover { background: rgba(0, 0, 0, 0.8); }
.results__preview:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }

.results--compact { gap: 4px; }
.results--compact .results__tile { --h: 78px; min-width: 56px; }

@media (max-width: 700px) {
  .results__tile { --h: 110px; }
  .results--compact .results__tile { --h: 78px; }
}
@media (hover: none) {
  .results__preview, .results__check { opacity: 1; }
}
</style>
