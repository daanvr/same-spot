/**
 * Toasts with sensible lifetimes. Codex toasts stay until they are closed
 * unless told otherwise; here confirmations go away by themselves, warnings
 * stay a little longer, and errors stay until the user has read them.
 */
import { useToast as useCodexToast } from '@wikimedia/codex';

type CodexToast = ReturnType<typeof useCodexToast>;
type ToastOptions = NonNullable<Parameters<CodexToast['success']>[1]>;

export function useToast() {
  const toast = useCodexToast();
  const lasting = (ms: number, opts: ToastOptions = {}): ToastOptions => ({ autoDismiss: ms, ...opts });
  return {
    ...toast,
    success: (message: string, opts?: ToastOptions) => toast.success(message, lasting(5000, opts)),
    info: (message: string, opts?: ToastOptions) => toast.info(message, lasting(6000, opts)),
    warning: (message: string, opts?: ToastOptions) => toast.warning(message, lasting(9000, opts)),
  };
}
