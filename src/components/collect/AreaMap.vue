<script setup lang="ts">
/**
 * The map for collecting photos by where they are. Pick a point with a radius
 * or draw an area corner by corner; every photo located there shows as a dot.
 * A dot and its thumbnail in the list light up together, and a click on a dot
 * opens the photos at that place.
 *
 * The area itself lives in the Collect view (`area`, `tool`); this component
 * draws it, lets it be dragged, and says what was clicked.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { CdxButton, CdxIcon, CdxToggleButtonGroup, type ButtonGroupItem } from '@wikimedia/codex';
import { cdxIconCheck, cdxIconClose, cdxIconTextStyle, cdxIconUndo } from '@wikimedia/codex-icons';
import WikidataLookup from '../WikidataLookup.vue';
import { getItems, type ItemSuggestion } from '@/api/wikidata';
import { fileName } from '@/api/commons';
import type { Candidate, PickedPlace } from '@/api/located';
import { boundsOf, centerOf, unwrap, validArea, type Area, type AreaTool } from '@/lib/area';
import { destination, distanceM, formatMeters } from '@/lib/geo';
import { applyBaseLayers, createBaseLayers, LEAFLET_PREFIX, nameZoomButtons, type BaseLayers } from '@/lib/mapLayers';
import { round6, type LatLon } from '@/lib/model';
import { hasFile, store } from '@/stores/sets';
import { prefs, ui } from '@/stores/ui';
import { useToast } from '@/toast';
import { locale, t } from '@/i18n';

const props = defineProps<{
  area: Area | null;
  tool: AreaTool;
  /** The photos in the area: one dot per place. */
  candidates: Candidate[];
  /** The radius a new circle gets, and how small and large one may be dragged. */
  radius: number;
  minRadius: number;
  maxRadius: number;
  /** The dot whose photos are shown in the card. */
  picked: PickedPlace | null;
}>();

const emit = defineEmits<{
  (e: 'update:area', area: Area | null): void;
  (e: 'update:tool', tool: AreaTool): void;
  (e: 'update:picked', picked: PickedPlace | null): void;
  /** The photos of the dot under the pointer, or null. */
  (e: 'hover', mids: string[] | null): void;
}>();

const el = ref<HTMLElement | null>(null);
const toast = useToast();
let map: L.Map | null = null;
let layers: BaseLayers | null = null;
let observer: ResizeObserver | null = null;
/** The dots are drawn on a canvas (there can be a couple of thousand), the area as vectors under it. */
let renderer: L.Canvas | null = null;
let areaRenderer: L.SVG | null = null;
const shapes = L.layerGroup();
const dots = L.layerGroup();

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

// ---- Where things are drawn ------------------------------------------------------------------
// The map repeats the world sideways. Everything is drawn in the copy of the world that is in
// view, around one longitude, so that an area across the date line stays in one piece.
let drawnAround = 0;

function chooseCopy() {
  if (!map) return;
  const view = map.getCenter().lng;
  drawnAround = validArea(props.area) ? unwrap(centerOf(props.area).lon, view) : view;
}
const ll = (p: LatLon): L.LatLngTuple => [p.lat, unwrap(p.lon, drawnAround)];
/** A position on the map as it is stored: six decimals, longitude between -180 and 180. */
const fromMap = (p: L.LatLng): LatLon => ({ lat: round6(Math.max(-90, Math.min(90, p.lat))), lon: round6(unwrap(p.lng, 0)) });
const plain = (p: L.LatLng): LatLon => ({ lat: p.lat, lon: p.lng });
const clampRadius = (r: number) => Math.round(Math.max(props.minRadius, Math.min(props.maxRadius, r)));

