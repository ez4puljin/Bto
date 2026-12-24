// `pnpm --filter @tugeel/mobile web:export [-- --variant customer]`: the app built for the browser,
// served by the office's web: the staff app under `/m/` (the iPhones' copy, ADR-0301) or the stores'
// app «Оргил» (code name bto300) under `/orgil/` (ADR-0303; `/bto300/` until 2026-12-10); apps/web/Dockerfile copies each output to /srv.
// The same screens as the APK; the browser's own places are the `*.web.ts` files.
//
// Env: BTO_WEB_BASE (`/m` or `/orgil`), OUT (`dist-web` or `dist-web-bto300`).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { EXPO_ENV } from './expo.mjs';

const appRoot = path.resolve(import.meta.dirname, '..');
const cli = createRequire(path.join(appRoot, 'package.json')).resolve('expo/bin/cli');
const variantAt = process.argv.indexOf('--variant');
const variant = variantAt >= 0 ? process.argv[variantAt + 1] : 'staff';
if (variant !== 'staff' && variant !== 'customer') {
  console.error(`unknown variant ${variant}: staff or customer`);
  process.exit(64);
}
const customer = variant === 'customer';
const base = process.env.BTO_WEB_BASE ?? (customer ? '/orgil' : '/m');
const out = process.env.OUT ?? (customer ? 'dist-web-bto300' : 'dist-web');

const result = spawnSync(
  process.execPath,
  [cli, 'export', '--platform', 'web', '--output-dir', out, '--clear'],
  {
    cwd: appRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...EXPO_ENV,
      // No version check or sign-in prompt from Expo's own servers.
      EXPO_OFFLINE: '1',
      APP_VARIANT: variant,
      APP_ENV: 'production',
      BTO_WEB_BASE: base,
      NODE_ENV: 'production',
    },
  },
);
if (result.status !== 0) process.exit(result.status ?? 1);

const outDir = path.join(appRoot, out);

// «Оргил»'s own name, icons and manifest over the staff app's (`public/` is the staff app's, and
// Expo copies it into every export): the page's links point at its own path.
if (customer) {
  const own = path.join(appRoot, 'public-bto300');
  for (const name of readdirSync(own)) copyFileSync(path.join(own, name), path.join(outDir, name));
  const page = path.join(outDir, 'index.html');
  const html = readFileSync(page, 'utf8')
    .replaceAll('href="/m/', `href="${base}/`)
    .replace(
      'name="apple-mobile-web-app-title" content="Bto"',
      'name="apple-mobile-web-app-title" content="Оргил"',
    )
    .replace('Bto-г ашиглахын', '«Оргил» аппыг ашиглахын');
  if (html.includes('href="/m/')) throw new Error('index.html still links into /m/');
  writeFileSync(page, html);
}

// The camera's barcode reader (ZXing in WebAssembly) is served from beside the page
// (`src/config/web-setup.web.ts`), never from a CDN (ADR-0031).
// The ZXing that barcode-detector itself loads, whichever copy that is.
const fromApp = createRequire(path.join(appRoot, 'package.json'));
const wasm = createRequire(fromApp.resolve('barcode-detector')).resolve(
  'zxing-wasm/reader/zxing_reader.wasm',
);
copyFileSync(wasm, path.join(outDir, 'zxing_reader.wasm'));

// The maps' tile worker (src/map/worker.ts), checked against its hash as on a phone: the page may
// fetch nothing from a CDN.
copyFileSync(
  fromApp.resolve('maplibre-gl/dist/maplibre-gl-worker.mjs'),
  path.join(outDir, 'maplibre-gl-worker.mjs'),
);

// «Оргил» opens without the server (ADR-0397): its service worker gets the list of this build's
// files. The maps' worker and the pictures of the web's own tooling are not part of the shop.
if (customer) {
  const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(outDir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .filter(
      (name) => !['index.html', 'metadata.json', 'sw.js', 'maplibre-gl-worker.mjs'].includes(name),
    )
    .sort();
  const hash = createHash('sha256');
  for (const name of ['index.html', ...files]) {
    hash.update(name).update(readFileSync(path.join(outDir, name)));
  }
  const worker = path.join(outDir, 'sw.js');
  const text = readFileSync(worker, 'utf8')
    .replace("'__BUILD__'", JSON.stringify(hash.digest('hex').slice(0, 16)))
    // The names as the page writes them: the browser then spells both addresses the same.
    .replace("['__FILES__']", JSON.stringify(files));
  if (text.includes('__BUILD__') || text.includes('__FILES__')) {
    throw new Error('sw.js has no place for its files');
  }
  writeFileSync(worker, text);
}
