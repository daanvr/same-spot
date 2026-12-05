<script setup lang="ts">
/**
 * The top bar: where you are (set and step), undo/redo, where your work is
 * stored (this browser, optionally Commons), account and settings.
 */
import { computed, nextTick, ref } from 'vue';
import { CdxButton, CdxIcon, CdxMenuButton, CdxTextInput, type MenuButtonItemData, type MenuGroupData } from '@wikimedia/codex';
import { useToast } from '@/toast';
import {
  cdxIconAlert, cdxIconCheck, cdxIconEdit, cdxIconEllipsis, cdxIconLogIn, cdxIconRedo, cdxIconSettings, cdxIconUndo,
  cdxIconUpload, cdxIconUserAvatar,
} from '@wikimedia/codex-icons';
import { auth, login, logout, signedIn, signInConfigured } from '@/api/auth';
import { reportSignIn } from '@/signin';
import { openUrlFor, wikiUrl } from '@/api/wikistore';
import { copyText, downloadSet } from '@/lib/files';
import { hasUnsavedRemoteChanges, redo, renameSet, store, undo } from '@/stores/sets';
import { saveToCommons, sync, unlinkRemote } from '@/stores/sync';
import { prefs, ui, type Theme } from '@/stores/ui';
import { go, route, setPath } from '@/router';
import { LOCALES, fmtAgo, locale, setLocale, t, type LocaleCode } from '@/i18n';

defineProps<{ readonly?: boolean }>();

const toast = useToast();
const set = computed(() => store.set);
const inSet = computed(() => !!set.value && (route.name === 'collect' || route.name === 'mark'));

// ---- Set title ------------------------------------------------------------------------------
const editing = ref(false);
const draft = ref('');
const titleInput = ref<InstanceType<typeof CdxTextInput> | null>(null);
async function startRename() {
  if (!set.value) return;
  draft.value = set.value.title;
  editing.value = true;
  await nextTick();
  const input = (titleInput.value?.$el as HTMLElement | undefined)?.querySelector('input');
  input?.focus();
  input?.select();
}
function finishRename(save: boolean) {
  if (!editing.value) return;
  editing.value = false;
  if (save && draft.value.trim()) renameSet(draft.value);
}

// ---- Saving to Commons ------------------------------------------------------------------------
const linked = computed(() => !!store.remote && store.remote.owner === auth.username);
const dirty = computed(() => linked.value && hasUnsavedRemoteChanges.value);

async function save() {
  if (!signInConfigured.value) { ui.dialog = 'save'; return; }
  if (!signedIn.value) {
    const ok = await login(); // opens its popup synchronously, straight from this click
    reportSignIn(toast, ok, false);
    if (!ok) return;
  }
  const result = await saveToCommons();
  if (result === 'saved') toast.success(t('save-commons-done'));
  else if (result === 'error') toast.error(t('save-commons-failed', sync.error));
  else if (result === 'signin') toast.warning(t('signin-needed'));
}

const moreItems = computed<MenuButtonItemData[]>(() => {
  const items: MenuButtonItemData[] = [{ value: 'details', label: t('menu-details') }];
  if (linked.value) {
    items.push({ value: 'view', label: t('menu-view-on-commons') });
    items.push({ value: 'share', label: t('menu-copy-link') });
  }
  items.push({ value: 'download', label: t('menu-download') });
  items.push({ value: 'export', label: t('menu-export') });
  if (linked.value) items.push({ value: 'unlink', label: t('menu-unlink') });
  return items;
});
const moreSelection = ref<string | null>(null);
async function onMore(value: unknown) {
  moreSelection.value = null;
  if (!set.value) return;
  if (value === 'details') ui.dialog = 'details';
  else if (value === 'view' && store.remote) window.open(wikiUrl(store.remote.pageTitle), '_blank', 'noopener');
  else if (value === 'share' && store.remote) {
    const ok = await copyText(openUrlFor(store.remote.pageTitle));
    if (ok) toast.success(t('link-copied'));
    else toast.error(t('copy-failed'));
  } else if (value === 'download') downloadSet(set.value);
  else if (value === 'export') ui.dialog = 'export';
  else if (value === 'unlink') {
    unlinkRemote();
    toast.info(t('unlink-done'));
  }
}

// ---- Account ------------------------------------------------------------------------------------
const accountItems = computed<MenuButtonItemData[]>(() => [
  { value: 'sets', label: t('account-my-sets') },
  { value: 'userpage', label: t('account-user-page') },
  ...(auth.devToken ? [] : [{ value: 'logout', label: t('account-logout') }]),
]);
const accountSelection = ref<string | null>(null);
function onAccount(value: unknown) {
  accountSelection.value = null;
  if (value === 'sets') ui.dialog = 'openRemote';
  else if (value === 'userpage' && auth.username) window.open(wikiUrl(`User:${auth.username}`), '_blank', 'noopener');
  else if (value === 'logout') {
    logout();
    toast.info(t('signed-out'));
  }
}
async function signIn() {
  if (!signInConfigured.value) { ui.dialog = 'signin'; return; }
  reportSignIn(toast, await login());
}