// ---- The area: a circle, a polygon, or a polygon being drawn ------------------------------------
const areaStyle = (extra: L.PathOptions = {}): L.PathOptions => ({
  color: '#36c', weight: 3, fillColor: '#36c', fillOpacity: 0.12, interactive: false, ...(areaRenderer ? { renderer: areaRenderer } : {}), ...extra,
});
const centreIcon = L.divIcon({ className: 'am-centre', html: '<span></span>', iconSize: [24, 24], iconAnchor: [12, 12] });
const handleIcon = L.divIcon({ className: 'am-handle', html: '<span></span>', iconSize: [20, 20], iconAnchor: [10, 10] });
const cornerIcon = L.divIcon({ className: 'am-corner', html: '<span></span>', iconSize: [18, 18], iconAnchor: [9, 9] });
const firstCornerIcon = L.divIcon({ className: 'am-corner am-corner--first', html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 11] });

/** The corners of the polygon being drawn. */
const draft = ref<LatLon[]>([]);
let rubber: L.Polyline | null = null;

function drawCircle(area: Extract<Area, { kind: 'circle' }>) {
  const at = ll(area.center);
  const circle = L.circle(at, { ...areaStyle(), radius: area.radius }).addTo(shapes);
  const edgeOf = (centre: LatLon, radius: number): L.LatLngTuple => {
    const edge = destination(centre, 90, radius);
    return [edge.lat, unwrap(edge.lon, centre.lon)];
  };
  const centre = L.marker(at, { icon: centreIcon, draggable: true, keyboard: false, zIndexOffset: 1000, title: t('collect-map-move-point') }).addTo(shapes);
  const handle = L.marker(edgeOf({ lat: at[0], lon: at[1] }, area.radius), {
    icon: handleIcon, draggable: true, keyboard: false, zIndexOffset: 1100, title: t('map-radius-handle'),
  }).addTo(shapes);
  handle.bindTooltip(textNode(formatMeters(area.radius, locale.value)), { permanent: true, direction: 'right', offset: [10, 0], className: 'am-tip' });

  centre.on('drag', () => {
    const p = centre.getLatLng();
    circle.setLatLng(p);
    handle.setLatLng(edgeOf(plain(p), area.radius));
  });
  centre.on('dragend', () => emit('update:area', { kind: 'circle', center: fromMap(centre.getLatLng()), radius: area.radius }));

  const dragged = () => clampRadius(distanceM(plain(centre.getLatLng()), plain(handle.getLatLng())));
  handle.on('drag', () => {
    const radius = dragged();
    circle.setRadius(radius);
    handle.getTooltip()?.setContent(textNode(formatMeters(radius, locale.value)));
  });
  handle.on('dragend', () => emit('update:area', { kind: 'circle', center: area.center, radius: dragged() }));
}

/** A polygon's corners on the map, in one piece. */
function outline(points: LatLon[]): L.LatLngTuple[] {
  if (!points.length) return [];
  const first = unwrap(points[0].lon, drawnAround);
  return points.map((p) => [p.lat, unwrap(p.lon, first)]);
}

function drawPolygon(area: Extract<Area, { kind: 'polygon' }>) {
  const points = outline(area.points);
  const polygon = L.polygon(points, areaStyle()).addTo(shapes);
  const corners = points.map((p) => L.marker(p, {
    icon: cornerIcon, draggable: true, keyboard: false, zIndexOffset: 1000, title: t('collect-map-move-corner'),
  }).addTo(shapes));
  for (const corner of corners) {
    corner.on('drag', () => polygon.setLatLngs(corners.map((c) => c.getLatLng())));
    corner.on('dragend', () => emit('update:area', { kind: 'polygon', points: corners.map((c) => fromMap(c.getLatLng())) }));
  }
}

