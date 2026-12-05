<script setup lang="ts">
/**
 * What was decided about the item in other shapes: statements for
 * QuickStatements, a table, and everything as JSON.
 */
import { computed, ref } from 'vue';
import { CdxCheckbox, CdxDialog, CdxIcon, CdxMessage, CdxTab, CdxTabs } from '@wikimedia/codex';
import { cdxIconLinkExternal } from '@wikimedia/codex-icons';
import { useToast } from '@/toast';
import { toCsv, toJson, toQuickStatements, type ExportFile } from '@/lib/export';
import { copyText, downloadText, exportFilename } from '@/lib/files';
import { ui } from '@/stores/ui';
import { counts, work } from '@/stores/work';
import { fmtNumber, t } from '@/i18n';

type Format = 'statements' | 'csv' | 'json';

const QUICKSTATEMENTS = 'https://quickstatements.toolforge.org/#/batch';

const toast = useToast();
const format = ref<Format>('statements');
/** Also the areas that were saved to Commons from here. */
const includeSaved = ref(false);

const open = computed({
  get: () => ui.dialog === 'export',
  set: (v: boolean) => { if (!v) ui.dialog = null; },
});

const item = computed(() => ({ id: work.id, label: work.label || work.id }));

/** Every photo that was decided about, by name: the same work always gives the same file. */
const files = computed<ExportFile[]>(() => Object.entries(work.files)
  .map(([mid, d]) => ({ mid, ...d }))
  .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true })));

const text = computed(() => {
  if (!open.value || !work.id) return '';
  if (format.value === 'csv') return files.value.length ? toCsv(item.value, files.value) : '';
  if (format.value === 'json') return files.value.length ? toJson(item.value, files.value) : '';
  return toQuickStatements(item.value, files.value, includeSaved.value);
});

const formats: { name: Format; label: string; help: string }[] = [
  { name: 'statements', label: 'export-tab-statements', help: 'export-statements-help' },
  { name: 'csv', label: 'export-tab-csv', help: 'export-csv-help' },
  { name: 'json', label: 'export-tab-json', help: 'export-json-help' },
];

async function copy() {
  if (await copyText(text.value)) toast.success(t('export-copied'));
  else toast.error(t('copy-failed'));
}

function download() {
  if (!text.value) return;
  if (format.value === 'csv') downloadText(exportFilename(item.value, 'csv'), text.value, 'text/csv');
  else if (format.value === 'statements') downloadText(exportFilename(item.value, 'txt'), text.value, 'text/plain');
  else downloadText(exportFilename(item.value, 'json'), text.value);
}
</script>

<template>
  <cdx-dialog
    v-model:open="open"
    class="export-dialog"
    :title="t('export-title')"
    :subtitle="item.label"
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
        <template v-if="f.name === 'statements'">
          <cdx-checkbox v-if="counts.saved" v-model="includeSaved" class="export__check">
            {{ t('export-include-saved', fmtNumber(counts.saved)) }}
          </cdx-checkbox>
          <cdx-message v-if="format === 'statements' && !text" type="notice" inline>{{ t('export-statements-none') }}</cdx-message>
          <p v-else class="export__where">
            <a :href="QUICKSTATEMENTS" target="_blank" rel="noopener">{{ t('export-open-quickstatements') }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" /></a>
          </p>
        </template>
      </cdx-tab>
    </cdx-tabs>
    <textarea v-if="text" class="export__text" readonly rows="12" spellcheck="false" :aria-label="t('export-title')" :value="text" />
  </cdx-dialog>
</template>

<style scoped>
.export__help { margin: 12px 0 8px; color: var(--color-subtle); }
.export__check { margin-bottom: 8px; }
.export__where { margin: 0 0 4px; font-size: 0.875rem; }
.export__where a { display: inline-flex; align-items: center; gap: 4px; text-decoration: none; }
.export__where a:hover { text-decoration: underline; }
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
