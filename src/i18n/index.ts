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
