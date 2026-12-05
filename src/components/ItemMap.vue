<script setup lang="ts">
/**
 * Finding the item on the map: click where the thing is, and the items
 * Wikidata has around there are listed, the nearest first. On top come the
 * items that photos on Commons point at: where photos say their subject is
 * right at an item's place, that item is very likely what they show.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CdxButton, CdxIcon, CdxProgressBar, CdxToggleButtonGroup, type ButtonGroupItem } from '@wikimedia/codex';
import { cdxIconMapPin } from '@wikimedia/codex-icons';
import WikidataLookup from './WikidataLookup.vue';
import { ApiError } from '@/api/http';
import { locatedFiles } from '@/api/located';
import { getItems, itemsNear, type ItemSuggestion, type NearbyItem } from '@/api/wikidata';
import { unwrap } from '@/lib/area';
import { distanceM, formatMeters } from '@/lib/geo';
import { applyBaseLayers, createBaseLayers, LEAFLET_PREFIX, nameZoomButtons, type BaseLayers } from '@/lib/mapLayers';
import { round6, type LatLon } from '@/lib/model';
import { prefs } from '@/stores/ui';
import { useToast } from '@/toast';
import { locale, t } from '@/i18n';

const emit = defineEmits<{ (e: 'open', id: string): void }>();

/** A photo's subject this close to an item's place counts as pointing at it, in metres. */
const CLOSE = 25;
/** Below this zoom a click is too coarse to mean a place: it zooms in instead. */
const MIN_ZOOM = 12;
const SUGGESTED_SHOWN = 12;
const NEARBY_SHOWN = 30;

const el = ref<HTMLElement | null>(null);
const toast = useToast();
let map: L.Map | null = null;
let layers: BaseLayers | null = null;
let observer: ResizeObserver | null = null;
const drawn = L.layerGroup();
const dotOf = new Map<string, L.CircleMarker>();

const state = reactive({
  /** Where was clicked, and how far around it was looked. */
  at: null as LatLon | null,
  radius: 0,
  busy: false,
  /** The photos around are being looked at. */
  photosBusy: false,
  /** Why the items could not be looked up: 'network', or the server's words. */
  error: '',
  photosFailed: false,
  items: [] as NearbyItem[],
  /** Per item: how many photos say their subject is at its place. */
  photos: {} as Record<string, number>,
  named: {} as Record<string, { label: string; description?: string }>,
});
const hover = ref<string | null>(null);
const locating = ref(false);
const zoomedOut = ref(true);

interface Row extends NearbyItem {
  label: string;
  description?: string;
  photos: number;
}
const rowOf = (item: NearbyItem): Row => ({
  ...item,
  label: state.named[item.id]?.label ?? item.id,
  ...(state.named[item.id]?.description ? { description: state.named[item.id].description } : {}),
  photos: state.photos[item.id] ?? 0,
});

/** Items that photos point at, the nearest first. */
const suggested = computed<Row[]>(() => state.items.filter((i) => state.photos[i.id]).slice(0, SUGGESTED_SHOWN).map(rowOf));
const nearby = computed<Row[]>(() => {
  const taken = new Set(suggested.value.map((r) => r.id));
  return state.items.filter((i) => !taken.has(i.id)).slice(0, NEARBY_SHOWN).map(rowOf);
});
const further = computed(() => Math.max(0, state.items.length - suggested.value.length - nearby.value.length));

const layerButtons = computed<ButtonGroupItem[]>(() => [
  { value: 'satellite', label: t('map-layer-satellite') },
  { value: 'streets', label: t('map-layer-streets') },
]);

const meters = (m: number) => formatMeters(m, locale.value);
const problem = (err: unknown): string =>
  (err instanceof ApiError && err.code === 'network' ? 'network' : (err as Error)?.message || 'error');

// ---- Looking around a place ---------------------------------------------------------------------------------
let controller: AbortController | null = null;

/** How far around a click is looked: a quarter of what the map shows, between 100 m and 1 km. */
function searchRadius(): number {
  if (!map) return 300;
  const b = map.getBounds();
  const side = Math.min(map.distance(b.getNorthWest(), b.getNorthEast()), map.distance(b.getNorthWest(), b.getSouthWest()));
  return Math.round(Math.min(1000, Math.max(100, side / 4)) / 10) * 10;
}

async function nameItems(ids: string[], signal: AbortSignal) {
  const todo = ids.filter((id) => !state.named[id]);
  if (!todo.length) return;
  try {
    const details = await getItems(todo, locale.value, { signal });
    if (signal.aborted) return;
    const named = { ...state.named };
    for (const id of todo) {
      const d = details.get(id);
      if (d) named[id] = { label: d.label, ...(d.description ? { description: d.description } : {}) };
    }
    state.named = named;
  } catch { /* without a name an item shows its id */ }
}

