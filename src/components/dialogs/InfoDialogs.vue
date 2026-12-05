<script setup lang="ts">
/** The small explanatory dialogs: keyboard shortcuts, about, and "sign-in is not set up here". */
import { computed, ref, watch } from 'vue';
import { CdxDialog } from '@wikimedia/codex';
import { downloadSet } from '@/lib/files';
import { config } from '@/config';
import { route } from '@/router';
import { store } from '@/stores/sets';
import { ui } from '@/stores/ui';
import { t } from '@/i18n';

const dialog = (name: typeof ui.dialog) => computed({
  get: () => ui.dialog === name,
  set: (v: boolean) => { if (!v && ui.dialog === name) ui.dialog = null; },
});
const shortcutsOpen = dialog('shortcuts');
const aboutOpen = dialog('about');

// Logging in is not set up on this site: said in the words of what the user asked for, saving or logging in.
type Wanted = 'save' | 'signin';
const isWanted = (name: typeof ui.dialog): name is Wanted => name === 'save' || name === 'signin';
/** Kept while the dialog closes, so that its words do not change on the way out. */
const wanted = ref<Wanted>('save');
watch(() => ui.dialog, (name) => { if (isWanted(name)) wanted.value = name; }, { immediate: true });
const saveOpen = computed({
  get: () => isWanted(ui.dialog),
  set: (v: boolean) => { if (!v && isWanted(ui.dialog)) ui.dialog = null; },
});

const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const mod = mac ? '⌘' : 'Ctrl';

interface Shortcut { keys: string[][]; text: string }
const groups = computed<{ title: string; items: Shortcut[] }[]>(() => [
  {
    title: t('shortcuts-group-photo'),
    items: [
      { keys: [[t('key-click')]], text: t('shortcut-click') },
      { keys: [[t('key-drag')]], text: t('shortcut-drag') },
      { keys: [[t('key-scroll')]], text: t('shortcut-scroll') },
      { keys: [['←', '↑', '→', '↓']], text: t('shortcut-arrows') },
      { keys: [['['], [']']], text: t('shortcut-radius') },
      { keys: [['Enter']], text: t('shortcut-enter') },
      { keys: [['X']], text: t('shortcut-absent') },
      { keys: [['Delete']], text: t('shortcut-delete') },
      { keys: [['+'], ['−'], ['0']], text: t('shortcut-zoom') },
    ],
  },
  {
    title: t('shortcuts-group-general'),
    items: [
      { keys: [['N']], text: t('shortcut-new') },
      { keys: [['1'], ['9']], text: t('shortcut-select') },
      { keys: [['Esc']], text: t('shortcut-esc') },
      { keys: [['Z']], text: t('shortcut-closeup') },
      { keys: [['F']], text: t('shortcut-enlarge') },
      { keys: [[','], ['.']], text: t('shortcut-prevnext') },
      { keys: [['M']], text: t('shortcut-map') },
      { keys: [['L']], text: t('shortcut-labels') },
      { keys: [[mod, 'Z']], text: t('undo') },
      { keys: [[mod, '⇧', 'Z']], text: t('redo') },
      { keys: [['?']], text: t('shortcut-help') },
    ],
  },
]);

/** The set the user is working in: on the overview there is none to offer as a file. */
const current = computed(() => (store.set && (route.name === 'collect' || route.name === 'mark') ? store.set : null));
function downloadCurrent() {
  if (current.value) downloadSet(current.value);
  saveOpen.value = false;
}
</script>

<template>
  <cdx-dialog
    v-model:open="shortcutsOpen"
    class="shortcuts-dialog"
    :title="t('settings-shortcuts')"
    :use-close-button="true"
    :close-button-label="t('close')"
  >
    <div class="keys">
      <section v-for="group in groups" :key="group.title">
        <h3>{{ group.title }}</h3>
        <dl>
          <template v-for="item in group.items" :key="item.text">
            <dt>
              <template v-for="(combo, i) in item.keys" :key="i">
                <span v-if="i" class="keys__sep">/</span>
                <kbd v-for="k in combo" :key="k">{{ k }}</kbd>
              </template>
            </dt>
            <dd>{{ item.text }}</dd>
          </template>
        </dl>
      </section>
    </div>
  </cdx-dialog>

  <cdx-dialog
    v-model:open="aboutOpen"
    :title="t('about-title', config.toolName)"
    :subtitle="t('about-version', config.version)"
    :use-close-button="true"
    :close-button-label="t('close')"
  >
    <div class="about">
      <p>{{ t('about-what') }}</p>
      <h3>{{ t('about-format-title') }}</h3>
      <p>{{ t('about-format') }}</p>
      <h3>{{ t('about-data-title') }}</h3>
      <p>{{ t('about-data') }}</p>
      <h3>{{ t('about-third-title') }}</h3>
      <p>{{ t('about-third') }}</p>
      <h3>{{ t('about-credits-title') }}</h3>
      <p>{{ t('about-credits') }}</p>
      <p><a :href="config.repoUrl" target="_blank" rel="noopener">{{ t('about-source') }}</a></p>
    </div>
  </cdx-dialog>

  <cdx-dialog
    v-model:open="saveOpen"
    :title="wanted === 'signin' ? t('signin-info-title') : t('save-info-title')"
    :primary-action="current ? { label: t('menu-download'), actionType: 'progressive' } : undefined"
    :default-action="{ label: t('close') }"
    @primary="downloadCurrent"
    @default="saveOpen = false"
  >
    <p>{{ wanted === 'signin' ? t('signin-info-text') : t('save-info-text') }}</p>
    <p>{{ wanted === 'signin' ? t('signin-info-meanwhile') : t('save-info-meanwhile') }}</p>
  </cdx-dialog>
</template>

<style scoped>
.keys { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 32px; }
.keys h3 { margin: 0 0 8px; font-size: 0.875rem; color: var(--color-subtle); text-transform: uppercase; letter-spacing: 0.04em; }
.keys dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 12px; margin: 0; align-items: baseline; }
.keys dt { white-space: nowrap; }
.keys dd { margin: 0; }
.keys__sep { margin: 0 3px; color: var(--color-subtle); }
kbd {
  display: inline-block;
  min-width: 22px;
  margin-inline-end: 2px;
  padding: 1px 6px;
  border: 1px solid var(--border-color-base);
  border-bottom-width: 2px;
  border-radius: 3px;
  background: var(--background-color-neutral-subtle);
  color: var(--color-base);
  font: inherit;
  font-size: 0.75rem;
  line-height: 1.5;
  text-align: center;
}
.about h3 { margin: 16px 0 4px; font-size: 0.9375rem; }
.about p { margin: 0 0 8px; }
@media (max-width: 640px) {
  .keys { grid-template-columns: minmax(0, 1fr); }
}
</style>

<style>
.cdx-dialog.shortcuts-dialog { max-width: min(92vw, 780px); }
</style>
