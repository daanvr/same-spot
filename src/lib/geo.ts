/** Small geographic helpers: parsing, formatting and distances. */
import type { LatLon } from './model';

const R_EARTH = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const validLatLon = (lat: number, lon: number) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

function dmsToDecimal(deg: string, min?: string, sec?: string): number {
  const v = Math.abs(parseFloat(deg)) + (min ? parseFloat(min) / 60 : 0) + (sec ? parseFloat(sec) / 3600 : 0);
  return /^-/.test(deg.trim()) ? -v : v;
}

/**
 * The hemisphere letter (N, S, E, W) that goes with each of two numbers, or
 * null when the letters make no sense. People write them before or after the
 * number, so with two letters they are taken in order; a single letter belongs
 * to the number it stands next to.
 */
function hemispheres(text: string, parts: RegExpMatchArray[]): [string, string] | null {
  const spans = parts.map((m) => [m.index!, m.index! + m[0].length] as const);
  const letters = [...text.matchAll(/(?<![a-z])[NSEW](?![a-z])/gi)]
    .filter((m) => !spans.some(([from, to]) => m.index! >= from && m.index! < to));
  if (letters.length > 2) return null;
  const out: [string, string] = ['', ''];
  if (letters.length === 2) {
    out[0] = letters[0][0].toUpperCase();
    out[1] = letters[1][0].toUpperCase();
  } else if (letters.length === 1) {
    const at = letters[0].index!;
    const gap = ([from, to]: readonly [number, number]) => (at < from ? from - at : at - to + 1);
    out[gap(spans[0]) <= gap(spans[1]) ? 0 : 1] = letters[0][0].toUpperCase();
  }
  return out;
}

/** Two numbers plus their hemisphere letters as a position: signs applied, longitude-first order put right. */
function toLatLon(first: number, second: number, hemi: [string, string]): LatLon | null {
  const signed = (v: number, h: string) => (h === 'S' || h === 'W' ? -Math.abs(v) : v);
  const isLon = (h: string) => h === 'E' || h === 'W';
  const isLat = (h: string) => h === 'N' || h === 'S';
  if ((isLon(hemi[0]) && isLon(hemi[1])) || (isLat(hemi[0]) && isLat(hemi[1]))) return null;
  let lat = signed(first, hemi[0]);
  let lon = signed(second, hemi[1]);
  if (isLon(hemi[0]) || isLat(hemi[1])) [lat, lon] = [lon, lat];
  return validLatLon(lat, lon) ? { lat, lon } : null;
}

/**
 * Parse coordinates typed or pasted by a person: "52.0907, 5.1214",
 * "52,0907 5,1214", "52.0907 N 5.1214 E", "S 33.86 W 70.65",
 * "52°5′26″N 5°7′17″E", a geo: URI, "Point(5.1214 52.0907)" as Wikidata
 * writes it, or a map URL that carries lat/lon (OpenStreetMap, Google Maps,
 * GeoHack).
 */
export function parseLatLon(input: string): LatLon | null {
  const text = input.trim().replace(/[′’]/g, "'").replace(/[″”]/g, '"').replace(/,(?=\d{3,}\b)(?!\s)/g, '.');
  if (!text) return null;

  const urlPatterns = [
    /[#&?]map=\d+(?:\.\d+)?\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/, // openstreetmap.org/#map=17/52.09/5.12
    /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/, // google.com/maps/@52.09,5.12,17z
    /[?&](?:mlat|lat)=(-?\d+(?:\.\d+)?)&(?:mlon|lon|lng)=(-?\d+(?:\.\d+)?)/,
    /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
  ];
  for (const re of urlPatterns) {
    const m = re.exec(text);
    if (m) {
      const lat = parseFloat(m[1]);
      const lon = parseFloat(m[2]);
      return validLatLon(lat, lon) ? { lat, lon } : null;
    }
  }

  // Well-known text, the form Wikidata's query service gives: longitude first.
  const wkt = /^point\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)$/i.exec(text);
  if (wkt) {
    const lon = parseFloat(wkt[1]);
    const lat = parseFloat(wkt[2]);
    return validLatLon(lat, lon) ? { lat, lon } : null;
  }

  // Degrees / minutes / seconds.
  const dms = /(-?\d+(?:\.\d+)?)\s*[°d]\s*(?:(\d+(?:\.\d+)?)\s*['m]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:"|''|s(?![a-z]))\s*)?/gi;
  const parts = [...text.matchAll(dms)];
  if (parts.length === 2) {
    const hemi = hemispheres(text, parts);
    return hemi
      ? toLatLon(dmsToDecimal(parts[0][1], parts[0][2], parts[0][3]), dmsToDecimal(parts[1][1], parts[1][2], parts[1][3]), hemi)
      : null;
  }

  // Plain decimals.
  const numbers = [...text.matchAll(/-?\d+(?:\.\d+)?/g)];
  if (numbers.length === 2) {
    const hemi = hemispheres(text, numbers);
    return hemi ? toLatLon(parseFloat(numbers[0][0]), parseFloat(numbers[1][0]), hemi) : null;
  }
  return null;
}

export const formatLatLon = (p: LatLon, digits = 6) => `${p.lat.toFixed(digits)}, ${p.lon.toFixed(digits)}`;

/** "12 m", "350 m", "1.2 km". */
export function formatMeters(m: number, locale = 'en'): string {
  if (m < 1000) return `${new Intl.NumberFormat(locale, { maximumFractionDigits: m < 10 ? 1 : 0 }).format(m)} m`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: m < 10_000 ? 1 : 0 }).format(m / 1000)} km`;
}

/** Point at a bearing (degrees) and distance (metres) from a start point. */
export function destination(p: LatLon, bearingDeg: number, distance: number): LatLon {
  const d = distance / R_EARTH;
  const b = rad(bearingDeg);
  const lat1 = rad(p.lat);
  const lon1 = rad(p.lon);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = lon1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: (lat2 * 180) / Math.PI, lon: ((((lon2 * 180) / Math.PI + 540) % 360) - 180) };
}
