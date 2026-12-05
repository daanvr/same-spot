<script setup lang="ts">
/**
 * The spots of the set. Hovering a row highlights the spot on every photo and
 * on the map; selecting it makes it the one that clicks on photos place.
 */
import { computed, ref, watch } from 'vue';
import { CdxButton, CdxIcon } from '@wikimedia/codex';
import { cdxIconAdd, cdxIconCheck, cdxIconCollapse, cdxIconExpand, cdxIconLogoWikidata, cdxIconMapPin } from '@wikimedia/codex-icons';
import SpotInspector from './SpotInspector.vue';
import { depictsOf } from '@/api/commons';
import { getItems, type ItemDetails } from '@/api/wikidata';
import { spotProgress, type Spot } from '@/lib/model';
import { addSpot, store } from '@/stores/sets';
import { setActiveSpot, ui } from '@/stores/ui';
import { locale, t } from '@/i18n';

const props = defineProps<{ readonly?: boolean }>();

const spots = computed(() => store.set?.spots ?? []);
const files = computed(() => store.set?.files ?? []);
const progressOf = (spot: Spot) => spotProgress(spot, files.value);

function toggle(spot: Spot) {
  setActiveSpot(ui.activeSpotId === spot.id ? null : spot.id);
}

function newSpot() {
  const spot = addSpot();
  if (!spot) return;
  ui.renameSpotId = spot.id;
  setActiveSpot(spot.id);
}

// ---- Suggestions: what the photos' structured data says they depict ----------------------
interface Suggestion { item: ItemDetails; count: number }
const suggestions = ref<Suggestion[]>([]);
const mids = computed(() => files.value.map((f) => f.mid).join('|'));
let suggestRun = 0;

watch([mids, locale], async () => {
  const run = ++suggestRun;
  const list = files.value.map((f) => f.mid);
  if (!list.length || props.readonly) { suggestions.value = []; return; }
  try {
    const depicts = await depictsOf(list);
    const all = [...new Set([...depicts.values()].flat())].slice(0, 200);
    const details = await getItems(all, locale.value);
    if (run !== suggestRun) return;
    // Count photos per item; merged items (redirects) count as the item they now are.
    const counts = new Map<string, Suggestion>();
    for (const ids of depicts.values()) {
      const seen = new Set<string>();
      for (const id of ids) {
        const item = details.get(id);
        if (!item || seen.has(item.id)) continue;
        seen.add(item.id);
        const entry = counts.get(item.id);
        if (entry) entry.count++;
        else counts.set(item.id, { item, count: 1 });
      }
    }
    suggestions.value = [...counts.values()].sort((a, b) => b.count - a.count).slice(0, 12);
  } catch {
    if (run === suggestRun) suggestions.value = [];
  }
}, { immediate: true });

const openSuggestions = computed(() => {
  const linked = new Set(spots.value.map((s) => s.item?.id).filter(Boolean));
  return suggestions.value.filter((s) => !linked.has(s.item.id)).slice(0, 6);
});

function addFromItem(s: Suggestion) {
  const spot = addSpot({
    label: s.item.label,
    item: { id: s.item.id, label: s.item.label, ...(s.item.description ? { description: s.item.description } : {}) },
    ...(s.item.coord ? { geo: { ...s.item.coord, radius: 0 } } : {}),
  });
  if (spot) setActiveSpot(spot.id);
}
</script>

