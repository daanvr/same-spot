/**
 * Keeping a set in step with its page on Commons.
 *
 * Saving is always an explicit action: every save is a public wiki edit. The
 * local copy remembers the revision it was last in sync with; if the page has
 * moved on since (saved from another device, edited by hand), the user is
 * asked which version to keep rather than merging blindly.
 */
import { reactive, watch } from 'vue';
import { auth, canAddLinks, getToken } from '../api/auth';
import { api } from '../api/http';
import { config } from '../config';
import { ConflictError, loadRemoteSet, pageTitleFor, saveRemoteSet } from '../api/wikistore';
import { adoptSet, flush, markSynced, setRemote, store } from './sets';

export interface RemoteState {
  pageTitle: string;
  revid: number;
  timestamp: string;
  user?: string;
}

export const sync = reactive({
  busy: false,
  error: '',
  /** The page on Commons is newer than (or unknown to) this local copy. */
  conflict: null as RemoteState | null,
});

// A conflict is a question about one set. Back and Forward still work while the question is on
// screen; when another set takes this one's place, the question goes, so that its answer can
// never land on the wrong set. Synchronous: a conflict found while opening a set comes after it.
watch(() => `${store.set?.id}|${store.viewing ? 'viewing' : 'own'}`, () => {
  sync.conflict = null;
  sync.error = '';
}, { flush: 'sync' });

export type SaveResult = 'saved' | 'conflict' | 'error' | 'signin';

/** Latest revision of a page, or null when it does not exist. */
async function currentRevision(pageTitle: string): Promise<RemoteState | null> {
  const res: any = await api(config.commonsApi, {
    action: 'query',
    titles: pageTitle,
    prop: 'revisions',
    rvprop: 'ids|timestamp|user',
  });
  const page = res?.query?.pages?.[0];
  const rev = page?.revisions?.[0];
  if (!page || page.missing || !rev) return null;
  return { pageTitle: page.title, revid: rev.revid, timestamp: rev.timestamp, user: rev.user };
}

/** The page this set is (or would be) saved to for the signed-in user. */
export function targetPage(): string | null {
  const set = store.set;
  if (!set || !auth.username) return null;
  if (store.remote && store.remote.owner === auth.username) return store.remote.pageTitle;
  return pageTitleFor(auth.username, set);
}

/**
 * Save the current set to Commons. With `overwrite`, a newer version on
 * Commons is replaced by this one (the answer to a conflict).
 */
export async function saveToCommons(overwrite = false): Promise<SaveResult> {
  const set = store.set;
  if (!set || store.viewing || sync.busy) return 'error';
  const token = await getToken();
  const username = auth.username;
  // Resolving a conflict keeps working on the page the conflict is about.
  const conflictPage = overwrite ? sync.conflict?.pageTitle : undefined;
  const pageTitle = conflictPage && conflictPage.startsWith(`User:${username}/`) ? conflictPage : targetPage();
  if (!token || !username || !pageTitle) return 'signin';

  sync.busy = true;
  sync.error = '';
  try {
    flush();
    const link = store.remote && store.remote.owner === username && store.remote.pageTitle === pageTitle ? store.remote : null;
    let baseRevid: number | null = link?.revid ?? null;
    const remote = await currentRevision(pageTitle);
    if (remote) {
      // Revision ids only grow: anything above our base was saved by someone (or something) else.
      const moved = !link || remote.revid > link.revid;
      if (moved && !overwrite) {
        sync.conflict = remote;
        return 'conflict';
      }
      baseRevid = Math.max(remote.revid, baseRevid ?? 0);
    } else if (!link) {
      baseRevid = null; // first save: create the page
    }
    const saved = await saveRemoteSet(set, { token, pageTitle, baseRevid, linkable: canAddLinks.value });
    markSynced(saved.pageTitle, saved.revid, username, saved.timestamp);
    sync.conflict = null;
    return 'saved';
  } catch (err) {
    if (err instanceof ConflictError) {
      sync.conflict = (await currentRevision(pageTitle).catch(() => null)) ?? { pageTitle, revid: 0, timestamp: '' };
      return 'conflict';
    }
    sync.error = (err as Error).message || 'Saving failed';
    return 'error';
  } finally {
    sync.busy = false;
  }
}

/** Resolve a conflict by taking the version on Commons instead of the local one. */
export async function takeRemoteVersion(): Promise<boolean> {
  const pageTitle = sync.conflict?.pageTitle || targetPage();
  if (!pageTitle || !auth.username || store.viewing) return false;
  sync.busy = true;
  sync.error = '';
  try {
    const remote = await loadRemoteSet(pageTitle);
    const local = store.set;
    // Keep the local identity so the set does not show up twice in the overview.
    if (local) remote.set.id = local.id;
    adoptSet(remote.set);
    markSynced(remote.pageTitle, remote.revid, auth.username, remote.timestamp);
    sync.conflict = null;
    return true;
  } catch (err) {
    sync.error = (err as Error).message || 'Loading failed';
    return false;
  } finally {
    sync.busy = false;
  }
}

/** Forget the link to the page on Commons (the page itself is left alone). */
export function unlinkRemote() {
  setRemote(null);
  sync.conflict = null;
  sync.error = '';
}
