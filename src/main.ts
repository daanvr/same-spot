import { createApp } from 'vue';
import { CdxTooltip } from '@wikimedia/codex';
import '@wikimedia/codex-design-tokens/dist/theme-wikimedia-ui-root.css';
import '@wikimedia/codex/dist/codex.style.css';
import darkTokens from '@wikimedia/codex-design-tokens/dist/theme-wikimedia-ui-mode-dark.css?inline';
import './styles/base.css';
import App from './App.vue';
import { initRouter } from './router';
import { initStore } from './stores/sets';
import { initTheme } from './stores/ui';
import { initAuth } from './api/auth';

// Codex ships its dark palette as a :root block; scope it to a class so the
// theme can follow the system setting or the user's choice.
const dark = document.createElement('style');
dark.textContent = darkTokens.replace(/:root\s*\{/g, 'html.theme-dark {');
document.head.appendChild(dark);

initTheme();
initStore();
initRouter();
void initAuth();

const app = createApp(App);
app.directive('tooltip', CdxTooltip);
app.mount('#app');
