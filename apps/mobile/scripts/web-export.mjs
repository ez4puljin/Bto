// `pnpm --filter @tugeel/mobile web:export`: the staff app built for the browser (ADR-0301), the
// iPhone's copy served by the office's web under `/m/` (apps/web/Dockerfile copies `dist-web` to
// /srv/m). The same screens as the APK; the browser's own places are the `*.web.ts` files.
//
// Env: BTO_WEB_BASE (`/m`), OUT (`dist-web`).
import { spawnSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { EXPO_ENV } from './expo.mjs';

const appRoot = path.resolve(import.meta.dirname, '..');
const cli = createRequire(path.join(appRoot, 'package.json')).resolve('expo/bin/cli');
const out = process.env.OUT ?? 'dist-web';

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
      APP_VARIANT: 'staff',
      APP_ENV: 'production',
      BTO_WEB_BASE: process.env.BTO_WEB_BASE ?? '/m',
      NODE_ENV: 'production',
    },
  },
);
if (result.status !== 0) process.exit(result.status ?? 1);

// The camera's barcode reader (ZXing in WebAssembly) is served from beside the page
// (`src/config/web-setup.web.ts`), never from a CDN (ADR-0031).
// The ZXing that barcode-detector itself loads, whichever copy that is.
const fromApp = createRequire(path.join(appRoot, 'package.json'));
const wasm = createRequire(fromApp.resolve('barcode-detector')).resolve(
  'zxing-wasm/reader/zxing_reader.wasm',
);
copyFileSync(wasm, path.join(appRoot, out, 'zxing_reader.wasm'));
