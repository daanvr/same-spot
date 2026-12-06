/**
 * Structured data of files on Commons: what a file is said to depict and
 * where in the image, which way the camera looked, and the one kind of edit
 * this tool makes.
 *
 * The edit says "this file depicts this item, in this part of the image":
 * a "depicts" statement (P180) with the qualifier "relative position within
 * image" (P2677). A file that does not say it depicts the item gets the
 * statement with the qualifier, in one edit. A file that says so already gets
 * the qualifier on that statement; nothing else on it is touched.
 *
 * Nothing is ever removed, and an area someone else put there is never
 * changed: a new area comes next to it. The one thing that is replaced is an
 * area the user saved from here before and moved since.
 *
 * What the server sends and takes was checked on Commons in December 2026:
 * wbgetentities gives per file `lastrevid` and `statements` (an empty list
 * for a file without any); a camera's direction is the qualifier P7787 on
 * P1259; wbsetclaim and wbsetqualifier are the two write calls.
 */
import { config } from '../config';
import { api, ApiError, sleep, type RequestOptions } from './http';
import { parsePct, toPct, type Region } from '../lib/region';
import { round6, type LatLon } from '../lib/model';

export const DEPICTS = 'P180';
export const POSITION_IN_IMAGE = 'P2677';
const POINT_OF_VIEW = 'P1259';
const HEADING = 'P7787';
const DEPICTED_PLACE = 'P9149';

const ITEM_ID = /^Q[1-9]\d*$/;
const MEDIA_ID = /^M[1-9]\d*$/;

/** An area a depicts statement on Commons already has. */
export interface AreaOnCommons {
  /** The qualifier's value as it is stored. */
  value: string;
  /** The same as a region; null when the value is not one the tool can read. */
  region: Region | null;
  /** Identifies this qualifier on its statement. */
  hash: string;
}

export interface DepictsOnCommons {
  /** The statement's id (GUID). */
  id: string;
  item: string;
  areas: AreaOnCommons[];
}

/** What a file's structured data says, as far as the tool uses it. */
export interface FileData {
  mid: string;
  /** The revision this was read from: an edit names it, so that a change made meanwhile is noticed. */
  revid: number;
  depicts: DepictsOnCommons[];
  /** Where the camera stood and which way it looked (degrees from north), where the structured data says so. */
  camera?: LatLon;
  heading?: number;
  /** Where the subject is, where the structured data says so. */
  object?: LatLon;
}

const best = (statements: any): any => {
  if (!Array.isArray(statements)) return undefined;
  return statements.find((s) => s?.rank === 'preferred') ?? statements.find((s) => s?.rank !== 'deprecated');
};

function coordinate(value: any): LatLon | undefined {
  if (typeof value?.latitude !== 'number' || typeof value?.longitude !== 'number') return undefined;
  if (!/Q2$/.test(value.globe || 'Q2')) return undefined;
  return { lat: round6(value.latitude), lon: round6(value.longitude) };
}

/** A depicts statement as the tool keeps it; null for one without an item, or one marked as wrong. */
export function parseDepicts(statement: any): DepictsOnCommons | null {
  const item = statement?.mainsnak?.datavalue?.value?.id;
  if (typeof statement?.id !== 'string' || typeof item !== 'string' || !ITEM_ID.test(item)) return null;
  if (statement.rank === 'deprecated') return null;
  const areas: AreaOnCommons[] = [];
  for (const q of statement.qualifiers?.[POSITION_IN_IMAGE] ?? []) {
    const value = q?.datavalue?.value;
    if (q?.snaktype !== 'value' || typeof value !== 'string' || typeof q.hash !== 'string') continue;
    areas.push({ value, region: parsePct(value), hash: q.hash });
  }
  return { id: statement.id, item, areas };
}

function parseEntity(mid: string, entity: any): FileData | null {
  if (!entity || entity.missing !== undefined) return null;
  const statements = entity.statements && !Array.isArray(entity.statements) ? entity.statements : {};
  const data: FileData = { mid, revid: typeof entity.lastrevid === 'number' ? entity.lastrevid : 0, depicts: [] };
  for (const s of (statements[DEPICTS] ?? []) as any[]) {
    const d = parseDepicts(s);
    if (d) data.depicts.push(d);
  }
  const view = best(statements[POINT_OF_VIEW]);
  const camera = coordinate(view?.mainsnak?.datavalue?.value);
  if (camera) data.camera = camera;
  const heading = Number(view?.qualifiers?.[HEADING]?.[0]?.datavalue?.value?.amount);
  if (Number.isFinite(heading)) data.heading = ((heading % 360) + 360) % 360;
  const object = coordinate(best(statements[DEPICTED_PLACE])?.mainsnak?.datavalue?.value);
  if (object) data.object = object;
  return data;
}

