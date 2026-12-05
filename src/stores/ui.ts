/**
 * Interface state shared between the spot list, the photos and the map: which
 * spot is active or hovered, how the photo grid is shown, and the user's
 * preferences (kept across visits).
 */
import { reactive, watch } from 'vue';

export type TileSize = 'fit' | 's' | 'm' | 'l';
export type MapLayer = 'satellite' | 'streets';
export type Theme = 'auto' | 'light' | 'dark';

const PREFS_KEY = 'samespot:prefs';

interface Prefs {
  tileSize: TileSize;
  showMap: boolean;
  showLabels: boolean;
  showCameras: boolean;
  mapLayer: MapLayer;
  mapLabels: boolean;
  theme: Theme;
  autoAdvance: boolean;
  context: number;
  seenIntro: boolean;
  /** Collecting by location: which position counts ('best', 'object' or 'camera') and the radius around a point, in metres. */
  locateMode: string;
  locateRadius: number;
}

const defaults: Prefs = {
  tileSize: 'fit',
  showMap: true,
  showLabels: true,
  showCameras: true,
  mapLayer: 'satellite',
  mapLabels: true,
  theme: 'auto',
  autoAdvance: true,
  context: 3,
  seenIntro: false,
  locateMode: 'best',
  locateRadius: 150,
};

function loadPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const out: Prefs = { ...defaults };
      for (const k of Object.keys(defaults) as (keyof Prefs)[]) {
        if (typeof raw[k] === typeof defaults[k]) (out as any)[k] = raw[k];
      }
      return out;
    }
  } catch { /* fall back to defaults */ }
  return { ...defaults };
}

export const prefs = reactive<Prefs>(loadPrefs());

watch(prefs, (p) => {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* storage unavailable */ }
}, { deep: true });

export const ui = reactive({
  /** The spot being worked on: clicks on photos place it. */
  activeSpotId: null as string | null,
  /** The spot under the pointer anywhere (list, photo, map): highlighted everywhere. */
  hoverSpotId: null as string | null,
  /** The file under the pointer (photo tile or camera marker on the map). */
  hoverMid: null as string | null,
  /** File shown enlarged, or null for the grid. */
  focusMid: null as string | null,
  /** All photos zoomed in on the active spot. */
  closeUp: false,
  /** The next click on the map sets the active spot's location. */
  geoArmed: false,
  /** Ask the map to show this spot (bumped to re-trigger). */
  mapFocus: { spotId: null as string | null, tick: 0 },
  /** Ask the photo viewers to reset their view (bumped to trigger). */
  resetViewsTick: 0,
  /** Spot whose name field should take focus (after creating it). */
  renameSpotId: null as string | null,
  /** A place to show the located photos around, for the Collect step to take up (once). */
  near: null as null | { lat: number; lon: number; radius: number },
  /** Dialogs. */
  dialog: null as null | 'export' | 'shortcuts' | 'save' | 'signin' | 'openRemote' | 'about' | 'details',
});

export function setActiveSpot(id: string | null) {
  ui.activeSpotId = id;
  if (!id) {
    ui.closeUp = false;
    ui.geoArmed = false;
  }
}

/** How far around a spot to look for photos: the usual radius, or wider for a spot that is itself large. */
export const radiusAround = (spotRadius: number) => Math.max(prefs.locateRadius, 2 * (spotRadius || 0));

export function showOnMap(spotId: string) {
  prefs.showMap = true;
  ui.mapFocus = { spotId, tick: ui.mapFocus.tick + 1 };
}

// ---- Theme ----------------------------------------------------------------------------

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

export const isDark = () => prefs.theme === 'dark' || (prefs.theme === 'auto' && darkQuery.matches);

function applyTheme() {
  const dark = isDark();
  document.documentElement.classList.toggle('theme-dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
}

export function initTheme() {
  applyTheme();
  darkQuery.addEventListener('change', applyTheme);
  watch(() => prefs.theme, applyTheme);
}