function drawDraft() {
  const points = outline(draft.value);
  if (!points.length) return;
  L.polyline(points, areaStyle({ fill: false })).addTo(shapes);
  const last = points[points.length - 1];
  rubber = L.polyline([last, last], areaStyle({ fill: false, weight: 2, dashArray: '6 6' })).addTo(shapes);
  points.forEach((p, i) => {
    // From three corners on, the first one closes the area.
    const closes = i === 0 && points.length >= 3;
    const corner = L.marker(p, {
      icon: closes ? firstCornerIcon : cornerIcon,
      keyboard: false,
      interactive: closes,
      bubblingMouseEvents: false,
      zIndexOffset: closes ? 1100 : 1000,
      ...(closes ? { title: t('collect-map-finish') } : {}),
    }).addTo(shapes);
    if (closes) corner.on('click', finishPolygon);
  });
}

function syncShapes() {
  if (!map) return;
  chooseCopy();
  shapes.clearLayers();
  rubber = null;
  // While an area is being drawn, the one before it is out of sight; it comes back if the drawing is called off.
  if (props.tool === 'polygon') drawDraft();
  else if (validArea(props.area)) {
    if (props.area.kind === 'circle') drawCircle(props.area);
    else drawPolygon(props.area);
  }
}

// ---- Drawing: what a click does -----------------------------------------------------------------
function onMapClick(e: { latlng: L.LatLng }) {
  if (!map) return;
  if (props.tool === 'point') {
    emit('update:area', { kind: 'circle', center: fromMap(e.latlng), radius: clampRadius(props.radius) });
    emit('update:tool', 'none');
    return;
  }
  if (props.tool === 'polygon') {
    const points = outline(draft.value);
    const here = map.latLngToContainerPoint(e.latlng);
    if (points.length) {
      // The second click of a double-click lands on the corner just made.
      if (map.latLngToContainerPoint(points[points.length - 1]).distanceTo(here) < 6) return;
      if (points.length >= 3 && map.latLngToContainerPoint(points[0]).distanceTo(here) < 12) {
        finishPolygon();
        return;
      }
    }
    draft.value = [...draft.value, fromMap(e.latlng)];
    return;
  }
  if (props.picked) emit('update:picked', null);
}

function onMapMove(e: L.LeafletMouseEvent) {
  if (!rubber) return;
  const from = rubber.getLatLngs()[0] as L.LatLng;
  rubber.setLatLngs([from, e.latlng]);
}

function finishPolygon() {
  const points = draft.value;
  if (points.length < 3) return;
  draft.value = [];
  emit('update:area', { kind: 'polygon', points });
  emit('update:tool', 'none');
}
function undoCorner() {
  draft.value = draft.value.slice(0, -1);
}
function cancelTool() {
  draft.value = [];
  emit('update:tool', 'none');
}

function onKey(e: KeyboardEvent) {
  if (props.tool === 'none' && !props.picked) return;
  const target = e.target as HTMLElement | null;
  if (target?.closest('input, textarea, select, [contenteditable], .cdx-dialog')) return;
  if (e.key === 'Escape') {
    if (props.tool !== 'none') cancelTool();
    else emit('update:picked', null);
    return;
  }
  if (props.tool !== 'polygon' || target?.closest('button, a')) return;
  if (e.key === 'Enter' && draft.value.length >= 3) finishPolygon();
  else if (e.key === 'Backspace' || e.key === 'Delete') undoCorner();
}

// ---- Dots: the photos in the area ---------------------------------------------------------------
interface Group {
  at: LatLon;
  mids: string[];
  titles: string[];
  by: 'object' | 'camera';
}

/** Photos at the same place (to about a metre) share a dot. */
const groups = computed<Group[]>(() => {
  const byPlace = new Map<string, Group>();
  for (const c of props.candidates) {
    const key = `${c.at.lat.toFixed(5)},${c.at.lon.toFixed(5)}`;
    let g = byPlace.get(key);
    if (!g) byPlace.set(key, (g = { at: c.at, mids: [], titles: [], by: c.by }));
    g.mids.push(c.mid);
    g.titles.push(c.title);
    if (c.by === 'object') g.by = 'object';
  }
  return [...byPlace.values()];
});

const dotOf = new Map<string, L.CircleMarker>();
let tip: L.Tooltip | null = null;
let rings: L.CircleMarker[] = [];