async function searchAt(at: LatLon, radius = searchRadius()) {
  controller?.abort();
  const { signal } = (controller = new AbortController());
  Object.assign(state, { at, radius, busy: true, photosBusy: true, error: '', photosFailed: false, items: [], photos: {} });
  draw();
  try {
    const items = await itemsNear(at, radius, { signal });
    if (signal.aborted) return;
    state.items = items;
    state.busy = false;
    draw();
    void nameItems(items.slice(0, NEARBY_SHOWN).map((i) => i.id), signal);
    if (!items.length) return;
    try {
      // The photos around: where do they say their subject is?
      const located = await locatedFiles({ kind: 'circle', center: at, radius: radius + CLOSE }, { signal, maxBoxes: 8 });
      if (signal.aborted) return;
      const subjects = located.files.map((f) => f.object).filter((p): p is LatLon => !!p);
      const photos: Record<string, number> = {};
      for (const item of items) {
        let n = 0;
        for (const p of subjects) if (distanceM(p, item.at) <= CLOSE) n++;
        if (n) photos[item.id] = n;
      }
      state.photos = photos;
      draw();
      void nameItems(items.filter((i) => photos[i.id]).slice(0, SUGGESTED_SHOWN).map((i) => i.id), signal);
    } catch (err) {
      if (signal.aborted || (err as Error)?.name === 'AbortError') return;
      state.photosFailed = true;
    }
  } catch (err) {
    if (signal.aborted || (err as Error)?.name === 'AbortError') return;
    state.error = problem(err);
  } finally {
    if (!signal.aborted) {
      state.busy = false;
      state.photosBusy = false;
    }
  }
}

const again = () => { if (state.at) void searchAt(state.at, state.radius); };

// ---- Drawing --------------------------------------------------------------------------------------------------
const lon = (p: LatLon) => (map ? unwrap(p.lon, map.getCenter().lng) : p.lon);
const ll = (p: LatLon): L.LatLngTuple => [p.lat, lon(p)];

function dotStyle(row: Row, lit: boolean): L.CircleMarkerOptions {
  const pointed = row.photos > 0;
  return {
    radius: (pointed ? 7 : 5) + (lit ? 2 : 0),
    color: lit ? '#fff' : '#202122',
    weight: lit ? 3 : 1.5,
    fillColor: pointed ? '#fc3' : '#36c',
    fillOpacity: 1,
  };
}

function draw() {
  if (!map) return;
  drawn.clearLayers();
  dotOf.clear();
  if (!state.at) return;
  L.circle(ll(state.at), { radius: state.radius, color: '#fff', weight: 1.5, dashArray: '6 6', fillColor: '#36c', fillOpacity: 0.08, interactive: false }).addTo(drawn);
  // Underneath what is only near, on top what photos point at.
  for (const row of [...nearby.value, ...suggested.value]) {
    const dot = L.circleMarker(ll(row.at), { bubblingMouseEvents: false, ...dotStyle(row, row.id === hover.value) });
    dot.bindTooltip(() => {
      const span = document.createElement('span');
      span.textContent = state.named[row.id]?.label ?? row.id;
      return span;
    }, { direction: 'top', offset: [0, -6], className: 'wm-tip', opacity: 1 });
    dot.on('mouseover', () => { hover.value = row.id; });
    dot.on('mouseout', () => { if (hover.value === row.id) hover.value = null; });
    dot.on('click', () => emit('open', row.id));
    dot.addTo(drawn);
    dotOf.set(row.id, dot);
  }
}

function onMapClick(e: L.LeafletMouseEvent) {
  if (!map) return;
  const at = { lat: round6(Math.max(-90, Math.min(90, e.latlng.lat))), lon: round6(unwrap(e.latlng.lng, 0)) };
  if (map.getZoom() < MIN_ZOOM) {
    map.flyTo(e.latlng, MIN_ZOOM + 2, { duration: 0.6 });
    return;
  }
  void searchAt(at);
}

async function goToItem(item: ItemSuggestion) {
  try {
    const details = (await getItems([item.id], locale.value)).get(item.id);
    if (!details?.coord) {
      toast.warning(t('map-search-no-coord', item.label));
      return;
    }
    map?.setView([details.coord.lat, lon(details.coord)], 17, { animate: false });
    void searchAt(details.coord);
  } catch {
    toast.error(t('error-network'));
  }
}

