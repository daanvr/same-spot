<script setup lang="ts">
/**
 * The map: where the spots are in the world. Each spot with a location is a
 * pin with, if it has one, a circle for its radius in metres. Camera positions
 * recorded on Commons are shown for orientation. Satellite imagery by default,
 * since the point is recognising the place.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CdxButton, CdxIcon, CdxToggleButtonGroup, type ButtonGroupItem } from '@wikimedia/codex';
import { useToast } from '@/toast';
import { cdxIconCamera, cdxIconClose, cdxIconImageLayoutFrameless, cdxIconTextStyle } from '@wikimedia/codex-icons';
import WikidataLookup from '../WikidataLookup.vue';
import { getItems, type ItemSuggestion } from '@/api/wikidata';
import { fileName } from '@/api/commons';
import { destination, distanceM } from '@/lib/geo';
import { round6 } from '@/lib/model';
import { getSpot, store, updateSpot } from '@/stores/sets';
import { prefs, setActiveSpot, ui, type MapLayer } from '@/stores/ui';
import { locale, t } from '@/i18n';

const props = defineProps<{ readonly?: boolean }>();

const el = ref<HTMLElement | null>(null);
const toast = useToast();
let map: L.Map | null = null;
let observer: ResizeObserver | null = null;
const bases: Partial<Record<MapLayer, L.TileLayer>> = {};
let labelLayers: L.TileLayer[] = [];

interface SpotLayers {
  marker: L.Marker;
  circle: L.Circle | null;
  handle: L.Marker | null;
  dragging: boolean;
}
const spotLayers = new Map<string, SpotLayers>();
const cameraLayers = new Map<string, L.Marker>();
const group = L.layerGroup();

const spots = computed(() => store.set?.spots ?? []);
const files = computed(() => store.set?.files ?? []);
const activeSpot = computed(() => getSpot(ui.activeSpotId));
const hasAnything = computed(() => spots.value.some((s) => s.geo) || (prefs.showCameras && files.value.some((f) => f.camera)));

const layerButtons = computed<ButtonGroupItem[]>(() => [
  { value: 'satellite', label: t('map-layer-satellite') },
  { value: 'streets', label: t('map-layer-streets') },
]);

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';

/** Tooltip content as a text-only element: names come from users and wiki pages. */
function textNode(text: string): HTMLElement {
  const span = document.createElement('span');
  span.textContent = text;
  return span;
}

function applyLayers() {
  if (!map) return;
  for (const [name, layer] of Object.entries(bases)) {
    if (name === prefs.mapLayer) layer.addTo(map);
    else layer.remove();
  }
  const showLabels = prefs.mapLayer === 'satellite' && prefs.mapLabels;
  for (const layer of labelLayers) {
    if (showLabels) layer.addTo(map);
    else layer.remove();
  }
}

// ---- Spot pins ----------------------------------------------------------------------------

