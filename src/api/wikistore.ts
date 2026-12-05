/**
 * Saving sets on Commons, in the signed-in user's own user namespace:
 *
 *   User:<name>/Same Spot/<slug>
 *
 * Reads are anonymous (so a saved set can be opened by anyone with the link);
 * writes go through the MediaWiki REST API with the OAuth Bearer token, which
 * accepts cross-origin requests and needs no CSRF token.
 */
import { config } from '../config';
import { api, ApiError, fetchRetry, queryBatch } from './http';
import { normalizeSet, setSlug, type SpotSet } from '../lib/model';
import { decodeSetPage, encodeSetPage } from '../lib/wikipage';

export interface RemoteRevision {
  pageTitle: string;
  revid: number;
  timestamp: string;
  user?: string;
}

export interface RemoteSet extends RemoteRevision {
  set: SpotSet;
}

export interface RemoteSetSummary extends RemoteRevision {
  setTitle: string;
  files: number;
  spots: number;
}

export class ConflictError extends Error {
  constructor() {
    super('The copy on Commons has changed since it was last loaded.');
    this.name = 'ConflictError';
  }
}

const userRoot = (username: string) => `User:${username}/${config.storageRoot}`;

export const pageTitleFor = (username: string, set: Pick<SpotSet, 'id' | 'title'>) =>
  `${userRoot(username)}/${setSlug(set)}`;

/** Wiki URL of a page (underscores, slashes and colons left readable). */
export const wikiUrl = (title: string) =>
  config.commonsWiki + encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':');

/** Route (without the leading "#/") that opens a saved page in the tool. */
export const openPath = (pageTitle: string) =>
  `open/${encodeURIComponent(pageTitle.replace(/ /g, '_')).replace(/%2F/g, '/').replace(/%3A/g, ':')}`;

/** Deep link that opens a saved page in the tool. */
export const openUrlFor = (pageTitle: string) => `${config.toolUrl}#/${openPath(pageTitle)}`;

/** Does this title look like a page the tool may load a set from? */
export function isUserPageTitle(title: string): boolean {
  return /^User:[^/#<>[\]{}|]+\/.+/.test(title) && !/[#<>[\]{}|]/.test(title);
}

function parseRevision(page: any): { text: string; revid: number; timestamp: string; user?: string } | null {
  const rev = page?.revisions?.[0];
  const text = rev?.slots?.main?.content;
  if (typeof text !== 'string') return null;
  return { text, revid: rev.revid, timestamp: rev.timestamp, user: rev.user };
}

/** Load a saved set (anonymous read). Throws ApiError('missing') if there is none. */
export async function loadRemoteSet(pageTitle: string, signal?: AbortSignal): Promise<RemoteSet> {
  const res: any = await api(config.commonsApi, {
    action: 'query',
    titles: pageTitle,
    prop: 'revisions',
    rvprop: 'content|ids|timestamp|user',
    rvslots: 'main',
  }, { signal });
  const page = res?.query?.pages?.[0];
  if (!page || page.missing || page.invalid) throw new ApiError('missing', 'This page does not exist.');
  const rev = parseRevision(page);
  const raw = rev ? decodeSetPage(rev.text) : null;
  if (!rev || raw === null) throw new ApiError('notaset', 'This page does not contain a Same Spot set.');
  return {
    set: normalizeSet(raw, config.mediaHosts),
    pageTitle: page.title,
    revid: rev.revid,
    timestamp: rev.timestamp,
    user: rev.user,
  };
}

/** The sets a user has saved on Commons, newest first. */
export async function listRemoteSets(username: string, signal?: AbortSignal): Promise<RemoteSetSummary[]> {
  const out: RemoteSetSummary[] = [];
  let cont: Record<string, any> | undefined;
  for (let guard = 0; guard < 10; guard++) {
    const batch = await queryBatch(config.commonsApi, {
      generator: 'allpages',
      gapnamespace: 2,
      gapprefix: `${username}/${config.storageRoot}/`,
      gaplimit: 50,
      prop: 'revisions',
      rvprop: 'content|ids|timestamp|user',
      rvslots: 'main',
    }, cont, { signal });
    for (const page of batch.pages) {
      const rev = parseRevision(page);
      const raw = rev ? decodeSetPage(rev.text) : null;
      if (!rev || raw === null) continue;
      try {
        const set = normalizeSet(raw, config.mediaHosts);
        out.push({
          pageTitle: page.title,
          revid: rev.revid,
          timestamp: rev.timestamp,
          user: rev.user,
          setTitle: set.title,
          files: set.files.length,
          spots: set.spots.length,
        });
      } catch { /* not a set: skip */ }
    }
    if (!batch.next) break;
    cont = batch.next;
  }
  return out.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

async function restError(res: Response): Promise<Error> {
  let detail = '';
  try {
    const body = await res.json();
    detail = body?.message || (body?.messageTranslations && Object.values(body.messageTranslations)[0]) || body?.errorKey || '';
  } catch { /* non-JSON error body */ }
  const code = res.status === 401 ? 'unauthorized' : res.status === 403 ? 'forbidden' : 'http';
  return new ApiError(code, detail ? `${detail} (HTTP ${res.status})` : `HTTP ${res.status}`, res.status);
}

export interface SaveOptions {
  token: string;
  pageTitle: string;
  /** Revision this save is based on; omit to create the page. */
  baseRevid?: number | null;
  /** Clickable "open in tool" link (needs an autoconfirmed account). */
  linkable: boolean;
}

/**
 * Write the set to its wiki page. Rejects with ConflictError when the page
 * has a newer revision than `baseRevid` (or exists although none was given).
 */
export async function saveRemoteSet(set: SpotSet, opts: SaveOptions): Promise<RemoteRevision> {
  const source = encodeSetPage(set, {
    openUrl: openUrlFor(opts.pageTitle),
    toolName: config.toolName,
    linkable: opts.linkable,
  });
  const marks = set.spots.reduce((n, s) => n + Object.keys(s.marks).length, 0);
  const comment = `${opts.baseRevid ? 'Update' : 'Save'} set “${set.title.slice(0, 120)}”: ${set.files.length} files, ${set.spots.length} spots, ${marks} marks (${config.toolName})`;
  const body: Record<string, unknown> = { source, comment };
  if (opts.baseRevid) body.latest = { id: opts.baseRevid };

  const res = await fetchRetry(`${config.commonsRest}/page/${encodeURIComponent(opts.pageTitle)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${opts.token}`,
      'Api-User-Agent': config.userAgent,
    },
    body: JSON.stringify(body),
  }, 1);
  if (res.status === 409) throw new ConflictError();
  if (!res.ok) throw await restError(res);
  const page = await res.json();
  return {
    pageTitle: page.title || opts.pageTitle,
    revid: page.latest?.id,
    timestamp: page.latest?.timestamp || new Date().toISOString(),
  };
}
