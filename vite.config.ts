import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  root: 'src/web',
  plugins: [react()],
  build: {
    outDir: '../../dist',
    emptyOutDir: true
  },
  server: {
    port: 5173,
    proxy: {
      '/twiml': 'http://127.0.0.1:8794',
      '/handoff': 'http://127.0.0.1:8794',
      '/health': 'http://127.0.0.1:8794',
      '/api': 'http://127.0.0.1:8794',
      '/ws': {
        target: 'ws://127.0.0.1:8794',
        ws: true
      }
    }
  }
});
