<script setup lang="ts">
/**
 * Starting from a category: which thing are its photos of? The Wikidata item
 * the category belongs to says so, and so do the "depicts" statements its
 * photos already have. Whichever item is chosen, the category is then one of
 * the places photos are looked for.
 */
import { onBeforeUnmount, reactive, ref, watch } from 'vue';
import { CdxLookup, CdxProgressBar, type MenuItemData } from '@wikimedia/codex';
import WikidataLookup from './WikidataLookup.vue';
import { categoryFiles, categoryItem, suggestCategories } from '@/api/commons';
import { ApiError } from '@/api/http';
import { readFileData, type FileData } from '@/api/sdc';
import { getItems, topicOf, type ItemDetails, type ItemSuggestion } from '@/api/wikidata';
import { wantCategory } from '@/stores/finder';
import { fmtNumber, locale, t } from '@/i18n';

const emit = defineEmits<{ (e: 'open', id: string): void }>();

/** At most this many items are offered from what the photos say. */
const OFFERED = 8;

interface Option {
  id: string;
  label: string;
  description?: string;
  /** How many of the photos looked at say they show it. */
  photos: number;
}

// ---- Choosing the category ----------------------------------------------------------------------------------
const selected = ref<string | null>(null);
const input = ref('');
const menu = ref<MenuItemData[]>([]);
const lookupFailed = ref(false);
let timer: number | undefined;
let lookupAbort: AbortController | null = null;

const bare = (title: string) => title.replace(/^Category:/, '');

function onInput(value: string | number) {
  const text = String(value);
  clearTimeout(timer);
  lookupAbort?.abort();
  lookupFailed.value = false;
  if (!text.trim()) {
    menu.value = [];
    return;
  }
  if (selected.value && bare(selected.value) === text) return; // still showing what was chosen
  timer = window.setTimeout(async () => {
    const { signal } = (lookupAbort = new AbortController());
    try {
      const found = await suggestCategories(bare(text.trim()), { signal });
      if (signal.aborted) return;
      menu.value = found.filter((c) => !c.missing).map((c) => ({
        value: c.title,
        label: bare(c.title),
        supportingText: t('category-files', c.files),
      }));
    } catch (err) {
      if (signal.aborted || (err as Error)?.name === 'AbortError') return;
      lookupFailed.value = true;
      menu.value = [];
    }
  }, 160);
}

// ---- What the category's photos are of ----------------------------------------------------------------------
const state = reactive({
  category: '',
  busy: false,
  /** Why it could not be looked at: 'network', or the server's words. */
  error: '',
  /** The item the category is about. */
  topic: null as Option | null,
  /** What its photos say they show, the most often first. */
  shown: [] as Option[],
  /** How many photos were looked at. */
  looked: 0,
});
let controller: AbortController | null = null;

async function inspect(title: string) {
  controller?.abort();
  const { signal } = (controller = new AbortController());
  Object.assign(state, { category: title, busy: true, error: '', topic: null, shown: [], looked: 0 });
  try {
    const [linked, page] = await Promise.all([categoryItem(title, { signal }), categoryFiles(title, undefined, { signal })]);
    const topic = linked ? await topicOf(linked, { signal }) : null;
    const mids = page.files.filter((f) => f.supported).map((f) => f.mid);
    const data = mids.length ? await readFileData(mids, { signal }) : new Map<string, FileData>();
    const tally = new Map<string, number>();
    for (const d of data.values()) {
      for (const id of new Set(d.depicts.map((x) => x.item))) tally.set(id, (tally.get(id) ?? 0) + 1);
    }
    const top = [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, OFFERED);
    const ids = [...new Set([...(topic ? [topic] : []), ...top.map(([id]) => id)])];
    const details = ids.length ? await getItems(ids, locale.value, { signal }) : new Map<string, ItemDetails>();
    if (signal.aborted) return;
    const option = (id: string, photos: number): Option | null => {
      const d = details.get(id);
      return d ? { id: d.id, label: d.label, ...(d.description ? { description: d.description } : {}), photos } : null;
    };
    state.topic = topic ? option(topic, tally.get(topic) ?? 0) : null;
    state.shown = top
      .map(([id, n]) => option(id, n))
      .filter((o): o is Option => !!o && o.id !== state.topic?.id);
    state.looked = mids.length;
  } catch (err) {
    if (signal.aborted || (err as Error)?.name === 'AbortError') return;
    state.error = err instanceof ApiError && err.code === 'network' ? 'network' : (err as Error)?.message || 'error';
  } finally {
    if (!signal.aborted) state.busy = false;
  }
}