const chosen = (g: Group) => g.mids.filter((mid) => hasFile(mid)).length;

/** Amber for a subject's position, white for a camera's, blue for what is in the set; larger for more photos. */
function dotStyle(g: Group): L.CircleMarkerOptions {
  const n = g.mids.length;
  const radius = n === 1 ? 4.5 : Math.min(12, 4.5 + Math.log2(n) * 1.5);
  const inSet = chosen(g);
  if (inSet === n) return { radius, color: '#fff', weight: 2, fillColor: '#36c', fillOpacity: 1 };
  const ringed = inSet ? { color: '#36c', weight: 3 } : { color: '#202122', weight: 1.5 };
  return { radius, ...ringed, fillColor: g.by === 'object' ? '#fc3' : '#fff', fillOpacity: 0.95 };
}

function syncDots() {
  if (!map || !renderer) return;
  chooseCopy();
  dots.clearLayers();
  dotOf.clear();
  rings = [];
  tip?.remove();
  // Cameras underneath, subjects over them, what is in the set on top.
  const rank = (g: Group) => (chosen(g) ? 2 : g.by === 'object' ? 1 : 0);
  for (const g of [...groups.value].sort((a, b) => rank(a) - rank(b))) {
    const dot = L.circleMarker(ll(g.at), { renderer, bubblingMouseEvents: false, ...dotStyle(g) });
    dot.on('mouseover', () => {
      emit('hover', g.mids);
      tip ??= L.tooltip({ direction: 'top', offset: [0, -6], className: 'am-tip', opacity: 1 });
      tip.setLatLng(dot.getLatLng()).setContent(textNode(g.mids.length === 1 ? fileName(g.titles[0]) : t('collect-map-dot-many', g.mids.length)));
      map?.openTooltip(tip);
    });
    dot.on('mouseout', () => {
      emit('hover', null);
      tip?.remove();
    });
    dot.on('click', (e) => {
      // While a point or a corner is being placed, a dot is just part of the map.
      if (props.tool !== 'none') onMapClick(e);
      else emit('update:picked', { at: g.at, mids: g.mids });
    });
    dot.addTo(dots);
    for (const mid of g.mids) dotOf.set(mid, dot);
  }
  syncRing();
}

/** A ring around the dot of the photo under the pointer in the list. */
function syncRing() {
  for (const r of rings) r.remove();
  rings = [];
  const dot = ui.hoverMid ? dotOf.get(ui.hoverMid) : null;
  if (!dot || !renderer) return;
  const radius = (dot.options.radius ?? 5) + 6;
  rings = [
    L.circleMarker(dot.getLatLng(), { renderer, radius, color: '#202122', weight: 6, opacity: 0.55, fill: false, interactive: false }),
    L.circleMarker(dot.getLatLng(), { renderer, radius, color: '#fff', weight: 3, fill: false, interactive: false }),
  ];
  for (const r of rings) r.addTo(dots);
  dot.bringToFront();
}

// ---- The card with the photos of a dot ----------------------------------------------------------
const cardStyle = ref<Record<string, string> | null>(null);

function placeCard() {
  if (!map || !props.picked) {
    cardStyle.value = null;
    return;
  }
  const p = map.latLngToContainerPoint(ll(props.picked.at));
  const size = map.getSize();
  const width = Math.min(300, size.x - 16);
  const x = Math.max(width / 2 + 8, Math.min(size.x - width / 2 - 8, p.x));
  // Above the dot when it is in the lower half of the map, below it otherwise.
  const above = p.y > size.y / 2;
  cardStyle.value = {
    left: `${x}px`,
    top: `${p.y}px`,
    width: `${width}px`,
    maxHeight: `${Math.max(120, above ? p.y - 70 : size.y - p.y - 76)}px`,
    transform: above ? 'translate(-50%, calc(-100% - 14px))' : 'translate(-50%, 14px)',
  };
}

