import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ConfigContext, ExpoConfig } from 'expo/config';

// One Expo project, one app per APP_VARIANT (ADR-0006 #1, ADR-0085): `staff`, the sales-rep app
// (ADR-0061), and `customer`, the stores' app «Bto300» (ADR-0079). variants.json holds what differs
// (name, package, version, icons, the APK's name); `pnpm mobile:apk -- --variant <name>` reads it too.
interface Variant {
  name: string;
  slug: string;
  version: string;
  package: string;
  assets: string;
  apkPrefix: string;
  location: boolean;
  /** Downloads its own new APK from the server and hands it to Android's installer (ADR-0166). */
  selfUpdate?: boolean;
}

const variants = JSON.parse(readFileSync(path.join(__dirname, 'variants.json'), 'utf8')) as Record<
  string,
  Variant
>;
const variantName = process.env.APP_VARIANT ?? 'staff';
const variant = variants[variantName];
if (!variant) throw new Error(`APP_VARIANT=${variantName} is not one of variants.json's apps`);

/** Production builds talk HTTPS only; builds for the office network may use plain HTTP (ADR-0061 #2). */
const production = process.env.APP_ENV === 'production';

/** The PC's address on the office network, filled in by `pnpm mobile:apk`. */
const defaultServer = process.env.BTO_DEFAULT_SERVER || null;

/** The build's own version, chosen by `pnpm mobile:apk` above the published release (owner 2026-12-04). */
const builtVersion = process.env.BTO_VERSION_NAME ?? '';
const versionName = /^\d+\.\d+\.\d+$/.test(builtVersion) ? builtVersion : variant.version;

/**
 * The iPhone's copy (ADR-0301): `pnpm --filter @tugeel/mobile web:export` builds the staff app for
 * the browser under this path of the office's address (`/m`); unset for an APK and `pnpm mobile:web`.
 */
const webBase = process.env.BTO_WEB_BASE ?? '';

const versionCode = Number.parseInt(process.env.BTO_VERSION_CODE ?? '1', 10);

/** Google Play forbids an app updating itself: a Play build sets BTO_PLAY_BUILD=1 (ADR-0166). */
const selfUpdate = variant.selfUpdate === true && process.env.BTO_PLAY_BUILD !== '1';

const inter = (face: string) =>
  require.resolve(`@expo-google-fonts/inter/${face}/Inter_${face}.ttf`);

const location = [
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.ACCESS_COARSE_LOCATION',
];

const bluetooth = ['android.permission.BLUETOOTH', 'android.permission.BLUETOOTH_CONNECT'];

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: variant.name,
  slug: variant.slug,
  scheme: variant.slug,
  version: versionName,
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  icon: `${variant.assets}/icon.png`,
  backgroundColor: '#F2F2F7',
  android: {
    // TODO-VERIFY (owner): permanent once the app is handed out (ADR-0061, ADR-0079 #10).
    package: variant.package,
    versionCode: Number.isSafeInteger(versionCode) && versionCode > 0 ? versionCode : 1,
    allowBackup: false,
    adaptiveIcon: {
      foregroundImage: `${variant.assets}/adaptive-icon.png`,
      backgroundColor: '#0071E3',
    },
    // A store's number (staff) or the office's (customer, ADR-0079 #14) calls at once:
    // src/phone/call.ts, asked on the first tap.
    permissions: [
      'android.permission.CALL_PHONE',
      ...(selfUpdate ? ['android.permission.REQUEST_INSTALL_PACKAGES'] : []),
      // «Үнийн шошго» (staff only): the printers already paired with the phone. Android 12+ asks
      // BLUETOOTH_CONNECT at the first use; the older BLUETOOTH covers Android 11 and below. Nothing
      // is scanned for, so neither BLUETOOTH_SCAN nor the location is needed.
      ...(variantName === 'staff' ? bluetooth : []),
      // A count's clip is recorded with its sound (staff only, ADR-0282 #4), asked at the first clip.
      ...(variantName === 'staff' ? ['android.permission.RECORD_AUDIO'] : []),
    ],
    // The store map asks for the position only while it is open (foreground, the owner 2026-10-18);
    // the customer app never asks for it.
    blockedPermissions: [
      ...(variantName === 'staff' ? [] : ['android.permission.RECORD_AUDIO']),
      'android.permission.ACCESS_BACKGROUND_LOCATION',
      ...(variant.location ? [] : location),
    ],
    softwareKeyboardLayoutMode: 'resize',
  },
  web: {
    bundler: 'metro',
    output: 'single',
    name: variant.name,
    shortName: variant.name,
    lang: 'mn',
    themeColor: '#0071E3',
    backgroundColor: '#F2F2F7',
  },
  ...(webBase ? { experiments: { baseUrl: webBase } } : {}),
  plugins: [
    'expo-router',
    ['expo-camera', { recordAudioAndroid: variantName === 'staff' }],
    // Voice picking (ADR-0380): the staff app records a picker's short spoken commands.
    [
      'expo-audio',
      variantName === 'staff'
        ? {
            microphonePermission: 'Bto uses the microphone for voice picking.',
            enableBackgroundPlayback: false,
          }
        : {
            microphonePermission: false,
            recordAudioAndroid: false,
            enableBackgroundPlayback: false,
          },
    ],
    // The staff app's own photo (ADR-0209): the camera or the pictures, never the microphone.
    ['expo-image-picker', { microphonePermission: false }],
    'expo-secure-store',
    // The staff app's fingerprint sign-in (ADR-0174); Android's USE_BIOMETRIC comes with it.
    'expo-local-authentication',
    ...(variant.location
      ? [
          [
            'expo-location',
            {
              isAndroidBackgroundLocationEnabled: false,
              isAndroidForegroundServiceEnabled: false,
              isIosBackgroundLocationEnabled: false,
            },
          ] as [string, Record<string, boolean>],
        ]
      : []),
    [
      'expo-font',
      {
        fonts: [inter('400Regular'), inter('500Medium'), inter('600SemiBold'), inter('700Bold')],
      },
    ],
    [
      'expo-splash-screen',
      { image: `${variant.assets}/splash-icon.png`, imageWidth: 96, backgroundColor: '#FFFFFF' },
    ],
    ['expo-build-properties', { android: { usesCleartextTraffic: !production } }],
    './plugins/with-cmake-object-path.cjs',
    './plugins/with-gradle-memory.cjs',
  ],
  extra: {
    /** Which app this build is: src/config/app.ts picks its screens (ADR-0085). */
    variant: variantName,
    defaultServer,
    /** A production build talks only to the server it was built for (ADR-0079 #10). */
    serverFixed: production && defaultServer !== null,
    selfUpdate,
  },
});
