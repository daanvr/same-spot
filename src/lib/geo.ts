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

function dmsToDecimal(deg: string, min?: string, sec?: string, hemi?: string): number {
  const v = Math.abs(parseFloat(deg)) + (min ? parseFloat(min) / 60 : 0) + (sec ? parseFloat(sec) / 3600 : 0);
  const negative = /^-/.test(deg.trim()) || (hemi ? /[SW]/i.test(hemi) : false);
  return negative ? -v : v;
}

/**
 * Parse coordinates typed or pasted by a person: "52.0907, 5.1214",
 * "52.0907 N 5.1214 E", "52°5′26″N 5°7′17″E", a geo: URI, or a map URL that
 * carries lat/lon (OpenStreetMap, Google Maps, GeoHack).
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

  // Degrees / minutes / seconds with hemisphere letters.
  const dms = /(-?\d+(?:\.\d+)?)\s*[°d]\s*(?:(\d+(?:\.\d+)?)\s*['m]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:"|''|s)\s*)?([NSEW])?/gi;
  const parts = [...text.matchAll(dms)].filter((m) => m[0].includes('°') || /d/i.test(m[0]));
  if (parts.length === 2) {
    let lat = dmsToDecimal(parts[0][1], parts[0][2], parts[0][3], parts[0][4]);
    let lon = dmsToDecimal(parts[1][1], parts[1][2], parts[1][3], parts[1][4]);
    if (/[EW]/i.test(parts[0][4] || '') && /[NS]/i.test(parts[1][4] || '')) [lat, lon] = [lon, lat];
    return validLatLon(lat, lon) ? { lat, lon } : null;
  }

  // Plain decimals, optionally with hemisphere letters.
  const dec = /([NSEW])?\s*(-?\d+(?:\.\d+)?)\s*°?\s*([NSEW])?/gi;
  const nums = [...text.matchAll(dec)].filter((m) => m[2] !== undefined);
  if (nums.length === 2) {
    const signed = (m: RegExpMatchArray) => {
      const hemi = (m[1] || m[3] || '').toUpperCase();
      const v = parseFloat(m[2]);
      return { v: hemi === 'S' || hemi === 'W' ? -Math.abs(v) : v, hemi };
    };
    const a = signed(nums[0]);
    const b = signed(nums[1]);
    let lat = a.v;
    let lon = b.v;
    if (/[EW]/.test(a.hemi) && /[NS]/.test(b.hemi)) [lat, lon] = [lon, lat];
    return validLatLon(lat, lon) ? { lat, lon } : null;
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