/** Around where this device is: the browser asks whether it may say so. */
function aroundMe() {
  if (!navigator.geolocation) {
    toast.warning(t('itemmap-location-failed'));
    return;
  }
  locating.value = true;
  navigator.geolocation.getCurrentPosition((pos) => {
    locating.value = false;
    const at = { lat: round6(pos.coords.latitude), lon: round6(pos.coords.longitude) };
    map?.setView([at.lat, at.lon], 17, { animate: false });
    void searchAt(at);
  }, () => {
    locating.value = false;
    toast.warning(t('itemmap-location-failed'));
  }, { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 });
}

function applyLayers() {
  if (map && layers) applyBaseLayers(map, layers, prefs.mapLayer, prefs.mapLabels);
}
function nameZoom() {
  if (map) nameZoomButtons(map, t('zoom-in'), t('zoom-out'));
}

onMounted(() => {
  map = L.map(el.value!, { zoomControl: true, attributionControl: true, zoomSnap: 0.5 });
  map.setView([prefs.startLat, prefs.startLon], prefs.startZoom, { animate: false });
  zoomedOut.value = map.getZoom() < MIN_ZOOM;
  nameZoom();
  map.attributionControl.setPrefix(LEAFLET_PREFIX);
  layers = createBaseLayers();
  applyLayers();
  drawn.addTo(map);
  map.on('click', onMapClick);
  map.on('moveend', () => {
    if (!map) return;
    const c = map.getCenter();
    prefs.startLat = round6(Math.max(-85, Math.min(85, c.lat)));
    prefs.startLon = round6(unwrap(c.lng, 0));
    prefs.startZoom = map.getZoom();
    zoomedOut.value = map.getZoom() < MIN_ZOOM;
  });
  observer = new ResizeObserver(() => map?.invalidateSize({ pan: false }));
  observer.observe(el.value!);
});

onBeforeUnmount(() => {
  controller?.abort();
  observer?.disconnect();
  map?.remove();
  map = null;
  drawn.clearLayers();
  dotOf.clear();
});

watch(() => [prefs.mapLayer, prefs.mapLabels], applyLayers);
watch(locale, () => {
  nameZoom();
  // The names in the other language.
  state.named = {};
  if (state.at && controller) void nameItems([...suggested.value, ...nearby.value].map((r) => r.id), controller.signal);
});
watch(hover, (now, before) => {
  for (const id of [before, now]) {
    const dot = id ? dotOf.get(id) : null;
    const row = id ? [...suggested.value, ...nearby.value].find((r) => r.id === id) : null;
    if (!dot || !row) continue;
    dot.setStyle(dotStyle(row, id === now));
    dot.setRadius(dotStyle(row, id === now).radius ?? 5);
    if (id === now) dot.bringToFront();
  }
});
</script>

