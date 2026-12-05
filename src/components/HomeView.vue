<script setup lang="ts">
/**
 * The overview: what the tool does, how to start, and the sets kept in this
 * browser.
 */
import { computed, ref } from 'vue';
import { CdxButton, CdxDialog, CdxIcon, CdxInfoChip, CdxMenuButton, type MenuButtonItemData } from '@wikimedia/codex';
import { useToast } from '@/toast';
import {
  cdxIconAdd, cdxIconEllipsis, cdxIconImageGallery, cdxIconLogoWikimediaCommons, cdxIconMapPin, cdxIconPlay, cdxIconSearch,
  cdxIconUpload,
} from '@wikimedia/codex-icons';
import { downloadSet, readSetFile } from '@/lib/files';
import { InvalidSetError, contentKey } from '@/lib/model';
import { adoptSet, createAndOpen, deleteSet, duplicateSet, peekSet, store, type SetMeta } from '@/stores/sets';
import { ui } from '@/stores/ui';
import { go, setPath } from '@/router';
import { config } from '@/config';
import { fmtAgo, t } from '@/i18n';

const toast = useToast();

function newSet() {
  const set = createAndOpen(t('set-untitled'));
  go(setPath(set.id, 'collect'));
}

// ---- The sets in this browser ------------------------------------------------------------------
interface SetCard extends SetMeta { thumbs: string[] }

const cards = computed<SetCard[]>(() => store.index.map((meta) => ({
  ...meta,
  thumbs: (peekSet(meta.id)?.files ?? []).slice(0, 4).map((f) => f.thumb).filter(Boolean),
})));

const open = (meta: SetMeta) => go(setPath(meta.id, meta.files ? 'mark' : 'collect'));

const menuItems = computed<MenuButtonItemData[]>(() => [
  { value: 'duplicate', label: t('home-set-duplicate') },
  { value: 'download', label: t('menu-download') },
  { value: 'delete', label: t('home-set-delete'), action: 'destructive' },
]);
const menuSelection = ref<string | null>(null);
const deleting = ref<SetMeta | null>(null);
const deleteOpen = computed({
  get: () => !!deleting.value,
  set: (v: boolean) => { if (!v) deleting.value = null; },
});

function onMenu(meta: SetMeta, value: unknown) {
  menuSelection.value = null;
  if (value === 'duplicate') {
    if (duplicateSet(meta.id, t('home-copy-of', meta.title))) toast.success(t('home-duplicated'));
  } else if (value === 'download') {
    const set = peekSet(meta.id);
    if (set) downloadSet(set);
  } else if (value === 'delete') deleting.value = meta;
}

function confirmDelete() {
  const meta = deleting.value;
  deleting.value = null;
  if (!meta) return;
  deleteSet(meta.id);
  toast.info(t('home-deleted', meta.title));
}

// ---- Importing a file --------------------------------------------------------------------------
const fileInput = ref<HTMLInputElement | null>(null);

async function onImport(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    const set = await readSetFile(file);
    const existing = peekSet(set.id);
    let opened = existing;
    if (!existing) {
      opened = adoptSet(set);
    } else if (contentKey(existing) !== contentKey(set)) {
      // The same set is already here with other content: keep both rather than overwrite silently.
      opened = adoptSet(set, { asCopy: true, title: t('home-imported-copy', set.title) });
    }
    // (Already here and unchanged: nothing to take in, and its link to Commons stays.)
    toast.success(t('home-imported', opened!.title));
    go(setPath(opened!.id, opened!.files.length ? 'mark' : 'collect'));
  } catch (err) {
    const code = (err as Error).message;
    if (err instanceof InvalidSetError) toast.error(code === 'newer-schema' ? t('error-newer-schema') : t('import-not-a-set'));
    else if (code === 'too-large') toast.error(t('import-too-large'));
    else toast.error(t('import-not-a-set'));
  }
}
</script>

