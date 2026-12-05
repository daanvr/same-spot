<script setup lang="ts">
/**
 * Open a set that was saved on Commons: one of your own, or one somebody
 * shared (by link, page title, or by looking up their username).
 */
import { computed, reactive, ref, watch } from 'vue';
import { CdxButton, CdxDialog, CdxMessage, CdxProgressBar, CdxTextInput } from '@wikimedia/codex';
import { auth } from '@/api/auth';
import { ApiError } from '@/api/http';
import { isUserPageTitle, listRemoteSets, openPath, type RemoteSetSummary } from '@/api/wikistore';
import { ui } from '@/stores/ui';
import { go } from '@/router';
import { fmtAgo, t } from '@/i18n';

const open = computed({
  get: () => ui.dialog === 'openRemote',
  set: (v: boolean) => { if (!v) ui.dialog = null; },
});

function createList() {
  return reactive({ user: '', sets: [] as RemoteSetSummary[], loading: false, error: '', loaded: false });
}
const mine = createList();
const theirs = createList();
let controller: AbortController | null = null;

async function load(list: ReturnType<typeof createList>, username: string) {
  list.user = username;
  list.loading = true;
  list.error = '';
  list.loaded = false;
  const ctl = controller ?? (controller = new AbortController());
  try {
    list.sets = await listRemoteSets(username, ctl.signal);
    list.loaded = true;
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    list.error = err instanceof ApiError && err.code === 'network' ? t('error-network') : (err as Error).message;
  } finally {
    list.loading = false;
  }
}

watch(open, (isOpen) => {
  controller?.abort();
  controller = null;
  if (!isOpen) return;
  typed.value = '';
  typedError.value = '';
  Object.assign(theirs, { user: '', sets: [], loading: false, error: '', loaded: false });
  if (auth.username) void load(mine, auth.username);
});

/** The part of the page title that tells two sets with the same name apart. */
const pageName = (pageTitle: string) => `…/${pageTitle.split('/').slice(2).join('/') || pageTitle}`;

function openPage(pageTitle: string) {
  ui.dialog = null;
  go(openPath(pageTitle));
}

// ---- A link, a page title or a username ---------------------------------------------------------
const typed = ref('');
const typedError = ref('');

function parseTarget(input: string): { page?: string; user?: string } | null {
  let text = input.trim();
  if (!text) return null;
  try { text = decodeURIComponent(text); } catch { /* keep as typed */ }
  const hash = /#\/open\/(.+)$/.exec(text);
  if (hash) text = hash[1];
  else {
    const wiki = /\/wiki\/([^?#]+)/.exec(text) || /[?&]title=([^&#]+)/.exec(text);
    if (wiki) text = wiki[1];
  }
  text = text.replace(/_/g, ' ').trim();
  if (isUserPageTitle(text)) return { page: text };
  const user = /^(?:User:)?([^/:#<>[\]{}|@]+)$/i.exec(text);
  if (user) {
    const name = user[1].trim();
    return name ? { user: name.charAt(0).toUpperCase() + name.slice(1) } : null;
  }
  return null;
}

function submit() {
  typedError.value = '';
  const target = parseTarget(typed.value);
  if (!target) {
    typedError.value = t('open-remote-invalid');
    return;
  }
  if (target.page) openPage(target.page);
  else if (target.user) void load(theirs, target.user);
}
</script>

<template>
  <cdx-dialog
    v-model:open="open"
    class="open-remote"
    :title="t('open-remote-title')"
    :subtitle="t('open-remote-subtitle')"
    :use-close-button="true"
    :close-button-label="t('close')"
  >
    <section v-if="auth.username" class="or__section">
      <h3>{{ t('open-remote-mine') }}</h3>
      <cdx-progress-bar v-if="mine.loading" inline :aria-label="t('loading')" />
      <cdx-message v-else-if="mine.error" type="error" inline>{{ mine.error }}</cdx-message>
      <p v-else-if="mine.loaded && !mine.sets.length" class="or__empty">{{ t('open-remote-mine-empty') }}</p>
      <ul v-else class="or__list">
        <li v-for="s in mine.sets" :key="s.pageTitle">
          <button type="button" class="or__set" @click="openPage(s.pageTitle)">
            <span class="or__set-title">{{ s.setTitle }}</span>
            <span class="or__set-meta">{{ t('home-set-counts', s.files, s.spots) }} · {{ t('open-remote-saved', fmtAgo(s.timestamp)) }}</span>
            <span class="or__set-page">{{ pageName(s.pageTitle) }}</span>
          </button>
        </li>
      </ul>
    </section>

    <section class="or__section">
      <h3>{{ t('open-remote-shared') }}</h3>
      <p class="or__help">{{ t('open-remote-shared-help') }}</p>
      <form class="or__form" @submit.prevent="submit">
        <cdx-text-input
          v-model="typed"
          :placeholder="t('open-remote-placeholder')"
          :aria-label="t('open-remote-shared')"
          :status="typedError ? 'error' : 'default'"
        />
        <cdx-button type="submit" action="progressive" :disabled="!typed.trim()">{{ t('open-remote-go') }}</cdx-button>
      </form>
      <cdx-message v-if="typedError" type="error" inline>{{ typedError }}</cdx-message>

      <template v-if="theirs.user">
        <h4>{{ t('open-remote-of', theirs.user) }}</h4>
        <cdx-progress-bar v-if="theirs.loading" inline :aria-label="t('loading')" />
        <cdx-message v-else-if="theirs.error" type="error" inline>{{ theirs.error }}</cdx-message>
        <p v-else-if="theirs.loaded && !theirs.sets.length" class="or__empty">{{ t('open-remote-none', theirs.user) }}</p>
        <ul v-else class="or__list">
          <li v-for="s in theirs.sets" :key="s.pageTitle">
            <button type="button" class="or__set" @click="openPage(s.pageTitle)">
              <span class="or__set-title">{{ s.setTitle }}</span>
              <span class="or__set-meta">{{ t('home-set-counts', s.files, s.spots) }} · {{ t('open-remote-saved', fmtAgo(s.timestamp)) }}</span>
              <span class="or__set-page">{{ pageName(s.pageTitle) }}</span>
            </button>
          </li>
        </ul>
      </template>
    </section>
  </cdx-dialog>
</template>

<style scoped>
.or__section + .or__section { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border-color-subtle); }
.or__section h3 { margin: 0 0 8px; font-size: 1rem; }
.or__section h4 { margin: 16px 0 8px; font-size: 0.875rem; }
.or__help { margin: 0 0 8px; color: var(--color-subtle); }
.or__empty { margin: 0; color: var(--color-subtle); }
.or__form { display: flex; gap: 8px; margin-bottom: 8px; }
.or__form :deep(.cdx-text-input) { flex: 1 1 auto; min-width: 0; }
.or__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; max-height: 240px; overflow-y: auto; }
.or__set {
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
  background: var(--background-color-base);
  color: var(--color-base);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.or__set:hover { border-color: var(--border-color-progressive); background: var(--background-color-progressive-subtle); }
.or__set:focus-visible { outline: 2px solid var(--color-progressive); outline-offset: 1px; }
.or__set-title { font-weight: 700; }
.or__set-meta { color: var(--color-subtle); font-size: 0.8125rem; }
.or__set-page { color: var(--color-subtle); font-size: 0.75rem; overflow-wrap: anywhere; }
</style>
