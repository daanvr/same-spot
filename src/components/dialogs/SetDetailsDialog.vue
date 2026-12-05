<script setup lang="ts">
/** Title and description of the set, with a few facts about it. */
import { computed, ref, watch } from 'vue';
import { CdxDialog, CdxField, CdxIcon, CdxTextArea, CdxTextInput } from '@wikimedia/codex';
import { cdxIconLinkExternal } from '@wikimedia/codex-icons';
import { auth } from '@/api/auth';
import { wikiUrl } from '@/api/wikistore';
import { setDetails, store } from '@/stores/sets';
import { ui } from '@/stores/ui';
import { fmtDate, t } from '@/i18n';

const open = computed({
  get: () => ui.dialog === 'details',
  set: (v: boolean) => { if (!v && ui.dialog === 'details') ui.dialog = null; },
});

const title = ref('');
const description = ref('');
watch(open, (isOpen) => {
  if (!isOpen || !store.set) return;
  title.value = store.set.title;
  description.value = store.set.description ?? '';
});

const valid = computed(() => !!title.value.trim());
const page = computed(() => (store.remote && store.remote.owner === auth.username ? store.remote.pageTitle : ''));

function save() {
  if (!valid.value) return;
  setDetails(title.value, description.value);
  open.value = false;
}
</script>

<template>
  <cdx-dialog
    v-model:open="open"
    class="details"
    :title="t('details-title')"
    :use-close-button="true"
    :close-button-label="t('close')"
    :primary-action="{ label: t('details-save'), actionType: 'progressive', disabled: !valid }"
    :default-action="{ label: t('cancel') }"
    @primary="save"
    @default="open = false"
  >
    <template v-if="store.set">
      <cdx-field class="details__field">
        <template #label>{{ t('details-name') }}</template>
        <cdx-text-input v-model="title" maxlength="200" @keydown.enter="save" />
      </cdx-field>
      <cdx-field class="details__field" optional>
        <template #label>{{ t('details-description') }}</template>
        <cdx-text-area
          v-model="description"
          rows="4"
          maxlength="2000"
          :placeholder="t('details-description-placeholder')"
        />
        <template #help-text>{{ t('details-description-help') }}</template>
      </cdx-field>

      <dl class="details__facts">
        <dt>{{ t('details-contents') }}</dt>
        <dd>{{ t('home-set-counts', store.set.files.length, store.set.spots.length) }}</dd>
        <dt>{{ t('details-created') }}</dt>
        <dd>{{ fmtDate(store.set.created) }}</dd>
        <dt>{{ t('details-changed') }}</dt>
        <dd>{{ fmtDate(store.set.modified) }}</dd>
        <dt>{{ t('details-stored') }}</dt>
        <dd v-if="page">
          {{ t('details-stored-commons') }}
          <a :href="wikiUrl(page)" target="_blank" rel="noopener" class="details__link">
            {{ page }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
          </a>
        </dd>
        <dd v-else>{{ t('details-stored-local') }}</dd>
      </dl>
    </template>
  </cdx-dialog>
</template>

<style scoped>
.details__field { margin-top: 0; }
.details__field + .details__field { margin-top: 16px; }
.details__facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 4px 16px;
  margin: 20px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--border-color-subtle);
  font-size: 0.875rem;
}
.details__facts dt { color: var(--color-subtle); }
.details__facts dd { margin: 0; }
.details__link { overflow-wrap: anywhere; }
</style>
