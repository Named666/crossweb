import { globSync } from 'node:fs';
import { createServer } from 'vite';

// Load plugin tests with the same dependency resolution as the web app.
const vite = await createServer({ server: { middlewareMode: true, hmr: false } });
try {
  for (const path of globSync('../src/plugins/*/test/*.test.js')) {
    await vite.ssrLoadModule(path.replaceAll('\\', '/'));
  }
} finally {
  await vite.close();
}
