/**
 * Telling the user how logging in went, in their language. The sign-in module
 * itself (api/auth.ts) only knows reasons, not words.
 */
import { auth } from './api/auth';
import { t } from './i18n';
import type { useToast } from './toast';

type Toast = ReturnType<typeof useToast>;

/** Call after `login()`, or after the page came back from a full-page sign-in. */
export function reportSignIn(toast: Toast, ok: boolean, announce = true) {
  if (ok) {
    if (announce) toast.success(t('signed-in', auth.username ?? ''));
    return;
  }
  switch (auth.error) {
    case null:
      return; // the user closed the sign-in window: nothing to explain
    case 'cancelled':
      toast.info(t('signin-cancelled'));
      return;
    case 'unverified':
      toast.error(t('signin-unverified'));
      return;
    case 'rejected':
      toast.error(t('signin-rejected'));
      return;
    default:
      toast.error(t('signin-failed', auth.error));
  }
}
