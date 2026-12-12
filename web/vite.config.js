import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import pkg from './package.json';

// Plugin guest modules share the frontend's installed dependencies.
export default defineConfig({
  resolve: { dedupe: Object.keys(pkg.dependencies) },
  server: { fs: { allow: ['.', fileURLToPath(new URL('../src/plugins', import.meta.url))] } },
});