<template>
  <main class="home">
    <div class="home__inner">
      <section class="home__hero">
        <div class="home__hero-text">
          <h1>{{ t('home-title') }}</h1>
          <p class="home__lead">{{ t('home-lead') }}</p>
          <div class="home__actions">
            <cdx-button action="progressive" weight="primary" size="large" @click="newSet">
              <cdx-icon :icon="cdxIconAdd" /> {{ t('home-new') }}
            </cdx-button>
            <cdx-button size="large" @click="go('example')">
              <cdx-icon :icon="cdxIconPlay" /> {{ t('home-example') }}
            </cdx-button>
          </div>
          <div class="home__actions home__actions--minor">
            <cdx-button weight="quiet" @click="ui.dialog = 'openRemote'">
              <cdx-icon :icon="cdxIconLogoWikimediaCommons" /> {{ t('home-open-remote') }}
            </cdx-button>
            <cdx-button weight="quiet" @click="fileInput?.click()">
              <cdx-icon :icon="cdxIconUpload" /> {{ t('home-import') }}
            </cdx-button>
            <input ref="fileInput" class="visually-hidden" type="file" accept="application/json,.json" tabindex="-1" aria-hidden="true" @change="onImport" />
          </div>
        </div>

        <!-- The idea in one picture: one place, found in three photos and on the map. -->
        <svg class="home__art" viewBox="0 0 540 190" aria-hidden="true">
          <defs>
            <clipPath id="art-a"><rect x="6" y="14" width="118" height="150" rx="4" /></clipPath>
            <clipPath id="art-b"><rect x="138" y="14" width="118" height="150" rx="4" /></clipPath>
            <clipPath id="art-c"><rect x="270" y="14" width="118" height="150" rx="4" /></clipPath>
            <clipPath id="art-m"><rect x="410" y="14" width="124" height="150" rx="4" /></clipPath>
          </defs>

          <g clip-path="url(#art-a)">
            <rect x="6" y="14" width="118" height="150" class="art-sky" />
            <rect x="6" y="132" width="118" height="32" class="art-ground" />
            <path d="M55 132V64h20v68z M55 64l10-34 10 34z" class="art-tower" />
            <rect x="20" y="112" width="26" height="20" class="art-house" />
            <rect x="84" y="104" width="30" height="28" class="art-house" />
          </g>
          <g clip-path="url(#art-b)">
            <rect x="138" y="14" width="118" height="150" class="art-sky" />
            <path d="M168 164V70h58v94z M168 70l29-80 29 80z" class="art-tower" />
            <path d="M168 120h58" class="art-line" />
          </g>
          <g clip-path="url(#art-c)">
            <rect x="270" y="14" width="118" height="150" class="art-sky" />
            <rect x="270" y="126" width="118" height="38" class="art-ground" />
            <path d="M346 126V88h12v38z M346 88l6-20 6 20z" class="art-tower" />
            <rect x="282" y="96" width="44" height="30" class="art-house" />
            <rect x="362" y="108" width="26" height="18" class="art-house" />
          </g>
          <g clip-path="url(#art-m)">
            <rect x="410" y="14" width="124" height="150" class="art-map" />
            <path d="M400 60l150 30M440 0l20 190M400 130l150-20M500 0l-10 190" class="art-road" />
            <circle cx="474" cy="88" r="26" class="art-radius" />
          </g>
          <g class="art-frames">
            <rect x="6" y="14" width="118" height="150" rx="4" />
            <rect x="138" y="14" width="118" height="150" rx="4" />
            <rect x="270" y="14" width="118" height="150" rx="4" />
            <rect x="410" y="14" width="124" height="150" rx="4" />
          </g>

          <path d="M65 82C110 50 160 60 197 96S320 80 352 98s80 20 122-10" class="art-link" />
          <g class="art-spot">
            <circle cx="65" cy="82" r="9" />
            <circle cx="197" cy="96" r="20" />
            <circle cx="352" cy="98" r="6" />
          </g>
          <g class="art-dots">
            <circle cx="65" cy="82" r="2.4" />
            <circle cx="197" cy="96" r="2.4" />
            <circle cx="352" cy="98" r="2.4" />
          </g>
          <path d="M474 88c-7-9-11-14-11-20a11 11 0 0 1 22 0c0 6-4 11-11 20z" class="art-pin" />
          <circle cx="474" cy="68" r="4" class="art-pin-hole" />
        </svg>
      </section>

      <section class="home__steps" :aria-label="t('home-how')">
        <div class="home__step">
          <span class="home__step-icon"><cdx-icon :icon="cdxIconSearch" /></span>
          <div>
            <h2>{{ t('home-step1-title') }}</h2>
            <p>{{ t('home-step1-text') }}</p>
          </div>
        </div>
        <div class="home__step">
          <span class="home__step-icon"><cdx-icon :icon="cdxIconImageGallery" /></span>
          <div>
            <h2>{{ t('home-step2-title') }}</h2>
            <p>{{ t('home-step2-text') }}</p>
          </div>
        </div>
        <div class="home__step">
          <span class="home__step-icon"><cdx-icon :icon="cdxIconMapPin" /></span>
          <div>
            <h2>{{ t('home-step3-title') }}</h2>
            <p>{{ t('home-step3-text') }}</p>
          </div>
        </div>
      </section>

      <section class="home__sets">
        <div class="home__sets-head">
          <h2>{{ t('home-sets-title') }}</h2>
          <span class="home__sets-note">{{ t('home-sets-note') }}</span>
        </div>

        <p v-if="!cards.length" class="home__empty">{{ t('home-sets-empty') }}</p>

        <ul v-else class="home__list">
          <li v-for="card in cards" :key="card.id" class="home__set">
            <a class="home__set-link" :href="`#/${setPath(card.id, card.files ? 'mark' : 'collect')}`" @click.prevent="open(card)">
              <span class="home__thumbs" :class="{ 'home__thumbs--empty': !card.thumbs.length }">
                <img v-for="(src, i) in card.thumbs" :key="i" :src="src" alt="" loading="lazy" decoding="async" />
                <cdx-icon v-if="!card.thumbs.length" :icon="cdxIconImageGallery" />
              </span>
              <span class="home__set-body">
                <span class="home__set-title">{{ card.title }}</span>
                <span class="home__set-meta">
                  {{ t('home-set-counts', card.files, card.spots) }} · {{ t('home-set-modified', fmtAgo(card.modified)) }}
                </span>
              </span>
            </a>
            <cdx-info-chip v-if="card.remotePage" class="home__set-chip" :icon="cdxIconLogoWikimediaCommons">
              {{ t('home-set-on-commons') }}
            </cdx-info-chip>
            <cdx-menu-button
              v-model:selected="menuSelection"
              class="home__set-menu"
              :menu-items="menuItems"
              :aria-label="t('home-set-menu', card.title)"
              @update:selected="onMenu(card, $event)"
            >
              <cdx-icon :icon="cdxIconEllipsis" />
            </cdx-menu-button>
          </li>
        </ul>
      </section>

      <footer class="home__foot">
        <span>{{ t('home-foot-privacy') }}</span>
        <span class="home__foot-links">
          <a href="#" @click.prevent="ui.dialog = 'about'">{{ t('settings-about') }}</a>
          <a :href="config.repoUrl" target="_blank" rel="noopener">{{ t('home-foot-source') }}</a>
        </span>
      </footer>
    </div>

    <cdx-dialog
      v-model:open="deleteOpen"
      :title="t('home-delete-title')"
      :primary-action="{ label: t('home-set-delete'), actionType: 'destructive' }"
      :default-action="{ label: t('cancel') }"
      @primary="confirmDelete"
      @default="deleting = null"
    >
      <p v-if="deleting">{{ t('home-delete-text', deleting.title) }}</p>
      <p v-if="deleting?.remotePage">{{ t('home-delete-remote') }}</p>
    </cdx-dialog>
  </main>
