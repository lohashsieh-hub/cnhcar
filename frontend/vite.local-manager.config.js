import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  plugins: [react()],
  build: {
    outDir: 'dist-local-manager',
    emptyOutDir: true,
    rollupOptions: { input: `${root}/local-manager.html` },
  },
});
