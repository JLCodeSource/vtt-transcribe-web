import { defineConfig } from 'vitest/config';
import { execSync } from 'node:child_process';
import { svelte } from '@sveltejs/vite-plugin-svelte';

// transformers.js drags a 27 MB copy of the ORT wasm into the bundle that we never load
// (we serve it from /ort/ instead, see src/lib/local.ts): drop it from the output.
const dropBundledWasm = {
  name: 'drop-bundled-ort-wasm',
  generateBundle(_: unknown, bundle: Record<string, unknown>) {
    for (const k of Object.keys(bundle)) if (/assets\/ort-wasm.*\.wasm$/.test(k)) delete bundle[k];
  },
};

// The git SHA this build came from: GIT_SHA (container build arg), GITHUB_SHA (Actions), else the local checkout.
function buildSha(): string {
  const env = process.env.GIT_SHA || process.env.GITHUB_SHA;
  if (env) return env;
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '0000000';
  }
}

// Writes version.json next to index.html; the footer reads it (src/lib/version.ts).
const emitVersion = {
  name: 'emit-version-json',
  generateBundle(this: { emitFile(f: { type: 'asset'; fileName: string; source: string }): void }) {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ sha: buildSha() }) + '\n' });
  },
};

export default defineConfig({
  plugins: [svelte(), dropBundledWasm, emitVersion],
  resolve: {
    conditions: ['browser', 'module', process.env.VITEST ? 'development' : 'production', 'default'],
  },
  server: { host: '0.0.0.0', port: 3000 },
  base: './', // relative asset URLs: works from any sub-path (e.g. GitHub Pages project sites)
  build: { outDir: 'dist', target: 'es2022' },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.{test,spec}.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,svelte}'],
      exclude: ['src/__tests__/**'],
      reporter: ['text', 'html'],
      // Regression gate (vtt-7eg): about 1-2 points under the measured coverage (53.77 / 48.51 / 49.02 / 61.7).
      // Raise these as coverage grows; never lower them.
      thresholds: {
        statements: 52,
        branches: 46,
        functions: 47,
        lines: 59,
        // Modules that are fully covered by lines stay that way.
        'src/lib/audio.ts': { lines: 100 },
        'src/lib/diarize.ts': { lines: 100 },
        'src/lib/format.ts': { lines: 100 },
        'src/lib/languages.ts': { lines: 100 },
        'src/lib/local.ts': { lines: 100 },
        'src/lib/models.ts': { lines: 100 },
        'src/lib/ort.ts': { lines: 100 },
        'src/lib/progress.ts': { lines: 100 },
        'src/lib/queue.ts': { lines: 100 },
        'src/lib/service.ts': { lines: 100 },
        'src/lib/translate.ts': { lines: 100 },
        'src/lib/version.ts': { lines: 100 },
        'src/lib/versions.ts': { lines: 100 },
      },
    },
  },
});
