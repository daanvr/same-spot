<script setup lang="ts">
/**
 * One photo enlarged, for precise work: here the viewer may load the original
 * file, so a mark can be set on the exact pixel. A film strip shows the other
 * photos with their status for the active spot.
 */
import { computed, nextTick, ref, watch } from 'vue';
import { CdxButton, CdxIcon, CdxToggleSwitch } from '@wikimedia/codex';
import {
  cdxIconCheck, cdxIconExitFullscreen, cdxIconEyeClosed, cdxIconNext, cdxIconPrevious, cdxIconLinkExternal,
  cdxIconZoomIn, cdxIconZoomOut,
} from '@wikimedia/codex-icons';
import ImageViewport from './ImageViewport.vue';
import { markStatus, type FileRef } from '@/lib/model';
import { thumbUrl, resolutionCapped } from '@/lib/thumbs';
import { fileName, filePageUrl } from '@/api/commons';
import { getSpot, setMark, store } from '@/stores/sets';
import { prefs, ui } from '@/stores/ui';
import { fmtNumber, t } from '@/i18n';

const props = defineProps<{ files: FileRef[]; readonly?: boolean }>();

const viewport = ref<InstanceType<typeof ImageViewport> | null>(null);
const strip = ref<HTMLElement | null>(null);
const index = computed(() => Math.max(0, props.files.findIndex((f) => f.mid === ui.focusMid)));
const file = computed(() => props.files[index.value]);
const activeSpot = computed(() => getSpot(ui.activeSpotId));
const statusOf = (f: FileRef) => (activeSpot.value ? markStatus(activeSpot.value.marks[f.mid]) : null);
const status = computed(() => (file.value ? statusOf(file.value) : null));
const capped = computed(() => (file.value ? resolutionCapped(file.value, true) : false));

function show(i: number) {
  const n = props.files.length;
  if (!n) return;
  ui.focusMid = props.files[((i % n) + n) % n].mid;
}

let advanceTimer: number | undefined;
/** After placing, move on to the next photo that still needs this spot. */
function onPlaced() {
  if (!prefs.autoAdvance || !activeSpot.value) return;
  clearTimeout(advanceTimer);
  advanceTimer = window.setTimeout(() => {
    const n = props.files.length;
    for (let step = 1; step < n; step++) {
      const f = props.files[(index.value + step) % n];
      if (statusOf(f) === 'todo') { ui.focusMid = f.mid; return; }
    }
  }, 550);
}

function toggleAbsent() {
  const spot = activeSpot.value;
  if (!spot || !file.value) return;
  setMark(spot.id, file.value.mid, status.value === 'absent' ? null : { absent: true });
  if (status.value === 'absent') onPlaced();
}

watch(() => ui.focusMid, async () => {
  clearTimeout(advanceTimer);
  await nextTick();
  strip.value?.querySelector('.strip__item--current')?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  (viewport.value?.$el as HTMLElement | undefined)?.focus({ preventScroll: true });
}, { immediate: true });

defineExpose({ show, index });
</script>

