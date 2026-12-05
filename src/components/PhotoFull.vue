<script setup lang="ts">
/**
 * One photo filling the window: the same photo as in the list, with the same
 * gestures and keys, and room to be precise. Space or Esc goes back.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { CdxButton, CdxIcon } from '@wikimedia/codex';
import {
  cdxIconBlock, cdxIconClear, cdxIconExitFullscreen, cdxIconImageLayoutFrameless, cdxIconLinkExternal, cdxIconNext, cdxIconPrevious,
} from '@wikimedia/codex-icons';
import PhotoCanvas from './PhotoCanvas.vue';
import { fileName, filePageUrl } from '@/api/commons';
import type { Region } from '@/lib/region';
import type { Shown } from '@/stores/finder';
import { work } from '@/stores/work';
import { allReasons } from '@/reasons';
import { t } from '@/i18n';

defineProps<{
  tile: {
    item: Shown;
    region: Region | null;
    none: boolean;
    saved: boolean;
    others: Region[];
    kind: string;
  };
  /** Which photo of the list this is, counted from one, and how many there are. */
  at: number;
  of: number;
}>();

const emit = defineEmits<{
  (e: 'region', region: Region): void;
  (e: 'whole'): void;
  (e: 'none'): void;
  (e: 'clear'): void;
  (e: 'step', by: 1 | -1): void;
  (e: 'close'): void;
}>();

const root = ref<HTMLElement | null>(null);
let before: HTMLElement | null = null;

onMounted(() => {
  before = document.activeElement as HTMLElement | null;
  // The keys are for the photo, not for whichever button was pressed last.
  root.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => before?.focus?.({ preventScroll: true }));
</script>

<template>
  <Teleport to="body">
    <div ref="root" class="full" role="dialog" aria-modal="true" :aria-label="t('full-aria', fileName(tile.item.file.title))" tabindex="-1">
      <header class="full__bar">
        <div class="full__what">
          <strong class="full__item">{{ work.label || work.id }}</strong>
          <a class="full__file" :href="filePageUrl(tile.item.file.title)" target="_blank" rel="noopener" :title="t('act-page')">
            <span class="full__file-name">{{ fileName(tile.item.file.title) }}</span>
            <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
          </a>
          <span class="full__why">{{ allReasons(tile.item.candidate) }}</span>
        </div>
        <div class="full__acts">
          <span class="full__count" :aria-label="t('full-position', at, of)">{{ at }} / {{ of }}</span>
          <cdx-button v-tooltip="t('act-previous-key')" weight="quiet" :aria-label="t('act-previous')" :disabled="at <= 1" @click="emit('step', -1)">
            <cdx-icon :icon="cdxIconPrevious" />
          </cdx-button>
          <cdx-button v-tooltip="t('act-next-key')" weight="quiet" :aria-label="t('act-next')" :disabled="at >= of" @click="emit('step', 1)">
            <cdx-icon :icon="cdxIconNext" />
          </cdx-button>
          <cdx-button
            v-tooltip="t('act-whole-key')"
            class="full__decide"
            :class="{ 'full__decide--on': tile.kind === 'whole' }"
            :aria-label="t('act-whole')"
            @click="emit('whole')"
          >
            <cdx-icon :icon="cdxIconImageLayoutFrameless" /> <span class="full__label">{{ t('act-whole') }}</span>
          </cdx-button>
          <cdx-button
            v-tooltip="t('act-none-key')"
            class="full__decide"
            :class="{ 'full__decide--on': tile.none }"
            :aria-label="t('act-none')"
            @click="emit('none')"
          >
            <cdx-icon :icon="cdxIconBlock" /> <span class="full__label">{{ t('act-none') }}</span>
          </cdx-button>
          <cdx-button
            v-tooltip="t('act-clear-key')"
            weight="quiet"
            :aria-label="t('act-clear')"
            :disabled="!tile.region && !tile.none"
            @click="emit('clear')"
          >
            <cdx-icon :icon="cdxIconClear" />
          </cdx-button>
          <cdx-button v-tooltip="t('act-close-full')" weight="quiet" :aria-label="t('act-close-full')" @click="emit('close')">
            <cdx-icon :icon="cdxIconExitFullscreen" />
          </cdx-button>
        </div>
      </header>
      <div class="full__photo">
        <PhotoCanvas
          :key="tile.item.mid"
          :file="tile.item.file"
          :region="tile.region"
          :none="tile.none"
          :saved="tile.saved"
          :others="tile.others"
          active
          allow-original
          readout
          wheel="zoom"
          @update:region="emit('region', $event)"
        />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.full {
  position: fixed;
  inset: 0;
  z-index: 300;
  display: flex;
  flex-direction: column;
  background: #101113;
  color: #eaecf0;
  outline: none;
}
.full__bar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 16px;
  padding: 4px 8px 4px 12px;
  background: #202122;
}
.full__what { flex: 1 1 240px; min-width: 0; display: flex; align-items: baseline; gap: 12px; white-space: nowrap; overflow: hidden; }
.full__item { flex: 0 1 auto; min-width: 3rem; overflow: hidden; text-overflow: ellipsis; }
.full__file { flex: 0 2 auto; min-width: 3rem; display: inline-flex; align-items: baseline; gap: 4px; color: #a8c7ff; text-decoration: none; overflow: hidden; }
.full__file:hover { color: #cfe0ff; text-decoration: underline; }
.full__file-name { overflow: hidden; text-overflow: ellipsis; }
.full__file :deep(.cdx-icon) { flex: none; color: inherit; }
.full__why { flex: 0 4 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: #a2a9b1; font-size: 0.8125rem; }
.full__acts { flex: none; display: flex; align-items: center; gap: 4px; margin-inline-start: auto; }
.full__count { padding: 0 6px; color: #a2a9b1; font-variant-numeric: tabular-nums; font-size: 0.8125rem; white-space: nowrap; }
.full__photo { flex: 1 1 auto; min-height: 0; }

/* The bar is dark in both themes. */
.full__bar :deep(.cdx-button) { color: #eaecf0; background-color: transparent; border-color: #54595d; }
.full__bar :deep(.cdx-button--weight-quiet) { border-color: transparent; }
.full__bar :deep(.cdx-button:hover:not(:disabled)) { background-color: rgba(255, 255, 255, 0.12); }
.full__bar :deep(.cdx-button:disabled) { color: #72777d; }
.full__bar :deep(.cdx-button .cdx-icon) { color: inherit; }
.full__decide--on { background-color: rgba(255, 204, 51, 0.24) !important; border-color: #ffcc33 !important; }

@media (max-width: 720px) {
  .full__label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .full__why { display: none; }
}
</style>
