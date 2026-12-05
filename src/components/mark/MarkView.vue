<script setup lang="ts">
/**
 * The marking workspace: spots on the left, all photos in the middle, the map
 * on the right. The three are linked: hovering or selecting a spot in any of
 * them highlights it in the other two.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { CdxButton, CdxDialog, CdxIcon, CdxToggleButtonGroup, type ButtonGroupItem } from '@wikimedia/codex';
import {
  cdxIconAdd, cdxIconCheck, cdxIconEyeClosed, cdxIconImageGallery, cdxIconInfoFilled, cdxIconMap, cdxIconSearch, cdxIconTag,
} from '@wikimedia/codex-icons';
import SpotList from './SpotList.vue';
import PhotoGrid from './PhotoGrid.vue';
import FocusView from './FocusView.vue';
import MapPanel from './MapPanel.vue';
import { spotProgress, type FileRef } from '@/lib/model';
import { fileName } from '@/api/commons';
import { addSpot, commit, getSpot, marksOnFile, removeFile, store } from '@/stores/sets';
import { prefs, setActiveSpot, ui, type TileSize } from '@/stores/ui';
import { go, setPath } from '@/router';
import { t } from '@/i18n';

const props = defineProps<{ readonly?: boolean }>();

const set = computed(() => store.set!);
const files = computed(() => set.value.files);
const spots = computed(() => set.value.spots);
const activeSpot = computed(() => getSpot(ui.activeSpotId));
const progress = computed(() => (activeSpot.value ? spotProgress(activeSpot.value, files.value) : null));
const focus = ref<InstanceType<typeof FocusView> | null>(null);

/** What to do next, as one line. It never wraps, so the photos below do not jump when it changes. */
const guide = computed<{ kind: 'info' | 'done' | 'placing'; text: string }>(() => {
  const spot = activeSpot.value;
  const p = progress.value;
  if (props.readonly) return { kind: 'info', text: t('guide-readonly') };
  if (!spot || !p) return { kind: 'info', text: t(spots.value.length ? 'guide-none-active' : 'guide-first') };
  if (p.complete) return { kind: 'done', text: t('guide-complete', spot.label, p.placed, p.total) };
  return { kind: 'placing', text: t(p.placed ? 'guide-placing' : 'guide-placing-first', spot.label, p.todo) };
});

const sizeButtons = computed<ButtonGroupItem[]>(() => [
  { value: 'fit', label: t('grid-size-fit') },
  { value: 's', label: 'S', ariaLabel: t('grid-size-small') },
  { value: 'm', label: 'M', ariaLabel: t('grid-size-medium') },
  { value: 'l', label: 'L', ariaLabel: t('grid-size-large') },
]);
const tileSize = computed({
  get: () => prefs.tileSize,
  set: (v: TileSize) => { prefs.tileSize = v; },
});

function newSpot() {
  const spot = addSpot();
  if (!spot) return;
  ui.renameSpotId = spot.id;
  setActiveSpot(spot.id);
}

function markRestAbsent() {
  const id = ui.activeSpotId;
  commit((s) => {
    const spot = s.spots.find((x) => x.id === id);
    if (!spot) return;
    for (const f of s.files) if (!spot.marks[f.mid]) spot.marks[f.mid] = { absent: true };
  });
}

// ---- Removing a photo that has marks: ask first ---------------------------------------------
const removing = ref<FileRef | null>(null);
const removeOpen = computed({
  get: () => !!removing.value,
  set: (open: boolean) => { if (!open) removing.value = null; },
});
function confirmRemove() {
  if (removing.value) removeFile(removing.value.mid);
  removing.value = null;
}

// ---- Keep the selection valid ---------------------------------------------------------------
watch(() => [spots.value.length, store.revision], () => {
  if (ui.activeSpotId && !getSpot(ui.activeSpotId)) setActiveSpot(null);
  if (ui.hoverSpotId && !getSpot(ui.hoverSpotId)) ui.hoverSpotId = null;
});
watch(() => files.value.length, () => {
  if (ui.focusMid && !files.value.some((f) => f.mid === ui.focusMid)) ui.focusMid = null;
});

