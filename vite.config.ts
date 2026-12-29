import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import schools from './src/data/schools.json';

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
        },
      },
    },
  },
});
