import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath, URL } from 'node:url';
import { oauthStandIn } from './dev/oauth-standin.ts';

/**
 * What the built site may load and talk to. A static host cannot send
 * headers, so the policy goes into the page itself (builds only: the dev
 * server needs its own inline scripts and a websocket).
 *
 * Scripts: only the site's own files. Requests: Commons, Wikidata and
 * Meta-Wiki (sign-in). Images: Wikimedia's media hosts and the two map tile
 * services. Styles also inline, which Codex, Leaflet and the dark theme need.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://upload.wikimedia.org https://thumb.wikimedia.org https://commons.wikimedia.org https://server.arcgisonline.com https://tile.openstreetmap.org",
  "connect-src 'self' https://commons.wikimedia.org https://www.wikidata.org https://meta.wikimedia.org",
  "font-src 'self' data:",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

function contentSecurityPolicy(): Plugin {
  const anchor = '<meta name="viewport"';
  return {
    name: 'same-spot-content-security-policy',
    apply: 'build',
    transformIndexHtml(html) {
      if (!html.includes(anchor)) throw new Error('index.html: no place for the Content-Security-Policy');
      return html.replace(anchor, `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}" />\n  ${anchor}`);
    },
  };
}

// Relative base: the built site works from any path (GitHub Pages serves it
// under /<repo>/) — routing is hash-based, so no server rewrites are needed.
//
// `vite --mode standin` (npm run dev:standin) adds a stand-in for Wikimedia's
// sign-in to the development server; see dev/oauth-standin.ts. The browser
// test (npm run test:e2e) makes it hand out made-up tokens only.
export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [vue(), contentSecurityPolicy(), ...(mode === 'standin' ? [oauthStandIn({ madeUpTokens: process.env.SAME_SPOT_STANDIN_TOKENS === 'made-up' })] : [])],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: 5183, strictPort: true, host: '127.0.0.1' },
  preview: { port: 5184, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 900 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
}));
