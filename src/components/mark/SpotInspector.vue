<script setup lang="ts">
/** Details of the active spot: name, colour, Wikidata item, location with radius, note. */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { CdxButton, CdxIcon, CdxTextArea, CdxTextInput } from '@wikimedia/codex';
import { useToast } from '@/toast';
import {
  cdxIconClose, cdxIconEyeClosed, cdxIconImageGallery, cdxIconLogoWikidata, cdxIconMapPin, cdxIconMapPinAdd, cdxIconTrash,
} from '@wikimedia/codex-icons';
import WikidataLookup from '../WikidataLookup.vue';
import { getItems, itemUrl, type ItemDetails, type ItemSuggestion } from '@/api/wikidata';
import { formatLatLon, formatMeters, parseLatLon } from '@/lib/geo';
import { isPlaced, markPixels, SPOT_COLORS, spotProgress, type Spot } from '@/lib/model';
import { commit, removeSpot, store, updateSpot } from '@/stores/sets';
import { prefs, radiusAround, setActiveSpot, showOnMap, ui } from '@/stores/ui';
import { go, setPath } from '@/router';
import { fmtNumber, locale, t } from '@/i18n';

const props = defineProps<{ spot: Spot; readonly?: boolean }>();
const toast = useToast();

const files = computed(() => store.set?.files ?? []);
const progress = computed(() => spotProgress(props.spot, files.value));
const nameInput = ref<InstanceType<typeof CdxTextInput> | null>(null);

// ---- Name -------------------------------------------------------------------------------
const label = ref(props.spot.label);
watch(() => props.spot.label, (v) => { if (v !== label.value.trim()) label.value = v; });
function onLabel(value: string | number) {
  const text = String(value);
  label.value = text;
  if (text.trim()) updateSpot(props.spot.id, { label: text.trim().slice(0, 200) }, 'label');
}
function onLabelBlur() {
  if (!label.value.trim()) label.value = props.spot.label;
}

async function focusName() {
  await nextTick();
  const input = (nameInput.value?.$el as HTMLElement | undefined)?.querySelector('input');
  input?.focus();
  input?.select();
}
onMounted(() => {
  if (ui.renameSpotId === props.spot.id) {
    ui.renameSpotId = null;
    void focusName();
  }
});

// ---- Wikidata item ------------------------------------------------------------------------
const itemDetails = ref<ItemDetails | null>(null);
watch(() => [props.spot.item?.id, locale.value] as const, async ([id]) => {
  itemDetails.value = null;
  if (!id) return;
  try {
    const details = (await getItems([id], locale.value)).get(id) ?? null;
    if (props.spot.item?.id === id) itemDetails.value = details;
  } catch { /* details are a nicety: the link itself is already stored */ }
}, { immediate: true });

function linkItem(item: ItemSuggestion) {
  const patch: Partial<Spot> = { item: { id: item.id, label: item.label, ...(item.description ? { description: item.description } : {}) } };
  // A spot that still has its placeholder name takes the item's label.
  if (/^Spot \d+$/.test(props.spot.label)) patch.label = item.label.slice(0, 200);
  updateSpot(props.spot.id, patch);
}

const canUseItemCoord = computed(() => {
  const c = itemDetails.value?.coord;
  const g = props.spot.geo;
  return !!c && !(g && Math.abs(g.lat - c.lat) < 1e-6 && Math.abs(g.lon - c.lon) < 1e-6);
});
function useItemCoord() {
  const c = itemDetails.value?.coord;
  if (!c) return;
  updateSpot(props.spot.id, { geo: { lat: c.lat, lon: c.lon, radius: props.spot.geo?.radius ?? 0 } });
  showOnMap(props.spot.id);
}

// ---- Location -----------------------------------------------------------------------------
const coordText = ref('');
const coordError = ref(false);
watch(() => props.spot.geo, (g) => {
  coordText.value = g ? formatLatLon(g) : '';
  coordError.value = false;
}, { immediate: true, deep: true });

function applyCoord() {
  const text = coordText.value.trim();
  if (!text) {
    coordError.value = false;
    if (props.spot.geo) coordText.value = formatLatLon(props.spot.geo);
    return;
  }
  const p = parseLatLon(text);
  if (!p) {
    coordError.value = true;
    return;
  }
  coordError.value = false;
  updateSpot(props.spot.id, { geo: { lat: Math.round(p.lat * 1e6) / 1e6, lon: Math.round(p.lon * 1e6) / 1e6, radius: props.spot.geo?.radius ?? 0 } });
  showOnMap(props.spot.id);
}

