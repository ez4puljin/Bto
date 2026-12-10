import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-location', () => ({
  Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' },
  enableNetworkProviderAsync: vi.fn(),
  getLastKnownPositionAsync: vi.fn(),
}));

const { getForegroundPermissionsAsync, requestForegroundPermissionsAsync, watchPositionAsync } =
  await import('./location.web');

const position = {
  coords: {
    latitude: 49.63,
    longitude: 100.16,
    altitude: null,
    accuracy: 12,
    altitudeAccuracy: null,
    heading: null,
    speed: null,
  },
  timestamp: 1,
};

function browser(state: PermissionState | null) {
  const geolocation = {
    watchPosition: vi.fn((ok: (p: unknown) => void, _fail: unknown, _options: unknown) => {
      ok(position);
      return 77;
    }),
    clearWatch: vi.fn(),
    getCurrentPosition: vi.fn((ok: (p: unknown) => void) => ok(position)),
  };
  const permissions = {
    query: vi.fn(() =>
      state === null ? Promise.reject(new Error('no')) : Promise.resolve({ state }),
    ),
  };
  vi.stubGlobal('navigator', { geolocation, permissions });
  return geolocation;
}

afterEach(() => vi.unstubAllGlobals());

describe('the position in a browser (ADR-0301)', () => {
  it('hands every fix to the screen, at high accuracy, and stops the browser’s watch', async () => {
    const geolocation = browser('granted');
    const seen: number[] = [];
    const watch = await watchPositionAsync({ accuracy: 4 }, (fix) => {
      seen.push(fix.coords.accuracy ?? -1);
    });
    expect(seen).toEqual([12]);
    expect(geolocation.watchPosition.mock.calls[0]?.[2]).toMatchObject({
      enableHighAccuracy: true,
    });
    watch.remove();
    expect(geolocation.clearWatch).toHaveBeenCalledWith(77);
  });

  it('asks by reading the position once when the browser has not been asked', async () => {
    const geolocation = browser('prompt');
    expect((await getForegroundPermissionsAsync()).granted).toBe(false);
    expect((await requestForegroundPermissionsAsync()).granted).toBe(true);
    expect(geolocation.getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('lets the watch decide when the browser cannot say', async () => {
    browser(null);
    expect((await getForegroundPermissionsAsync()).granted).toBe(true);
  });

  it('keeps a refusal', async () => {
    browser('denied');
    expect((await requestForegroundPermissionsAsync()).granted).toBe(false);
  });
});