<template>
  <div class="imap">
    <div class="imap__map">
      <div ref="el" class="imap__canvas" :aria-label="t('itemmap-aria')" />
      <div class="imap__search">
        <WikidataLookup clear-on-select :placeholder="t('map-search-placeholder')" :aria-label="t('map-search-placeholder')" @select="goToItem" />
      </div>
      <div class="imap__tools">
        <cdx-button :disabled="locating" @click="aroundMe">
          <cdx-icon :icon="cdxIconMapPin" size="small" /> {{ t('itemmap-around-me') }}
        </cdx-button>
        <cdx-toggle-button-group v-model="prefs.mapLayer" :buttons="layerButtons" />
      </div>
    </div>

    <div class="imap__side" aria-live="polite">
      <p v-if="!state.at" class="imap__hint">{{ zoomedOut ? t('itemmap-hint-zoom') : t('itemmap-hint') }}</p>
      <template v-else>
        <cdx-progress-bar v-if="state.busy || state.photosBusy" inline :aria-label="t('itemmap-searching')" />
        <p v-if="state.busy" class="imap__hint">{{ t('itemmap-searching') }}</p>
        <p v-else-if="state.error" class="imap__hint imap__hint--warn">
          {{ t('itemmap-failed', state.error === 'network' ? t('error-network') : state.error) }}
          <button type="button" class="imap__link" @click="again">{{ t('retry') }}</button>
        </p>
        <p v-else-if="!state.items.length" class="imap__hint">{{ t('itemmap-none', meters(state.radius)) }}</p>

        <section v-if="suggested.length" class="imap__group">
          <h3>{{ t('itemmap-suggested') }}</h3>
          <p class="imap__about">{{ t('itemmap-suggested-help') }}</p>
          <ul>
            <li v-for="row in suggested" :key="row.id">
              <button
                type="button"
                class="imap__row"
                :class="{ 'imap__row--lit': hover === row.id }"
                @click="emit('open', row.id)"
                @mouseenter="hover = row.id"
                @mouseleave="hover === row.id && (hover = null)"
                @focus="hover = row.id"
                @blur="hover === row.id && (hover = null)"
              >
                <span class="imap__dot imap__dot--pointed" aria-hidden="true" />
                <span class="imap__label">{{ row.label }}</span>
                <span class="imap__far">{{ meters(row.distance) }}</span>
                <span v-if="row.description" class="imap__desc">{{ row.description }}</span>
                <span class="imap__photos">{{ t('itemmap-photos', row.photos) }}</span>
              </button>
            </li>
          </ul>
        </section>
        <p v-else-if="state.photosBusy && !state.busy && state.items.length" class="imap__about">{{ t('itemmap-photos-busy') }}</p>
        <p v-if="state.photosFailed" class="imap__about imap__hint--warn">{{ t('itemmap-photos-failed') }}</p>

        <section v-if="nearby.length" class="imap__group">
          <h3>{{ t('itemmap-nearby', meters(state.radius)) }}</h3>
          <ul>
            <li v-for="row in nearby" :key="row.id">
              <button
                type="button"
                class="imap__row"
                :class="{ 'imap__row--lit': hover === row.id }"
                @click="emit('open', row.id)"
                @mouseenter="hover = row.id"
                @mouseleave="hover === row.id && (hover = null)"
                @focus="hover = row.id"
                @blur="hover === row.id && (hover = null)"
              >
                <span class="imap__dot" aria-hidden="true" />
                <span class="imap__label">{{ row.label }}</span>
                <span class="imap__far">{{ meters(row.distance) }}</span>
                <span v-if="row.description" class="imap__desc">{{ row.description }}</span>
              </button>
            </li>
          </ul>
          <p v-if="further" class="imap__about">{{ t('itemmap-further', further) }}</p>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.imap { display: grid; grid-template-columns: minmax(0, 3fr) minmax(240px, 2fr); gap: 12px; height: min(62vh, 560px); min-height: 340px; }
.imap__map { position: relative; min-height: 0; overflow: hidden; border: 1px solid var(--border-color-subtle); border-radius: 2px; background: var(--background-color-neutral); isolation: isolate; }
.imap__canvas { position: absolute; inset: 0; cursor: crosshair; }
.imap__canvas :deep(.leaflet-interactive) { cursor: pointer; }
.imap__search { position: absolute; top: 10px; left: 54px; right: 10px; max-width: 280px; z-index: 700; }
.imap__search :deep(.cdx-text-input) { min-width: 0; }
.imap__tools { position: absolute; right: 10px; bottom: 26px; z-index: 500; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
.imap__tools :deep(.cdx-button), .imap__tools :deep(.cdx-toggle-button) { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); }

.imap__side { min-height: 0; overflow-y: auto; padding-inline-end: 4px; }
.imap__hint { margin: 4px 0 10px; color: var(--color-subtle); }
.imap__hint--warn { color: var(--color-warning, #886425); }
.imap__about { margin: 0 0 6px; color: var(--color-subtle); font-size: 0.8125rem; }
.imap__group { margin-top: 10px; }
.imap__group h3 { margin: 0 0 2px; font-size: 0.9375rem; }
.imap__group ul { margin: 6px 0 8px; padding: 0; list-style: none; display: grid; gap: 4px; }
.imap__row {
  width: 100%;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 0 8px;
  padding: 6px 10px;
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
  background: var(--background-color-base);
  color: var(--color-base);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.imap__row:hover, .imap__row--lit { border-color: var(--border-color-progressive); background: var(--background-color-progressive-subtle); }
.imap__dot { align-self: center; width: 11px; height: 11px; border-radius: 50%; border: 1.5px solid #202122; background: #36c; }
.imap__dot--pointed { background: #fc3; }
.imap__label { font-weight: 700; color: var(--color-progressive); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imap__far { color: var(--color-subtle); font-size: 0.8125rem; white-space: nowrap; }
.imap__desc, .imap__photos { grid-column: 2 / -1; font-size: 0.8125rem; }
.imap__desc { color: var(--color-subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.imap__link { padding: 0; border: 0; background: none; color: var(--color-progressive); font: inherit; cursor: pointer; text-decoration: underline; }

@media (max-width: 720px) {
  .imap { grid-template-columns: minmax(0, 1fr); grid-template-rows: 300px auto; height: auto; }
  .imap__side { overflow: visible; }
}
</style>
