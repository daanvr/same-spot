<script setup lang="ts">
/**
 * The map beside the photos: where the item is, how far around it is looked,
 * and a dot for every photo of the list that has a position. A dot and its
 * photo light up together; a click on a dot goes to the photo. For the photo
 * that is current the map shows where its camera stood and which way it
 * looked.
 *
 * For an item without coordinates this is also where the place to look
 * around is chosen: a click on the map.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CdxButton, CdxIcon, CdxToggleButtonGroup, type ButtonGroupItem } from '@wikimedia/codex';
import { cdxIconClose, cdxIconMapPin, cdxIconTextStyle } from '@wikimedia/codex-icons';
import WikidataLookup from './WikidataLookup.vue';
import { fileName } from '@/api/commons';
import { getItems, type ItemSuggestion } from '@/api/wikidata';
import { unwrap } from '@/lib/area';
import { destination } from '@/lib/geo';
import { applyBaseLayers, createBaseLayers, LEAFLET_PREFIX, nameZoomButtons, type BaseLayers } from '@/lib/mapLayers';
import { round6, type LatLon } from '@/lib/model';
import { SIGHT_DEFAULTS } from '@/lib/sight';
import { finder, place, pool, showUntil, viewOf } from '@/stores/finder';
import { prefs, revealPhoto, ui } from '@/stores/ui';
import { setPlace, work } from '@/stores/work';
import { useToast } from '@/toast';
import { locale, t } from '@/i18n';

const el = ref<HTMLElement | null>(null);
const toast = useToast();
let map: L.Map | null = null;
let layers: BaseLayers | null = null;
let observer: ResizeObserver | null = null;
let renderer: L.Canvas | null = null;
let shapeRenderer: L.SVG | null = null;
const shapes = L.layerGroup();
const dots = L.layerGroup();
const sight = L.layerGroup();

/** The next click on the map chooses the place to look around. */
const choosing = ref(false);
const hasPlace = computed(() => !!place.value);
const armed = computed(() => choosing.value || !hasPlace.value);

const layerButtons = computed<ButtonGroupItem[]>(() => [
  { value: 'satellite', label: t('map-layer-satellite') },
  { value: 'streets', label: t('map-layer-streets') },
]);

/** Text-only content for Leaflet: names come from wiki pages. */
function textNode(text: string): HTMLElement {
  const span = document.createElement('span');
  span.textContent = text;
  return span;
}

// The map repeats the world sideways: everything is drawn in the copy that is in view.
let drawnAround = 0;
function chooseCopy() {
  if (!map) return;
  const view = map.getCenter().lng;
  drawnAround = place.value ? unwrap(place.value.lon, view) : view;
}
const ll = (p: LatLon): L.LatLngTuple => [p.lat, unwrap(p.lon, drawnAround)];
const fromMap = (p: L.LatLng): LatLon => ({ lat: round6(Math.max(-90, Math.min(90, p.lat))), lon: round6(unwrap(p.lng, 0)) });

// ---- The place, and how far around it is looked ---------------------------------------------------------
const placeIcon = L.divIcon({ className: 'wm-place', html: '<span></span>', iconSize: [26, 26], iconAnchor: [13, 13] });

function syncShapes() {
  if (!map) return;
  chooseCopy();
  shapes.clearLayers();
  const at = place.value;
  if (!at) return;
  const style = <T extends L.PathOptions>(extra: T): T => ({ interactive: false, ...(shapeRenderer ? { renderer: shapeRenderer } : {}), ...extra });
  if (prefs.findSight) {
    L.circle(ll(at), style({ radius: prefs.findReach, color: '#fff', weight: 1.5, dashArray: '6 6', fill: false })).addTo(shapes);
  }
  if (prefs.findNear) {
    L.circle(ll(at), style({ radius: prefs.findRadius, color: '#36c', weight: 2.5, fillColor: '#36c', fillOpacity: 0.12 })).addTo(shapes);
  }
  const marker = L.marker(ll(at), { icon: placeIcon, draggable: true, keyboard: false, zIndexOffset: 1000, title: t('map-place-move') }).addTo(shapes);
  marker.on('dragend', () => setPlace(fromMap(marker.getLatLng())));
}

function fitPlace(animate = true) {
  if (!map) return;
  const at = place.value;
  if (!at) return;
  const radius = Math.max(60, prefs.findSight ? Math.max(prefs.findRadius, prefs.findReach) : prefs.findNear ? prefs.findRadius : 150);
  const lon = unwrap(at.lon, map.getCenter().lng);
  const north = destination(at, 0, radius).lat;
  const south = destination(at, 180, radius).lat;
  const east = unwrap(destination(at, 90, radius).lon, lon);
  map.fitBounds([[south, 2 * lon - east], [north, east]], { padding: [24, 24], maxZoom: 19, animate });
}

