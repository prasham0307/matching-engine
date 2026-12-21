import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// The engine module (src/wasm/lob.mjs and lob.wasm) is built by the WASM CMake configuration and
// copied into src/wasm/; see web/CMakeLists.txt. Relative base so the built site works from any
// sub-path (for example GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: { '@lob-wasm': fileURLToPath(new URL('./src/wasm/lob.mjs', import.meta.url)) },
  },
  build: { target: 'es2022' },
  // The NSE replay worker loads the engine with a dynamic import, which needs an ES module worker.
  worker: { format: 'es' },
  // Unit tests run in Node against the same WASM module (build build-wasm first).
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
