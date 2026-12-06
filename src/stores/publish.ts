/**
 * Saving the areas to Commons: one edit per photo, under the name of the user
 * who is logged in. What was saved is marked as such in the work store, so
 * that it is not offered for saving again.
 */
import { reactive } from 'vue';
import { getToken } from '@/api/auth';
import { saveAreas, type Change } from '@/api/sdc';
import { config } from '@/config';
import { toPct, type Region } from '@/lib/region';
import { fileData } from './finder';
import { markSaved, needsSaving, work } from './work';

export interface PublishResult {
  mid: string;
  title: string;
  ok: boolean;
  did?: Change['kind'] | 'none';
  error?: string;
  code?: string;
}

export const publish = reactive({
  busy: false,
  /** The item the last run was for. */
  item: '',
  done: 0,
  total: 0,
  results: [] as PublishResult[],
  /** The user stopped the run. */
  stopped: false,
  /** The run broke off for a reason of its own. */
  error: '',
});

let controller: AbortController | null = null;

export interface Pending {
  mid: string;
  title: string;
  region: Region;
  /** The area that was saved from here before and that this one comes instead of (a P2677 value). */
  replaces?: string;
}

/** The areas that are not on Commons yet, as far as the tool knows. */
export function pending(): Pending[] {
  const out: Pending[] = [];
  for (const [mid, d] of Object.entries(work.files)) {
    if (needsSaving(d)) out.push({ mid, title: d.title, region: d.region, ...(d.saved ? { replaces: d.saved } : {}) });
  }
  return out;
}

/** Forget how the last run went (when its report is closed). */
export function clearReport() {
  if (publish.busy) return;
  Object.assign(publish, { item: '', done: 0, total: 0, results: [], stopped: false, error: '' });
}

/** Save every area that is not on Commons yet. Resolves when the run is over, however it went. */
export async function saveToCommons(): Promise<void> {
  if (publish.busy || !work.id) return;
  const item = work.id;
  const files = pending();
  if (!files.length) return;
  const byMid = new Map(files.map((f) => [f.mid, f]));
  Object.assign(publish, { busy: true, item, done: 0, total: files.length, results: [], stopped: false, error: '' });
  controller = new AbortController();
  try {
    await saveAreas(item, files.map((f) => ({ mid: f.mid, region: f.region, ...(f.replaces ? { replaces: f.replaces } : {}) })), {
      getToken,
      signal: controller.signal,
      pause: config.editPause,
      onProgress: (done, _total, last) => {
        const file = byMid.get(last.mid)!;
        publish.done = done;
        publish.results.push({
          mid: last.mid,
          title: file.title,
          ok: last.ok,
          ...(last.did ? { did: last.did } : {}),
          ...(last.error ? { error: last.error } : {}),
          ...(last.code ? { code: last.code } : {}),
        });
        if (!last.ok) return;
        if (work.id === item) markSaved(last.mid, toPct(file.region));
        if (last.data && work.id === item) fileData.set(last.mid, last.data);
      },
    });
    publish.stopped = !!controller?.signal.aborted;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') publish.stopped = true;
    else publish.error = (err as Error)?.message || 'error';
  } finally {
    publish.busy = false;
    controller = null;
  }
}

export function stopSaving() {
  controller?.abort();
}