// ---- Dots: the photos of the list that have a position ----------------------------------------------------
interface Group {
  at: LatLon;
  mids: string[];
  titles: string[];
  by: 'object' | 'camera';
}

/** Photos at the same place (to about a metre) share a dot. */
const groups = computed<Group[]>(() => {
  const byPlace = new Map<string, Group>();
  for (const c of pool.value) {
    if (!c.at) continue;
    const key = `${c.at.lat.toFixed(5)},${c.at.lon.toFixed(5)}`;
    let g = byPlace.get(key);
    if (!g) byPlace.set(key, (g = { at: c.at, mids: [], titles: [], by: c.by ?? 'camera' }));
    g.mids.push(c.mid);
    g.titles.push(c.title);
    if (c.by === 'object') g.by = 'object';
  }
  return [...byPlace.values()];
});

const dotOf = new Map<string, L.CircleMarker>();
let tip: L.Tooltip | null = null;
let rings: L.CircleMarker[] = [];

/** What a dot stands for: something still to do, all of it marked, or all of it "not here". */
function stateOf(g: Group): 'todo' | 'done' | 'none' {
  let none = 0;
  for (const mid of g.mids) {
    const d = work.files[mid];
    if (!d) return 'todo';
    if (d.none) none++;
  }
  return none === g.mids.length ? 'none' : 'done';
}

/** Amber for a subject's position, white for a camera's; green once marked, grey for "not here"; larger for more photos. */
function dotStyle(g: Group): L.CircleMarkerOptions {
  const n = g.mids.length;
  const radius = n === 1 ? 4.5 : Math.min(12, 4.5 + Math.log2(n) * 1.5);
  const state = stateOf(g);
  if (state === 'done') return { radius, color: '#202122', weight: 1.5, fillColor: '#3ddc97', fillOpacity: 1 };
  if (state === 'none') return { radius, color: '#202122', weight: 1, fillColor: '#72777d', fillOpacity: 0.9 };
  return { radius, color: '#202122', weight: 1.5, fillColor: g.by === 'object' ? '#fc3' : '#fff', fillOpacity: 0.95 };
}

function syncDots() {
  if (!map || !renderer) return;
  chooseCopy();
  dots.clearLayers();
  dotOf.clear();
  rings = [];
  tip?.remove();
  // Cameras underneath, subjects over them, what is done on top.
  const rank = (g: Group) => (stateOf(g) !== 'todo' ? 2 : g.by === 'object' ? 1 : 0);
  for (const g of [...groups.value].sort((a, b) => rank(a) - rank(b))) {
    const dot = L.circleMarker(ll(g.at), { renderer, bubblingMouseEvents: false, ...dotStyle(g) });
    dot.on('mouseover', () => {
      ui.hoverMid = g.mids[0];
      tip ??= L.tooltip({ direction: 'top', offset: [0, -6], className: 'wm-tip', opacity: 1 });
      tip.setLatLng(dot.getLatLng()).setContent(textNode(g.mids.length === 1 ? fileName(g.titles[0]) : t('map-dot-many', g.mids.length)));
      map?.openTooltip(tip);
    });
    dot.on('mouseout', () => {
      if (ui.hoverMid === g.mids[0]) ui.hoverMid = null;
      tip?.remove();
    });
    dot.on('click', (e) => {
      if (armed.value) {
        onMapClick(e);
        return;
      }
      // The first photo here that is still to do, else the first.
      const mid = g.mids.find((m) => !work.files[m]) ?? g.mids[0];
      if (showUntil(mid)) revealPhoto(mid);
    });
    dot.addTo(dots);
    for (const mid of g.mids) dotOf.set(mid, dot);
  }
  syncRing();
}

/** A ring around the dot of the photo that is current or under the pointer. */
function syncRing() {
  for (const r of rings) r.remove();
  rings = [];
  if (!renderer) return;
  for (const [mid, color] of [[ui.hoverMid, '#fff'], [ui.current, '#36c']] as const) {
    const dot = mid ? dotOf.get(mid) : null;
    if (!dot) continue;
    const radius = (dot.options.radius ?? 5) + 6;
    const ring = [
      L.circleMarker(dot.getLatLng(), { renderer, radius, color: '#202122', weight: 6, opacity: 0.55, fill: false, interactive: false }),
      L.circleMarker(dot.getLatLng(), { renderer, radius, color, weight: 3, fill: false, interactive: false }),
    ];
    for (const r of ring) r.addTo(dots);
    rings.push(...ring);
    dot.bringToFront();
  }
}

