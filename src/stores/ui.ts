/**
 * Interface state shared between the parts of the tool: which photo the
 * keyboard acts on, what is open, and the user's preferences (kept across
 * visits).
 */
import { reactive, watch } from 'vue';

export type MapLayer = 'satellite' | 'streets';
export type Theme = 'auto' | 'light' | 'dark';
/** Which photos the gallery shows: what is still to do, what was decided about, or everything that was found. */
export type GalleryFilter = 'todo' | 'done' | 'all';

const PREFS_KEY = 'samespot:prefs';

/** How high a row of photos can be set, in px. */
export const TILE_MIN = 90;
export const TILE_MAX = 900;
/** The distances "near" and "in view" can be set to, in metres. */
export const RADIUS_STEPS = [25, 50, 100, 150, 250, 500, 1000] as const;
export const REACH_STEPS = [250, 500, 1000, 2000, 4000] as const;

interface Prefs {
  mapLayer: MapLayer;
  mapLabels: boolean;
  theme: Theme;
  /** After a decision about a photo, go on to the next one. */
  autoAdvance: boolean;
  /** The scroll wheel zooms the photo under the pointer (otherwise it scrolls the list, and a pinch zooms). */
  wheelZoom: boolean;
  /** How high a row of photos is, in px. */
  tileHeight: number;
  showMap: boolean;
  filter: GalleryFilter;
  /** The sides photos are looked for from. */
  findDepicts: boolean;
  findNear: boolean;
  findSight: boolean;
  findCategory: boolean;
  findNeighbours: boolean;
  /** "Near": within this many metres of the item. */
  findRadius: number;
  /** "In view": cameras up to this many metres away. */
  findReach: number;
  /** A category counts with everything below it. */
  findDeep: boolean;
  /** Where the map for finding an item was left. */
  startLat: number;
  startLon: number;
  startZoom: number;
}

const defaults: Prefs = {
  mapLayer: 'satellite',
  mapLabels: true,
  theme: 'auto',
  autoAdvance: true,
  wheelZoom: true,
  tileHeight: 260,
  showMap: true,
  filter: 'todo',
  findDepicts: true,
  findNear: true,
  findSight: false,
  findCategory: false,
  findNeighbours: false,
  findRadius: 100,
  findReach: 500,
  findDeep: false,
  startLat: 25,
  startLon: 5,
  startZoom: 2,
};

const nearest = (steps: readonly number[], n: number) =>
  steps.reduce((best, step) => (Math.abs(step - n) < Math.abs(best - n) ? step : best), steps[0]);

function loadPrefs(): Prefs {
  const out: Prefs = { ...defaults };
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      for (const k of Object.keys(defaults) as (keyof Prefs)[]) {
        if (typeof raw[k] === typeof defaults[k]) (out as any)[k] = raw[k];
      }
    }
  } catch { /* fall back to defaults */ }
  if (out.mapLayer !== 'streets') out.mapLayer = 'satellite';
  if (!['auto', 'light', 'dark'].includes(out.theme)) out.theme = 'auto';
  // Which list is shown is not remembered: a visit starts with what is to do.
  out.filter = 'todo';
  out.tileHeight = Number.isFinite(out.tileHeight) ? Math.min(TILE_MAX, Math.max(TILE_MIN, Math.round(out.tileHeight))) : defaults.tileHeight;
  out.findRadius = nearest(RADIUS_STEPS, Number.isFinite(out.findRadius) ? out.findRadius : defaults.findRadius);
  out.findReach = nearest(REACH_STEPS, Number.isFinite(out.findReach) ? out.findReach : defaults.findReach);
  const within = (n: number, lo: number, hi: number, otherwise: number) => (Number.isFinite(n) && n >= lo && n <= hi ? n : otherwise);
  out.startLat = within(out.startLat, -85, 85, defaults.startLat);
  out.startLon = within(out.startLon, -180, 180, defaults.startLon);
  out.startZoom = within(out.startZoom, 1, 20, defaults.startZoom);
  return out;
}

export const prefs = reactive<Prefs>(loadPrefs());

watch(prefs, (p) => {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* storage unavailable */ }
}, { deep: true });

export type DialogName = 'export' | 'shortcuts' | 'publish' | 'signin' | 'about';

export const ui = reactive({
  /** The photo the keyboard acts on. */
  current: null as string | null,
  /** The photo under the pointer on the map (as a dot): shown ringed in the gallery, and the other way round. */
  hoverMid: null as string | null,
  /** The current photo fills the window. */
  fullscreen: false,
  /** Asks the photo that is current to zoom in or out, or to show all of itself again (bumped to trigger). */
  viewCmd: { cmd: 'reset' as 'in' | 'out' | 'reset', tick: 0 },
  /** Asks the gallery to bring a photo into view (bumped to trigger). */
  reveal: { mid: '', tick: 0 },
  dialog: null as DialogName | null,
});

export function viewCommand(cmd: 'in' | 'out' | 'reset') {
  ui.viewCmd = { cmd, tick: ui.viewCmd.tick + 1 };
}

/** Make a photo the current one and bring it into view. */
export function revealPhoto(mid: string) {
  ui.current = mid;
  ui.reveal = { mid, tick: ui.reveal.tick + 1 };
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