<template>
  <section v-if="file" class="focus">
    <header class="focus__bar">
      <cdx-button weight="quiet" :aria-label="t('focus-back')" @click="ui.focusMid = null">
        <cdx-icon :icon="cdxIconExitFullscreen" /> {{ t('focus-back') }}
      </cdx-button>
      <div class="focus__title">
        <strong :title="fileName(file.title)">{{ fileName(file.title) }}</strong>
        <span class="focus__meta">
          {{ t('focus-position', index + 1, files.length) }} · {{ fmtNumber(file.width) }} × {{ fmtNumber(file.height) }} px
          <template v-if="file.artist"> · {{ file.artist }}</template>
          <template v-if="file.license"> · {{ file.license }}</template>
          <template v-if="store.fileStatus[file.mid]"> · <span class="focus__warn">{{ t(store.fileStatus[file.mid] === 'missing' ? 'file-missing' : 'file-changed') }}</span></template>
        </span>
      </div>
      <span v-if="status === 'placed'" class="focus__state focus__state--placed"><cdx-icon :icon="cdxIconCheck" size="small" /> {{ t('focus-placed') }}</span>
      <cdx-button
        v-if="activeSpot && !readonly && status !== 'placed'"
        :aria-pressed="status === 'absent'"
        @click="toggleAbsent"
      >
        <cdx-icon :icon="cdxIconEyeClosed" /> {{ t(status === 'absent' ? 'focus-absent-undo' : 'focus-absent-set') }}
      </cdx-button>
      <div class="focus__tools">
        <cdx-toggle-switch v-if="!readonly" v-model="prefs.autoAdvance" class="focus__auto">{{ t('focus-auto-advance') }}</cdx-toggle-switch>
        <cdx-button v-tooltip="t('zoom-out')" weight="quiet" :aria-label="t('zoom-out')" @click="viewport?.zoomBy(1 / 1.6)"><cdx-icon :icon="cdxIconZoomOut" /></cdx-button>
        <cdx-button v-tooltip="t('zoom-in')" weight="quiet" :aria-label="t('zoom-in')" @click="viewport?.zoomBy(1.6)"><cdx-icon :icon="cdxIconZoomIn" /></cdx-button>
        <a v-tooltip="t('tile-open-commons')" class="focus__link" :href="filePageUrl(file.title)" target="_blank" rel="noopener" :aria-label="t('tile-open-commons')">
          <cdx-icon :icon="cdxIconLinkExternal" size="small" />
        </a>
      </div>
    </header>

    <div class="focus__stage">
      <ImageViewport :key="file.mid" ref="viewport" :file="file" allow-original :interactive="!readonly" @placed="onPlaced" />
      <button type="button" class="focus__nav focus__nav--prev" :aria-label="t('focus-previous')" @click="show(index - 1)">
        <cdx-icon :icon="cdxIconPrevious" />
      </button>
      <button type="button" class="focus__nav focus__nav--next" :aria-label="t('focus-next')" @click="show(index + 1)">
        <cdx-icon :icon="cdxIconNext" />
      </button>
      <p v-if="capped" class="focus__capped">{{ t('focus-resolution-capped') }}</p>
    </div>

    <div ref="strip" class="strip" role="listbox" :aria-label="t('focus-strip')">
      <button
        v-for="(f, i) in files"
        :key="f.mid"
        type="button"
        role="option"
        class="strip__item"
        :class="{ 'strip__item--current': f.mid === file.mid, [`strip__item--${statusOf(f)}`]: !!statusOf(f) }"
        :aria-selected="f.mid === file.mid"
        :title="fileName(f.title)"
        @click="show(i)"
      >
        <img :src="thumbUrl(f.thumb, 250)" alt="" loading="lazy" draggable="false" />
        <span class="strip__n">{{ i + 1 }}</span>
        <span v-if="statusOf(f) === 'placed'" class="strip__badge strip__badge--placed"><cdx-icon :icon="cdxIconCheck" size="x-small" /></span>
        <span v-else-if="statusOf(f) === 'absent'" class="strip__badge strip__badge--absent"><cdx-icon :icon="cdxIconEyeClosed" size="x-small" /></span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.focus { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; min-width: 0; gap: 8px; }
.focus__bar { display: flex; align-items: center; gap: 4px 8px; flex-wrap: wrap; }
.focus__bar > :deep(.cdx-button) { flex: none; white-space: nowrap; }
.focus__title { flex: 1 1 180px; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
.focus__tools { flex: none; display: flex; align-items: center; gap: 4px; margin-inline-start: auto; }
.focus__title strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.875rem; }
.focus__meta { font-size: 0.75rem; color: var(--color-subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.focus__warn { color: var(--color-warning); }
.focus__state { flex: none; display: inline-flex; align-items: center; gap: 4px; font-size: 0.8125rem; white-space: nowrap; }
.focus__state--placed { color: var(--color-success); }
.focus__auto { font-size: 0.8125rem; white-space: nowrap; margin-inline-end: 4px; }
.focus__link { display: inline-flex; padding: 6px; color: var(--color-subtle); }
.focus__link:hover { color: var(--color-progressive); }

.focus__stage {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
  overflow: hidden;
}
.focus__nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 36px;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  color: #fff;
  background: rgba(0, 0, 0, 0.45);
  cursor: pointer;
  opacity: 0.7;
  transition: opacity 0.15s, background-color 0.15s;
}
.focus__nav:hover, .focus__nav:focus-visible { opacity: 1; background: rgba(0, 0, 0, 0.75); }
.focus__nav--prev { left: 0; border-radius: 0 2px 2px 0; }
.focus__nav--next { right: 0; border-radius: 2px 0 0 2px; }
.focus__nav :deep(.cdx-icon) { color: #fff; }
.focus__capped {
  position: absolute;
  right: 0;
  bottom: 0;
  margin: 0;
  padding: 2px 8px;
  font-size: 0.6875rem;
  color: #eaecf0;
  background: rgba(0, 0, 0, 0.62);
  pointer-events: none;
}

.strip { flex: none; display: flex; gap: 6px; overflow-x: auto; padding: 2px 2px 6px; }
.strip__item {
  position: relative;
  flex: none;
  width: 84px;
  height: 60px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 2px;
  background: #17181a;
  cursor: pointer;
  overflow: hidden;
}
.strip__item img { width: 100%; height: 100%; object-fit: cover; display: block; }
.strip__item--current { border-color: var(--color-progressive); }
.strip__item--todo:not(.strip__item--current) { border-color: var(--border-color-subtle); }
.strip__item--absent img { opacity: 0.4; }
.strip__n {
  position: absolute;
  left: 0;
  top: 0;
  padding: 0 4px;
  font-size: 0.6875rem;
  line-height: 1.4;
  color: #fff;
  background: rgba(0, 0, 0, 0.6);
}
.strip__badge {
  position: absolute;
  right: 2px;
  bottom: 2px;
  display: inline-flex;
  padding: 2px;
  border-radius: 50%;
  background: #fff;
}
.strip__badge--placed :deep(.cdx-icon) { color: #14866d; }
.strip__badge--absent :deep(.cdx-icon) { color: #54595d; }
</style>
