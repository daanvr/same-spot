/**
 * Static configuration. Nothing secret lives here: the OAuth client is a
 * public (PKCE) client, and the local development token is loaded at runtime
 * from a git-ignored file — see src/api/devOverride.ts.
 */
export const config = Object.freeze({
  toolName: 'Same Spot',
  version: '0.1.0',
  /** Public home of the tool: used in edit summaries and "open in tool" links. */
  toolUrl: 'https://daanvr.github.io/same-spot/',
  repoUrl: 'https://github.com/daanvr/same-spot',
  /** Sent as Api-User-Agent on authenticated calls (Wikimedia User-Agent policy). */
  userAgent: 'SameSpot/0.1 (https://daanvr.github.io/same-spot/)',

  commonsApi: 'https://commons.wikimedia.org/w/api.php',
  commonsRest: 'https://commons.wikimedia.org/w/rest.php/v1',
  commonsWiki: 'https://commons.wikimedia.org/wiki/',
  wikidataApi: 'https://www.wikidata.org/w/api.php',
  wikidataWiki: 'https://www.wikidata.org/wiki/',

  /**
   * OAuth 2.0 public client (authorization code + PKCE), registered on
   * Meta-Wiki with callback <toolUrl>callback.html — see README, "Sign-in
   * setup". While this is empty, sign-in is shown as "not configured" and the
   * tool works with browser storage and exports only.
   */
  oauthClientId: '',
  oauthAuthorize: 'https://meta.wikimedia.org/w/rest.php/oauth2/authorize',
  oauthToken: 'https://meta.wikimedia.org/w/rest.php/oauth2/access_token',

  /**
   * Thumbnail widths Wikimedia serves (anything else is rejected with HTTP
   * 400). Verified live; see https://w.wiki/GHai.
   */
  thumbSteps: [250, 330, 500, 960, 1280, 1920, 3840] as readonly number[],
  /** Originals above this pixel count are not loaded at full size in the viewer. */
  maxOriginalPixels: 45_000_000,

  /** Hosts image/file URLs may point at. */
  mediaHosts: ['upload.wikimedia.org', 'thumb.wikimedia.org'] as readonly string[],

  /** Files asked for per request, and how many a source loads by itself before it waits to be asked for more. */
  searchPageSize: 50,
  sourceFirstLoad: 150,
  /** How many photos the gallery starts with, and how many it adds when its end comes into view. */
  galleryStep: 60,
  /** Pause between two edits on Commons, in ms. */
  editPause: 1000,
  /** For "in view": at most this many photos are asked which way their camera looked. */
  headingScanMax: 400,

  /**
   * Finding photos by their location (src/api/located.ts). One search asks the
   * server for at most this many boxes and keeps at most this many files; an
   * area that needs more is reported as incomplete.
   */
  locateMaxBoxes: 24,
  locateMaxFiles: 2000,
  /** The largest area that can be searched: a circle's radius in metres, a polygon's surrounding box in km². */
  locateMaxRadius: 10_000,
  locateMaxBoxKm2: 2000,
});

export type Config = typeof config;
