<script setup lang="ts">
/**
 * The start: say which thing you are going to point out in photos. By its
 * name, by where it is on the map, or from a category; and, for items that
 * were worked on in this browser before, a way back to them.
 */
import { computed, defineAsyncComponent, ref } from 'vue';
import { CdxButton, CdxIcon, CdxProgressIndicator } from '@wikimedia/codex';
import { cdxIconFolderPlaceholder, cdxIconLogoWikidata, cdxIconMapPin, cdxIconTrash } from '@wikimedia/codex-icons';
import WikidataLookup from './WikidataLookup.vue';
import CategoryStart from './CategoryStart.vue';
import type { ItemSuggestion } from '@/api/wikidata';
import { recent, removeWork, type WorkSummary } from '@/stores/work';
import { go, itemPath } from '@/router';
import { fmtNumber, t } from '@/i18n';

// The map (and Leaflet with it) is only loaded when it is asked for.
const ItemMap = defineAsyncComponent({ loader: () => import('./ItemMap.vue'), loadingComponent: CdxProgressIndicator, delay: 150 });

type Way = 'name' | 'map' | 'category';
const way = ref<Way>('name');

const open = (id: string) => go(itemPath(id));
const onSelect = (item: ItemSuggestion) => open(item.id);

const summary = (s: WorkSummary) => [
  s.toSave ? t('start-recent-to-save', s.toSave) : '',
  s.saved ? t('start-recent-saved', fmtNumber(s.saved)) : '',
  s.none ? t('start-recent-none', fmtNumber(s.none)) : '',
].filter(Boolean).join(' · ');

const list = computed(() => recent.list);
const removing = ref<string | null>(null);
function remove(s: WorkSummary) {
  // What is not saved yet is lost with it: ask first, in place.
  if (s.toSave && removing.value !== s.id) {
    removing.value = s.id;
    return;
  }
  removeWork(s.id);
  removing.value = null;
}
</script>

<template>
  <main class="start">
    <section class="start__hero">
      <h1 class="start__title">{{ t('start-title') }}</h1>
      <p class="start__lead">{{ t('start-lead') }}</p>

      <div class="start__ways" role="tablist" :aria-label="t('start-ways')">
        <button type="button" role="tab" class="start__way" :class="{ 'start__way--on': way === 'name' }" :aria-selected="way === 'name'" @click="way = 'name'">
          <cdx-icon :icon="cdxIconLogoWikidata" size="small" /> {{ t('start-way-name') }}
        </button>
        <button type="button" role="tab" class="start__way" :class="{ 'start__way--on': way === 'map' }" :aria-selected="way === 'map'" @click="way = 'map'">
          <cdx-icon :icon="cdxIconMapPin" size="small" /> {{ t('start-way-map') }}
        </button>
        <button type="button" role="tab" class="start__way" :class="{ 'start__way--on': way === 'category' }" :aria-selected="way === 'category'" @click="way = 'category'">
          <cdx-icon :icon="cdxIconFolderPlaceholder" size="small" /> {{ t('start-way-category') }}
        </button>
      </div>

      <div v-if="way === 'name'" class="start__panel" role="tabpanel">
        <WikidataLookup :placeholder="t('start-search-placeholder')" :aria-label="t('start-search-placeholder')" @select="onSelect" />
        <p class="start__hint">{{ t('start-search-hint') }}</p>
      </div>
      <div v-else-if="way === 'map'" class="start__panel start__panel--map" role="tabpanel">
        <ItemMap @open="open" />
      </div>
      <div v-else class="start__panel" role="tabpanel">
        <CategoryStart @open="open" />
      </div>
    </section>

    <section v-if="list.length" class="start__recent" :aria-label="t('start-recent')">
      <h2>{{ t('start-recent') }}</h2>
      <ul>
        <li v-for="s in list" :key="s.id" class="start__card">
          <a class="start__card-main" :href="`#/${itemPath(s.id)}`" @click.prevent="open(s.id)">
            <strong class="start__card-label">{{ s.label }}</strong>
            <span class="start__card-id">{{ s.id }}</span>
            <span v-if="s.description" class="start__card-desc">{{ s.description }}</span>
            <span class="start__card-counts">{{ summary(s) || t('start-recent-empty') }}</span>
          </a>
          <cdx-button
            v-tooltip="removing === s.id ? t('start-recent-remove-sure', s.toSave) : t('start-recent-remove')"
            weight="quiet"
            :action="removing === s.id ? 'destructive' : 'default'"
            :aria-label="removing === s.id ? t('start-recent-remove-sure', s.toSave) : t('start-recent-remove-named', s.label)"
            @click="remove(s)"
            @blur="removing === s.id && (removing = null)"
          >
            <cdx-icon :icon="cdxIconTrash" />
            <span v-if="removing === s.id" class="start__sure">{{ t('start-recent-remove-confirm') }}</span>
          </cdx-button>
        </li>
      </ul>
    </section>

    <section class="start__how" :aria-label="t('start-how')">
      <h2>{{ t('start-how') }}</h2>
      <ol>
        <li><strong>{{ t('start-how-1-title') }}</strong> {{ t('start-how-1') }}</li>
        <li><strong>{{ t('start-how-2-title') }}</strong> {{ t('start-how-2') }}</li>
        <li><strong>{{ t('start-how-3-title') }}</strong> {{ t('start-how-3') }}</li>
      </ol>
    </section>
  </main>
</template>

<style scoped>
.start { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 24px 16px 48px; }
.start > section { max-width: 880px; margin: 0 auto 32px; }
.start__title { margin: 8px 0 8px; font-size: 1.75rem; letter-spacing: -0.01em; }
.start__lead { margin: 0 0 20px; max-width: 46rem; font-size: 1rem; color: var(--color-base); }

.start__ways { display: flex; flex-wrap: wrap; gap: 4px; border-bottom: 1px solid var(--border-color-subtle); }
.start__way {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: -1px;
  padding: 8px 14px;
  border: 0;
  border-bottom: 3px solid transparent;
  background: none;
  color: var(--color-base);
  font: inherit;
  font-weight: 700;
  cursor: pointer;
}
.start__way:hover { color: var(--color-progressive); }
.start__way--on { color: var(--color-progressive); border-bottom-color: var(--color-progressive); }
.start__way :deep(.cdx-icon) { color: inherit; }
.start__panel { padding-top: 16px; max-width: 40rem; }
.start__panel--map { max-width: none; }
.start__hint { margin: 8px 0 0; color: var(--color-subtle); font-size: 0.8125rem; }

.start h2 { margin: 0 0 10px; font-size: 1.0625rem; }
.start__recent ul { margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 10px; }
.start__card {
  display: flex;
  align-items: flex-start;
  gap: 2px;
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
  background: var(--background-color-base);
}
.start__card:hover { border-color: var(--border-color-progressive); }
.start__card-main {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, max-content) auto;
  justify-content: start;
  gap: 0 8px;
  padding: 10px 12px;
  color: var(--color-base);
  text-decoration: none;
}
.start__card-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--color-progressive); }
.start__card-id { color: var(--color-subtle); font-size: 0.8125rem; }
.start__card-desc, .start__card-counts { grid-column: 1 / -1; font-size: 0.8125rem; }
.start__card-desc { color: var(--color-subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.start__sure { margin-inline-start: 4px; }

.start__how ol { margin: 0; padding-inline-start: 1.25rem; display: grid; gap: 6px; max-width: 46rem; color: var(--color-base); }
</style>