/** The structured data of files, by M-id. A file that does not exist is left out. */
export async function readFileData(mids: string[], opts: RequestOptions = {}): Promise<Map<string, FileData>> {
  const out = new Map<string, FileData>();
  const wanted = [...new Set(mids.filter((mid) => MEDIA_ID.test(mid)))];
  for (let i = 0; i < wanted.length; i += 50) {
    const chunk = wanted.slice(i, i + 50);
    const res: any = await api(config.commonsApi, { action: 'wbgetentities', ids: chunk.join('|'), props: 'claims|info' }, opts);
    for (const mid of chunk) {
      const data = parseEntity(mid, res.entities?.[mid]);
      if (data) out.set(mid, data);
    }
  }
  return out;
}

/** The statements of a file that say it depicts the item. */
export const depictsOf = (data: FileData | undefined, item: string) => (data?.depicts ?? []).filter((d) => d.item === item);

/** The areas a file already has for the item. */
export const areasOf = (data: FileData | undefined, item: string) => depictsOf(data, item).flatMap((d) => d.areas);

// ---- The edit ------------------------------------------------------------------------------------

/** What has to change on Commons. */
export type Change =
  /** The file does not say it depicts the item: a new statement, with the area. */
  | { kind: 'add'; mid: string; item: string; value: string }
  /** It says so, without this area: the area is added to that statement. */
  | { kind: 'qualify'; mid: string; statement: string; value: string }
  /** It says so with the area the user saved before and has moved since: that area becomes this one. */
  | { kind: 'replace'; mid: string; statement: string; hash: string; was: string; value: string };

/**
 * The change that makes a file say: it depicts the item, in this part of the
 * image. Null when it says so already.
 *
 * `replaces` is the area the user saved from here before (a P2677 value),
 * when this one comes instead of it. Only that very area is ever replaced; is
 * it no longer there, then the new one is simply added.
 */
export function planChange(mid: string, data: FileData | undefined, item: string, region: Region, replaces?: string): Change | null {
  const value = toPct(region);
  const statements = depictsOf(data, item);
  if (!statements.length) return { kind: 'add', mid, item, value };
  for (const s of statements) {
    for (const a of s.areas) if (a.value === value || (a.region && toPct(a.region) === value)) return null;
  }
  if (replaces && replaces !== value) {
    for (const s of statements) {
      const old = s.areas.find((a) => a.value === replaces);
      if (old) return { kind: 'replace', mid, statement: s.id, hash: old.hash, was: old.value, value };
    }
  }
  return { kind: 'qualify', mid, statement: statements[0].id, value };
}

/** A new statement id for a file, as Wikibase wants it: the entity id, a dollar sign and a UUID. */
export const newStatementId = (mid: string) => `${mid}$${crypto.randomUUID().toUpperCase()}`;

/** The edit summary: it names the tool, so that anyone can see where an edit came from. */
export const editSummary = () => `area in the image marked with ${config.toolName} (${config.toolUrl})`;

export interface WriteAccess {
  /** OAuth access token of the signed-in user. */
  token: string;
  /** Their edit (CSRF) token on Commons. */
  csrf: string;
}

/** The edit token that goes with an access token. */
export async function editToken(token: string, opts: RequestOptions = {}): Promise<string> {
  const res: any = await api(config.commonsApi, { action: 'query', meta: 'tokens', type: 'csrf' }, { ...opts, token });
  const csrf = res?.query?.tokens?.csrftoken;
  if (typeof csrf !== 'string' || csrf.length < 8) throw new ApiError('notoken', 'Commons gave no edit token');
  return csrf;
}

export interface Applied {
  /** The file's revision after the edit. */
  revid: number;
  /** The statement as it is now. */
  statement: DepictsOnCommons | null;
}

