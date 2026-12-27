/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig, loadEnv, normalizePath } from 'vite';

// The api's local port lives in apps/api/.env (API_PORT), the file the api itself reads. IPv4
// loopback: the api listens on 0.0.0.0, and another dev server may own [::1] on the same port.
const apiEnv = loadEnv('development', fileURLToPath(new URL('../api', import.meta.url)), [
  'API_PORT',
  'EDGE_PORT',
]);
const API_ORIGIN = `http://127.0.0.1:${apiEnv.API_PORT ?? '3000'}`;
// The store edge (ADR-0067) the till kiosk (pos.html) talks to: EDGE_PORT, 3400 locally.
const EDGE_ORIGIN = `http://127.0.0.1:${apiEnv.EDGE_PORT ?? '3400'}`;

interface ModuleGraph {
  getModuleInfo: (id: string) => { importedIds: string[] } | null;
}

type Page = 'src/main.tsx' | 'src/pos/main.tsx';

/** What each of the two pages reads before it shows anything, found once per page and build. */
const firstScreens = new WeakMap<object, Map<Page, Set<string>>>();

/** Whether a page's entry script needs the module at once, not only after a dynamic import. */
function needs(page: Page, id: string, graph: ModuleGraph): boolean {
  const known = firstScreens.get(graph) ?? new Map<Page, Set<string>>();
  firstScreens.set(graph, known);
  let modules = known.get(page);
  if (!modules) {
    modules = new Set([normalizePath(fileURLToPath(new URL(page, import.meta.url)))]);
    // A set hands out what is added to it while it is walked.
    for (const module of modules) {
      for (const next of graph.getModuleInfo(module)?.importedIds ?? []) modules.add(next);
    }
    known.set(page, modules);
  }
  return modules.has(id);
}

/** Read by this many pages: it comes with the first screen. */
const SHARED = 12;
const byOffice = (name: string) => (id: string, graph: ModuleGraph) =>
  needs('src/main.tsx', id, graph) ? name : null;
const byTill = (name: string) => (id: string, graph: ModuleGraph) =>
  needs('src/pos/main.tsx', id, graph) ? name : null;
const byBoth = (name: string) => (id: string, graph: ModuleGraph) =>
  byOffice(name)(id, graph) && byTill(name)(id, graph);
const LIBRARY = /[\\/]node_modules[\\/]/;

/**
 * Every page of the office is a chunk of its own (`src/app/pages.ts`). Left alone, a page then comes
 * in a hundred files, most of them an icon or a small shared piece, and a changed word is a new copy
 * of React too. The till (pos.html) reads no more than its own code needs: what the two share
 * stands apart from what the office alone shares.
 */
const CHUNKS = [
  { name: 'texts', test: /[\\/]i18n[\\/]mn\.json$/, priority: 6 },
  { name: byBoth('vendor'), test: LIBRARY, priority: 5 },
  { name: byBoth('base'), priority: 4 },
  { name: byTill('base'), minShareCount: SHARED, priority: 4 },
  { name: 'icons', test: /[\\/]node_modules[\\/]lucide-react[\\/]/, priority: 3 },
  { name: byOffice('vendor-office'), test: LIBRARY, priority: 2 },
  {
    name: 'common',
    test: /[\\/](apps[\\/]web[\\/]src[\\/](components|lib)|packages)[\\/]/,
    minShareCount: SHARED,
    priority: 1,
  },
];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // Workspace packages are read from their TypeScript source (ADR-0025).
    conditions: ['@tugeel/source', ...defaultClientConditions],
    // fileURLToPath, never URL.pathname: keeps "Rog Strix" / "project 2026" unescaped.
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    // start.bat sets DEV_LAN=1: Vite then listens on every interface, so a PC on the same network
    // opens http://<this PC's address>:5173. The proxy below keeps the Host header, so the api's
    // same-origin check on cookie routes passes for that address too.
    host: process.env.DEV_LAN === '1' ? true : 'localhost',
    // SPA routes never start with /api or /health: these prefixes always go to the API. The
    // kiosk's /edge goes to the store edge, as Caddy sends it there in the store.
    proxy: {
      '/api': { target: API_ORIGIN },
      '/health': { target: API_ORIGIN },
      '/edge': { target: EDGE_ORIGIN },
    },
  },
  build: {
    // Two pages: the admin (index.html) and the till kiosk (pos.html, served by the store edge).
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        pos: fileURLToPath(new URL('./pos.html', import.meta.url)),
      },
      output: { codeSplitting: { groups: CHUNKS } },
    },
  },
  preview: { port: 4173, strictPort: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Waits of up to 5 s (src/test/setup.ts) need room inside a test; still no retries.
    testTimeout: 15_000,
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
