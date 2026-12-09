// `pnpm --filter @tugeel/mobile web:export [-- --variant customer]`: the app built for the browser,
// served by the office's web: the staff app under `/m/` (the iPhones' copy, ADR-0301) or «Bto300»
// under `/bto300/` (the stores' copy, ADR-0303); apps/web/Dockerfile copies each output to /srv.
// The same screens as the APK; the browser's own places are the `*.web.ts` files.
//
// Env: BTO_WEB_BASE (`/m` or `/bto300`), OUT (`dist-web` or `dist-web-bto300`).
import { spawnSync } from 'node:child_process';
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
const base = process.env.BTO_WEB_BASE ?? (customer ? '/bto300' : '/m');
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

// «Bto300»'s own name, icons and manifest over the staff app's (`public/` is the staff app's, and
// Expo copies it into every export): the page's links point at its own path.
if (customer) {
  const own = path.join(appRoot, 'public-bto300');
  for (const name of readdirSync(own)) copyFileSync(path.join(own, name), path.join(outDir, name));
  const page = path.join(outDir, 'index.html');
  const html = readFileSync(page, 'utf8')
    .replaceAll('href="/m/', `href="${base}/`)
    .replace(
      'name="apple-mobile-web-app-title" content="Bto"',
      'name="apple-mobile-web-app-title" content="Bto300"',
    )
    .replace('Bto-г ашиглахын', 'Bto300-г ашиглахын');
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