const R_MAX = 5000;
const sliderValue = computed(() => {
  const r = props.spot.geo?.radius ?? 0;
  return r <= 0 ? 0 : Math.max(1, Math.min(100, Math.round((Math.log(r) / Math.log(R_MAX)) * 100)));
});
function niceRadius(v: number): number {
  if (v <= 0) return 0;
  const raw = Math.exp(Math.log(R_MAX) * (v / 100));
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  return Math.max(1, Math.round((raw / mag) * 10) / 10 * mag);
}
function setRadius(radius: number) {
  const g = props.spot.geo;
  if (!g) return;
  const clean = Math.max(0, Math.min(1_000_000, Math.round(radius * 10) / 10));
  updateSpot(props.spot.id, { geo: { ...g, radius: clean } }, 'georadius');
}

function armMap() {
  prefs.showMap = true;
  ui.geoArmed = !ui.geoArmed;
}
/** On to the Collect step, with its map on the photos that Commons has a location for around this spot. */
function findNearby() {
  const g = props.spot.geo;
  if (!g || !store.set) return;
  ui.near = { lat: g.lat, lon: g.lon, radius: radiusAround(g.radius) };
  go(setPath(store.set.id, 'collect'));
}
function removeGeo() {
  updateSpot(props.spot.id, { geo: undefined });
  ui.geoArmed = false;
}

/** Camera or object positions recorded on Commons for the photos this spot is on. */
const photoPositions = computed(() => {
  const out: { label: string; lat: number; lon: number }[] = [];
  for (const f of files.value) {
    if (!isPlaced(props.spot.marks[f.mid])) continue;
    if (f.object) out.push({ label: t('inspector-geo-from-object', files.value.indexOf(f) + 1), ...f.object });
  }
  return out.slice(0, 3);
});
function usePosition(p: { lat: number; lon: number }) {
  updateSpot(props.spot.id, { geo: { lat: p.lat, lon: p.lon, radius: props.spot.geo?.radius ?? 0 } });
  showOnMap(props.spot.id);
}

// ---- Photos -------------------------------------------------------------------------------
function markRestAbsent() {
  commit((s) => {
    const spot = s.spots.find((x) => x.id === props.spot.id);
    if (!spot) return;
    for (const f of s.files) if (!spot.marks[f.mid]) spot.marks[f.mid] = { absent: true };
  });
}

const sizeSummary = computed(() => {
  const radii: number[] = [];
  for (const f of files.value) {
    const m = props.spot.marks[f.mid];
    if (isPlaced(m)) radii.push(markPixels(m, f).r);
  }
  if (!radii.length) return '';
  if (radii.every((r) => r === 0)) return t('inspector-size-points');
  const lo = Math.min(...radii);
  const hi = Math.max(...radii);
  return lo === hi ? t('inspector-size-radius', fmtNumber(lo)) : t('inspector-size-range', fmtNumber(lo), fmtNumber(hi));
});

// ---- Note / delete ------------------------------------------------------------------------
function onNote(value: string) {
  updateSpot(props.spot.id, { note: value.slice(0, 2000) || undefined }, 'note');
}

function remove() {
  const set = store.set;
  if (!set) return;
  const index = set.spots.findIndex((sp) => sp.id === props.spot.id);
  const copy: Spot = JSON.parse(JSON.stringify(props.spot));
  const setId = set.id;
  removeSpot(copy.id);
  setActiveSpot(null);
  // No "are you sure?": deleting takes one click, and so does getting the spot back.
  const toastId = toast.info(t('spot-deleted', copy.label), {
    autoDismiss: 8000,
    actionButton: {
      label: t('undo'),
      onClick: () => {
        toast.dismiss(toastId);
        // Put the spot back where it was, keeping whatever else changed in the meantime.
        const now = store.set;
        if (!now || now.id !== setId || now.spots.some((sp) => sp.id === copy.id)) return;
        const known = new Set(now.files.map((f) => f.mid));
        for (const mid of Object.keys(copy.marks)) if (!known.has(mid)) delete copy.marks[mid];
        commit((s) => { s.spots.splice(Math.min(Math.max(index, 0), s.spots.length), 0, copy); });
        setActiveSpot(copy.id);
      },
    },
  });
}

defineExpose({ focusName });
</script>

