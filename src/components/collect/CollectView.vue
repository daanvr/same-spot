<script setup lang="ts">
/**
 * Step 1: find files on Commons and pick the ones to work with.
 *
 * Five ways in — what a file depicts (structured data), a category (with its
 * subcategories), an uploader, full-text search, or a pasted list — all
 * feeding the same result grid. The chosen files sit in the tray on the side.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import {
  CdxButton, CdxDialog, CdxIcon, CdxMessage, CdxProgressBar, CdxSearchInput, CdxTab, CdxTabs, CdxTextArea, CdxToggleSwitch,
  useToast, type MenuItemData,
} from '@wikimedia/codex';
import {
  cdxIconArrowNext, cdxIconArrowPrevious, cdxIconClose, cdxIconImageGallery, cdxIconLinkExternal, cdxIconLogoWikidata,
  cdxIconUserAvatar,
} from '@wikimedia/codex-icons';
import WikidataLookup from '../WikidataLookup.vue';
import RemoteLookup from '../RemoteLookup.vue';
import ResultGrid from './ResultGrid.vue';
import FilePreview from './FilePreview.vue';
import { auth } from '@/api/auth';
import {
  categoryDetails, categoryFiles, deepCategoryFiles, depictsFiles, fileName, lookupFiles, parseFileReference, searchFiles,
  suggestCategories, suggestUsers, toFileRef, userFiles, type CategoryDetails, type CommonsFile, type FilePage,
} from '@/api/commons';
import { ApiError, type Params, type RequestOptions } from '@/api/http';
import { getItems, itemUrl, type ItemDetails } from '@/api/wikidata';
import { wikiUrl } from '@/api/wikistore';
import { config } from '@/config';
import type { FileRef } from '@/lib/model';
import { addFiles, hasFile, marksOnFile, moveFile, removeFile, renameSet, store } from '@/stores/sets';
import { go, setPath } from '@/router';
import { everyLocale, fmtNumber, locale, t } from '@/i18n';

type TabName = 'depicts' | 'category' | 'user' | 'search' | 'list';
type Loader = (cont: Params | undefined, opts: RequestOptions) => Promise<FilePage>;

const toast = useToast();
const set = computed(() => store.set!);
const files = computed(() => set.value.files);
const tab = ref<TabName>('depicts');

const describe = (err: unknown) =>
  (err instanceof ApiError && err.code === 'network' ? t('error-network') : (err as Error)?.message || t('error-unknown'));

// ---- Results: one list per source, so switching tabs keeps what was found ------------------------
function createResults() {
  const state = reactive({
    key: '',
    files: [] as CommonsFile[],
    next: undefined as Params | undefined,
    total: undefined as number | undefined,
    /** Files left out because they are not images (audio, video, documents). */
    skipped: 0,
    loading: false,
    error: '',
    loaded: false,
  });
  let loader: Loader | null = null;
  let controller: AbortController | null = null;

  async function load(reset: boolean) {
    if (!loader) return;
    controller?.abort();
    const ctl = (controller = new AbortController());
    state.loading = true;
    state.error = '';
    try {
      const page = await loader(reset ? undefined : state.next, { signal: ctl.signal });
      if (ctl.signal.aborted) return;
      const usable = page.files.filter((f) => f.supported);
      const known = new Set(reset ? [] : state.files.map((f) => f.mid));
      const fresh = usable.filter((f) => !known.has(f.mid));
      state.files = reset ? fresh : [...state.files, ...fresh];
      state.skipped = (reset ? 0 : state.skipped) + (page.skipped ?? 0) + (page.files.length - usable.length);
      state.next = page.next;
      if (page.total !== undefined) state.total = page.total;
      state.loaded = true;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      state.error = describe(err);
    } finally {
      if (controller === ctl) state.loading = false;
    }
  }

  return {
    state,
    run(key: string, next: Loader, total?: number) {
      loader = next;
      Object.assign(state, { key, files: [], next: undefined, total, skipped: 0, loaded: false });
      return load(true);
    },
    more: () => (state.next && !state.loading ? load(false) : undefined),
    retry: () => load(!state.loaded),
    clear() {
      controller?.abort();
      loader = null;
      Object.assign(state, { key: '', files: [], next: undefined, total: undefined, skipped: 0, loading: false, error: '', loaded: false });
    },
  };
}

