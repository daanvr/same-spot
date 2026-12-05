/**
 * Why a photo is offered, in words. The ranking itself (lib/candidates.ts)
 * only knows kinds and numbers.
 */
import type { Candidate, Reason } from './lib/candidates';
import { formatMeters } from './lib/geo';
import { fmtNumber, locale, t } from './i18n';

export function reasonText(reason: Reason): string {
  switch (reason.kind) {
    case 'depicts':
      return t('reason-depicts');
    case 'object':
      return t('reason-object', formatMeters(reason.distance, locale.value));
    case 'camera':
      return t('reason-camera', formatMeters(reason.distance, locale.value));
    case 'sight':
      return t('reason-sight', formatMeters(reason.distance, locale.value), fmtNumber(Math.round(reason.off)));
    case 'category':
      return t('reason-category');
    case 'neighbour':
      return reason.minutes !== undefined
        ? t('reason-neighbour-minutes', fmtNumber(Math.max(1, Math.round(reason.minutes))))
        : t('reason-neighbour-steps', reason.steps);
  }
}

/** The strongest reason, short enough for under a photo. */
export const mainReason = (c: Candidate): string => (c.reasons.length ? reasonText(c.reasons[0]) : t('reason-decided'));

/** Every reason, and how likely they make it together. */
export function allReasons(c: Candidate): string {
  if (!c.reasons.length) return t('reason-decided');
  const list = c.reasons.map(reasonText).join(' · ');
  return `${list} — ${t('reason-chance', fmtNumber(Math.round(c.chance * 100)))}`;
}