/** Make one change. Throws an ApiError with the server's code when it is refused. */
export async function applyChange(
  change: Change,
  access: WriteAccess,
  /** `id` is the id a new statement gets; one is made up when it is left out. */
  opts: { baserevid?: number; signal?: AbortSignal; id?: string } = {},
): Promise<Applied> {
  const common = {
    token: access.csrf,
    // Never as an anonymous edit, should the login have lapsed.
    assert: 'user',
    // Wait rather than add to the load when the servers are behind (the answer is then "maxlag": tried again later).
    maxlag: 5,
    summary: editSummary(),
    ...(opts.baserevid ? { baserevid: opts.baserevid } : {}),
  };
  let params: Record<string, string | number>;
  if (change.kind === 'add') {
    const numeric = Number(change.item.slice(1));
    params = {
      action: 'wbsetclaim',
      claim: JSON.stringify({
        type: 'statement',
        rank: 'normal',
        id: opts.id ?? newStatementId(change.mid),
        mainsnak: {
          snaktype: 'value',
          property: DEPICTS,
          datavalue: { type: 'wikibase-entityid', value: { 'entity-type': 'item', 'numeric-id': numeric, id: change.item } },
        },
        qualifiers: {
          [POSITION_IN_IMAGE]: [{ snaktype: 'value', property: POSITION_IN_IMAGE, datavalue: { type: 'string', value: change.value } }],
        },
        'qualifiers-order': [POSITION_IN_IMAGE],
      }),
      ...common,
    };
  } else {
    params = {
      action: 'wbsetqualifier',
      claim: change.statement,
      property: POSITION_IN_IMAGE,
      snaktype: 'value',
      value: JSON.stringify(change.value),
      ...(change.kind === 'replace' ? { snakhash: change.hash } : {}),
      ...common,
    };
  }
  const res: any = await api(config.commonsApi, params, { token: access.token, post: true, signal: opts.signal });
  if (!res?.success) throw new ApiError('nosuccess', 'Commons did not confirm the edit');
  return { revid: Number(res.pageinfo?.lastrevid) || 0, statement: parseDepicts(res.claim) };
}

/** A file's data with a statement as an edit left it. */
export function withStatement(data: FileData | undefined, mid: string, applied: Applied): FileData {
  const base: FileData = data ? { ...data, depicts: [...data.depicts] } : { mid, revid: 0, depicts: [] };
  if (applied.revid) base.revid = applied.revid;
  if (applied.statement) {
    const at = base.depicts.findIndex((d) => d.id === applied.statement!.id);
    if (at >= 0) base.depicts[at] = applied.statement;
    else base.depicts.push(applied.statement);
  }
  return base;
}

// ---- Saving many -------------------------------------------------------------------------------

export interface ToSave {
  mid: string;
  region: Region;
  /** The area saved from here before, when this one comes instead of it (a P2677 value). */
  replaces?: string;
}

export interface Saved {
  mid: string;
  ok: boolean;
  /** What was done: a kind of change, or 'none' when Commons had it already. */
  did?: Change['kind'] | 'none';
  /** Why not, in the server's words. */
  error?: string;
  /** The server's code for it. */
  code?: string;
  /** The file's data after the edit. */
  data?: FileData;
}

export interface SaveOptions {
  /** A valid access token, or null when the user is no longer signed in. */
  getToken: () => Promise<string | null>;
  onProgress?: (done: number, total: number, last: Saved) => void;
  signal?: AbortSignal;
  /** Pause after each edit, in ms. */
  pause?: number;
}

/** Refusals that will repeat for every file: the rest is not tried. */
const STOPS = new Set([
  'assertuserfailed', 'notloggedin', 'mwoauth-invalid-authorization', 'blocked', 'autoblocked', 'globalblocking-blockedtext-ip',
  'readonly', 'notoken', 'signedout',
]);
/** "Not allowed" can be one protected file, or a login that may not edit at all: after this many in a row it is taken for the latter. */
const DENIED_IN_A_ROW = 3;
/** Refusals that pass: wait and try again. */
const WAITS: Record<string, number> = { maxlag: 5000, ratelimited: 20_000 };
/** Someone changed the file meanwhile: read it again and see what is still to do. */
const CHANGED_MEANWHILE = new Set(['editconflict', 'badrevids', 'no-such-qualifier']);
/**
 * What an edit can end in while it did arrive: no answer, an answer that
 * cannot be read, or "it is there already" for an edit sent once. The file
 * itself says which it was, so it is read again before anything is concluded.
 */