<template>
  <div class="insp" @click.stop>
    <!-- Name and colour -->
    <div class="insp__row">
      <cdx-text-input
        ref="nameInput"
        :model-value="label"
        :aria-label="t('inspector-name')"
        :placeholder="t('inspector-name')"
        :disabled="readonly"
        @update:model-value="onLabel"
        @blur="onLabelBlur"
        @keydown.enter="($event.target as HTMLElement).blur()"
      />
    </div>
    <div v-if="!readonly" class="insp__colors" role="radiogroup" :aria-label="t('inspector-colour')">
      <button
        v-for="c in SPOT_COLORS"
        :key="c"
        type="button"
        role="radio"
        class="insp__color"
        :class="{ 'insp__color--on': spot.color === c }"
        :style="{ '--c': c }"
        :aria-checked="spot.color === c"
        :aria-label="c"
        @click="updateSpot(spot.id, { color: c })"
      />
    </div>

    <!-- Wikidata item -->
    <section class="insp__section">
      <h4 class="insp__h"><cdx-icon :icon="cdxIconLogoWikidata" size="small" /> {{ t('inspector-item') }}</h4>
      <div v-if="spot.item" class="insp__item">
        <div class="insp__item-text">
          <a :href="itemUrl(spot.item.id)" target="_blank" rel="noopener" class="insp__item-label">{{ itemDetails?.label || spot.item.label || spot.item.id }}</a>
          <span class="insp__qid">{{ spot.item.id }}</span>
          <p v-if="itemDetails?.description || spot.item.description" class="insp__desc">{{ itemDetails?.description || spot.item.description }}</p>
        </div>
        <cdx-button v-if="!readonly" weight="quiet" size="small" :aria-label="t('inspector-item-unlink')" @click="updateSpot(spot.id, { item: undefined })">
          <cdx-icon :icon="cdxIconClose" size="small" />
        </cdx-button>
      </div>
      <template v-else-if="!readonly">
        <WikidataLookup :placeholder="t('inspector-item-placeholder')" @select="linkItem" />
        <p class="insp__help">{{ t('inspector-item-help') }}</p>
      </template>
      <p v-else class="insp__help">{{ t('inspector-item-none') }}</p>
    </section>

    <!-- Location -->
    <section class="insp__section">
      <h4 class="insp__h"><cdx-icon :icon="cdxIconMapPin" size="small" /> {{ t('inspector-geo') }}</h4>
      <template v-if="spot.geo">
        <div class="insp__row insp__row--tight">
          <cdx-text-input
            v-model="coordText"
            class="insp__coord"
            :status="coordError ? 'error' : 'default'"
            :aria-label="t('inspector-geo-coords')"
            :disabled="readonly"
            @blur="applyCoord"
            @keydown.enter="applyCoord"
          />
          <cdx-button weight="quiet" size="small" :aria-label="t('inspector-geo-show')" :title="t('inspector-geo-show')" @click="showOnMap(spot.id)">
            <cdx-icon :icon="cdxIconMapPin" size="small" />
          </cdx-button>
          <cdx-button v-if="!readonly" weight="quiet" size="small" :aria-label="t('inspector-geo-remove')" :title="t('inspector-geo-remove')" @click="removeGeo">
            <cdx-icon :icon="cdxIconClose" size="small" />
          </cdx-button>
        </div>
        <p v-if="coordError" class="insp__error">{{ t('inspector-geo-invalid') }}</p>
        <label class="insp__radius">
          <span class="insp__radius-label">
            {{ t('inspector-geo-radius') }}
            <strong>{{ spot.geo.radius > 0 ? formatMeters(spot.geo.radius, locale) : t('inspector-geo-exact') }}</strong>
          </span>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            :value="sliderValue"
            :disabled="readonly"
            :aria-label="t('inspector-geo-radius')"
            :aria-valuetext="spot.geo.radius > 0 ? formatMeters(spot.geo.radius, locale) : t('inspector-geo-exact')"
            @input="setRadius(niceRadius(Number(($event.target as HTMLInputElement).value)))"
          />
        </label>
        <p class="insp__help">{{ t('inspector-geo-radius-help') }}</p>
        <div v-if="!readonly" class="insp__buttons">
          <cdx-button weight="quiet" size="small" action="progressive" @click="findNearby">
            <cdx-icon :icon="cdxIconImageGallery" size="small" /> {{ t('inspector-geo-nearby') }}
          </cdx-button>
        </div>
      </template>
      <template v-else-if="!readonly">
        <div class="insp__buttons">
          <cdx-button :action="ui.geoArmed ? 'progressive' : 'default'" :weight="ui.geoArmed ? 'primary' : 'normal'" size="small" @click="armMap">
            <cdx-icon :icon="cdxIconMapPinAdd" size="small" /> {{ ui.geoArmed ? t('inspector-geo-armed') : t('inspector-geo-set') }}
          </cdx-button>
        </div>
        <cdx-text-input
          v-model="coordText"
          class="insp__coord"
          :status="coordError ? 'error' : 'default'"
          :placeholder="t('inspector-geo-paste')"
          :aria-label="t('inspector-geo-paste')"
          @blur="applyCoord"
          @keydown.enter="applyCoord"
        />
        <p v-if="coordError" class="insp__error">{{ t('inspector-geo-invalid') }}</p>
      </template>
      <p v-else class="insp__help">{{ t('inspector-geo-none') }}</p>
      <div v-if="!readonly && (canUseItemCoord || photoPositions.length)" class="insp__buttons">
        <cdx-button v-if="canUseItemCoord" weight="quiet" size="small" action="progressive" @click="useItemCoord">
          {{ t('inspector-geo-from-item') }}
        </cdx-button>
        <template v-if="!spot.geo">
          <cdx-button v-for="p in photoPositions" :key="p.label" weight="quiet" size="small" action="progressive" @click="usePosition(p)">
            {{ p.label }}
          </cdx-button>
        </template>
      </div>
    </section>

    <!-- Photos -->
    <section class="insp__section">
      <h4 class="insp__h">{{ t('inspector-photos') }}</h4>
      <p class="insp__stat">
        {{ t('inspector-photos-count', progress.placed, progress.total) }}<template v-if="progress.absent"> · {{ t('inspector-photos-absent', progress.absent) }}</template><template v-if="progress.todo"> · {{ t('inspector-photos-todo', progress.todo) }}</template>
      </p>
      <p v-if="sizeSummary" class="insp__help">{{ sizeSummary }} {{ readonly ? '' : t('inspector-size-help') }}</p>
      <div v-if="!readonly && progress.todo > 0 && progress.placed > 0" class="insp__buttons">
        <cdx-button weight="quiet" size="small" @click="markRestAbsent">
          <cdx-icon :icon="cdxIconEyeClosed" size="small" /> {{ t('inspector-photos-rest-absent', progress.todo) }}
        </cdx-button>
      </div>
    </section>

    <!-- Note -->
    <section v-if="!readonly || spot.note" class="insp__section">
      <h4 class="insp__h">{{ t('inspector-note') }}</h4>
      <cdx-text-area
        :model-value="spot.note ?? ''"
        :placeholder="t('inspector-note-placeholder')"
        :aria-label="t('inspector-note')"
        :disabled="readonly"
        autosize
        rows="2"
        @update:model-value="onNote"
      />
    </section>

    <div v-if="!readonly" class="insp__footer">
      <cdx-button weight="quiet" action="destructive" size="small" @click="remove">
        <cdx-icon :icon="cdxIconTrash" size="small" /> {{ t('inspector-delete') }}
      </cdx-button>
    </div>
  </div>