/** Where the current photo's camera stood and which way it looked: a cone on the map. */
function syncSight() {
  sight.clearLayers();
  if (!map || !ui.current) return;
  const view = viewOf(ui.current);
  const at = place.value;
  if (!view?.camera) return;
  const style = <T extends L.PathOptions>(extra: T): T => ({ interactive: false, ...(shapeRenderer ? { renderer: shapeRenderer } : {}), ...extra });
  const from = view.camera;
  if (view.heading !== undefined) {
    const far = Math.max(40, at ? Math.min(prefs.findReach, L.latLng(from.lat, from.lon).distanceTo([at.lat, at.lon]) * 1.25) : 150);
    const points: L.LatLngTuple[] = [ll(from)];
    for (let a = -SIGHT_DEFAULTS.halfAngle; a <= SIGHT_DEFAULTS.halfAngle; a += 5) points.push(ll(destination(from, view.heading + a, far)));
    L.polygon(points, style({ color: '#fff', weight: 1.5, fillColor: '#fff', fillOpacity: 0.22 })).addTo(sight);
  }
  if (view.object) L.polyline([ll(from), ll(view.object)], style({ color: '#fc3', weight: 2, dashArray: '4 5' })).addTo(sight);
  L.circleMarker(ll(from), style({ radius: 5, color: '#202122', weight: 1.5, fillColor: '#fff', fillOpacity: 1 })).addTo(sight);
}

// ---- Choosing the place -----------------------------------------------------------------------------------
function onMapClick(e: { latlng: L.LatLng }) {
  if (!armed.value) return;
  setPlace(fromMap(e.latlng));
  choosing.value = false;
}

/** Back to where the item itself says it is. */
function ownPlace() {
  setPlace(null);
  choosing.value = false;
}

async function goToItem(item: ItemSuggestion) {
  try {
    const details = (await getItems([item.id], locale.value)).get(item.id);
    if (!details?.coord) {
      toast.warning(t('map-search-no-coord', item.label));
      return;
    }
    map?.flyTo([details.coord.lat, unwrap(details.coord.lon, map.getCenter().lng)], 16, { duration: 0.8 });
  } catch {
    toast.error(t('error-network'));
  }
}

function applyLayers() {
  if (map && layers) applyBaseLayers(map, layers, prefs.mapLayer, prefs.mapLabels);
}
function nameZoom() {
  if (map) nameZoomButtons(map, t('zoom-in'), t('zoom-out'));
}

onMounted(() => {
  map = L.map(el.value!, { zoomControl: true, attributionControl: true, zoomSnap: 0.5 });
  map.createPane('wm-shapes').style.zIndex = '380';
  map.createPane('wm-dots').style.zIndex = '420';
  shapeRenderer = L.svg({ pane: 'wm-shapes' });
  renderer = L.canvas({ pane: 'wm-dots', padding: 0.5, tolerance: 4 });
  // A view to start from (a map without one cannot say where it is); the imagery is added
  // once the real view is set, so that nothing is fetched for this one.
  map.setView([25, 5], 2, { animate: false });
  fitPlace(false);
  nameZoom();
  map.attributionControl.setPrefix(LEAFLET_PREFIX);
  layers = createBaseLayers();
  applyLayers();
  shapes.addTo(map);
  sight.addTo(map);
  dots.addTo(map);
  map.on('click', onMapClick);
  map.on('moveend', () => {
    // Panned on to another copy of the world: draw there.
    if (map && Math.abs(map.getCenter().lng - drawnAround) > 180) {
      syncShapes();
      syncDots();
      syncSight();
    }
  });
  syncShapes();
  syncDots();
  syncSight();
  observer = new ResizeObserver(() => map?.invalidateSize({ pan: false }));
  observer.observe(el.value!);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  map?.remove();
  map = null;
  shapes.clearLayers();
  dots.clearLayers();
  sight.clearLayers();
  dotOf.clear();
});

watch(() => [prefs.mapLayer, prefs.mapLabels], applyLayers);
watch(locale, () => { nameZoom(); syncShapes(); });
watch(() => [place.value?.lat, place.value?.lon] as const, () => { syncShapes(); fitPlace(); syncSight(); });
watch(() => [prefs.findNear, prefs.findSight, prefs.findRadius, prefs.findReach] as const, () => { syncShapes(); fitPlace(); });
watch(groups, syncDots);
watch(() => Object.keys(work.files).length + work.undoSteps, syncDots);
watch(() => [ui.hoverMid, ui.current] as const, syncRing);
watch(() => [ui.current, finder.headings.asked] as const, syncSight);
</script>