<template>
  <aside class="spots" :aria-label="t('spots-title')">
    <header class="spots__head">
      <h2 class="spots__title">{{ t('spots-title') }} <span v-if="spots.length" class="spots__count">{{ spots.length }}</span></h2>
      <cdx-button v-if="!readonly" action="progressive" weight="primary" size="medium" @click="newSpot">
        <cdx-icon :icon="cdxIconAdd" /> {{ t('spots-new') }}
      </cdx-button>
    </header>

    <div class="spots__scroll">
      <p v-if="!spots.length" class="spots__empty">
        {{ t(readonly ? 'spots-empty-readonly' : 'spots-empty') }}
      </p>

      <ul v-else class="spots__list">
        <li
          v-for="(spot, i) in spots"
          :key="spot.id"
          class="spot"
          :class="{ 'spot--active': ui.activeSpotId === spot.id, 'spot--hover': ui.hoverSpotId === spot.id }"
          :style="{ '--c': spot.color }"
          @pointerenter="ui.hoverSpotId = spot.id"
          @pointerleave="ui.hoverSpotId === spot.id && (ui.hoverSpotId = null)"
        >
          <button
            type="button"
            class="spot__row"
            :aria-expanded="ui.activeSpotId === spot.id"
            @click="toggle(spot)"
          >
            <span class="spot__dot" aria-hidden="true" />
            <span class="spot__label">
              <span class="spot__name">{{ spot.label }}</span>
              <span v-if="spot.item" class="spot__sub">{{ spot.item.id }}<template v-if="spot.item.label && spot.item.label !== spot.label"> · {{ spot.item.label }}</template></span>
            </span>
            <cdx-icon v-if="spot.item" class="spot__flag" :icon="cdxIconLogoWikidata" size="x-small" :icon-label="t('spot-has-item')" />
            <cdx-icon v-if="spot.geo" class="spot__flag" :icon="cdxIconMapPin" size="x-small" :icon-label="t('spot-has-geo')" />
            <span
              class="spot__progress"
              :class="{ 'spot__progress--done': progressOf(spot).complete }"
              :title="t('spot-progress-title', progressOf(spot).placed, progressOf(spot).total, progressOf(spot).absent)"
            >
              <cdx-icon v-if="progressOf(spot).complete" :icon="cdxIconCheck" size="x-small" />
              {{ progressOf(spot).placed }}/{{ progressOf(spot).total - progressOf(spot).absent }}
            </span>
            <span v-if="i < 9" class="spot__key" aria-hidden="true">{{ i + 1 }}</span>
            <cdx-icon class="spot__chevron" :icon="ui.activeSpotId === spot.id ? cdxIconCollapse : cdxIconExpand" size="x-small" />
          </button>
          <SpotInspector v-if="ui.activeSpotId === spot.id" :spot="spot" :readonly="readonly" />
        </li>
      </ul>

      <section v-if="openSuggestions.length && !readonly" class="suggest">
        <h3 class="suggest__title">{{ t('suggest-title') }}</h3>
        <p class="suggest__help">{{ t('suggest-help') }}</p>
        <ul class="suggest__list">
          <li v-for="s in openSuggestions" :key="s.item.id">
            <button type="button" class="suggest__item" :title="s.item.description" @click="addFromItem(s)">
              <cdx-icon :icon="cdxIconAdd" size="x-small" />
              <span class="suggest__label">{{ s.item.label }}</span>
              <span class="suggest__count">{{ t('suggest-count', s.count) }}</span>
            </button>
          </li>
        </ul>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.spots { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--background-color-base); }
.spots__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-color-subtle);
}
.spots__title { margin: 0; font-size: 1rem; font-weight: 700; }
.spots__count { margin-inline-start: 4px; color: var(--color-subtle); font-weight: 400; }
.spots__scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.spots__empty { margin: 0; padding: 14px 12px; font-size: 0.875rem; line-height: 1.5; color: var(--color-subtle); }
.spots__list { list-style: none; margin: 0; padding: 0; }

.spot { border-bottom: 1px solid var(--border-color-subtle); border-inline-start: 4px solid transparent; }
.spot--hover { background: var(--background-color-interactive-subtle); }
.spot--active { border-inline-start-color: var(--c); background: var(--background-color-base); }
.spot__row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 44px;
  padding: 6px 10px 6px 8px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.spot__row:focus-visible { outline: 2px solid var(--color-progressive); outline-offset: -2px; }
.spot__dot {
  flex: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--c);
  box-shadow: 0 0 0 2px var(--background-color-base), 0 0 0 3px var(--border-color-base);
}
.spot__label { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
.spot__name { font-size: 0.875rem; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spot__sub { font-size: 0.75rem; color: var(--color-subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spot__flag { flex: none; color: var(--color-subtle); }
.spot__progress {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 6px;
  border-radius: 9px;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--color-base);
  background: var(--background-color-interactive);
}
.spot__progress--done { color: var(--color-success); background: var(--background-color-success-subtle); }
.spot__progress--done :deep(.cdx-icon) { color: var(--color-success); }
.spot__key {
  flex: none;
  min-width: 16px;
  padding: 0 3px;
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
  font-size: 0.6875rem;
  line-height: 1.3;
  text-align: center;
  color: var(--color-subtle);
}
.spot__chevron { flex: none; color: var(--color-subtle); }

.suggest { padding: 12px; }
.suggest__title { margin: 0 0 2px; font-size: 0.8125rem; font-weight: 700; }
.suggest__help { margin: 0 0 8px; font-size: 0.75rem; line-height: 1.45; color: var(--color-subtle); }
.suggest__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.suggest__item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  border: 1px dashed var(--border-color-base);
  border-radius: 2px;
  background: transparent;
  color: var(--color-base);
  font: inherit;
  font-size: 0.8125rem;
  text-align: start;
  cursor: pointer;
}
.suggest__item:hover { border-style: solid; border-color: var(--border-color-progressive); color: var(--color-progressive); }
.suggest__item:hover :deep(.cdx-icon) { color: var(--color-progressive); }
.suggest__label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.suggest__count { flex: none; color: var(--color-subtle); font-size: 0.75rem; }
</style>
