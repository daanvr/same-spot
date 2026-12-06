<script setup lang="ts">
/** Every app-level dialog, mounted once. They open through `ui.dialog`. */
import { onBeforeUnmount, onMounted } from 'vue';
import ExportDialog from './dialogs/ExportDialog.vue';
import PublishDialog from './dialogs/PublishDialog.vue';
import InfoDialogs from './dialogs/InfoDialogs.vue';
import { ui } from '@/stores/ui';

/**
 * Keep the keyboard in the dialog that is open.
 *
 * A dialog gives its first control the focus when it opens, and listens for
 * Escape inside itself: with the focus nowhere, Escape does nothing. The focus
 * gets nowhere in two ways.
 *
 * - The control that has it goes away. A row of tabs shows a scroll button
 *   until it has measured that it needs none, a moment after the dialog put
 *   the focus on it (the export dialog, in Chrome). And a button that was
 *   pressed makes place for another: Save, then Stop, then Close. The dialog
 *   itself then gets the focus at once.
 * - Someone presses on a piece of text in the dialog, to select it. Nothing
 *   is done then, as moving the focus would end the selecting. The dialog
 *   gets the focus when Escape goes down, so that it hears the key come up.
 */
function toDialog() {
  if (!ui.dialog || (document.activeElement && document.activeElement !== document.body)) return;
  [...document.querySelectorAll('.cdx-dialog-backdrop')]
    .find((backdrop) => !backdrop.classList.contains('cdx-dialog-fade-leave-active'))
    // The place in a dialog that takes the focus without being a control: no key presses anything by accident.
    ?.querySelector<HTMLElement>('.cdx-dialog-focus-trap')
    ?.focus({ preventScroll: true });
}

function onFocusOut(e: FocusEvent) {
  // To nowhere. (When only the window lost the focus, the control still has it.)
  const left = e.target;
  if (!ui.dialog || e.relatedTarget || !(left instanceof Element)) return;
  setTimeout(() => {
    // A control that is still there was left on purpose: by pressing on a piece of text.
    if (left.isConnected && left.getClientRects().length && !left.matches(':disabled')) return;
    toDialog();
  });
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') toDialog();
}

onMounted(() => {
  document.addEventListener('focusout', onFocusOut);
  document.addEventListener('keydown', onKeydown, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('focusout', onFocusOut);
  document.removeEventListener('keydown', onKeydown, true);
});
</script>

<template>
  <ExportDialog />
  <PublishDialog />
  <InfoDialogs />
</template>