// ---- Settings -----------------------------------------------------------------------------------
const settingsItems = computed<(MenuButtonItemData | MenuGroupData)[]>(() => [
  {
    label: t('settings-language'),
    items: LOCALES.map((l) => ({ value: `lang:${l.code}`, label: l.name, ...(locale.value === l.code ? { icon: cdxIconCheck } : {}) })),
  },
  {
    label: t('settings-appearance'),
    items: (['auto', 'light', 'dark'] as Theme[]).map((v) => ({
      value: `theme:${v}`,
      label: t(`settings-theme-${v}`),
      ...(prefs.theme === v ? { icon: cdxIconCheck } : {}),
    })),
  },
  {
    label: t('settings-help'),
    items: [
      { value: 'shortcuts', label: t('settings-shortcuts') },
      { value: 'about', label: t('settings-about') },
    ],
  },
]);
const settingsSelection = ref<string | null>(null);
function onSettings(value: unknown) {
  settingsSelection.value = null;
  const v = String(value ?? '');
  if (v.startsWith('lang:')) setLocale(v.slice(5) as LocaleCode);
  else if (v.startsWith('theme:')) prefs.theme = v.slice(6) as Theme;
  else if (v === 'shortcuts') ui.dialog = 'shortcuts';
  else if (v === 'about') ui.dialog = 'about';
}
</script>