const results: Record<TabName, ReturnType<typeof createResults>> = {
  depicts: createResults(),
  category: createResults(),
  user: createResults(),
  search: createResults(),
  list: createResults(),
};
const res = computed(() => results[tab.value]);
const state = computed(() => res.value.state);

// ---- Depicts -------------------------------------------------------------------------------------
const EXAMPLE_ITEMS = ['Q3368242', 'Q243', 'Q82425', 'Q9202'];
const examples = ref<ItemDetails[]>([]);
const depicts = reactive({ item: null as ItemDetails | null });

async function pickItem(item: { id: string; label: string; description?: string }) {
  depicts.item = { id: item.id, label: item.label, ...(item.description ? { description: item.description } : {}) };
  void results.depicts.run(`depicts:${item.id}`, (cont, opts) => depictsFiles(item.id, cont, opts));
  try {
    const details = (await getItems([item.id], locale.value)).get(item.id);
    if (details && depicts.item?.id === item.id) depicts.item = details;
  } catch { /* the basic card is enough */ }
}

const itemImage = computed(() => (depicts.item?.image
  ? `${config.commonsWiki}Special:FilePath/${encodeURIComponent(depicts.item.image)}?width=250`
  : ''));

// ---- Categories ----------------------------------------------------------------------------------
const catName = (title: string) => title.replace(/^Category:/, '');
const catLookup = ref<InstanceType<typeof RemoteLookup> | null>(null);
const cat = reactive({
  details: null as CategoryDetails | null,
  loading: false,
  error: '',
  deep: false,
  history: [] as string[],
  showAll: false,
});
const SUBCAT_PREVIEW = 18;
const shownSubcats = computed(() => {
  const all = cat.details?.subcategories ?? [];
  return cat.showAll ? all : all.slice(0, SUBCAT_PREVIEW);
});
let catController: AbortController | null = null;
/** "Include subcategories" only means something for a category that has subcategories. */
const deepActive = computed(() => cat.deep && !!cat.details?.subcats);

