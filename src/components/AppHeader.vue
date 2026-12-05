<script setup lang="ts">
/**
 * The top bar: where you are (which item), what there is to save to Commons,
 * undo, export, account and settings.
 */
import { computed, ref } from 'vue';
import { CdxButton, CdxIcon, CdxMenuButton, type MenuButtonItemData, type MenuGroupData } from '@wikimedia/codex';
import { useToast } from '@/toast';
import {
  cdxIconAlert, cdxIconCheck, cdxIconDownload, cdxIconLinkExternal, cdxIconLogIn, cdxIconSettings, cdxIconUndo, cdxIconUpload,
  cdxIconUserAvatar,
} from '@wikimedia/codex-icons';
import { auth, login, logout, signedIn, signInConfigured } from '@/api/auth';
import { itemUrl } from '@/api/wikidata';
import { config } from '@/config';
import { reportSignIn } from '@/signin';
import { publish } from '@/stores/publish';
import { prefs, revealPhoto, ui, type Theme } from '@/stores/ui';
import { counts, undo, work } from '@/stores/work';
import { go, route } from '@/router';
import { LOCALES, fmtNumber, locale, setLocale, t, type LocaleCode } from '@/i18n';

const toast = useToast();
const inItem = computed(() => route.name === 'item' && !!work.id);

function undoLast() {
  const mid = undo();
  if (mid) revealPhoto(mid);
}

// ---- Account ------------------------------------------------------------------------------------
const accountItems = computed<MenuButtonItemData[]>(() => [
  { value: 'contributions', label: t('account-contributions') },
  ...(auth.devToken ? [] : [{ value: 'logout', label: t('account-logout') }]),
]);
const accountSelection = ref<string | null>(null);
function onAccount(value: unknown) {
  accountSelection.value = null;
  if (value === 'contributions' && auth.username) {
    window.open(`${config.commonsWiki}Special:Contributions/${encodeURIComponent(auth.username.replace(/ /g, '_'))}`, '_blank', 'noopener');
  } else if (value === 'logout') {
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
    label: t('settings-working'),
    items: [
      { value: 'advance', label: t('settings-advance'), ...(prefs.autoAdvance ? { icon: cdxIconCheck } : {}) },
      { value: 'wheel', label: t('settings-wheel'), ...(prefs.wheelZoom ? { icon: cdxIconCheck } : {}) },
    ],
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
  else if (v === 'advance') prefs.autoAdvance = !prefs.autoAdvance;
  else if (v === 'wheel') prefs.wheelZoom = !prefs.wheelZoom;
  else if (v === 'shortcuts') ui.dialog = 'shortcuts';
  else if (v === 'about') ui.dialog = 'about';
}
</script>

<template>
  <header class="hdr" :class="{ 'hdr--item': inItem }">
    <a class="hdr__brand" href="#/" :aria-label="t('header-home')" @click.prevent="go('')">
      <svg class="hdr__logo" viewBox="0 0 32 32" aria-hidden="true">
        <rect x="3" y="5" width="26" height="22" rx="2" class="hdr__logo-photo" />
        <rect x="10" y="10" width="13" height="11" class="hdr__logo-area" />
        <path d="M16.5 13v5M14 15.5h5" class="hdr__logo-cross" />
      </svg>
      <span class="hdr__name">Same Spot</span>
    </a>

    <div v-if="inItem" class="hdr__set">
      <span class="hdr__title" :title="work.description || undefined">
        <span class="hdr__title-text">{{ work.label || work.id }}</span>
      </span>
      <a
        v-tooltip="t('header-item-link', work.id)"
        class="hdr__item-link"
        :href="itemUrl(work.id)"
        target="_blank"
        rel="noopener"
        :aria-label="t('header-item-link', work.id)"
      >
        <cdx-icon :icon="cdxIconLinkExternal" size="x-small" />
      </a>
    </div>

    <!-- Everything on the right is one group: when the line is full it goes to the next one as a whole. -->
    <div class="hdr__actions">
      <template v-if="inItem">
        <cdx-button v-tooltip="t('undo')" class="hdr__undo" weight="quiet" :aria-label="t('undo')" :disabled="!work.undoSteps" @click="undoLast">
          <cdx-icon :icon="cdxIconUndo" />
        </cdx-button>

        <span v-if="work.storageError" class="hdr__status hdr__status--warn" :title="t('storage-error-help')">
          <cdx-icon :icon="cdxIconAlert" size="small" /> {{ t('storage-error') }}
        </span>

        <div class="hdr__save">
          <!-- On a phone only the icon shows; the words stay there for a screen reader. -->
          <cdx-button
            action="progressive"
            :weight="counts.toSave ? 'primary' : 'normal'"
            :disabled="!counts.toSave && !publish.busy"
            :title="t('save-commons-title')"
            @click="ui.dialog = 'publish'"
          >
            <cdx-icon :icon="cdxIconUpload" />
            <span class="hdr__save-label">{{ publish.busy ? t('save-commons-busy') : counts.toSave ? t('save-commons', fmtNumber(counts.toSave)) : t('save-commons-nothing') }}</span>
          </cdx-button>
          <cdx-button v-tooltip="t('export-title')" :aria-label="t('export-title')" :disabled="!Object.keys(work.files).length" @click="ui.dialog = 'export'">
            <cdx-icon :icon="cdxIconDownload" />
          </cdx-button>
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
 * the window. Room on a line goes first to the title, up to its own width. The media queries at
 * the end only take words away earlier, to keep to one line for longer.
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
.hdr__logo-photo { fill: var(--background-color-progressive-subtle); stroke: var(--color-progressive); stroke-width: 2; }
.hdr__logo-area { fill: rgba(255, 204, 51, 0.35); stroke: #d73333; stroke-width: 2; }
.hdr__logo-cross { fill: none; stroke: #d73333; stroke-width: 1.5; stroke-linecap: round; }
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
  gap: 2px;
  margin-inline-start: 4px;
  padding-inline-start: 12px;
  border-inline-start: 1px solid var(--border-color-subtle);
}
.hdr__title {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  padding: 4px 2px 4px 6px;
  color: var(--color-base);
  font-size: 0.9375rem;
  font-weight: 700;
}
.hdr__title-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hdr__item-link { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; color: var(--color-subtle); border-radius: 2px; }
.hdr__item-link:hover { color: var(--color-progressive); background: var(--background-color-interactive-subtle); }
.hdr__item-link :deep(.cdx-icon) { color: inherit; }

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
.hdr__undo { flex: none; }
/* That the browser stores nothing is said in words at every width. */
.hdr__status {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 0.8125rem;
  line-height: 20px;
  white-space: nowrap;
}
.hdr__status--warn, .hdr__status--warn :deep(.cdx-icon) { color: var(--color-warning); }
.hdr__save { flex: none; display: flex; gap: 4px; }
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
 * leaves the title its room. Nothing depends on these widths: what does not fit goes to the
 * next line.
 */
@media (max-width: 1100px) {
  .hdr--item .hdr__username { display: none; }
}
@media (max-width: 900px) {
  .hdr--item .hdr__name { display: none; }
}
@media (max-width: 600px) {
  /* Out of sight, still read out: the button keeps its name. */
  .hdr__save-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
@media (max-width: 400px) {
  .hdr__username { display: none; }
}
</style>