<template>
  <header class="hdr" :class="{ 'hdr--set': inSet }">
    <a class="hdr__brand" href="#/" :aria-label="t('header-home')" @click.prevent="go('')">
      <svg class="hdr__logo" viewBox="0 0 32 32" aria-hidden="true">
        <rect x="2" y="6" width="17" height="14" rx="2" class="hdr__logo-a" />
        <rect x="13" y="12" width="17" height="14" rx="2" class="hdr__logo-b" />
        <circle cx="16" cy="16" r="4.2" class="hdr__logo-ring" />
        <circle cx="16" cy="16" r="1.4" class="hdr__logo-dot" />
      </svg>
      <span class="hdr__name">Same Spot</span>
    </a>

    <template v-if="inSet && set">
      <div class="hdr__set">
        <cdx-text-input
          v-if="editing"
          ref="titleInput"
          v-model="draft"
          class="hdr__title-input"
          :aria-label="t('header-rename')"
          @blur="finishRename(true)"
          @keydown.enter="finishRename(true)"
          @keydown.esc.stop="finishRename(false)"
        />
        <button v-else-if="!readonly" type="button" class="hdr__title" :title="t('header-rename')" @click="startRename">
          <span class="hdr__title-text">{{ set.title }}</span>
          <cdx-icon :icon="cdxIconEdit" size="x-small" />
        </button>
        <span v-else class="hdr__title hdr__title--static"><span class="hdr__title-text">{{ set.title }}</span></span>
      </div>

      <nav v-if="!readonly" class="hdr__steps" :aria-label="t('header-steps')">
        <a
          class="hdr__step"
          :class="{ 'hdr__step--on': route.name === 'collect' }"
          :href="`#/${setPath(set.id, 'collect')}`"
          :aria-current="route.name === 'collect' ? 'page' : undefined"
          @click.prevent="go(setPath(set.id, 'collect'))"
        >
          <span class="hdr__step-n">1</span>
          <span class="hdr__step-label">{{ t('step-collect') }}</span>
          <span class="hdr__step-count">{{ set.files.length }}</span>
        </a>
        <a
          class="hdr__step"
          :class="{ 'hdr__step--on': route.name === 'mark' }"
          :href="`#/${setPath(set.id, 'mark')}`"
          :aria-current="route.name === 'mark' ? 'page' : undefined"
          @click.prevent="go(setPath(set.id, 'mark'))"
        >
          <span class="hdr__step-n">2</span>
          <span class="hdr__step-label">{{ t('step-mark') }}</span>
          <span class="hdr__step-count">{{ set.spots.length }}</span>
        </a>
      </nav>
    </template>

    <!-- Everything on the right is one group: when the line is full it goes to the next one as a whole. -->
    <div class="hdr__actions">
      <template v-if="inSet && set && !readonly">
        <div class="hdr__undo">
          <cdx-button v-tooltip="t('undo')" weight="quiet" :aria-label="t('undo')" :disabled="!store.undoCount" @click="undo">
            <cdx-icon :icon="cdxIconUndo" />
          </cdx-button>
          <cdx-button v-tooltip="t('redo')" weight="quiet" :aria-label="t('redo')" :disabled="!store.redoCount" @click="redo">
            <cdx-icon :icon="cdxIconRedo" />
          </cdx-button>
        </div>

        <span v-if="store.storageError" class="hdr__status hdr__status--warn" :title="t('storage-error-help')">
          <cdx-icon :icon="cdxIconAlert" size="small" /> {{ t('storage-error') }}
        </span>
        <span v-else class="hdr__status" :title="t('saved-local-help')">
          <cdx-icon :icon="cdxIconCheck" size="small" /> {{ t('saved-local') }}
        </span>

        <div class="hdr__save">
          <!-- On a phone only the icon shows; the words stay there for a screen reader. -->
          <cdx-button
            :action="linked && !dirty ? 'default' : 'progressive'"
            :weight="dirty || (!linked && signedIn) ? 'primary' : 'normal'"
            :disabled="sync.busy || (linked && !dirty)"
            :title="linked && store.remote ? t('save-commons-linked-title', store.remote.pageTitle, fmtAgo(store.remote.savedAt)) : t('save-commons-title')"
            @click="save"
          >
            <cdx-icon :icon="linked && !dirty ? cdxIconCheck : cdxIconUpload" />
            <span class="hdr__save-label">{{ sync.busy ? t('save-commons-busy') : linked ? (dirty ? t('save-commons-changes') : t('save-commons-saved')) : t('save-commons') }}</span>
          </cdx-button>
          <cdx-menu-button
            v-model:selected="moreSelection"
            :menu-items="moreItems"
            :aria-label="t('menu-more')"
            @update:selected="onMore"
          >
            <cdx-icon :icon="cdxIconEllipsis" />
          </cdx-menu-button>
        </div>
      </template>

      <cdx-menu-button
        v-if="signedIn"
        v-model:selected="accountSelection"
        class="hdr__account"
        :menu-items="accountItems"
        :aria-label="t('account-menu-user', auth.username ?? '')"
        :title="auth.username ?? undefined"
        @update:selected="onAccount"
      >
        <cdx-icon :icon="cdxIconUserAvatar" />
        <span class="hdr__username">{{ auth.username }}</span>
        <span v-if="auth.devToken" class="hdr__dev" :title="t('account-dev-help')">dev</span>
      </cdx-menu-button>
      <!-- The words go away on a narrow screen: the button keeps its name and gets a tooltip. -->
      <cdx-button
        v-else-if="auth.ready"
        v-tooltip="t('account-login')"
        class="hdr__login"
        weight="quiet"
        :aria-label="t('account-login')"
        :disabled="auth.busy"
        @click="signIn"
      >
        <cdx-icon :icon="cdxIconLogIn" /> <span class="hdr__username">{{ t('account-login') }}</span>
      </cdx-button>

      <cdx-menu-button
        v-model:selected="settingsSelection"
        class="hdr__settings"
        :menu-items="settingsItems"
        :aria-label="t('settings-menu')"
        @update:selected="onSettings"
      >
        <cdx-icon :icon="cdxIconSettings" />
      </cdx-menu-button>
    </div>
  </header>
</template>

<style scoped>
/*
 * One line when everything fits, more when it does not: nothing is squeezed and nothing leaves
 * the window. Room on a line goes to one thing at a time – first the title, up to its own width,
 * then the words of the status – so that nothing ends up a fraction of a pixel short, which cuts
 * a word off with an ellipsis. The media queries at the end only take words away earlier, to
 * keep to one line for longer.
 */
.hdr {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-height: 50px;
  padding: 4px 12px;
  background: var(--background-color-base);
  border-bottom: 1px solid var(--border-color-base);
  position: relative;
  z-index: 20;
}
.hdr__brand { display: flex; align-items: center; gap: 8px; color: var(--color-emphasized); text-decoration: none; flex: none; }
.hdr__brand:hover { color: var(--color-emphasized); }
.hdr__logo { width: 28px; height: 28px; }
.hdr__logo-a { fill: var(--background-color-base); stroke: var(--color-progressive); stroke-width: 2; }
.hdr__logo-b { fill: var(--background-color-progressive-subtle); stroke: var(--color-progressive); stroke-width: 2; }
.hdr__logo-ring { fill: var(--background-color-base); stroke: #d73333; stroke-width: 2; }
.hdr__logo-dot { fill: #d73333; }
.hdr__name { font-size: 1.125rem; font-weight: 700; letter-spacing: -0.01em; white-space: nowrap; }

/*
 * The title keeps 8rem however full the line is, and is the first to get what the line has
 * left, up to its own width.
 */
.hdr__set {
  flex: 1000000 1 8rem;
  min-width: 0;
  max-width: max-content;
  display: flex;
  align-items: center;
  margin-inline-start: 4px;
  padding-inline-start: 12px;
  border-inline-start: 1px solid var(--border-color-subtle);
}
.hdr__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--color-base);
  font: inherit;
  font-size: 0.9375rem;
  font-weight: 700;
  cursor: text;
}
.hdr__title:hover:not(.hdr__title--static) { border-color: var(--border-color-base); }
.hdr__title--static { cursor: default; }
.hdr__title :deep(.cdx-icon) { color: var(--color-subtle); flex: none; }
.hdr__title-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hdr__title-input { width: 20rem; min-width: 0; max-width: 100%; }

