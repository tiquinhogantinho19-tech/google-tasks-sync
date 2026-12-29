import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import schools from './src/data/schools.json';
import pkg from './package.json';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    {
      name: 'school-hosts',
      apply: 'build',
      generateBundle() {
        // Native readers validate requests against the same directory as the UI.
        this.emitFile({ type: 'asset', fileName: 'school-hosts.txt', source: schools.map(row => row[2]).join('\n') });
      },
      writeBundle(options, bundle) {
        const swPath = resolve(options.dir ?? 'dist', 'sw.js');
        // Cache the app views and their static dependencies. Large document parsers
        // remain on demand, just as they are for users without a service worker.
        const shell = new Set<string>();
        function include(file: string) {
          if (shell.has(file) || !bundle[file]) return;
          shell.add(file);
          const item = bundle[file];
          if (item.type === 'chunk') item.imports.forEach(include);
        }
        for (const output of Object.values(bundle)) {
          if (output.type === 'chunk' && (output.isEntry || output.moduleIds.some(id =>
            /\/src\/(?:components\/|data\/|utils\/schoolDiscovery\.ts$)|\/node_modules\/jsqr\//.test(id),
          ))) {
            include(output.fileName);
          }
          if (output.fileName.endsWith('.css')) include(output.fileName);
        }
        for (const icon of readdirSync('public/app-icons')) {
          if (icon.endsWith('.png')) shell.add('app-icons/' + icon);
        }
        const raw = readFileSync('public/sw.js', 'utf8');
        const stamped = raw.replace(/__APP_VERSION__/g, `v${pkg.version}`)
          .replace('/* __APP_SHELL__ */ []', JSON.stringify(Array.from(shell).sort()));
        writeFileSync(swPath, stamped, 'utf8');
      },
    },
  ],
  server: {
    host: true,
    port: 5173,
  },
  preview: {
    host: true,
    port: 4173,
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (/[/\\]node_modules[/\\](react|react-dom|scheduler)[/\\]/.test(id)) {
            return 'react';
          }
          if (/[/\\]node_modules[/\\]@supabase[/\\]/.test(id)) {
            return 'supabase';
          }
          if (/[/\\]node_modules[/\\]lucide-react[/\\]/.test(id)) {
            return 'icons';
          }
          if (/[/\\]node_modules[/\\](mammoth|jszip|xmlbuilder|sax|dingbat-to-unicode|lop|underscore)[/\\]/.test(id)) {
            return 'docx';
          }
        },
      },
    },
  },
});
