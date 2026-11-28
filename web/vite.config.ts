import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const backend = `http://127.0.0.1:${process.env.PORT || 5317}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: '127.0.0.1',
    fs: { allow: [path.resolve(__dirname, '..')] },
    proxy: {
      '/api': { target: backend, changeOrigin: false },
      '/@clip': { target: backend },
      '/core': { target: backend },
      '^/node_modules/three/': { target: backend },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
