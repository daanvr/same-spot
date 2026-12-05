/**
 * Interface messages, in the translatewiki.net-compatible banana format used
 * across Wikimedia: one JSON file per language, $1 placeholders,
 * {{PLURAL:$1|one|other}}. `qqq.json` documents every message for translators.
 */
import { ref } from 'vue';
import Banana from 'banana-i18n';
import en from './en.json';
import nl from './nl.json';

export const LOCALES = [
  { code: 'en', name: 'English' },
  { code: 'nl', name: 'Nederlands' },
] as const;

export type LocaleCode = (typeof LOCALES)[number]['code'];

const STORAGE_KEY = 'samespot:locale';
const isLocale = (v: unknown): v is LocaleCode => LOCALES.some((l) => l.code === v);

function initialLocale(): LocaleCode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch { /* storage unavailable */ }
  for (const lang of navigator.languages || [navigator.language]) {
    const base = lang.toLowerCase().split('-')[0];
    if (isLocale(base)) return base;
  }
  return 'en';
}

export const locale = ref<LocaleCode>(initialLocale());

const banana = new Banana(locale.value, { finalFallback: 'en' });
banana.load(en as Record<string, unknown>, 'en');
banana.load(nl as Record<string, unknown>, 'nl');
document.documentElement.lang = locale.value;

const MESSAGES = { en, nl } as unknown as Record<LocaleCode, Record<string, string>>;

/** A message in every interface language (to recognise text the tool itself generated). */
export const everyLocale = (key: string): string[] =>
  LOCALES.map((l) => MESSAGES[l.code][key]).filter((m): m is string => !!m);

/** Translate a message key. Reactive: re-renders when the language changes. */
export function t(key: string, ...params: (string | number)[]): string {
  void locale.value; // dependency for Vue's reactivity
  return banana.i18n(key, ...params);
}

export function setLocale(code: LocaleCode) {
  banana.setLocale(code);
  locale.value = code;
  document.documentElement.lang = code;
  try { localStorage.setItem(STORAGE_KEY, code); } catch { /* storage unavailable */ }
}

/** Number formatting in the interface language. */
export const fmtNumber = (n: number, opts?: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat(locale.value, opts).format(n);

export function fmtDate(iso: string, withTime = true): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale.value, withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' }).format(d);
}

/** "3 minutes ago" style, falling back to a date for older moments. */
export function fmtAgo(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const s = Math.round((then - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto' });
  const abs = Math.abs(s);
  if (abs < 45) return rtf.format(0, 'second');
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (abs < 86400 * 14) return rtf.format(Math.round(s / 86400), 'day');
  return fmtDate(iso, false);
}