async function searchCategories(text: string, signal: AbortSignal): Promise<MenuItemData[]> {
  let query = text.trim();
  // A pasted category link works too.
  const fromUrl = /[/=]Category:([^?#&]+)/i.exec(query);
  if (fromUrl) {
    try { query = decodeURIComponent(fromUrl[1]); } catch { query = fromUrl[1]; }
  }
  query = query.replace(/^Category:/i, '').replace(/_/g, ' ');
  const list = await suggestCategories(query, { signal });
  return list.map((c) => ({
    value: c.title,
    label: catName(c.title),
    description: t('collect-category-counts', c.files, fmtNumber(c.files), c.subcats, fmtNumber(c.subcats)),
  }));
}

function runCategory() {
  const details = cat.details;
  if (!details) return;
  const title = details.title;
  if (deepActive.value) void results.category.run(`deepcat:${title}`, (cont, opts) => deepCategoryFiles(title, cont, opts));
  else void results.category.run(`cat:${title}`, (cont, opts) => categoryFiles(title, cont, opts), details.files);
}

async function openCategory(title: string, opts: { remember?: boolean } = {}) {
  const full = /^Category:/i.test(title) ? title : `Category:${title}`;
  catController?.abort();
  const ctl = (catController = new AbortController());
  if (opts.remember !== false && cat.details && cat.details.title !== full) cat.history.push(cat.details.title);
  cat.loading = true;
  cat.error = '';
  cat.showAll = false;
  tab.value = 'category';
  catLookup.value?.setText(catName(full));
  try {
    const details = await categoryDetails(full, { signal: ctl.signal });
    if (ctl.signal.aborted) return;
    cat.details = details;
    if (details.missing) {
      results.category.clear();
      cat.error = t('collect-category-missing', catName(full));
    } else runCategory();
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    cat.error = describe(err);
  } finally {
    if (catController === ctl) cat.loading = false;
  }
}

function categoryBack() {
  const previous = cat.history.pop();
  if (previous) void openCategory(previous, { remember: false });
}

watch(() => cat.deep, runCategory);

// ---- Uploaders -----------------------------------------------------------------------------------
const user = reactive({ name: '' });
const userLookup = ref<InstanceType<typeof RemoteLookup> | null>(null);

async function searchUsers(text: string, signal: AbortSignal): Promise<MenuItemData[]> {
  const list = await suggestUsers(text, { signal });
  return list.map((u) => ({
    value: u.name,
    label: u.name,
    ...(u.editcount !== undefined ? { description: t('collect-user-edits', u.editcount, fmtNumber(u.editcount)) } : {}),
  }));
}

function openUser(name: string) {
  user.name = name;
  userLookup.value?.setText(name);
  void results.user.run(`user:${name}`, (cont, opts) => userFiles(name, cont, opts));
}

// ---- Full-text search ----------------------------------------------------------------------------
const search = reactive({ text: '', ran: '' });

function runSearch() {
  const text = search.text.trim();
  if (!text) return;
  search.ran = text;
  void results.search.run(`search:${text}`, (cont, opts) => searchFiles(text, cont, opts));
}

// ---- A pasted list -------------------------------------------------------------------------------
const list = reactive({ text: '', notFound: [] as string[], unrecognised: 0 });

function runList() {
  const lines = list.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const refs: { title?: string; pageid?: number }[] = [];
  let unrecognised = 0;
  for (const line of lines) {
    const ref = parseFileReference(line);
    if (ref) refs.push(ref);
    else unrecognised++;
  }
  list.unrecognised = unrecognised;
  list.notFound = [];
  if (!refs.length) {
    results.list.clear();
    return;
  }
  void results.list.run(`list:${Date.now()}`, async (_cont, opts) => {
    const found = await lookupFiles(refs, opts);
    list.notFound = found.notFound;
    return { files: found.files };
  });
}

// ---- What the results are, in words --------------------------------------------------------------
const heading = computed(() => {
  switch (tab.value) {
    case 'depicts': return depicts.item ? t('collect-results-depicts', depicts.item.label) : '';
    case 'category': return cat.details ? t(deepActive.value ? 'collect-results-category-deep' : 'collect-results-category', catName(cat.details.title)) : '';
    case 'user': return user.name ? t('collect-results-user', user.name) : '';
    case 'search': return search.ran ? t('collect-results-search', search.ran) : '';
    default: return t('collect-results-list');
  }
});

const countLine = computed(() => {
  const s = state.value;
  if (!s.loaded) return '';
  const shown = s.files.length;
  const total = s.total;
  // "13 of 17" only while more can still be loaded: files that are not images never show up.
  if (total !== undefined && total > shown && s.next) return t('collect-results-count-of', fmtNumber(shown), total, fmtNumber(total));
  return t('collect-results-count', shown, fmtNumber(shown));
});

/** A name for the set, taken from what was searched for. */
const sourceLabel = computed(() => {
  if (tab.value === 'depicts') return depicts.item?.label ?? '';
  if (tab.value === 'category') return cat.details ? catName(cat.details.title) : '';
  return '';
});

// ---- Adding and removing -------------------------------------------------------------------------
const room = computed(() => Math.max(0, config.maxFilesPerSet - files.value.length));
const addable = computed(() => state.value.files.filter((f) => !hasFile(f.mid)));

function add(list: CommonsFile[]) {
  if (!list.length) return;
  const wasEmpty = !files.value.length;
  const added = addFiles(list.map(toFileRef));
  if (added < list.length) toast.warning(t('collect-limit', config.maxFilesPerSet));
  // A fresh set takes its name from what the photos were found by.
  if (added && wasEmpty && sourceLabel.value && everyLocale('set-untitled').includes(set.value.title)) {
    renameSet(sourceLabel.value);
  }
}

const removing = ref<FileRef | null>(null);
const removeOpen = computed({
  get: () => !!removing.value,
  set: (v: boolean) => { if (!v) removing.value = null; },
});

function remove(file: FileRef) {
  // Taking out a photo that has marks would lose them: ask first.
  if (marksOnFile(file.mid)) removing.value = file;
  else removeFile(file.mid);
}
function confirmRemove() {
  if (removing.value) removeFile(removing.value.mid);
  removing.value = null;
}

function toggle(file: CommonsFile) {
  if (hasFile(file.mid)) remove(file);
  else add([file]);
}

function addAll() {
  const list = addable.value;
  add(list);
}

const preview = ref<CommonsFile | null>(null);

// ---- Reordering the tray (drag, or Alt + arrow keys) ---------------------------------------------
const dragMid = ref<string | null>(null);
const dropIndex = ref<number | null>(null);

function onDragStart(e: DragEvent, mid: string) {
  dragMid.value = mid;
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', mid);
  }
}
function onDragOver(e: DragEvent, index: number) {
  if (!dragMid.value) return;
  e.preventDefault();
  dropIndex.value = index;
}
function onDrop(index: number) {
  if (dragMid.value) moveFile(dragMid.value, index);
  onDragEnd();
}
function onDragEnd() {
  dragMid.value = null;
  dropIndex.value = null;
}
function onTrayKey(e: KeyboardEvent, mid: string, index: number) {
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const to = index + (e.key === 'ArrowUp' ? -1 : 1);
  if (to < 0 || to >= files.value.length) return;
  moveFile(mid, to);
  const row = (e.currentTarget as HTMLElement).parentElement?.children[to] as HTMLElement | undefined;
  requestAnimationFrame(() => row?.focus());
}

// ---- Load more when the end of the list scrolls into view ----------------------------------------
const sentinel = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;

onMounted(async () => {
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) void res.value.more();
  }, { rootMargin: '600px 0px' });
  if (sentinel.value) observer.observe(sentinel.value);
  try {
    const items = await getItems(EXAMPLE_ITEMS, locale.value);
    examples.value = EXAMPLE_ITEMS.map((id) => items.get(id)).filter((i): i is ItemDetails => !!i);
  } catch { /* examples are optional */ }
});
watch(sentinel, (el, old) => {
  if (old) observer?.unobserve(old);
  if (el) observer?.observe(el);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  catController?.abort();
  for (const r of Object.values(results)) r.clear();
});
</script>

