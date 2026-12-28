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
        manualChunks: {
          react: ['react', 'react-dom'],
          supabase: ['@supabase/supabase-js'],
        },
      },
    },
  },
});
