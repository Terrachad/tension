import { defineConfig, type Plugin } from 'vite';
import { resolve } from 'node:path';
import { cp } from 'node:fs/promises';

/**
 * Builds the two things a website needs to be played by hand:
 *
 *   npm run build:hands   → dist-hands/   tension-hands.js (ES module) and
 *                                         its chunks, the hand worker, and
 *                                         mediapipe/ (runtime and model)
 *   npm run build:bridge  → public/tension-bridge.js (one classic script,
 *                                         for pages shown inside Tension)
 */
function copyModel(out: string): Plugin {
  return {
    name: 'tension-hands-model',
    apply: 'build',
    async closeBundle() {
      await cp(resolve(__dirname, 'public/mediapipe'), resolve(out, 'mediapipe'), { recursive: true });
    },
  };
}

export default defineConfig(({ mode }) => {
  if (mode === 'bridge') {
    return {
      publicDir: false,
      build: {
        target: 'es2022',
        outDir: 'public',
        emptyOutDir: false,
        lib: { entry: resolve(__dirname, 'src/web/bridge.ts'), formats: ['iife'], name: 'TensionBridge', fileName: () => 'tension-bridge.js' },
        minify: true,
      },
    };
  }
  const out = resolve(__dirname, 'dist-hands');
  return {
    base: './',
    publicDir: false,
    plugins: [copyModel(out)],
    worker: { format: 'es' },
    build: {
      target: 'es2022',
      outDir: out,
      emptyOutDir: true,
      lib: { entry: resolve(__dirname, 'src/web/sdk.ts'), formats: ['es'], fileName: () => 'tension-hands.js' },
      rollupOptions: { output: { chunkFileNames: 'chunks/[name]-[hash].js', assetFileNames: 'chunks/[name]-[hash][extname]' } },
    },
  };
});
