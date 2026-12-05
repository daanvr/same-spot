<script setup lang="ts">
/** The small explanatory dialogs: keyboard shortcuts, about, and "logging in is not set up here". */
import { computed } from 'vue';
import { CdxDialog } from '@wikimedia/codex';
import { config } from '@/config';
import { ui } from '@/stores/ui';
import { t } from '@/i18n';

const dialog = (name: typeof ui.dialog) => computed({
  get: () => ui.dialog === name,
  set: (v: boolean) => { if (!v && ui.dialog === name) ui.dialog = null; },
});
const shortcutsOpen = dialog('shortcuts');
const aboutOpen = dialog('about');
const signinOpen = dialog('signin');

const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const mod = mac ? '⌘' : 'Ctrl';

interface Shortcut { keys: string[][]; text: string }
const groups = computed<{ title: string; items: Shortcut[] }[]>(() => [
  {
    title: t('shortcuts-group-pointer'),
    items: [
      { keys: [[t('key-drag')]], text: t('shortcut-draw') },
      { keys: [[t('key-drag-area')]], text: t('shortcut-move') },
      { keys: [[t('key-drag-edge')]], text: t('shortcut-resize') },
      { keys: [[t('key-scroll')]], text: t('shortcut-scroll') },
      { keys: [['⇧', t('key-drag')]], text: t('shortcut-pan') },
      { keys: [[t('key-double-click')]], text: t('shortcut-open') },
    ],
  },
  {
    title: t('shortcuts-group-keys'),
    items: [
      { keys: [['←', '→', '↑', '↓']], text: t('shortcut-arrows') },
      { keys: [['A', 'D', 'W', 'S']], text: t('shortcut-wasd') },
      { keys: [[t('key-space')]], text: t('shortcut-full') },
      { keys: [['E']], text: t('shortcut-whole') },
      { keys: [['Q']], text: t('shortcut-none') },
      { keys: [['⌫']], text: t('shortcut-clear') },
      { keys: [[mod, 'Z']], text: t('undo') },
      { keys: [['+'], ['−'], ['0']], text: t('shortcut-zoom') },
      { keys: [['M']], text: t('shortcut-map') },
      { keys: [['Esc']], text: t('shortcut-esc') },
      { keys: [['?']], text: t('shortcut-help') },
    ],
  },
]);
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
      <h3>{{ t('about-writes-title') }}</h3>
      <p>{{ t('about-writes') }}</p>
      <h3>{{ t('about-finding-title') }}</h3>
      <p>{{ t('about-finding') }}</p>
      <h3>{{ t('about-data-title') }}</h3>
      <p>{{ t('about-data') }}</p>
      <h3>{{ t('about-third-title') }}</h3>
      <p>{{ t('about-third') }}</p>
      <p><a :href="config.repoUrl" target="_blank" rel="noopener">{{ t('about-source') }}</a></p>
    </div>
  </cdx-dialog>

  <cdx-dialog
    v-model:open="signinOpen"
    :title="t('signin-info-title')"
    :default-action="{ label: t('close') }"
    @default="signinOpen = false"
  >
    <p>{{ t('signin-info-text') }}</p>
    <p>{{ t('signin-info-meanwhile') }}</p>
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