watch(selected, (title) => { if (title) void inspect(title); });
// The names in the other language.
watch(locale, () => { if (state.category && !state.busy) void inspect(state.category); });

function choose(id: string) {
  if (state.category) wantCategory(id, state.category);
  emit('open', id);
}
const chooseOther = (item: ItemSuggestion) => choose(item.id);

onBeforeUnmount(() => {
  clearTimeout(timer);
  lookupAbort?.abort();
  controller?.abort();
});
</script>

<template>
  <div class="cats">
    <cdx-lookup
      v-model:selected="selected"
      v-model:input-value="input"
      class="cats__lookup"
      :menu-items="menu"
      :menu-config="{ visibleItemLimit: 7 }"
      :placeholder="t('catstart-placeholder')"
      :aria-label="t('catstart-placeholder')"
      @update:input-value="onInput"
    >
      <template #no-results>
        {{ lookupFailed ? t('lookup-failed') : t('lookup-no-results') }}
      </template>
    </cdx-lookup>
    <p v-if="!state.category" class="cats__hint">{{ t('catstart-hint') }}</p>

    <div v-else class="cats__found" aria-live="polite">
      <template v-if="state.busy">
        <cdx-progress-bar inline :aria-label="t('catstart-busy')" />
        <p class="cats__hint">{{ t('catstart-busy') }}</p>
      </template>
      <p v-else-if="state.error" class="cats__hint cats__hint--warn">
        {{ t('catstart-failed', state.error === 'network' ? t('error-network') : state.error) }}
        <button type="button" class="cats__link" @click="inspect(state.category)">{{ t('retry') }}</button>
      </p>
      <template v-else>
        <section v-if="state.topic" class="cats__group">
          <h3>{{ t('catstart-topic') }}</h3>
          <button type="button" class="cats__row" @click="choose(state.topic.id)">
            <span class="cats__label">{{ state.topic.label }}</span>
            <span class="cats__id">{{ state.topic.id }}</span>
            <span v-if="state.topic.description" class="cats__desc">{{ state.topic.description }}</span>
            <span v-if="state.topic.photos" class="cats__n">{{ t('catstart-photos', state.topic.photos) }}</span>
          </button>
        </section>

        <section v-if="state.shown.length" class="cats__group">
          <h3>{{ t('catstart-shown', fmtNumber(state.looked)) }}</h3>
          <ul>
            <li v-for="o in state.shown" :key="o.id">
              <button type="button" class="cats__row" @click="choose(o.id)">
                <span class="cats__label">{{ o.label }}</span>
                <span class="cats__id">{{ o.id }}</span>
                <span v-if="o.description" class="cats__desc">{{ o.description }}</span>
                <span class="cats__n">{{ t('catstart-photos', o.photos) }}</span>
              </button>
            </li>
          </ul>
        </section>

        <p v-if="!state.topic && !state.shown.length" class="cats__hint">{{ t('catstart-nothing', fmtNumber(state.looked)) }}</p>

        <section class="cats__group">
          <h3>{{ t('catstart-other') }}</h3>
          <WikidataLookup clear-on-select @select="chooseOther" />
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.cats__lookup { width: 100%; }
.cats__hint { margin: 8px 0 0; color: var(--color-subtle); font-size: 0.8125rem; }
.cats__hint--warn { color: var(--color-warning, #886425); }
.cats__found { margin-top: 12px; }
.cats__group { margin-top: 14px; }
.cats__group h3 { margin: 0 0 6px; font-size: 0.9375rem; }
.cats__group ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.cats__row {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, max-content) auto minmax(0, 1fr);
  align-items: baseline;
  gap: 0 8px;
  padding: 7px 10px;
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
  background: var(--background-color-base);
  color: var(--color-base);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.cats__row:hover { border-color: var(--border-color-progressive); background: var(--background-color-progressive-subtle); }
.cats__label { font-weight: 700; color: var(--color-progressive); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cats__id { color: var(--color-subtle); font-size: 0.8125rem; }
.cats__n { justify-self: end; color: var(--color-subtle); font-size: 0.8125rem; white-space: nowrap; }
.cats__desc { grid-column: 1 / -1; grid-row: 2; color: var(--color-subtle); font-size: 0.8125rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cats__link { padding: 0; border: 0; background: none; color: var(--color-progressive); font: inherit; cursor: pointer; text-decoration: underline; }
</style>
