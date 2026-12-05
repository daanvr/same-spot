<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { CdxButton, CdxIcon, CdxMessage, CdxProgressIndicator, CdxToastContainer } from '@wikimedia/codex';
import { useToast } from '@/toast';
import { cdxIconArrowPrevious, cdxIconCopy, cdxIconLinkExternal } from '@wikimedia/codex-icons';
import AppHeader from './components/AppHeader.vue';
import HomeView from './components/HomeView.vue';
import CollectView from './components/collect/CollectView.vue';
import MarkView from './components/mark/MarkView.vue';
import AppDialogs from './components/AppDialogs.vue';
import { auth } from './api/auth';
import { reportSignIn } from './signin';
import { refreshFiles, toFileRef } from './api/commons';
import { isUserPageTitle, loadRemoteSet, wikiUrl } from './api/wikistore';
import { ApiError } from './api/http';
import { config } from './config';
import { contentKey, InvalidSetError, normalizeSet, type FileRef } from './lib/model';
import {
  adoptSet, hasUnsavedRemoteChanges, markSynced, openSet, redo, refreshFileDetails, store, undo, viewRemote,
} from './stores/sets';
import { sync } from './stores/sync';
import { setActiveSpot, ui } from './stores/ui';
import { go, route, setPath } from './router';
import { fmtDate, t } from './i18n';

const toast = useToast();
const loading = ref(false);
const loadError = ref('');

const whenAuthReady = () => new Promise<void>((resolve) => {
  if (auth.ready) return resolve();
  const stop = watch(() => auth.ready, (ready) => { if (ready) { stop(); resolve(); } });
});

// Back from a full-page sign-in (the popup was blocked): say how it went.
void whenAuthReady().then(() => { if (auth.returned) reportSignIn(toast, !!auth.username && !auth.error); });

const describeError = (err: unknown): string => {
  if (err instanceof InvalidSetError) return err.message === 'newer-schema' ? t('error-newer-schema') : t('error-not-a-set');
  if (err instanceof ApiError) {
    if (err.code === 'missing') return t('error-page-missing');
    if (err.code === 'notaset') return t('error-not-a-set');
    if (err.code === 'network') return t('error-network');
  }
  return (err as Error)?.message || t('error-unknown');
};

// ---- Opening a set saved on Commons -------------------------------------------------------------
async function openRemote(page: string) {
  loadError.value = '';
  if (!isUserPageTitle(page)) {
    loadError.value = t('error-bad-page-title');
    return;
  }
  loading.value = true;
  try {
    const [remote] = await Promise.all([loadRemoteSet(page), whenAuthReady()]);
    if (route.name !== 'open' || route.page !== page) return; // navigated away meanwhile
    const owner = /^User:([^/]+)\//.exec(remote.pageTitle)?.[1] ?? '';

    if (auth.username && owner === auth.username) {
      // The signed-in user's own set: work on the local copy, linked to the page.
      const local = store.index.find((m) => m.id === remote.set.id);
      if (local && openSet(local.id)) {
        const link = store.remote;
        const samePage = link?.pageTitle === remote.pageTitle;
        if (samePage && link!.revid === remote.revid) {
          /* already in sync with this revision */
        } else if ((samePage || !link) && contentKey(store.set!) === contentKey(remote.set)) {
          // The same content on both sides: nothing to choose, only the link to remember.
          markSynced(remote.pageTitle, remote.revid, owner, remote.timestamp);
        } else if (samePage && !hasUnsavedRemoteChanges.value) {
          adoptSet(remote.set);
          markSynced(remote.pageTitle, remote.revid, owner, remote.timestamp);
        } else {
          // Both sides have changes (or were never linked): let the user choose.
          sync.conflict = { pageTitle: remote.pageTitle, revid: remote.revid, timestamp: remote.timestamp, user: remote.user };
        }
      } else {
        adoptSet(remote.set);
        markSynced(remote.pageTitle, remote.revid, owner, remote.timestamp);
      }
      go(setPath(store.set!.id, 'mark'), true);
    } else {
      viewRemote(remote.set, { pageTitle: remote.pageTitle, owner, revid: remote.revid, timestamp: remote.timestamp });
    }
  } catch (err) {
    loadError.value = describeError(err);
  } finally {
    loading.value = false;
  }
}

// ---- The bundled example ------------------------------------------------------------------------
async function openExample() {
  loadError.value = '';
  loading.value = true;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}example/example-set.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const set = normalizeSet(await res.json(), config.mediaHosts);
    // Open the copy that is already here (it may have been edited); otherwise take it in.
    if (!store.index.some((m) => m.id === set.id) || !openSet(set.id)) adoptSet(set);
    go(setPath(store.set!.id, 'mark'), true);
  } catch (err) {
    loadError.value = describeError(err);
  } finally {
    loading.value = false;
  }
}