const UNSURE = new Set(['network', 'http', 'badjson', 'nosuccess', 'modification-failed']);
const UNSURE_WAIT = 2000;

/**
 * Save areas for one item, one file after the other. Each file is read again
 * just before it is changed, so that what someone else did meanwhile is kept.
 * Stops at the first refusal that would repeat (not signed in, blocked, the
 * wiki read-only); what was not tried comes back as not saved.
 */
export async function saveAreas(item: string, files: ToSave[], opts: SaveOptions): Promise<Saved[]> {
  const out: Saved[] = [];
  const total = files.length;
  const report = (saved: Saved) => {
    out.push(saved);
    opts.onProgress?.(out.length, total, saved);
  };
  const aborted = () => !!opts.signal?.aborted;
  let access: WriteAccess | null = null;
  let stopped: { code: string; error: string } | null = null;
  let denied = 0;

  const getAccess = async (fresh = false): Promise<WriteAccess> => {
    if (access && !fresh) return access;
    const token = await opts.getToken();
    if (!token) throw new ApiError('signedout', 'Not signed in');
    access = { token, csrf: await editToken(token, { signal: opts.signal }) };
    return access;
  };

  for (const file of files) {
    if (aborted()) break;
    if (stopped) {
      report({ mid: file.mid, ok: false, ...stopped });
      continue;
    }
    let saved: Saved | null = null;
    /** The edit that was sent for this file, as long as it is not known how it ended. */
    let sent: Change['kind'] | null = null;
    /**
     * The id of the statement this file gets, the same on every try: should an
     * edit have arrived without the file showing it yet, then sending it again
     * sets that same statement once more instead of adding a second one.
     */
    let newId: string | undefined;
    for (let attempt = 0; attempt < 4 && !saved; attempt++) {
      try {
        const { token } = await getAccess();
        // With the user's token, so that the answer is not one a cache kept from before an edit.
        const data = (await readFileData([file.mid], { token, signal: opts.signal })).get(file.mid);
        if (!data) {
          saved = { mid: file.mid, ok: false, code: 'missing', error: 'The file is no longer on Commons' };
          break;
        }
        const change = planChange(file.mid, data, item, file.region, file.replaces);
        if (!change) {
          // It is there: put there by the edit whose answer never came, or there all along.
          saved = { mid: file.mid, ok: true, did: sent ?? 'none', data };
          break;
        }
        // Stopping happens between two edits: not once an edit is under way, so that what was
        // done is always known, and for the last time right before one is sent.
        const access = await getAccess();
        if (aborted()) throw new DOMException('Aborted', 'AbortError');
        if (change.kind === 'add') newId ??= newStatementId(file.mid);
        sent = change.kind;
        const applied = await applyChange(change, access, { baserevid: data.revid || undefined, id: newId });
        saved = { mid: file.mid, ok: true, did: change.kind, data: withStatement(data, file.mid, applied) };
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        const code = err instanceof ApiError ? err.code : 'error';
        const error = (err as Error)?.message || 'Unknown error';
        const last = attempt === 3;
        if (code === 'badtoken' && !last) {
          access = null; // a new edit token, and once more
        } else if (code in WAITS && !last) {
          await sleep(WAITS[code], opts.signal);
        } else if (CHANGED_MEANWHILE.has(code) && !last) {
          // Read it again and see what is still to do.
        } else if (sent && UNSURE.has(code) && !last) {
          await sleep(UNSURE_WAIT * (attempt + 1), opts.signal);
        } else {
          saved = { mid: file.mid, ok: false, code, error };
          if (STOPS.has(code)) stopped = { code, error };
        }
      }
    }
    denied = saved?.code === 'permissiondenied' ? denied + 1 : 0;
    if (denied >= DENIED_IN_A_ROW && saved?.error) stopped = { code: 'permissiondenied', error: saved.error };
    report(saved ?? { mid: file.mid, ok: false, code: 'error', error: 'Gave up after several tries' });
    if (opts.pause && !stopped && !aborted()) await sleep(opts.pause, opts.signal).catch(() => undefined);
  }
  return out;
}
