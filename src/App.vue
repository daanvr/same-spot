<script setup lang="ts">
import { watch } from 'vue';
import { CdxToastContainer } from '@wikimedia/codex';
import AppHeader from './components/AppHeader.vue';
import StartView from './components/StartView.vue';
import WorkView from './components/WorkView.vue';
import AppDialogs from './components/AppDialogs.vue';
import { auth } from './api/auth';
import { config } from './config';
import { reportSignIn } from './signin';
import { closeItem, finder, openItem, relabelItem } from './stores/finder';
import { stopSaving } from './stores/publish';
import { ui } from './stores/ui';
import { closeWork, openWork, work } from './stores/work';
import { go, itemPath, route } from './router';
import { useToast } from './toast';
import { locale } from './i18n';

const toast = useToast();

// Back from a full-page sign-in (the popup was blocked): say how it went.
const stopWaiting = watch(() => auth.ready, (ready) => {
  if (!ready) return;
  queueMicrotask(() => stopWaiting());
  if (auth.returned) reportSignIn(toast, !!auth.username && !auth.error);
}, { immediate: true });

// The address says which item is open.
watch(() => [route.name, route.item] as const, ([name, item]) => {
  ui.dialog = null; // a dialog belongs to the page it was opened on
  ui.fullscreen = false;
  ui.current = null;
  ui.hoverMid = null;
  stopSaving(); // edits are for the item on screen
  if (name === 'item' && openWork(item)) {
    void openItem(item, locale.value);
  } else {
    closeItem();
    closeWork();
    if (name === 'item') go('', true);
  }
}, { immediate: true });

// An item that was merged into another one: go on with the one it is now.
watch(() => finder.details?.id, (id) => {
  if (id && finder.item && id !== finder.item && route.name === 'item' && route.item === finder.item) go(itemPath(id), true);
});

watch(locale, (lang) => void relabelItem(lang));

watch(() => [route.name, work.label, work.id] as const, ([name, label, id]) => {
  document.title = name === 'item' && id ? `${label || id} – ${config.toolName}` : config.toolName;
}, { immediate: true });
</script>

<template>
  <div class="app">
    <AppHeader />
    <WorkView v-if="route.name === 'item' && work.id" :key="work.id" />
    <StartView v-else />
    <AppDialogs />
    <cdx-toast-container />
  </div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; height: 100%; min-height: 0; }
</style>