// ---- Getting around -----------------------------------------------------------------------------
function fitTo(area: Area | null | undefined, animate = true) {
  if (!map || !validArea(area)) return;
  const box = boundsOf(area);
  const mid = unwrap((box.west + box.east) / 2, map.getCenter().lng);
  const half = (box.east - box.west) / 2;
  map.fitBounds([[box.south, mid - half], [box.north, mid + half]], { padding: [36, 36], maxZoom: 19, animate });
}

/** Where the set already is: its spots and the positions of its photos. */
function fitSet() {
  if (!map) return;
  const bounds = L.latLngBounds([]);
  for (const s of store.set?.spots ?? []) if (s.geo) bounds.extend([s.geo.lat, s.geo.lon]);
  for (const f of store.set?.files ?? []) {
    if (f.object) bounds.extend([f.object.lat, f.object.lon]);
    if (f.camera) bounds.extend([f.camera.lat, f.camera.lon]);
  }
  if (bounds.isValid()) map.fitBounds(bounds.pad(0.3), { maxZoom: 17, animate: false });
  else map.setView([25, 5], 2);
}

async function goToItem(item: ItemSuggestion) {
  try {
    const details = (await getItems([item.id], locale.value)).get(item.id);
    if (!details?.coord) {
      toast.warning(t('map-search-no-coord', item.label));
      return;
    }
    // Looking for a place means: the photos around it. Unless an area is being drawn or was drawn.
    if (props.tool !== 'polygon' && props.area?.kind !== 'polygon') {
      const area: Area = { kind: 'circle', center: { lat: round6(details.coord.lat), lon: round6(details.coord.lon) }, radius: clampRadius(props.area?.radius ?? props.radius) };
      emit('update:area', area);
      emit('update:tool', 'none');
      fitTo(area);
    } else {
      map?.flyTo([details.coord.lat, unwrap(details.coord.lon, map.getCenter().lng)], 16, { duration: 0.8 });
    }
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
  // The area lies under the dots, and the dots under the handles (which are markers).
  map.createPane('am-area').style.zIndex = '380';
  map.createPane('am-dots').style.zIndex = '420';
  areaRenderer = L.svg({ pane: 'am-area' });
  renderer = L.canvas({ pane: 'am-dots', padding: 0.5, tolerance: 4 });
  // A view to start from (a map without one cannot say where it is); the imagery is added
  // once the real view is set, so that nothing is fetched for this one.
  map.setView([25, 5], 2, { animate: false });
  if (validArea(props.area)) fitTo(props.area, false);
  else fitSet();
  nameZoom();
  map.attributionControl.setPrefix(LEAFLET_PREFIX);
  layers = createBaseLayers();
  applyLayers();
  shapes.addTo(map);
  dots.addTo(map);
  map.on('click', onMapClick);
  map.on('mousemove', onMapMove);
  map.on('dblclick', () => { if (props.tool === 'polygon') finishPolygon(); });
  map.on('move zoom resize', placeCard);
  // Panned on to another copy of the world: draw there.
  map.on('moveend', () => {
    if (map && Math.abs(map.getCenter().lng - drawnAround) > 180) {
      syncShapes();
      syncDots();
      placeCard();
    }
  });
  syncShapes();
  syncDots();
  placeCard();

  observer = new ResizeObserver(() => map?.invalidateSize({ pan: false }));
  observer.observe(el.value!);
  window.addEventListener('keydown', onKey);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey);
  observer?.disconnect();
  map?.remove();
  map = null;
  shapes.clearLayers();
  dots.clearLayers();
  dotOf.clear();
});

watch(() => [prefs.mapLayer, prefs.mapLabels], applyLayers);
watch(locale, () => { nameZoom(); syncShapes(); });
watch(() => [props.area, props.tool, draft.value], syncShapes);
watch(() => props.tool, (tool) => {
  draft.value = [];
  // A double-click finishes a polygon: it should not zoom in as well.
  if (tool === 'polygon') map?.doubleClickZoom.disable();
  else map?.doubleClickZoom.enable();
});
watch(groups, syncDots);
watch(() => store.set?.files.length, syncDots);
watch(() => ui.hoverMid, syncRing);
watch(() => props.picked, placeCard);

