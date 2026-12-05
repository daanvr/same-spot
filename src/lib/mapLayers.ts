/**
 * What every map in the tool shares: satellite imagery (the default, since
 * the point is recognising a place) with place names on top, or a street map.
 */
import L from 'leaflet';
import type { MapLayer } from '../stores/ui';

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';

export interface BaseLayers {
  bases: Record<MapLayer, L.TileLayer>;
  /** Roads and place names, drawn over the satellite imagery. */
  labels: L.TileLayer[];
}

export function createBaseLayers(): BaseLayers {
  return {
    bases: {
      satellite: L.tileLayer(`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, {
        maxNativeZoom: 19,
        maxZoom: 21,
        attribution: 'Imagery © <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics',
      }),
      streets: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxNativeZoom: 19,
        maxZoom: 21,
        attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      }),
    },
    labels: [
      L.tileLayer(`${ESRI}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 19, maxZoom: 21, zIndex: 2, opacity: 0.9 }),
      L.tileLayer(`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 19, maxZoom: 21, zIndex: 3 }),
    ],
  };
}

/** Show the chosen base layer, and the names only over satellite imagery. */
export function applyBaseLayers(map: L.Map, layers: BaseLayers, layer: MapLayer, names: boolean) {
  for (const [name, base] of Object.entries(layers.bases)) {
    if (name === layer) base.addTo(map);
    else base.remove();
  }
  const showNames = layer === 'satellite' && names;
  for (const l of layers.labels) {
    if (showNames) l.addTo(map);
    else l.remove();
  }
}

/** Leaflet's own zoom buttons, named in the interface language. */
export function nameZoomButtons(map: L.Map, zoomIn: string, zoomOut: string) {
  const box = map.zoomControl?.getContainer();
  if (!box) return;
  for (const [selector, text] of [['.leaflet-control-zoom-in', zoomIn], ['.leaflet-control-zoom-out', zoomOut]]) {
    const button = box.querySelector<HTMLElement>(selector);
    if (!button) continue;
    button.title = text;
    button.setAttribute('aria-label', text);
  }
}

export const LEAFLET_PREFIX = '<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>';
