/**
 * Could a place be in a photo? What is known is where the camera stood and
 * which way it looked; the view is taken to be a cone around that direction.
 * A place in the middle of the cone and close by is likely to be in the
 * picture, one at its edge or far away less so.
 *
 * The direction comes from the photo itself when it says so (a heading on
 * Commons), and otherwise from where its subject is: the camera looked from
 * where it stood to what it photographed.
 */
import type { LatLon } from './model';
import { distanceM } from './geo';

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Compass direction from one place to another, in degrees: 0 is north, 90 east. */
export function bearing(from: LatLon, to: LatLon): number {
  const lat1 = rad(from.lat);
  const lat2 = rad(to.lat);
  const dLon = rad(to.lon - from.lon);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** The angle between two compass directions: 0 to 180 degrees. */
export function angleBetween(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export interface Sight {
  /** Metres from the camera to the place. */
  distance: number;
  /** Degrees between the middle of the view and the direction of the place. */
  off: number;
}

/** How a place lies in the view of a camera that looks in a direction. */
export function sightOf(camera: LatLon, heading: number, target: LatLon): Sight {
  return { distance: distanceM(camera, target), off: angleBetween(heading, bearing(camera, target)) };
}

export interface SightOptions {
  /** Half the width of the view, in degrees: a place this far off the middle is at the edge of the picture. */
  halfAngle: number;
  /** The distance, in metres, at which the chance has halved. */
  reach: number;
}

export const SIGHT_DEFAULTS: SightOptions = { halfAngle: 30, reach: 300 };

/** A camera this close to the place stands on it, as far as its coordinates can tell: the direction says nothing. */
const ON_THE_SPOT = 8;

/**
 * The chance, from 0 to 1, that the place is in the picture. Not a measured
 * probability: a way to put the likely photos first.
 */
export function sightChance(sight: Sight, opts: SightOptions = SIGHT_DEFAULTS): number {
  const far = 1 / (1 + sight.distance / opts.reach);
  if (sight.distance < ON_THE_SPOT) return 0.5 * far;
  // A bell around the middle of the view; at the edge of the picture about a third is left.
  const spread = opts.halfAngle / 1.5;
  const aside = Math.exp(-0.5 * (sight.off / spread) ** 2);
  return aside * far;
}

/** Is the place inside the cone at all? Outside it the photo is not offered. */
export const inSight = (sight: Sight, opts: SightOptions = SIGHT_DEFAULTS) =>
  sight.distance < ON_THE_SPOT || sight.off <= opts.halfAngle * 1.5;