defineExpose({
  /** Bring an area into view. */
  fit: (area?: Area | null) => fitTo(area ?? props.area),
});
</script>

<template>
  <section class="amap" :class="{ 'amap--armed': tool !== 'none' }" :aria-label="t('collect-map-title')">
    <div class="amap__view">
    <div ref="el" class="amap__canvas" />

    <div class="amap__search">
      <WikidataLookup clear-on-select :placeholder="t('map-search-placeholder')" :aria-label="t('map-search-placeholder')" @select="goToItem" />
    </div>

    <div class="amap__tools">
      <cdx-toggle-button-group v-model="prefs.mapLayer" :buttons="layerButtons" />
      <cdx-button
        v-if="prefs.mapLayer === 'satellite'"
        v-tooltip="t('map-labels')"
        :aria-label="t('map-labels')"
        :aria-pressed="prefs.mapLabels"
        :class="{ 'amap__tool--on': prefs.mapLabels }"
        @click="prefs.mapLabels = !prefs.mapLabels"
      >
        <cdx-icon :icon="cdxIconTextStyle" size="small" />
      </cdx-button>
    </div>

    <div v-if="tool === 'point'" class="amap__banner" role="status">
      <span>{{ t('collect-map-armed-point') }}</span>
      <cdx-button weight="quiet" size="small" :aria-label="t('cancel')" @click="cancelTool">
        <cdx-icon :icon="cdxIconClose" size="small" />
      </cdx-button>
    </div>
    <div v-else-if="tool === 'polygon'" class="amap__banner amap__banner--draw" role="status">
      <span>{{ t(draft.length < 3 ? 'collect-map-armed-area' : 'collect-map-armed-area-close') }}</span>
      <span class="amap__banner-actions">
        <cdx-button
          v-tooltip="t('collect-map-undo-corner')"
          weight="quiet"
          size="small"
          :aria-label="t('collect-map-undo-corner')"
          :disabled="!draft.length"
          @click="undoCorner"
        >
          <cdx-icon :icon="cdxIconUndo" size="small" />
        </cdx-button>
        <cdx-button size="small" :disabled="draft.length < 3" @click="finishPolygon">
          <cdx-icon :icon="cdxIconCheck" size="small" /> {{ t('collect-map-finish') }}
        </cdx-button>
        <cdx-button v-tooltip="t('cancel')" weight="quiet" size="small" :aria-label="t('cancel')" @click="cancelTool">
          <cdx-icon :icon="cdxIconClose" size="small" />
        </cdx-button>
      </span>
    </div>
    <p v-else-if="!area" class="amap__empty">{{ t('collect-map-empty') }}</p>

    <div v-if="picked && cardStyle" class="amap__card" :style="cardStyle" role="group" :aria-label="t('collect-map-card', picked.mids.length)">
      <div class="amap__card-head">
        <strong>{{ t('collect-map-card', picked.mids.length) }}</strong>
        <cdx-button weight="quiet" size="small" :aria-label="t('close')" @click="emit('update:picked', null)">
          <cdx-icon :icon="cdxIconClose" size="small" />
        </cdx-button>
      </div>
      <div class="amap__card-body">
        <slot name="card" />
      </div>
    </div>
    </div>

    <ul class="amap__legend" :aria-label="t('collect-map-legend')">
      <li><span class="amap__dot amap__dot--object" aria-hidden="true" />{{ t('collect-map-legend-object') }}</li>
      <li><span class="amap__dot amap__dot--camera" aria-hidden="true" />{{ t('collect-map-legend-camera') }}</li>
      <li><span class="amap__dot amap__dot--chosen" aria-hidden="true" />{{ t('collect-map-legend-chosen') }}</li>
    </ul>
  </section>
