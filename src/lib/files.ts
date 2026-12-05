/** Exporting and importing sets as files. */
import { config } from '../config';
import { normalizeSet, slugify, type SpotSet } from './model';

export function downloadText(filename: string, text: string, type = 'application/json') {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const setFilename = (set: Pick<SpotSet, 'title'>, ext = 'json') => `same-spot-${slugify(set.title) || 'set'}.${ext}`;

export function downloadSet(set: SpotSet) {
  downloadText(setFilename(set), JSON.stringify(set, null, 2));
}

/** Read a set from a file the user picked. Throws InvalidSetError for anything else. */
export async function readSetFile(file: File): Promise<SpotSet> {
  if (file.size > 5 * 1024 * 1024) throw new Error('too-large');
  const text = await file.text();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('not-json');
  }
  return normalizeSet(raw, config.mediaHosts);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for browsers or contexts without the async clipboard API.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}