</template>

<style scoped>
.home { flex: 1 1 auto; min-height: 0; overflow-y: auto; background: var(--background-color-neutral-subtle); }
.home__inner { max-width: 1080px; margin: 0 auto; padding: 32px 24px 24px; display: flex; flex-direction: column; gap: 28px; }

.home__hero {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
  gap: 32px;
  align-items: center;
  padding: 28px 32px;
  background: var(--background-color-base);
  border: 1px solid var(--border-color-subtle);
  border-radius: 4px;
}
.home__hero h1 { margin: 0 0 10px; font-size: 1.875rem; font-weight: 700; letter-spacing: -0.015em; color: var(--color-emphasized); text-wrap: balance; }
.home__lead { margin: 0 0 20px; font-size: 1rem; line-height: 1.6; color: var(--color-base); max-width: 52ch; }
.home__actions { display: flex; flex-wrap: wrap; gap: 8px; }
.home__actions--minor { margin-top: 10px; margin-inline-start: -8px; }

.home__art { width: 100%; height: auto; }
.art-sky { fill: var(--background-color-progressive-subtle); }
.art-ground { fill: var(--background-color-neutral); }
.art-tower { fill: var(--color-subtle); }
.art-house { fill: var(--border-color-base); }
.art-line { stroke: var(--background-color-base); stroke-width: 2; fill: none; opacity: 0.5; }
.art-map { fill: var(--background-color-success-subtle); }
.art-road { stroke: var(--background-color-base); stroke-width: 7; fill: none; }
.art-radius { fill: #ff3366; fill-opacity: 0.18; stroke: #ff3366; stroke-width: 1.5; stroke-dasharray: 4 3; }
.art-frames rect { fill: none; stroke: var(--border-color-base); stroke-width: 1.5; }
.art-link { fill: none; stroke: #ff3366; stroke-width: 1.5; stroke-dasharray: 2 5; stroke-linecap: round; opacity: 0.8; }
.art-spot circle { fill: #ff3366; fill-opacity: 0.16; stroke: #ff3366; stroke-width: 2.5; transform-box: fill-box; transform-origin: center; animation: art-pulse 2.6s ease-in-out infinite; }
.art-spot circle:nth-child(2) { animation-delay: 0.25s; }
.art-spot circle:nth-child(3) { animation-delay: 0.5s; }
.art-dots circle { fill: #ff3366; }
.art-pin { fill: #ff3366; stroke: var(--background-color-base); stroke-width: 1.5; }
.art-pin-hole { fill: var(--background-color-base); }
@keyframes art-pulse {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.18); }
}
@media (prefers-reduced-motion: reduce) {
  .art-spot circle { animation: none; }
}

.home__steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.home__step { display: flex; gap: 12px; padding: 16px; background: var(--background-color-base); border: 1px solid var(--border-color-subtle); border-radius: 4px; }
.home__step-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--color-progressive);
  background: var(--background-color-progressive-subtle);
}
.home__step h2 { margin: 0 0 4px; font-size: 1rem; }
.home__step p { margin: 0; color: var(--color-subtle); line-height: 1.5; }

.home__sets-head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 8px; }
.home__sets-head h2 { margin: 0; font-size: 1.25rem; }
.home__sets-note { color: var(--color-subtle); font-size: 0.8125rem; }
.home__empty { margin: 0; padding: 24px; text-align: center; color: var(--color-subtle); background: var(--background-color-base); border: 1px dashed var(--border-color-base); border-radius: 4px; }
.home__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.home__set {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-inline-end: 8px;
  background: var(--background-color-base);
  border: 1px solid var(--border-color-subtle);
  border-radius: 4px;
  transition: border-color 0.1s, box-shadow 0.1s;
}
.home__set:hover { border-color: var(--border-color-progressive); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08); }
.home__set-link { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 14px; padding: 8px; color: inherit; text-decoration: none; border-radius: 4px; }
.home__set-link:hover { color: inherit; }
.home__thumbs { flex: none; display: flex; gap: 2px; width: 184px; height: 56px; border-radius: 2px; overflow: hidden; background: var(--background-color-neutral); }
.home__thumbs img { flex: 1 1 0; min-width: 0; height: 100%; object-fit: cover; }
.home__thumbs--empty { align-items: center; justify-content: center; color: var(--color-placeholder); }
.home__set-body { min-width: 0; display: flex; flex-direction: column; }
.home__set-title { font-size: 1rem; font-weight: 700; color: var(--color-emphasized); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.home__set-meta { color: var(--color-subtle); font-size: 0.8125rem; }
.home__set-chip { flex: none; }
.home__set-menu { flex: none; }

.home__foot { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding-top: 8px; color: var(--color-subtle); font-size: 0.8125rem; }
.home__foot-links { display: flex; gap: 16px; }

@media (max-width: 900px) {
  .home__hero { grid-template-columns: minmax(0, 1fr); padding: 20px; }
  .home__steps { grid-template-columns: minmax(0, 1fr); }
  .home__hero h1 { font-size: 1.5rem; }
}
@media (max-width: 600px) {
  .home__inner { padding: 16px 12px; }
  .home__thumbs { width: 92px; }
  .home__set-chip { display: none; }
}
</style>
