<script setup lang="ts">
/** A photo in the grid: a slim header with its status for the active spot, and the viewer. */
import { computed, ref } from 'vue';
import { CdxButton, CdxIcon, CdxMenuButton, type MenuButtonItemData } from '@wikimedia/codex';
import {
  cdxIconAlert, cdxIconCheck, cdxIconEllipsis, cdxIconEyeClosed, cdxIconFullscreen,
} from '@wikimedia/codex-icons';
import ImageViewport from './ImageViewport.vue';
import { markStatus, type FileRef } from '@/lib/model';
import { fileName, filePageUrl } from '@/api/commons';
import { getSpot, marksOnFile, removeFile, setMark, store } from '@/stores/sets';
import { ui } from '@/stores/ui';
import { t } from '@/i18n';

const props = defineProps<{ file: FileRef; index: number; readonly?: boolean }>();
const emit = defineEmits<{ (e: 'remove-request', file: FileRef): void }>();

const viewport = ref<InstanceType<typeof ImageViewport> | null>(null);
const activeSpot = computed(() => getSpot(ui.activeSpotId));
const status = computed(() => (activeSpot.value ? markStatus(activeSpot.value.marks[props.file.mid]) : null));
const warning = computed(() => store.fileStatus[props.file.mid]);
const name = computed(() => fileName(props.file.title));
const credit = computed(() => [props.file.artist, props.file.license].filter(Boolean).join(' · '));

const menuItems = computed<MenuButtonItemData[]>(() => [
  { value: 'commons', label: t('tile-open-commons') },
  { value: 'reset', label: t('tile-reset-zoom') },
  ...(props.readonly ? [] : [{ value: 'remove', label: t('tile-remove'), action: 'destructive' as const }]),
]);
const menuSelection = ref<string | null>(null);

function onMenu(value: unknown) {
  menuSelection.value = null;
  if (value === 'commons') window.open(filePageUrl(props.file.title), '_blank', 'noopener');
  else if (value === 'reset') viewport.value?.frame();
  else if (value === 'remove') {
    if (marksOnFile(props.file.mid) > 0) emit('remove-request', props.file);
    else removeFile(props.file.mid);
  }
}

function toggleAbsent() {
  const spot = activeSpot.value;
  if (!spot) return;
  setMark(spot.id, props.file.mid, status.value === 'absent' ? null : { absent: true });
}
</script>

<template>
  <article
    class="tile"
    :class="{
      'tile--todo': status === 'todo' && !readonly,
      'tile--absent': status === 'absent',
      'tile--linked': ui.hoverMid === file.mid,
    }"
    @pointerenter="ui.hoverMid = file.mid"
    @pointerleave="ui.hoverMid === file.mid && (ui.hoverMid = null)"
  >
    <header class="tile__head">
      <span class="tile__index">{{ index + 1 }}</span>
      <span class="tile__name" :title="credit ? `${name}\n${credit}` : name">{{ name }}</span>

      <span v-if="warning" class="tile__warn" :title="t(warning === 'missing' ? 'file-missing' : 'file-changed')">
        <cdx-icon :icon="cdxIconAlert" size="small" />
      </span>

      <span v-if="status === 'placed'" class="tile__state tile__state--placed" :title="t('tile-state-placed', activeSpot?.label ?? '')">
        <cdx-icon :icon="cdxIconCheck" size="x-small" />
      </span>
      <span v-else-if="status === 'absent'" class="tile__state tile__state--absent">{{ t('tile-state-absent') }}</span>

      <cdx-button
        v-if="activeSpot && !readonly && status !== 'placed'"
        v-tooltip="t(status === 'absent' ? 'tile-absent-undo' : 'tile-absent-set', activeSpot.label)"
        class="tile__btn"
        weight="quiet"
        size="small"
        :aria-label="t(status === 'absent' ? 'tile-absent-undo' : 'tile-absent-set', activeSpot.label)"
        :aria-pressed="status === 'absent'"
        @click="toggleAbsent"
      >
        <cdx-icon :icon="cdxIconEyeClosed" size="small" />
      </cdx-button>
      <cdx-button
        v-tooltip="t('tile-enlarge')"
        class="tile__btn"
        weight="quiet"
        size="small"
        :aria-label="t('tile-enlarge')"
        @click="ui.focusMid = file.mid"
      >
        <cdx-icon :icon="cdxIconFullscreen" size="small" />
      </cdx-button>
      <cdx-menu-button
        v-model:selected="menuSelection"
        class="tile__btn tile__menu"
        :menu-items="menuItems"
        :aria-label="t('tile-more')"
        @update:selected="onMenu"
      >
        <cdx-icon :icon="cdxIconEllipsis" size="small" />
      </cdx-menu-button>
    </header>
    <div class="tile__body">
      <ImageViewport ref="viewport" :file="file" :interactive="!readonly" />
      <div v-if="status === 'absent'" class="tile__veil" aria-hidden="true" />
    </div>
  </article>
</template>

<style scoped>
.tile {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--background-color-base);
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
  overflow: hidden;
  position: relative;
}
.tile--todo { border-color: var(--border-color-progressive); box-shadow: 0 0 0 1px var(--border-color-progressive); }
.tile--linked { border-color: var(--color-emphasized); box-shadow: 0 0 0 1px var(--color-emphasized); }

.tile__head {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 28px;
  padding: 0 2px 0 6px;
  font-size: 0.75rem;
  line-height: 1.3;
  color: var(--color-base);
  background: var(--background-color-neutral-subtle);
  border-bottom: 1px solid var(--border-color-subtle);
}
.tile__index {
  flex: none;
  min-width: 16px;
  color: var(--color-subtle);
  font-variant-numeric: tabular-nums;
}
.tile__name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tile__warn { flex: none; display: inline-flex; color: var(--color-warning); }
.tile__state {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 0 4px;
  border-radius: 2px;
  font-size: 0.6875rem;
  white-space: nowrap;
}
.tile__state--placed { color: var(--color-success); }
.tile__state--absent { color: var(--color-subtle); background: var(--background-color-interactive); }
.tile__btn { flex: none; }
.tile__head :deep(.cdx-button) { min-width: 24px; min-height: 24px; padding: 2px; }
.tile__menu :deep(.cdx-toggle-button) { min-width: 24px; min-height: 24px; padding: 2px; border-color: transparent; background: transparent; }

.tile__body { position: relative; flex: 1 1 auto; min-height: 0; }
.tile__veil {
  position: absolute;
  inset: 0;
  background: repeating-linear-gradient(135deg, rgba(0, 0, 0, 0.5) 0 10px, rgba(0, 0, 0, 0.38) 10px 20px);
  pointer-events: none;
}
</style>