// ---- Keyboard shortcuts ---------------------------------------------------------------------
const typing = (e: KeyboardEvent) => {
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

function onKeydown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || ui.dialog || removing.value) return;
  if (e.key === 'Escape') {
    if (typing(e)) { (e.target as HTMLElement).blur(); return; }
    if (ui.geoArmed) ui.geoArmed = false;
    else if (ui.focusMid) ui.focusMid = null;
    else if (ui.closeUp) ui.closeUp = false;
    else setActiveSpot(null);
    return;
  }
  if (typing(e)) return;
  const key = e.key.toLowerCase();
  if (key === 'n' && !props.readonly) { e.preventDefault(); newSpot(); return; }
  if (key === 'z') { if (activeSpot.value) ui.closeUp = !ui.closeUp; return; }
  if (key === 'm') { prefs.showMap = !prefs.showMap; return; }
  if (key === 'l') { prefs.showLabels = !prefs.showLabels; return; }
  if (key === 'f') {
    if (ui.focusMid) ui.focusMid = null;
    else if (ui.hoverMid) ui.focusMid = ui.hoverMid;
    else if (files.value[0]) ui.focusMid = files.value[0].mid;
    return;
  }
  if (key === '?') { ui.dialog = 'shortcuts'; return; }
  if (ui.focusMid && (key === ',' || key === 'pageup')) { e.preventDefault(); focus.value?.show(focus.value.index - 1); return; }
  if (ui.focusMid && (key === '.' || key === 'pagedown')) { e.preventDefault(); focus.value?.show(focus.value.index + 1); return; }
  if (/^[1-9]$/.test(e.key)) {
    const spot = spots.value[Number(e.key) - 1];
    if (spot) setActiveSpot(spot.id);
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown);
  ui.hoverSpotId = null;
  ui.hoverMid = null;
  ui.geoArmed = false;
});
</script>

<template>
  <div class="mark" :class="{ 'mark--nomap': !prefs.showMap }">
    <SpotList class="mark__spots" :readonly="readonly" />

    <main class="mark__main">
      <!-- No photos yet -->
      <div v-if="!files.length" class="mark__blank">
        <cdx-icon :icon="cdxIconImageGallery" />
        <h2>{{ t('mark-nofiles-title') }}</h2>
        <p>{{ t('mark-nofiles-text') }}</p>
        <cdx-button v-if="!readonly" action="progressive" weight="primary" @click="go(setPath(set.id, 'collect'))">
          <cdx-icon :icon="cdxIconSearch" /> {{ t('mark-nofiles-action') }}
        </cdx-button>
      </div>

      <template v-else>
        <div class="mark__bar">
          <!-- What to do next, in one line -->
          <div class="mark__guide" :class="{ 'mark__guide--done': guide.kind === 'done' }">
            <cdx-icon v-if="guide.kind === 'done'" :icon="cdxIconCheck" size="small" />
            <span v-else-if="guide.kind === 'placing' && activeSpot" class="mark__guide-dot" :style="{ background: activeSpot.color }" />
            <cdx-icon v-else :icon="cdxIconInfoFilled" size="small" />
            <p class="mark__guide-text" role="status" :title="guide.text">{{ guide.text }}</p>
            <cdx-button v-if="guide.kind === 'done'" size="small" weight="quiet" action="progressive" @click="newSpot">
              <cdx-icon :icon="cdxIconAdd" size="small" /> {{ t('spots-new') }}
            </cdx-button>
            <cdx-button v-else-if="guide.kind === 'placing' && progress && progress.placed > 0" size="small" weight="quiet" @click="markRestAbsent">
              <cdx-icon :icon="cdxIconEyeClosed" size="small" /> {{ t('guide-rest-absent') }}
            </cdx-button>
          </div>

          <div class="mark__tools">
            <cdx-button
              v-tooltip="t('tool-closeup-tip')"
              :disabled="!activeSpot"
              :aria-pressed="ui.closeUp"
              :class="{ 'mark__tool--on': ui.closeUp }"
              @click="ui.closeUp = !ui.closeUp"
            >
              <cdx-icon :icon="cdxIconSearch" size="small" /> {{ t('tool-closeup') }}
            </cdx-button>
            <label v-if="ui.closeUp" class="mark__context" :title="t('tool-context')">
              <span class="mark__context-label">{{ t('tool-context') }}</span>
              <input v-model.number="prefs.context" type="range" min="1.3" max="14" step="0.1" :aria-label="t('tool-context')" />
            </label>
            <cdx-button
              v-tooltip="t('tool-labels')"
              :aria-label="t('tool-labels')"
              :aria-pressed="prefs.showLabels"
              :class="{ 'mark__tool--on': prefs.showLabels }"
              @click="prefs.showLabels = !prefs.showLabels"
            >
              <cdx-icon :icon="cdxIconTag" size="small" />
            </cdx-button>
            <cdx-button v-tooltip="t('tool-reset-tip')" @click="ui.closeUp = false; ui.resetViewsTick++">
              {{ t('tool-reset') }}
            </cdx-button>
            <cdx-toggle-button-group v-if="!ui.focusMid" v-model="tileSize" class="mark__sizes" :buttons="sizeButtons" />
            <cdx-button
              v-tooltip="t('tool-map')"
              :aria-label="t('tool-map')"
              :aria-pressed="prefs.showMap"
              :class="{ 'mark__tool--on': prefs.showMap }"
              @click="prefs.showMap = !prefs.showMap"
            >
              <cdx-icon :icon="cdxIconMap" size="small" />
            </cdx-button>
          </div>
        </div>

        <FocusView v-if="ui.focusMid" ref="focus" :files="files" :readonly="readonly" />
        <PhotoGrid v-else :files="files" :readonly="readonly" @remove-request="removing = $event" />
      </template>
    </main>

    <MapPanel v-if="prefs.showMap" class="mark__map" :readonly="readonly" />

    <cdx-dialog
      v-model:open="removeOpen"
      :title="t('remove-file-title')"
      :primary-action="{ label: t('remove-file-confirm'), actionType: 'destructive' }"
      :default-action="{ label: t('cancel') }"
      @primary="confirmRemove"
      @default="removing = null"
    >
      <p v-if="removing">{{ t('remove-file-text', fileName(removing.title), marksOnFile(removing.mid)) }}</p>
    </cdx-dialog>
  </div>
