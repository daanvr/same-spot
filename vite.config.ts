import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

// Relative base: the built site works from any path (GitHub Pages serves it
// under /<repo>/) — routing is hash-based, so no server rewrites are needed.
export default defineConfig({
  base: './',
  plugins: [vue()],
  server: { port: 5183, strictPort: true, host: '127.0.0.1' },
  preview: { port: 5184, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 900 },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
