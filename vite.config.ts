import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { buildSync } from 'esbuild';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const target = mode === 'extension' ? 'extension' : 'renderer';
  return {
    root: `src/${target}`,
    base: './',
    plugins: [
      react(),
      target === 'extension' && {
        name: 'arkride-extension-files',
        generateBundle() {
          const manifest = readFileSync('src/extension/manifest.json', 'utf8');
          const background = buildSync({ entryPoints: ['src/extension/background.ts'], bundle: true, write: false, target: 'chrome120', minify: true }).outputFiles[0]!.text;
          // A browser keeps these two until the extension restarts; the panel sees from their name that it must.
          const { version, ...rest } = JSON.parse(manifest);
          const hash = createHash('sha256').update(manifest).update(background).digest('hex').slice(0, 8);
          this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify({ version, version_name: `${version} (${hash})`, ...rest }, null, 2) });
          this.emitFile({ type: 'asset', fileName: 'background.js', source: background });
          this.emitFile({ type: 'asset', fileName: 'icon.png', source: readFileSync('build/icon.png') });
        },
      },
    ],
    build: {
      outDir: `../../dist/${target}`,
      emptyOutDir: true,
      // The desktop companion is a second page of the renderer.
      ...(target === 'renderer' && { rolldownOptions: { input: ['index.html', 'companion.html'].map(page => fileURLToPath(new URL(`src/renderer/${page}`, import.meta.url))) } }),
    },
  };
});