<template>
  <section class="wmap" :class="{ 'wmap--armed': armed }" :aria-label="t('map-title')">
    <div class="wmap__view">
      <div ref="el" class="wmap__canvas" />

      <div class="wmap__search">
        <WikidataLookup clear-on-select :placeholder="t('map-search-placeholder')" :aria-label="t('map-search-placeholder')" @select="goToItem" />
      </div>

      <div class="wmap__tools">
        <cdx-toggle-button-group v-model="prefs.mapLayer" :buttons="layerButtons" />
        <cdx-button
          v-if="prefs.mapLayer === 'satellite'"
          v-tooltip="t('map-labels')"
          :aria-label="t('map-labels')"
          :aria-pressed="prefs.mapLabels"
          :class="{ 'wmap__tool--on': prefs.mapLabels }"
          @click="prefs.mapLabels = !prefs.mapLabels"
        >
          <cdx-icon :icon="cdxIconTextStyle" size="small" />
        </cdx-button>
      </div>

      <div v-if="armed" class="wmap__banner" role="status">
        <span>{{ t(hasPlace ? 'map-choose-other' : 'map-choose') }}</span>
        <cdx-button v-if="hasPlace" weight="quiet" size="small" :aria-label="t('cancel')" @click="choosing = false">
          <cdx-icon :icon="cdxIconClose" size="small" />
        </cdx-button>
      </div>
    </div>

    <div class="wmap__foot">
      <ul class="wmap__legend" :aria-label="t('map-legend')">
        <li><span class="wmap__dot wmap__dot--object" aria-hidden="true" />{{ t('map-legend-object') }}</li>
        <li><span class="wmap__dot wmap__dot--camera" aria-hidden="true" />{{ t('map-legend-camera') }}</li>
        <li><span class="wmap__dot wmap__dot--done" aria-hidden="true" />{{ t('map-legend-done') }}</li>
      </ul>
      <span class="wmap__place">
        <cdx-button v-if="hasPlace && !choosing" size="small" weight="quiet" @click="choosing = true">
          <cdx-icon :icon="cdxIconMapPin" size="small" /> {{ t('map-place-other') }}
        </cdx-button>
        <cdx-button v-if="work.place && finder.details?.coord" size="small" weight="quiet" @click="ownPlace">{{ t('map-place-own') }}</cdx-button>
      </span>
    </div>
  </section>
</template>

<style scoped>
.wmap { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--background-color-base); }
.wmap__view { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; background: var(--background-color-neutral); isolation: isolate; }
.wmap__canvas { position: absolute; inset: 0; }
.wmap--armed :deep(.leaflet-container), .wmap--armed :deep(.leaflet-interactive) { cursor: crosshair; }

.wmap__search { position: absolute; top: 10px; left: 54px; right: 10px; max-width: 260px; z-index: 700; }
/* Codex gives a text field 256px at least; a narrow map has less. */
.wmap__search :deep(.cdx-text-input) { min-width: 0; }

.wmap__tools { position: absolute; right: 10px; bottom: 26px; z-index: 500; display: flex; gap: 4px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
.wmap__tools :deep(.cdx-button), .wmap__tools :deep(.cdx-toggle-button) { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); }
.wmap__tools :deep(.cdx-button) { min-width: 32px; padding-inline: 6px; }
.wmap__tool--on { background-color: var(--background-color-progressive-subtle) !important; border-color: var(--border-color-progressive) !important; }
.wmap__tool--on :deep(.cdx-icon) { color: var(--color-progressive); }

.wmap__banner {
  position: absolute;
  left: 50%;
  top: 56px;
  transform: translateX(-50%);
  z-index: 500;
  max-width: calc(100% - 24px);
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 2px;
  font-size: 0.8125rem;
  line-height: 1.4;
  color: var(--color-inverted-fixed, #fff);
  background: var(--background-color-progressive, #36c);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);
}
.wmap__banner .cdx-button--weight-quiet :deep(.cdx-icon) { color: #fff; }

.wmap__foot { flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px 12px; padding: 3px 6px 3px 10px; }
.wmap__legend {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
  color: var(--color-subtle);
  font-size: 0.75rem;
  line-height: 1.5;
}
.wmap__legend li { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.wmap__dot { flex: none; width: 11px; height: 11px; border-radius: 50%; border: 1.5px solid #202122; }
.wmap__dot--object { background: #fc3; }
.wmap__dot--camera { background: #fff; }
.wmap__dot--done { background: #3ddc97; }
.wmap__place { display: inline-flex; flex-wrap: wrap; gap: 2px; margin-inline-start: auto; }
</style>

<style>
/* Leaflet creates these outside the component's scope. */
.wm-place { display: flex; align-items: center; justify-content: center; cursor: move; }
.wm-place span {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #36c;
  border: 3px solid #fff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 1px 4px rgba(0, 0, 0, 0.6);
}
</style>