</template>

<style scoped>
.amap { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--background-color-base); }
.amap__view { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; background: var(--background-color-neutral); isolation: isolate; }
.amap__canvas { position: absolute; inset: 0; }
.amap--armed :deep(.leaflet-container), .amap--armed :deep(.leaflet-interactive) { cursor: crosshair; }

.amap__search { position: absolute; top: 10px; left: 54px; right: 10px; max-width: 260px; z-index: 700; }
/* Codex gives a text field 256px at least; a narrow map has less. */
.amap__search :deep(.cdx-text-input) { min-width: 0; }

.amap__tools { position: absolute; right: 10px; bottom: 26px; z-index: 500; display: flex; gap: 4px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
.amap__tools :deep(.cdx-button), .amap__tools :deep(.cdx-toggle-button) { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35); }
.amap__tools :deep(.cdx-button) { min-width: 32px; padding-inline: 6px; }
.amap__tool--on { background-color: var(--background-color-progressive-subtle) !important; border-color: var(--border-color-progressive) !important; }
.amap__tool--on :deep(.cdx-icon) { color: var(--color-progressive); }

.amap__legend {
  flex: none;
  margin: 0;
  padding: 5px 10px;
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 14px;
  color: var(--color-subtle);
  font-size: 0.75rem;
  line-height: 1.5;
}
.amap__legend li { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.amap__dot { flex: none; width: 11px; height: 11px; border-radius: 50%; border: 1.5px solid #202122; }
.amap__dot--object { background: #fc3; }
.amap__dot--camera { background: #fff; }
.amap__dot--chosen { background: #36c; border-color: #fff; box-shadow: 0 0 0 1px #202122; }

.amap__banner, .amap__empty {
  position: absolute;
  left: 50%;
  top: 56px;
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
.amap__banner { color: var(--color-inverted-fixed, #fff); background: var(--background-color-progressive, #36c); }
.amap__banner .cdx-button--weight-quiet :deep(.cdx-icon) { color: #fff; }
.amap__banner .cdx-button--weight-quiet:disabled :deep(.cdx-icon) { opacity: 0.5; }
.amap__banner--draw { flex-wrap: wrap; justify-content: center; gap: 2px 10px; width: max-content; }
.amap__banner-actions { flex: none; display: inline-flex; align-items: center; gap: 4px; }
.amap__empty { color: var(--color-base); background: var(--background-color-base); text-align: center; pointer-events: none; }

.amap__card {
  position: absolute;
  z-index: 600;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border-color-base);
  border-radius: 2px;
  color: var(--color-base);
  background: var(--background-color-base);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
}
.amap__card-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 4px 4px 10px; font-size: 0.875rem; }
.amap__card-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 0 8px 8px; }
</style>

<style>
/* Leaflet creates these outside the component's scope. */
.am-centre, .am-handle, .am-corner { display: flex; align-items: center; justify-content: center; }
.am-centre { cursor: move; }
.am-centre span {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #36c;
  border: 3px solid #fff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.6), 0 1px 4px rgba(0, 0, 0, 0.6);
}
.am-handle { cursor: ew-resize; }
.am-handle span, .am-corner span {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  border: 2px solid #202122;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);
}
.am-corner { cursor: move; }
.am-corner--first { cursor: pointer; }
.am-corner--first span { width: 16px; height: 16px; background: #36c; border-color: #fff; box-shadow: 0 0 0 2px #36c, 0 1px 4px rgba(0, 0, 0, 0.6); }

.leaflet-tooltip.am-tip {
  padding: 1px 6px;
  border: 0;
  border-radius: 2px;
  color: #fff;
  background: rgba(0, 0, 0, 0.82);
  font-size: 12px;
  font-weight: 600;
  box-shadow: none;
  white-space: nowrap;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.leaflet-tooltip.am-tip::before { display: none; }
</style>