/* On a line of their own that is too short (a small phone), the names of the steps give way. */
.hdr__steps { flex: 0 1 auto; min-width: 0; display: flex; align-self: stretch; gap: 2px; margin-inline-start: 8px; }
.hdr__step {
  display: inline-flex;
  flex: 0 1 auto;
  min-width: 0;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  margin-bottom: -5px;
  border-bottom: 3px solid transparent;
  color: var(--color-base);
  font-weight: 700;
  text-decoration: none;
  white-space: nowrap;
}
.hdr__step:hover { color: var(--color-progressive); }
.hdr__step--on { color: var(--color-progressive); border-bottom-color: var(--color-progressive); }
.hdr__step-label { overflow: hidden; text-overflow: ellipsis; }
.hdr__step-n {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  font-size: 0.75rem;
  color: var(--color-inverted);
  background: var(--color-subtle);
}
.hdr__step--on .hdr__step-n { background: var(--color-progressive); }
.hdr__step-count {
  flex: none;
  padding: 0 6px;
  border-radius: 9px;
  font-size: 0.75rem;
  font-weight: 400;
  color: var(--color-subtle);
  background: var(--background-color-interactive);
}

/*
 * The group on the right takes what the title leaves and keeps to the right of it. Only where
 * it does not fit a line by itself do its parts go to a further line.
 */
.hdr__actions {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px 8px;
}
.hdr__undo { flex: none; display: flex; }
/*
 * The tick is always there. Its words come when the group has room left for all of them; until
 * then they are on a second line that is cut off, and the tooltip says the same.
 */
.hdr__status {
  flex: 1 0 auto;
  width: 20px;
  max-width: max-content;
  height: 20px;
  overflow: hidden;
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  align-items: center;
  justify-content: flex-end;
  gap: 0 4px;
  font-size: 0.8125rem;
  line-height: 20px;
  color: var(--color-subtle);
  white-space: nowrap;
}
.hdr__status :deep(.cdx-icon) { flex: none; height: 20px; color: var(--color-success); }
/* That the browser stores nothing is said in words at every width. */
.hdr__status--warn { flex: none; width: auto; }
.hdr__status--warn, .hdr__status--warn :deep(.cdx-icon) { color: var(--color-warning); }
.hdr__save { flex: none; display: flex; gap: 2px; }
.hdr__account, .hdr__login, .hdr__settings { flex: none; }
.hdr__username { max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hdr__dev {
  padding: 0 5px;
  border-radius: 2px;
  font-size: 0.6875rem;
  font-weight: 700;
  text-transform: uppercase;
  color: var(--color-warning);
  background: var(--background-color-warning-subtle);
}
.hdr :deep(.cdx-menu-button .cdx-toggle-button) { display: inline-flex; align-items: center; gap: 6px; }

/*
 * Narrower windows: words go and icons stay, which keeps the bar to one line for longer and
 * leaves the title its room. The widths are those at which the wording stops fitting; Dutch
 * wording is longer, so there it happens sooner. Nothing depends on these widths: what does not
 * fit goes to the next line.
 */
@media (max-width: 1280px) {
  .hdr--set .hdr__username { display: none; }
}
@media (max-width: 1180px) {
  .hdr--set .hdr__name { display: none; }
}
@media (max-width: 1080px) {
  .hdr__step { padding: 0 8px; }
  .hdr__step-count { display: none; }
}
@media (max-width: 1440px) {
  .hdr--set:lang(nl) .hdr__username { display: none; }
}
@media (max-width: 1280px) {
  .hdr--set:lang(nl) .hdr__name { display: none; }
}
@media (max-width: 1180px) {
  .hdr--set:lang(nl) .hdr__step-count { display: none; }
}
@media (max-width: 520px) {
  /* Out of sight, still read out: the button keeps its name. */
  .hdr__save-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
@media (max-width: 400px) {
  .hdr__username { display: none; }
}
@media (max-width: 360px) {
  .hdr__step-n { display: none; }
}
</style>
