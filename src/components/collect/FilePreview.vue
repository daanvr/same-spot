<script setup lang="ts">
/** A larger look at one file, with who made it and under which licence. */
import { computed } from 'vue';
import { CdxDialog, CdxIcon } from '@wikimedia/codex';
import { cdxIconLinkExternal } from '@wikimedia/codex-icons';
import { fileName, filePageUrl, type CommonsFile } from '@/api/commons';
import { formatLatLon } from '@/lib/geo';
import { pickImage } from '@/lib/thumbs';
import { hasFile } from '@/stores/sets';
import { fmtNumber, t } from '@/i18n';

const props = defineProps<{ file: CommonsFile | null }>();
const emit = defineEmits<{ (e: 'close'): void; (e: 'toggle', file: CommonsFile): void }>();

const open = computed({
  get: () => !!props.file,
  set: (v: boolean) => { if (!v) emit('close'); },
});
const src = computed(() => (props.file ? pickImage(props.file, 960).url : ''));
const inSet = computed(() => !!props.file && hasFile(props.file.mid));

function toggle() {
  if (props.file) emit('toggle', props.file);
  emit('close');
}
</script>

<template>
  <cdx-dialog
    v-model:open="open"
    class="preview"
    :title="file ? fileName(file.title) : ''"
    :use-close-button="true"
    :close-button-label="t('close')"
    :primary-action="{ label: t(inSet ? 'collect-preview-remove' : 'collect-preview-add'), actionType: inSet ? 'destructive' : 'progressive' }"
    :default-action="{ label: t('close') }"
    @primary="toggle"
    @default="open = false"
  >
    <template v-if="file">
      <div class="preview__image">
        <img :src="src" :alt="file.description || fileName(file.title)" />
      </div>
      <p v-if="file.description" class="preview__description">{{ file.description }}</p>
      <dl class="preview__meta">
        <template v-if="file.artist">
          <dt>{{ t('file-author') }}</dt>
          <dd>{{ file.artist }}</dd>
        </template>
        <template v-if="file.license">
          <dt>{{ t('file-licence') }}</dt>
          <dd>{{ file.license }}</dd>
        </template>
        <template v-if="file.date">
          <dt>{{ t('file-date') }}</dt>
          <dd>{{ file.date }}</dd>
        </template>
        <dt>{{ t('file-size') }}</dt>
        <dd>{{ fmtNumber(file.width) }} × {{ fmtNumber(file.height) }} px</dd>
        <template v-if="file.camera">
          <dt>{{ t('file-camera-location') }}</dt>
          <dd>{{ formatLatLon(file.camera, 5) }}</dd>
        </template>
        <template v-if="file.object">
          <dt>{{ t('file-object-location') }}</dt>
          <dd>{{ formatLatLon(file.object, 5) }}</dd>
        </template>
      </dl>
      <a class="preview__link" :href="filePageUrl(file.title)" target="_blank" rel="noopener">
        {{ t('tile-open-commons') }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
      </a>
    </template>
  </cdx-dialog>
</template>

<style scoped>
.preview__image {
  display: flex;
  justify-content: center;
  background: var(--background-color-neutral);
  border-radius: 2px;
  overflow: hidden;
}
.preview__image img { display: block; max-width: 100%; max-height: 52vh; object-fit: contain; }
.preview__description { margin: 12px 0 0; }
.preview__meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 2px 16px; margin: 12px 0; font-size: 0.875rem; }
.preview__meta dt { color: var(--color-subtle); }
.preview__meta dd { margin: 0; overflow-wrap: anywhere; }
.preview__link { display: inline-flex; align-items: center; gap: 4px; }
</style>

<style>
/* The dialog is teleported to <body>, so its width cannot be set from scoped styles. */
.cdx-dialog.preview { max-width: min(92vw, 760px); }
</style>