</template>

<style scoped>
.insp { display: flex; flex-direction: column; gap: 10px; padding: 10px 12px 12px; cursor: default; }
.insp__row { display: flex; gap: 4px; align-items: center; }
.insp__row--tight { gap: 0; }
.insp__row :deep(.cdx-text-input) { flex: 1 1 auto; min-width: 0; }
.insp__colors { display: flex; gap: 6px; flex-wrap: wrap; }
.insp__color {
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: 50%;
  border: 2px solid var(--background-color-base);
  background: var(--c);
  box-shadow: 0 0 0 1px var(--border-color-base);
  cursor: pointer;
}
.insp__color--on { box-shadow: 0 0 0 2px var(--color-emphasized); }
.insp__color:focus-visible { outline: 2px solid var(--color-progressive); outline-offset: 2px; }

.insp__section { display: flex; flex-direction: column; gap: 6px; }
.insp__h {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--color-subtle);
}
.insp__h :deep(.cdx-icon) { color: var(--color-subtle); }
.insp__help, .insp__stat, .insp__error { margin: 0; font-size: 0.75rem; line-height: 1.45; color: var(--color-subtle); }
.insp__stat { color: var(--color-base); font-size: 0.8125rem; }
.insp__error { color: var(--color-error); }
.insp__buttons { display: flex; flex-wrap: wrap; gap: 4px; }

.insp__item {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  padding: 6px 4px 6px 8px;
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
  background: var(--background-color-neutral-subtle);
}
.insp__item-text { flex: 1 1 auto; min-width: 0; font-size: 0.8125rem; line-height: 1.4; }
.insp__item-label { font-weight: 700; color: var(--color-progressive); text-decoration: none; }
.insp__item-label:hover { text-decoration: underline; }
.insp__qid { margin-inline-start: 6px; color: var(--color-subtle); font-size: 0.75rem; }
.insp__desc { margin: 2px 0 0; color: var(--color-subtle); font-size: 0.75rem; }

.insp__coord { font-variant-numeric: tabular-nums; }
.insp__radius { display: flex; flex-direction: column; gap: 2px; font-size: 0.8125rem; }
.insp__radius-label { display: flex; justify-content: space-between; gap: 8px; }
.insp__radius input[type='range'] { width: 100%; margin: 2px 0; accent-color: var(--color-progressive); }
.insp__footer { display: flex; justify-content: flex-end; border-top: 1px solid var(--border-color-subtle); padding-top: 8px; }
</style>
