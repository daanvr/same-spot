<script setup lang="ts">
/** The current set in other shapes: the complete file, a table, statements for Commons. */
import { computed, ref } from 'vue';
import { CdxDialog, CdxMessage, CdxTab, CdxTabs } from '@wikimedia/codex';
import { useToast } from '@/toast';
import { toCsv, toQuickStatements } from '@/lib/export';
import { copyText, downloadText, setFilename } from '@/lib/files';
import { store } from '@/stores/sets';
import { ui } from '@/stores/ui';
import { t } from '@/i18n';

type Format = 'json' | 'csv' | 'statements';

const toast = useToast();
const format = ref<Format>('json');

const open = computed({
  get: () => ui.dialog === 'export',
  set: (v: boolean) => { if (!v) ui.dialog = null; },
});

const text = computed(() => {
  const set = store.set;
  if (!open.value || !set) return '';
  if (format.value === 'csv') return toCsv(set);
  if (format.value === 'statements') return toQuickStatements(set);
  return JSON.stringify(set, null, 2);
});

const formats: { name: Format; label: string; help: string }[] = [
  { name: 'json', label: 'export-tab-json', help: 'export-json-help' },
  { name: 'csv', label: 'export-tab-csv', help: 'export-csv-help' },
  { name: 'statements', label: 'export-tab-statements', help: 'export-statements-help' },
];

async function copy() {
  if (await copyText(text.value)) toast.success(t('export-copied'));
  else toast.error(t('copy-failed'));
}

function download() {
  const set = store.set;
  if (!set) return;
  if (format.value === 'csv') downloadText(setFilename(set, 'csv'), text.value, 'text/csv');
  else if (format.value === 'statements') downloadText(setFilename(set, 'txt'), text.value, 'text/plain');
  else downloadText(setFilename(set), text.value);
}
</script>

<template>
  <cdx-dialog
    v-model:open="open"
    class="export-dialog"
    :title="t('export-title')"
    :use-close-button="true"
    :close-button-label="t('close')"
    :primary-action="{ label: t('export-download'), actionType: 'progressive', disabled: !text }"
    :default-action="{ label: t('export-copy'), disabled: !text }"
    @primary="download"
    @default="copy"
  >
    <cdx-tabs v-model:active="format">
      <cdx-tab v-for="f in formats" :key="f.name" :name="f.name" :label="t(f.label)">
        <p class="export__help">{{ t(f.help) }}</p>
        <cdx-message v-if="f.name === 'statements' && format === 'statements' && !text" type="notice" inline>
          {{ t('export-statements-none') }}
        </cdx-message>
        <cdx-message v-else-if="f.name === 'statements'" type="warning" inline>{{ t('export-statements-check') }}</cdx-message>
      </cdx-tab>
    </cdx-tabs>
    <textarea v-if="text" class="export__text" readonly rows="12" spellcheck="false" :aria-label="t('export-title')" :value="text" />
  </cdx-dialog>
</template>

<style scoped>
.export__help { margin: 12px 0 8px; color: var(--color-subtle); }
.export__text {
  display: block;
  width: 100%;
  margin-top: 12px;
  padding: 8px;
  border: 1px solid var(--border-color-base);
  border-radius: 2px;
  background: var(--background-color-neutral-subtle);
  color: var(--color-base);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.75rem;
  line-height: 1.5;
  white-space: pre;
  resize: vertical;
  tab-size: 4;
}
</style>

<style>
.cdx-dialog.export-dialog { max-width: min(92vw, 760px); }
</style>