const pinIcon = (color: string) => L.divIcon({
  className: 'ss-pin',
  html: `<span class="ss-pin__dot" style="--c:${/^#[0-9a-f]{6}$/i.test(color) ? color : '#36c'}"></span>`,
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});
const handleIcon = L.divIcon({ className: 'ss-handle', html: '<span></span>', iconSize: [18, 18], iconAnchor: [9, 9] });
const cameraIcon = L.divIcon({
  className: 'ss-cam',
  html: '<span><svg viewBox="0 0 20 20" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M10 5.5a5 5 0 1 0 0 10 5 5 0 0 0 0-10m0 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6M17.7 3H15l-1.5-2h-7L5 3H2.3A2.3 2.3 0 0 0 0 5.3v10.4A2.3 2.3 0 0 0 2.3 18h15.4a2.3 2.3 0 0 0 2.3-2.3V5.3A2.3 2.3 0 0 0 17.7 3"/></svg></span>',
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

function removeSpotLayers(id: string) {
  const l = spotLayers.get(id);
  if (!l) return;
  l.marker.remove();
  l.circle?.remove();
  l.handle?.remove();
  spotLayers.delete(id);
}

function syncSpots() {
  if (!map) return;
  const seen = new Set<string>();
  const focusId = ui.hoverSpotId || ui.activeSpotId;

  for (const spot of spots.value) {
    const geo = spot.geo;
    if (!geo) continue;
    seen.add(spot.id);
    const active = spot.id === ui.activeSpotId;
    const hover = spot.id === ui.hoverSpotId;
    const dim = !!focusId && spot.id !== focusId;
    const editable = active && !props.readonly;
    const ll: L.LatLngTuple = [geo.lat, geo.lon];

    let l = spotLayers.get(spot.id);
    if (!l) {
      const marker = L.marker(ll, { icon: pinIcon(spot.color), keyboard: true, riseOnHover: true, draggable: true });
      marker.bindTooltip('', { permanent: true, direction: 'top', offset: [0, -13], className: 'ss-tip' });
      const entry: SpotLayers = { marker, circle: null, handle: null, dragging: false };
      const id = spot.id;
      marker.on('click', () => setActiveSpot(id));
      marker.on('mouseover', () => { ui.hoverSpotId = id; });
      marker.on('mouseout', () => { if (ui.hoverSpotId === id) ui.hoverSpotId = null; });
      marker.on('dragstart', () => { entry.dragging = true; });
      marker.on('drag', () => {
        const p = marker.getLatLng();
        entry.circle?.setLatLng(p);
        const radius = getSpot(id)?.geo?.radius ?? 0;
        if (entry.handle && radius > 0) {
          const h = destination({ lat: p.lat, lon: p.lng }, 90, radius);
          entry.handle.setLatLng([h.lat, h.lon]);
        }
      });
      marker.on('dragend', () => {
        entry.dragging = false;
        const p = marker.getLatLng();
        const cur = getSpot(id)?.geo;
        updateSpot(id, { geo: { lat: round6(p.lat), lon: round6(p.lng), radius: cur?.radius ?? 0 } });
      });
      marker.addTo(group);
      spotLayers.set(spot.id, entry);
      l = entry;
    }

    if (!l.dragging) l.marker.setLatLng(ll);
    l.marker.setZIndexOffset(active ? 1000 : hover ? 900 : 0);
    if (editable) l.marker.dragging?.enable();
    else l.marker.dragging?.disable();
    const node = l.marker.getElement();
    if (node) {
      node.classList.toggle('ss-pin--active', active);
      node.classList.toggle('ss-pin--hover', hover);
      node.classList.toggle('ss-pin--dim', dim);
      node.classList.toggle('ss-pin--editable', editable);
      (node.querySelector('.ss-pin__dot') as HTMLElement | null)?.style.setProperty('--c', spot.color);
    }
    const tip = l.marker.getTooltip();
    if (tip) {
      tip.setContent(textNode(spot.label));
      const tipNode = tip.getElement();
      tipNode?.classList.toggle('ss-tip--active', active || hover);
      tipNode?.classList.toggle('ss-tip--dim', dim);
    }

    // Radius circle.
    if (geo.radius > 0) {
      if (!l.circle) l.circle = L.circle(ll, { radius: geo.radius, interactive: false }).addTo(group);
      const dragging = l.dragging || !!(l.handle as any)?._ssDragging;
      if (!dragging) {
        l.circle.setLatLng(ll);
        l.circle.setRadius(geo.radius);
      }
      l.circle.setStyle({
        color: spot.color,
        weight: active || hover ? 3 : 2,
        opacity: dim ? 0.4 : 1,
        fillColor: spot.color,
        fillOpacity: dim ? 0.05 : active || hover ? 0.24 : 0.14,
      });
    } else if (l.circle) {
      l.circle.remove();
      l.circle = null;
    }

    // Handle on the circle's edge to drag the radius (active spot only).
    if (editable && geo.radius > 0) {
      const h = destination(geo, 90, geo.radius);
      if (!l.handle) {
        const handle = L.marker([h.lat, h.lon], { icon: handleIcon, draggable: true, zIndexOffset: 1200, keyboard: false, title: t('map-radius-handle') });
        const id = spot.id;
        const entry = l;
        handle.on('dragstart', () => { (handle as any)._ssDragging = true; });
        handle.on('drag', () => {
          const c = getSpot(id)?.geo;
          if (!c) return;
          const p = handle.getLatLng();
          entry.circle?.setRadius(Math.max(1, distanceM(c, { lat: p.lat, lon: p.lng })));
        });
        handle.on('dragend', () => {
          (handle as any)._ssDragging = false;
          const c = getSpot(id)?.geo;
          if (!c) return;
          const p = handle.getLatLng();
          const d = distanceM(c, { lat: p.lat, lon: p.lng });
          updateSpot(id, { geo: { ...c, radius: d < 1 ? 0 : Math.round(d * 10) / 10 } });
        });
        handle.addTo(group);
        l.handle = handle;
      } else if (!(l.handle as any)._ssDragging && !l.dragging) {
        l.handle.setLatLng([h.lat, h.lon]);
      }
    } else if (l.handle) {
      l.handle.remove();
      l.handle = null;
    }
  }
  for (const id of [...spotLayers.keys()]) if (!seen.has(id)) removeSpotLayers(id);
  arrangeTips();
}

/** Where a pin's name goes: above it by default, on another side when pins share a place. */
const TIP_SIDES: Array<{ direction: L.Direction; offset: L.PointTuple }> = [
  { direction: 'top', offset: [0, -13] },
  { direction: 'bottom', offset: [0, 13] },
  { direction: 'right', offset: [13, 0] },
  { direction: 'left', offset: [-13, 0] },
];

/**
 * Spots are often at (nearly) the same place — a detail of a building and the
 * building itself. Their names would be printed on top of each other, so each
 * pin that is close to an earlier one puts its name on the next free side.
 */
function arrangeTips() {
  if (!map) return;
  const placed: L.Point[] = [];
  for (const spot of spots.value) {
    const tip = spotLayers.get(spot.id)?.marker.getTooltip();
    if (!tip || !spot.geo) continue;
    const point = map.latLngToContainerPoint([spot.geo.lat, spot.geo.lon]);
    const near = placed.filter((q) => q.distanceTo(point) < 34).length;
    placed.push(point);
    const side = TIP_SIDES[near % TIP_SIDES.length];
    if (tip.options.direction !== side.direction) {
      tip.options.direction = side.direction;
      tip.options.offset = L.point(side.offset);
      tip.update();
    }
  }
}

// ---- Camera positions ---------------------------------------------------------------------

function syncCameras() {
  if (!map) return;
  const seen = new Set<string>();
  if (prefs.showCameras) {
    files.value.forEach((f, i) => {
      if (!f.camera) return;
      seen.add(f.mid);
      let marker = cameraLayers.get(f.mid);
      if (!marker) {
        marker = L.marker([f.camera.lat, f.camera.lon], { icon: cameraIcon, keyboard: false, zIndexOffset: -500 });
        const mid = f.mid;
        marker.on('mouseover', () => { ui.hoverMid = mid; });
        marker.on('mouseout', () => { if (ui.hoverMid === mid) ui.hoverMid = null; });
        marker.on('click', () => { ui.focusMid = mid; });
        marker.bindTooltip('', { direction: 'top', offset: [0, -10], className: 'ss-tip ss-tip--cam' });
        marker.addTo(group);
        cameraLayers.set(f.mid, marker);
      }
      marker.setLatLng([f.camera.lat, f.camera.lon]);
      marker.getTooltip()?.setContent(textNode(`${i + 1} · ${fileName(f.title)}`));
      marker.getElement()?.classList.toggle('ss-cam--hover', ui.hoverMid === f.mid);
    });
  }
  for (const [mid, marker] of [...cameraLayers]) {
    if (!seen.has(mid)) {
      marker.remove();
      cameraLayers.delete(mid);
    }
  }
}

// ---- Framing ------------------------------------------------------------------------------

function boundsOfAll(): L.LatLngBounds | null {
  const bounds = L.latLngBounds([]);
  for (const s of spots.value) {
    if (!s.geo) continue;
    if (s.geo.radius > 0) {
      for (const bearing of [0, 90, 180, 270]) {
        const p = destination(s.geo, bearing, s.geo.radius);
        bounds.extend([p.lat, p.lon]);
      }
    } else bounds.extend([s.geo.lat, s.geo.lon]);
  }
  if (prefs.showCameras) for (const f of files.value) if (f.camera) bounds.extend([f.camera.lat, f.camera.lon]);
  return bounds.isValid() ? bounds : null;
}

function fitAll(animate = true) {
  if (!map) return;
  const bounds = boundsOfAll();
  if (!bounds) {
    map.setView([25, 5], 2, { animate });
    return;
  }
  map.fitBounds(bounds.pad(0.25), { maxZoom: 18, animate });
}

function focusSpot(id: string | null) {
  const geo = getSpot(id)?.geo;
  if (!map || !geo) return;
  if (geo.radius > 0) {
    const bounds = L.latLngBounds([]);
    for (const bearing of [0, 90, 180, 270]) {
      const p = destination(geo, bearing, geo.radius);
      bounds.extend([p.lat, p.lon]);
    }
    map.flyToBounds(bounds.pad(0.6), { maxZoom: 19, duration: 0.6 });
  } else {
    map.flyTo([geo.lat, geo.lon], Math.max(map.getZoom(), 17), { duration: 0.6 });
  }
}

async function goToItem(item: ItemSuggestion) {
  try {
    const details = (await getItems([item.id], locale.value)).get(item.id);
    if (!details?.coord) {
      toast.warning(t('map-search-no-coord', item.label));
      return;
    }
    map?.flyTo([details.coord.lat, details.coord.lon], 17, { duration: 0.8 });
  } catch {
    toast.error(t('error-network'));
  }
}

function onMapClick(e: L.LeafletMouseEvent) {
  const spot = activeSpot.value;
  if (!ui.geoArmed || !spot || props.readonly) return;
  updateSpot(spot.id, { geo: { lat: round6(e.latlng.lat), lon: round6(e.latlng.lng), radius: spot.geo?.radius ?? 0 } });
  ui.geoArmed = false;
}

/** Leaflet's own zoom buttons, named in the interface language. */
function nameZoomButtons() {
  const box = map?.zoomControl?.getContainer();
  if (!box) return;
  for (const [selector, text] of [['.leaflet-control-zoom-in', t('zoom-in')], ['.leaflet-control-zoom-out', t('zoom-out')]]) {
    const button = box.querySelector<HTMLElement>(selector);
    if (!button) continue;
    button.title = text;
    button.setAttribute('aria-label', text);
  }
}

onMounted(() => {
  map = L.map(el.value!, { zoomControl: true, attributionControl: true, worldCopyJump: true, zoomSnap: 0.5 });
  nameZoomButtons();
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
  bases.satellite = L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, {
    maxNativeZoom: 19,
    maxZoom: 21,
    attribution: 'Imagery © <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics',
  });
  bases.streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxNativeZoom: 19,
    maxZoom: 21,
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  });
  labelLayers = [
    L.tileLayer(`${ESRI}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 19, maxZoom: 21, zIndex: 2, opacity: 0.9 }),
    L.tileLayer(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 19, maxZoom: 21, zIndex: 3 }),
  ];
  group.addTo(map);
  map.on('click', onMapClick);
  map.on('zoomend', arrangeTips);
  applyLayers();
  map.setView([25, 5], 2);
  syncSpots();
  syncCameras();
  fitAll(false);

  observer = new ResizeObserver(() => map?.invalidateSize({ pan: false }));
  observer.observe(el.value!);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  map?.remove();
  map = null;
  spotLayers.clear();
  cameraLayers.clear();
  group.clearLayers();
});

watch(() => [prefs.mapLayer, prefs.mapLabels], applyLayers);
watch(locale, nameZoomButtons);
watch(() => [spots.value, ui.activeSpotId, ui.hoverSpotId, props.readonly, locale.value], syncSpots, { deep: true });
watch(() => [files.value, ui.hoverMid, prefs.showCameras], syncCameras, { deep: true });
watch(() => store.set?.id, () => { syncSpots(); syncCameras(); fitAll(false); });
watch(() => ui.mapFocus.tick, () => focusSpot(ui.mapFocus.spotId));
// A spot that just got a location which is out of view: bring it in.
watch(() => activeSpot.value?.geo, (geo, before) => {
  if (!map || !geo || before) return;
  if (!map.getBounds().contains([geo.lat, geo.lon])) focusSpot(ui.activeSpotId);
});
</script>

<template>
  <section class="map" :class="{ 'map--armed': ui.geoArmed }" :aria-label="t('map-title')">
    <div ref="el" class="map__canvas" />

    <div class="map__search">
      <WikidataLookup clear-on-select :placeholder="t('map-search-placeholder')" :aria-label="t('map-search-placeholder')" @select="goToItem" />
    </div>

    <div class="map__tools">
      <cdx-toggle-button-group v-model="prefs.mapLayer" class="map__layers" :buttons="layerButtons" />
      <cdx-button
        v-if="prefs.mapLayer === 'satellite'"
        v-tooltip="t('map-labels')"
        :aria-label="t('map-labels')"
        :aria-pressed="prefs.mapLabels"
        :class="{ 'map__tool--on': prefs.mapLabels }"
        @click="prefs.mapLabels = !prefs.mapLabels"
      >
        <cdx-icon :icon="cdxIconTextStyle" size="small" />
      </cdx-button>
      <cdx-button
        v-tooltip="t('map-cameras')"
        :aria-label="t('map-cameras')"
        :aria-pressed="prefs.showCameras"
        :class="{ 'map__tool--on': prefs.showCameras }"
        @click="prefs.showCameras = !prefs.showCameras"
      >
        <cdx-icon :icon="cdxIconCamera" size="small" />
      </cdx-button>
      <cdx-button v-tooltip="t('map-fit')" :aria-label="t('map-fit')" @click="fitAll()">
        <cdx-icon :icon="cdxIconImageLayoutFrameless" size="small" />
      </cdx-button>
    </div>

    <div v-if="ui.geoArmed && activeSpot" class="map__banner" role="status">
      <span>{{ t('map-armed', activeSpot.label) }}</span>
      <cdx-button weight="quiet" size="small" :aria-label="t('cancel')" @click="ui.geoArmed = false">
        <cdx-icon :icon="cdxIconClose" size="small" />
      </cdx-button>
    </div>
    <p v-else-if="!hasAnything" class="map__empty">{{ t(readonly ? 'map-empty-readonly' : 'map-empty') }}</p>
  </section>
</template>

<style scoped>
.map { position: relative; min-height: 0; min-width: 0; background: var(--background-color-neutral); isolation: isolate; }
.map__canvas { position: absolute; inset: 0; }
.map--armed :deep(.leaflet-container) { cursor: crosshair; }
.map--armed :deep(.leaflet-interactive) { cursor: crosshair; }

.map__search { position: absolute; top: 10px; left: 54px; right: 10px; max-width: 260px; z-index: 500; }
/* Codex gives a text field 256px at least; a narrow map has less. */
.map__search :deep(.cdx-text-input) { min-width: 0; }
.map__tools {
  position: absolute;
  right: 10px;
  bottom: 26px;
  z-index: 500;
  display: flex;
  gap: 4px;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.map__tools :deep(.cdx-button), .map__tools :deep(.cdx-toggle-button) { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); }
.map__tools :deep(.cdx-button) { min-width: 32px; padding-inline: 6px; }
.map__tool--on { background-color: var(--background-color-progressive-subtle) !important; border-color: var(--border-color-progressive) !important; }
.map__tool--on :deep(.cdx-icon) { color: var(--color-progressive); }

.map__banner, .map__empty {
  position: absolute;
  left: 50%;
  bottom: 70px;
  transform: translateX(-50%);
  z-index: 500;
  max-width: calc(100% - 24px);
  margin: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 2px;
  font-size: 0.8125rem;
  line-height: 1.4;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);
}
.map__banner { color: var(--color-inverted-fixed, #fff); background: var(--background-color-progressive, #36c); white-space: nowrap; }
.map__banner :deep(.cdx-icon) { color: #fff; }
.map__empty { color: var(--color-base); background: var(--background-color-base); text-align: center; pointer-events: none; }
</style>

<style>
/* Leaflet creates these outside the component's scope. */
.leaflet-container { font-family: inherit; background: #1b1c1e; }
.ss-pin { display: flex; align-items: center; justify-content: center; transition: opacity 0.12s; }
.ss-pin__dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--c);
  border: 2.5px solid #fff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 1px 4px rgba(0, 0, 0, 0.6);
  transition: transform 0.12s;
}
.ss-pin--active .ss-pin__dot, .ss-pin--hover .ss-pin__dot { transform: scale(1.3); }
.ss-pin--hover .ss-pin__dot { animation: ss-pin-pulse 1.1s ease-out infinite; }
.ss-pin--dim { opacity: 0.45; }
.ss-pin--editable { cursor: move; }
@keyframes ss-pin-pulse {
  0% { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 0 0 0 var(--c); }
  100% { box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 0 0 16px transparent; }
}
@media (prefers-reduced-motion: reduce) { .ss-pin--hover .ss-pin__dot { animation: none; } }

.ss-handle { display: flex; align-items: center; justify-content: center; cursor: ew-resize; }
.ss-handle span { width: 10px; height: 10px; border-radius: 50%; background: #fff; border: 2px solid #202122; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.6); }

.ss-cam { display: flex; align-items: center; justify-content: center; }
.ss-cam span {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: #202122;
  background: rgba(255, 255, 255, 0.88);
  border: 1px solid rgba(0, 0, 0, 0.55);
  transition: transform 0.12s, background-color 0.12s;
}
.ss-cam--hover span { transform: scale(1.35); background: #fff; border-color: #36c; color: #36c; }

.leaflet-tooltip.ss-tip {
  padding: 1px 6px;
  border: 0;
  border-radius: 2px;
  color: #fff;
  background: rgba(0, 0, 0, 0.72);
  font-size: 12px;
  font-weight: 600;
  box-shadow: none;
  white-space: nowrap;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.leaflet-tooltip.ss-tip::before { display: none; }
.leaflet-tooltip.ss-tip--active { background: rgba(0, 0, 0, 0.9); font-size: 13px; z-index: 2; }
.leaflet-tooltip.ss-tip--dim { opacity: 0.45 !important; }
.leaflet-tooltip.ss-tip--cam { font-weight: 400; }
</style>
