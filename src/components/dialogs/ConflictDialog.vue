<script setup lang="ts">
/**
 * The page on Commons has a version this browser has not seen. Nothing is
 * merged or overwritten without the user saying which one to keep.
 */
import { computed } from 'vue';
import { CdxButton, CdxDialog, CdxIcon } from '@wikimedia/codex';
import { useToast } from '@/toast';
import { cdxIconDownload, cdxIconLinkExternal } from '@wikimedia/codex-icons';
import { wikiUrl } from '@/api/wikistore';
import { downloadSet } from '@/lib/files';
import { store } from '@/stores/sets';
import { saveToCommons, sync, takeRemoteVersion } from '@/stores/sync';
import { fmtDate, t } from '@/i18n';

const toast = useToast();
const conflict = computed(() => sync.conflict);
const open = computed({
  get: () => !!sync.conflict,
  set: (v: boolean) => { if (!v) sync.conflict = null; },
});

async function keepMine() {
  const result = await saveToCommons(true);
  if (result === 'saved') toast.success(t('save-commons-done'));
  else if (result === 'error') toast.error(t('save-commons-failed', sync.error));
}

async function takeTheirs() {
  if (await takeRemoteVersion()) toast.success(t('conflict-took-theirs'));
  else toast.error(t('save-commons-failed', sync.error));
}
</script>

<template>
  <cdx-dialog v-model:open="open" class="conflict" :title="t('conflict-title')">
    <template v-if="conflict">
      <p>{{ t('conflict-text') }}</p>
      <dl class="conflict__versions">
        <dt>{{ t('conflict-theirs') }}</dt>
        <dd>
          <a :href="wikiUrl(conflict.pageTitle)" target="_blank" rel="noopener" class="conflict__link">
            {{ conflict.pageTitle }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
          </a>
          <div v-if="conflict.timestamp">
            {{ conflict.user ? t('conflict-saved-by', fmtDate(conflict.timestamp), conflict.user) : fmtDate(conflict.timestamp) }}
          </div>
        </dd>
        <dt>{{ t('conflict-mine') }}</dt>
        <dd v-if="store.set">{{ t('conflict-changed', fmtDate(store.set.modified)) }}</dd>
      </dl>
      <p class="conflict__note">{{ t('conflict-note') }}</p>
    </template>

    <template #footer>
      <div class="conflict__actions">
        <cdx-button action="progressive" weight="primary" :disabled="sync.busy" @click="keepMine">{{ t('conflict-keep-mine') }}</cdx-button>
        <cdx-button :disabled="sync.busy" @click="takeTheirs">{{ t('conflict-take-theirs') }}</cdx-button>
        <cdx-button weight="quiet" :disabled="sync.busy" @click="open = false">{{ t('cancel') }}</cdx-button>
        <span class="conflict__spacer" />
        <cdx-button v-if="store.set" weight="quiet" @click="downloadSet(store.set)">
          <cdx-icon :icon="cdxIconDownload" /> {{ t('conflict-download') }}
        </cdx-button>
      </div>
    </template>
  </cdx-dialog>
</template>

<style scoped>
.conflict__versions { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 16px; margin: 12px 0; }
.conflict__versions dt { font-weight: 700; }
.conflict__versions dd { margin: 0; }
.conflict__link { overflow-wrap: anywhere; }
.conflict__link :deep(.cdx-icon) { vertical-align: baseline; }
.conflict__note { color: var(--color-subtle); }
.conflict__actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.conflict__spacer { flex: 1 1 auto; }
</style>