<template>
  <div class="collect">
    <main class="collect__main">
      <section class="collect__sources">
        <h1 class="collect__title">{{ t('collect-title') }}</h1>
        <cdx-tabs v-model:active="tab" class="collect__tabs">
          <!-- What the files depict -->
          <cdx-tab name="depicts" :label="t('collect-tab-depicts')">
            <p class="collect__help">{{ t('collect-depicts-help') }}</p>
            <WikidataLookup class="collect__field" :placeholder="t('collect-depicts-placeholder')" @select="pickItem" />
            <div v-if="depicts.item" class="collect__context">
              <img v-if="itemImage" class="collect__context-img" :src="itemImage" alt="" />
              <span v-else class="collect__context-img collect__context-img--icon"><cdx-icon :icon="cdxIconLogoWikidata" /></span>
              <div class="collect__context-body">
                <div class="collect__context-title">
                  <strong>{{ depicts.item.label }}</strong>
                  <a :href="itemUrl(depicts.item.id)" target="_blank" rel="noopener">{{ depicts.item.id }}</a>
                </div>
                <p v-if="depicts.item.description" class="collect__muted">{{ depicts.item.description }}</p>
                <p v-if="depicts.item.commonsCategory" class="collect__context-more">
                  {{ t('collect-depicts-also') }}
                  <button type="button" class="collect__linkbtn" @click="openCategory(depicts.item.commonsCategory)">
                    {{ catName(depicts.item.commonsCategory) }}
                  </button>
                </p>
              </div>
            </div>
            <div v-else-if="examples.length" class="collect__chips">
              <span class="collect__muted">{{ t('collect-examples') }}</span>
              <button v-for="ex in examples" :key="ex.id" type="button" class="collect__chip" @click="pickItem(ex)">{{ ex.label }}</button>
            </div>
          </cdx-tab>

          <!-- A category, with or without everything below it -->
          <cdx-tab name="category" :label="t('collect-tab-category')">
            <p class="collect__help">{{ t('collect-category-help') }}</p>
            <RemoteLookup
              ref="catLookup"
              class="collect__field"
              :search="searchCategories"
              :placeholder="t('collect-category-placeholder')"
              @select="(title) => openCategory(title)"
            />
            <cdx-progress-bar v-if="cat.loading" inline :aria-label="t('loading')" />
            <cdx-message v-if="cat.error" type="warning" inline>{{ cat.error }}</cdx-message>
            <div v-if="cat.details && !cat.details.missing" class="collect__cat">
              <div class="collect__cat-head">
                <cdx-button
                  v-if="cat.history.length"
                  v-tooltip="t('collect-category-back')"
                  weight="quiet"
                  size="small"
                  :aria-label="t('collect-category-back')"
                  @click="categoryBack"
                >
                  <cdx-icon :icon="cdxIconArrowPrevious" size="small" />
                </cdx-button>
                <strong>{{ catName(cat.details.title) }}</strong>
                <span class="collect__muted">
                  {{ t('collect-category-counts', cat.details.files, fmtNumber(cat.details.files), cat.details.subcats, fmtNumber(cat.details.subcats)) }}
                </span>
                <a :href="wikiUrl(cat.details.title)" target="_blank" rel="noopener" class="collect__ext">
                  {{ t('collect-on-commons') }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
                </a>
              </div>
              <cdx-toggle-switch v-model="cat.deep" class="collect__deep" :disabled="!cat.details.subcats">
                {{ t('collect-category-deep') }}
                <template #description>{{ t('collect-category-deep-help') }}</template>
              </cdx-toggle-switch>
              <div v-if="cat.details.subcategories.length" class="collect__chips">
                <span class="collect__muted">{{ t('collect-category-subcats') }}</span>
                <button
                  v-for="sub in shownSubcats"
                  :key="sub.title"
                  type="button"
                  class="collect__chip"
                  :title="t('collect-category-counts', sub.files, fmtNumber(sub.files), sub.subcats, fmtNumber(sub.subcats))"
                  @click="openCategory(sub.title)"
                >
                  {{ catName(sub.title) }} <span class="collect__chip-n">{{ fmtNumber(sub.files) }}</span>
                </button>
                <button
                  v-if="cat.details.subcategories.length > SUBCAT_PREVIEW"
                  type="button"
                  class="collect__linkbtn"
                  @click="cat.showAll = !cat.showAll"
                >
                  {{ cat.showAll ? t('collect-category-fewer') : t('collect-category-all', cat.details.subcategories.length) }}
                </button>
              </div>
              <div v-if="cat.details.parents.length" class="collect__chips">
                <span class="collect__muted">{{ t('collect-category-parents') }}</span>
                <button v-for="parent in cat.details.parents" :key="parent" type="button" class="collect__chip collect__chip--up" @click="openCategory(parent)">
                  {{ catName(parent) }}
                </button>
              </div>
            </div>
          </cdx-tab>

          <!-- Everything one person uploaded -->
          <cdx-tab name="user" :label="t('collect-tab-user')">
            <p class="collect__help">{{ t('collect-user-help') }}</p>
            <RemoteLookup
              ref="userLookup"
              class="collect__field"
              :search="searchUsers"
              :placeholder="t('collect-user-placeholder')"
              @select="(name) => openUser(name)"
            />
            <div class="collect__chips">
              <cdx-button v-if="auth.username && user.name !== auth.username" weight="quiet" action="progressive" @click="openUser(auth.username)">
                <cdx-icon :icon="cdxIconUserAvatar" /> {{ t('collect-user-mine') }}
              </cdx-button>
              <a v-if="user.name" class="collect__ext" :href="wikiUrl(`Special:ListFiles/${user.name}`)" target="_blank" rel="noopener">
                {{ t('collect-user-all', user.name) }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
              </a>
            </div>
          </cdx-tab>

          <!-- Words in names, captions and descriptions -->
          <cdx-tab name="search" :label="t('collect-tab-search')">
            <p class="collect__help">{{ t('collect-search-help') }}</p>
            <cdx-search-input
              v-model="search.text"
              class="collect__field"
              use-button
              :button-label="t('collect-search-button')"
              :placeholder="t('collect-search-placeholder')"
              :aria-label="t('collect-search-placeholder')"
              @submit-click="runSearch"
            />
          </cdx-tab>

          <!-- Files you already know -->
          <cdx-tab name="list" :label="t('collect-tab-list')">
            <p class="collect__help">{{ t('collect-list-help') }}</p>
            <cdx-text-area
              v-model="list.text"
              class="collect__field collect__field--wide"
              rows="4"
              :placeholder="t('collect-list-placeholder')"
              :aria-label="t('collect-tab-list')"
            />
            <div class="collect__chips">
              <cdx-button :disabled="!list.text.trim()" @click="runList">{{ t('collect-list-button') }}</cdx-button>
            </div>
            <cdx-message v-if="list.unrecognised" type="warning" inline>{{ t('collect-list-unrecognised', list.unrecognised) }}</cdx-message>
            <cdx-message v-if="list.notFound.length" type="warning" inline>
              {{ t('collect-list-notfound', list.notFound.length) }} {{ list.notFound.slice(0, 8).join(', ') }}{{ list.notFound.length > 8 ? '…' : '' }}
            </cdx-message>
          </cdx-tab>
        </cdx-tabs>
      </section>

      <section class="collect__results" :aria-busy="state.loading">
        <div v-if="state.key" class="collect__results-head">
          <h2>{{ heading }}</h2>
          <span class="collect__muted" role="status">
            {{ countLine }}<template v-if="state.skipped"> · {{ t('collect-results-skipped', state.skipped) }}</template>
          </span>
          <span class="collect__spacer" />
          <cdx-button v-if="addable.length > 1 && room > 0" weight="quiet" action="progressive" @click="addAll">
            {{ t('collect-add-all', Math.min(addable.length, room)) }}
          </cdx-button>
        </div>

        <cdx-message
          v-if="state.error"
          type="error"
          :action-button-label="t('retry')"
          @action-button-click="res.retry()"
        >
          {{ t('collect-results-error', state.error) }}
        </cdx-message>

        <ResultGrid v-if="state.files.length" :files="state.files" @toggle="toggle" @preview="preview = $event" />

        <p v-if="state.loaded && !state.files.length && !state.loading && !state.error" class="collect__none">
          {{ t(tab === 'depicts' ? 'collect-no-results-depicts' : 'collect-no-results') }}
        </p>

        <div v-if="!state.key && !state.loading" class="collect__start">
          <cdx-icon :icon="cdxIconImageGallery" />
          <p>{{ t(`collect-start-${tab}`) }}</p>
        </div>

        <cdx-progress-bar v-if="state.loading" class="collect__loading" :aria-label="t('loading')" />
        <div v-else-if="state.next" class="collect__more">
          <cdx-button @click="res.more()">{{ t('collect-more') }}</cdx-button>
        </div>
        <div ref="sentinel" class="collect__sentinel" aria-hidden="true" />
      </section>
    </main>

    <aside class="collect__tray" :aria-label="t('collect-tray-title')">
      <div class="collect__tray-head">
        <h2>{{ t('collect-tray-title') }}</h2>
        <span class="collect__tray-count" :class="{ 'collect__tray-count--full': !room }">{{ files.length }} / {{ config.maxFilesPerSet }}</span>
      </div>

      <p v-if="!files.length" class="collect__tray-empty">{{ t('collect-tray-empty') }}</p>
      <ol v-else class="collect__tray-list">
        <li
          v-for="(f, i) in files"
          :key="f.mid"
          class="collect__item"
          :class="{ 'collect__item--drag': dragMid === f.mid, 'collect__item--drop': dropIndex === i && dragMid !== f.mid }"
          draggable="true"
          tabindex="0"
          :title="t('collect-tray-reorder')"
          @dragstart="onDragStart($event, f.mid)"
          @dragover="onDragOver($event, i)"
          @drop.prevent="onDrop(i)"
          @dragend="onDragEnd"
          @keydown="onTrayKey($event, f.mid, i)"
        >
          <img class="collect__item-img" :src="f.thumb" alt="" loading="lazy" decoding="async" draggable="false" />
          <span class="collect__item-body">
            <span class="collect__item-name">{{ fileName(f.title) }}</span>
            <span v-if="marksOnFile(f.mid)" class="collect__item-marks">{{ t('collect-tray-marks', marksOnFile(f.mid)) }}</span>
          </span>
          <cdx-button weight="quiet" size="small" :aria-label="t('collect-tray-remove', fileName(f.title))" @click="remove(f)">
            <cdx-icon :icon="cdxIconClose" size="small" />
          </cdx-button>
        </li>
      </ol>

      <div class="collect__tray-foot">
        <p class="collect__hint">{{ t(files.length < 2 ? 'collect-hint-few' : 'collect-hint-ready', files.length) }}</p>
        <cdx-button action="progressive" weight="primary" size="large" :disabled="!files.length" @click="go(setPath(set.id, 'mark'))">
          {{ t('collect-continue') }} <cdx-icon :icon="cdxIconArrowNext" />
        </cdx-button>
      </div>
    </aside>

    <FilePreview :file="preview" @close="preview = null" @toggle="toggle" />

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
.collect { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 320px; }
.collect__main { min-width: 0; min-height: 0; overflow-y: auto; background: var(--background-color-neutral-subtle); }

.collect__sources { padding: 16px 20px 12px; background: var(--background-color-base); border-bottom: 1px solid var(--border-color-subtle); }
.collect__title { margin: 0 0 8px; font-size: 1.25rem; }
.collect__tabs :deep(.cdx-tabs__content) { padding-top: 12px; }
.collect__help { margin: 0 0 8px; color: var(--color-subtle); max-width: 78ch; }
.collect__field { max-width: 560px; }
.collect__field--wide { max-width: 720px; }
.collect__muted { color: var(--color-subtle); }
.collect__spacer { flex: 1 1 auto; }
.collect__ext { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }

.collect__context { display: flex; gap: 12px; margin-top: 12px; max-width: 720px; }
.collect__context-img { flex: none; width: 72px; height: 72px; border-radius: 2px; object-fit: cover; background: var(--background-color-neutral); }
.collect__context-img--icon { display: flex; align-items: center; justify-content: center; color: var(--color-placeholder); }
.collect__context-body { min-width: 0; }
.collect__context-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 1rem; }
.collect__context-body p { margin: 2px 0 0; }
.collect__context-more { color: var(--color-base); }

.collect__chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
.collect__chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 3px 10px;
  border: 1px solid var(--border-color-base);
  border-radius: 16px;
  background: var(--background-color-base);
  color: var(--color-base);
  font: inherit;
  line-height: 1.5;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.collect__chip:hover { border-color: var(--border-color-progressive); color: var(--color-progressive); background: var(--background-color-progressive-subtle); }
.collect__chip:focus-visible, .collect__linkbtn:focus-visible { outline: 2px solid var(--color-progressive); outline-offset: 1px; }
.collect__chip--up::before { content: '↑'; color: var(--color-subtle); }
.collect__chip-n { color: var(--color-subtle); font-size: 0.75rem; }
.collect__linkbtn { padding: 0; border: 0; background: none; color: var(--color-progressive); font: inherit; cursor: pointer; text-align: start; }
.collect__linkbtn:hover { text-decoration: underline; }

.collect__cat { margin-top: 12px; }
.collect__cat-head { display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap; font-size: 1rem; }
.collect__cat-head .collect__muted, .collect__cat-head .collect__ext { font-size: 0.875rem; }
.collect__deep { margin-top: 10px; }

.collect__results { padding: 12px 20px 32px; }
.collect__results-head { display: flex; align-items: baseline; gap: 4px 12px; flex-wrap: wrap; margin-bottom: 10px; min-height: 32px; }
.collect__results-head h2 { margin: 0; font-size: 1rem; }
.collect__none { margin: 24px 0; text-align: center; color: var(--color-subtle); }
.collect__start { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 48px 16px; text-align: center; color: var(--color-subtle); }
.collect__start :deep(.cdx-icon) { width: 40px; height: 40px; color: var(--color-placeholder); }
.collect__start p { margin: 0; max-width: 52ch; }
.collect__loading { margin-top: 12px; }
.collect__more { display: flex; justify-content: center; margin-top: 16px; }
.collect__sentinel { height: 1px; }

.collect__tray { min-height: 0; display: flex; flex-direction: column; background: var(--background-color-base); border-inline-start: 1px solid var(--border-color-subtle); }
.collect__tray-head { flex: none; display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 14px 16px 8px; }
.collect__tray-head h2 { margin: 0; font-size: 1rem; }
.collect__tray-count { color: var(--color-subtle); font-size: 0.8125rem; font-variant-numeric: tabular-nums; }
.collect__tray-count--full { color: var(--color-warning); font-weight: 700; }
.collect__tray-empty { flex: 1 1 auto; margin: 0; padding: 8px 16px; color: var(--color-subtle); }
.collect__tray-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; list-style: none; margin: 0; padding: 0 8px 8px; }
.collect__item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px;
  border-radius: 2px;
  border-top: 2px solid transparent;
  cursor: grab;
}
.collect__item:hover { background: var(--background-color-interactive-subtle); }
.collect__item:focus-visible { outline: 2px solid var(--color-progressive); outline-offset: -2px; }
.collect__item--drag { opacity: 0.4; }
.collect__item--drop { border-top-color: var(--color-progressive); }
.collect__item-img { flex: none; width: 64px; height: 48px; border-radius: 2px; object-fit: cover; background: var(--background-color-neutral); }
.collect__item-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; line-height: 1.35; }
.collect__item-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.8125rem; }
.collect__item-marks { color: var(--color-subtle); font-size: 0.75rem; }
.collect__tray-foot { flex: none; display: flex; flex-direction: column; gap: 8px; padding: 12px 16px 16px; border-top: 1px solid var(--border-color-subtle); }
.collect__tray-foot :deep(.cdx-button) { justify-content: center; }
.collect__hint { margin: 0; color: var(--color-subtle); font-size: 0.8125rem; line-height: 1.45; }

@media (max-width: 900px) {
  .collect { display: flex; flex-direction: column; }
  .collect__main { flex: 1 1 auto; }
  .collect__tray { flex: none; max-height: 42vh; border-inline-start: 0; border-top: 1px solid var(--border-color-base); }
  .collect__tray-list { display: flex; gap: 6px; overflow-x: auto; overflow-y: hidden; padding: 0 12px 8px; }
  .collect__item { flex: none; border-top: 0; border-inline-start: 2px solid transparent; }
  .collect__item--drop { border-inline-start-color: var(--color-progressive); }
  .collect__item-body { display: none; }
  .collect__tray-empty { flex: none; }
  .collect__tray-foot { flex-direction: row; align-items: center; padding: 8px 12px 12px; }
  .collect__hint { flex: 1 1 auto; }
  .collect__sources, .collect__results { padding-inline: 12px; }
}
</style>
