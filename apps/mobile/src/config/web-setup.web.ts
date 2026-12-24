import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { setZXingModuleOverrides } from 'barcode-detector';
import { loadAsync } from 'expo-font';
import { standAsPhoneColumn } from '../device/phone-column.web';
import { fonts } from '../theme/tokens';
import { APP } from './app';

/** React DOM's complaint about a pressable row holding its own button (a star, a «+»). */
const NESTED = /cannot (be a descendant of|contain a nested)/;

/**
 * The web copy of the app (`pnpm mobile:web`, the screens on a computer): the four Inter faces a
 * phone has built in, under the names `fonts` uses; and quiet about a row's own button inside the
 * row. That is a pressable inside a pressable, which Android handles and a browser's HTML forbids;
 * on the web it only covered the tab bar with a red toast.
 */
export function setUpWeb(): void {
  // The camera's barcode reader in a browser without its own (Safari on an iPhone): expo-camera
  // reads codes with ZXing in WebAssembly, whose .wasm the iPhone's copy (`/m`, ADR-0301) serves
  // itself (`scripts/web-export.mjs` copies it beside the page), never from a CDN (ADR-0031).
  const base = process.env.EXPO_BASE_URL ?? '';
  if (base !== '') {
    setZXingModuleOverrides({
      locateFile: (path: string, prefix: string) =>
        path.endsWith('.wasm') ? `${base}/zxing_reader.wasm` : `${prefix}${path}`,
    });
  }

  // «Оргил» opens without the server (ADR-0397): `public-bto300/sw.js` keeps the page and its
  // files in the browser. A browser that refuses it works as before, with the server only.
  if (APP.variant === 'customer' && base !== '' && 'serviceWorker' in navigator) {
    void navigator.serviceWorker
      .register(`${base}/sw.js`, { scope: `${base}/`, updateViaCache: 'none' })
      .catch(() => undefined);
  }

  // «Оргил» is a shop: its shelves may fill a computer's window. The staff app may not.
  if (APP.variant === 'staff') standAsPhoneColumn();

  void loadAsync({
    [fonts.regular]: Inter_400Regular,
    [fonts.medium]: Inter_500Medium,
    [fonts.semibold]: Inter_600SemiBold,
    [fonts.bold]: Inter_700Bold,
  }).catch(() => undefined);

  const error = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (NESTED.test(text) && text.includes('button')) return;
    error(...args);
  };
}