</template>

<style scoped>
.mark {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr) minmax(280px, 26vw);
  flex: 1 1 auto;
  min-height: 0;
}
.mark--nomap { grid-template-columns: 320px minmax(0, 1fr); }
.mark__spots { border-inline-end: 1px solid var(--border-color-subtle); }
.mark__map { border-inline-start: 1px solid var(--border-color-subtle); }
.mark__main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  min-height: 0;
  padding: 8px;
  background: var(--background-color-neutral-subtle);
  container-type: inline-size;
}

.mark__bar { flex: none; display: flex; align-items: center; gap: 6px 12px; flex-wrap: wrap; min-height: 32px; }
/* One line, always: its height must not depend on the text, or the photos would jump under the pointer. */
.mark__guide {
  flex: 1 1 100%;
  min-width: 0;
  min-height: 28px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.875rem;
  line-height: 1.4;
  color: var(--color-base);
}
.mark__guide-text { flex: 0 1 auto; min-width: 0; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mark__guide :deep(.cdx-button) { flex: none; white-space: nowrap; }
@container (min-width: 1040px) {
  .mark__guide { flex: 1 1 0; }
}
.mark__guide > :deep(.cdx-icon) { flex: none; color: var(--color-subtle); }
.mark__guide--done { color: var(--color-success); }
.mark__guide--done > :deep(.cdx-icon) { color: var(--color-success); }
.mark__guide-dot { flex: none; width: 12px; height: 12px; border-radius: 50%; box-shadow: 0 0 0 1px var(--border-color-base); }

/* Where the tools do not fit a line by themselves (a narrow column, longer words), they take two. */
.mark__tools { flex: 0 1 auto; min-width: 0; display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; margin-inline-start: auto; }
.mark__tools :deep(.cdx-button) { white-space: nowrap; }
.mark__tool--on { background-color: var(--background-color-progressive-subtle) !important; border-color: var(--border-color-progressive) !important; color: var(--color-progressive) !important; }
.mark__tool--on :deep(.cdx-icon) { color: var(--color-progressive); }
.mark__context { display: flex; align-items: center; gap: 6px; font-size: 0.75rem; color: var(--color-subtle); }
.mark__context input { width: 90px; accent-color: var(--color-progressive); }

.mark__blank {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-align: center;
  color: var(--color-subtle);
  padding: 24px;
}
.mark__blank h2 { margin: 0; font-size: 1.25rem; color: var(--color-base); }
.mark__blank p { margin: 0 0 8px; max-width: 46ch; line-height: 1.5; }
.mark__blank > :deep(.cdx-icon) { width: 40px; height: 40px; color: var(--color-subtle); }

@media (max-width: 1100px) {
  .mark, .mark--nomap { grid-template-columns: 280px minmax(0, 1fr); }
  .mark__map { grid-column: 1 / -1; height: 320px; border-inline-start: 0; border-top: 1px solid var(--border-color-subtle); }
  .mark { grid-template-rows: minmax(0, 1fr) auto; }
}
@media (max-width: 760px) {
  .mark, .mark--nomap { display: flex; flex-direction: column; overflow-y: auto; }
  /* Stacked: each part keeps its own height and the page scrolls. */
  .mark__main { flex: none; height: 70vh; order: 1; }
  .mark__spots { flex: none; order: 2; border-inline-end: 0; border-top: 1px solid var(--border-color-subtle); }
  .mark__map { order: 3; height: 340px; flex: none; }
  .mark__context-label { display: none; }
}
</style>