watch(() => [route.name, route.setId, route.page] as const, ([name, setId, page]) => {
  loadError.value = '';
  ui.focusMid = null;
  ui.dialog = null; // a dialog belongs to the page it was opened on
  if (name === 'collect' || name === 'mark') {
    if (store.set?.id !== setId || store.viewing) {
      setActiveSpot(null);
      if (!openSet(setId)) {
        toast.warning(t('error-set-not-found'));
        go('', true);
      }
    }
  } else if (name === 'open') {
    setActiveSpot(null);
    void openRemote(page);
  } else if (name === 'example') {
    setActiveSpot(null);
    void openExample();
  }
}, { immediate: true });

// The set that was open here was removed in another tab.
watch(() => store.set, (set, before) => {
  if (!set && before && (route.name === 'collect' || route.name === 'mark')) {
    toast.warning(t('error-set-removed-elsewhere'));
    go('', true);
  }
});

function copyViewed() {
  if (!store.set) return;
  const set = adoptSet(store.set, { asCopy: true });
  toast.success(t('viewing-copied'));
  go(setPath(set.id, 'mark'), true);
}

// ---- Keep file details current (and notice overwritten or deleted files) --------------------------
let refreshedFor = '';
watch(() => store.set && `${store.set.id}:${store.set.files.map((f) => f.mid).join(',')}`, async (key) => {
  const set = store.set;
  if (!set || !key || key === refreshedFor || !set.files.length) return;
  refreshedFor = key;
  try {
    const mids = set.files.map((f) => f.mid);
    const fresh = await refreshFiles(mids);
    if (store.set?.id !== set.id) return;
    const refs = new Map<string, FileRef>([...fresh].map(([mid, f]) => [mid, toFileRef(f)]));
    refreshFileDetails(refs, mids.filter((m) => !fresh.has(m)));
  } catch { /* offline or rate-limited: the stored details still work */ }
}, { immediate: true });

// ---- Global shortcuts: undo / redo ----------------------------------------------------------------
function onKeydown(e: KeyboardEvent) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const el = e.target as HTMLElement | null;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
  if (!store.set || store.viewing || (route.name !== 'mark' && route.name !== 'collect')) return;
  const key = e.key.toLowerCase();
  if (key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if ((key === 'z' && e.shiftKey) || key === 'y') { e.preventDefault(); redo(); }
}
onMounted(() => window.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown));

const showMark = computed(() => !!store.set && (route.name === 'mark' || (route.name === 'open' && !!store.viewing)));
const viewing = computed(() => (route.name === 'open' ? store.viewing : null));

watch(() => [route.name, store.set?.title] as const, ([name, title]) => {
  document.title = title && name !== 'home' ? `${title} – ${config.toolName}` : config.toolName;
}, { immediate: true });
</script>

<template>
  <div class="app">
    <AppHeader :readonly="!!viewing" />

    <div v-if="viewing && store.set" class="app__viewing">
      <cdx-message type="notice" inline>
        {{ t('viewing-banner', store.set.title, viewing.owner, fmtDate(viewing.timestamp)) }}
      </cdx-message>
      <cdx-button action="progressive" weight="primary" @click="copyViewed">
        <cdx-icon :icon="cdxIconCopy" /> {{ t('viewing-copy') }}
      </cdx-button>
      <a class="app__viewing-link" :href="wikiUrl(viewing.pageTitle)" target="_blank" rel="noopener">
        {{ t('viewing-page') }} <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
      </a>
      <p v-if="store.set.description" class="app__viewing-about" :title="store.set.description">{{ store.set.description }}</p>
    </div>

    <HomeView v-if="route.name === 'home'" />
    <CollectView v-else-if="route.name === 'collect' && store.set && !store.viewing" />
    <MarkView v-else-if="showMark" :readonly="!!viewing" />
    <div v-else class="app__state">
      <template v-if="loadError">
        <cdx-message type="error">{{ loadError }}</cdx-message>
        <cdx-button @click="go('')"><cdx-icon :icon="cdxIconArrowPrevious" /> {{ t('back-to-overview') }}</cdx-button>
      </template>
      <cdx-progress-indicator v-else-if="loading" show-label>{{ t('loading') }}</cdx-progress-indicator>
    </div>

    <AppDialogs />
    <cdx-toast-container />
  </div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.app__state { flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; padding: 24px; }
.app__state :deep(.cdx-message) { max-width: 560px; }
.app__viewing {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 8px 12px;
  background: var(--background-color-notice-subtle);
  border-bottom: 1px solid var(--border-color-notice);
}
.app__viewing :deep(.cdx-message) { flex: 1 1 320px; }
.app__viewing-about {
  flex: 1 1 100%;
  margin: 0;
  color: var(--color-subtle);
  font-size: 0.875rem;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
}
.app__viewing-link { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; text-decoration: none; }
.app__viewing-link:hover { text-decoration: underline; }
</style>
