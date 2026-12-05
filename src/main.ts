import { createApp } from 'vue';
import { CdxTooltip } from '@wikimedia/codex';
import '@wikimedia/codex-design-tokens/dist/theme-wikimedia-ui-root.css';
import '@wikimedia/codex/dist/codex.style.css';
import darkTokens from '@wikimedia/codex-design-tokens/dist/theme-wikimedia-ui-mode-dark.css?inline';
import './styles/base.css';
import App from './App.vue';
import { initRouter } from './router';
import { initStore, setSpotNamer } from './stores/sets';
import { initTheme } from './stores/ui';
import { initAuth } from './api/auth';
import { t } from './i18n';

// Codex ships its dark palette as a :root block; scope it to a class so the
// theme can follow the system setting or the user's choice.
const dark = document.createElement('style');
dark.textContent = darkTokens.replace(/:root\s*\{/g, 'html.theme-dark {');
document.head.appendChild(dark);

initTheme();
initStore();
setSpotNamer((n) => t('spot-default-name', n));
initRouter();
void initAuth();

const app = createApp(App);
app.directive('tooltip', CdxTooltip);
// The few strings Codex brings itself, in the interface language as well.
app.provide('CdxI18nFunction', (key: string): string | null => {
  switch (key) {
    case 'cdx-label-optional-flag':
      return t('field-optional');
    case 'cdx-dialog-close-button-label':
    case 'cdx-message-dismiss-button-label':
    case 'cdx-popover-close-button-label':
      return t('close');
    default:
      return null;
  }
});
app.mount('#app');
