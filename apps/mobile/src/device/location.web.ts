import type {
  LocationPermissionResponse,
  LocationCallback,
  LocationErrorCallback,
  LocationObject,
  LocationOptions,
  LocationSubscription,
} from 'expo-location';
import { Accuracy, PermissionStatus } from 'expo-location';

// The iPhones' copy (ADR-0301): expo-location's web watch never reaches its callback (it emits under
// the browser's watch id, not the one it registered: «Байршил тогтоож байна…» stayed forever on
// an iPhone, 2026-12-08), never reports an error, never clears the browser's watch, and asks for a
// coarse fix; and its permission check throws where the browser cannot say (an older Safari). Here
// the watch, the one-off read and the permission are the browser's own, at high accuracy.
export { Accuracy, enableNetworkProviderAsync, getLastKnownPositionAsync } from 'expo-location';
export type { LocationObject, LocationSubscription } from 'expo-location';

const toObject = (position: GeolocationPosition): LocationObject => ({
  coords: {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
    altitude: position.coords.altitude,
    accuracy: position.coords.accuracy,
    altitudeAccuracy: position.coords.altitudeAccuracy,
    heading: position.coords.heading,
    speed: position.coords.speed,
  },
  timestamp: position.timestamp,
});

const precise = (options: LocationOptions) =>
  options.accuracy === undefined || options.accuracy > Accuracy.Balanced;

export function watchPositionAsync(
  options: LocationOptions,
  callback: LocationCallback,
  errorHandler?: LocationErrorCallback,
): Promise<LocationSubscription> {
  const id = navigator.geolocation.watchPosition(
    (position) => void callback(toObject(position)),
    (error) => errorHandler?.(error.message),
    { enableHighAccuracy: precise(options), maximumAge: 10_000, timeout: 30_000 },
  );
  return Promise.resolve({ remove: () => navigator.geolocation.clearWatch(id) });
}

export function getCurrentPositionAsync(options: LocationOptions = {}): Promise<LocationObject> {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve(toObject(position)),
      (error) => reject(new Error(error.message)),
      { enableHighAccuracy: precise(options), maximumAge: 10_000, timeout: 30_000 },
    );
  });
}

const answer = (status: PermissionStatus): LocationPermissionResponse => ({
  status,
  granted: status === PermissionStatus.GRANTED,
  canAskAgain: true,
  expires: 'never',
});

/** What the browser says of the position's permission; null when it cannot say. */
async function permissionState(): Promise<PermissionState | null> {
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state;
  } catch {
    return null;
  }
}

/**
 * Without the browser's word it counts as allowed: the watch's own error (a refusal) then tells
 * the screen, which shows «Байршил асаах» as on a phone.
 */
export async function getForegroundPermissionsAsync(): Promise<LocationPermissionResponse> {
  const state = await permissionState();
  if (state === 'denied') return answer(PermissionStatus.DENIED);
  if (state === 'prompt') return answer(PermissionStatus.UNDETERMINED);
  return answer(PermissionStatus.GRANTED);
}

/** Asks by reading the position once: the browser's only way to raise its question. */
export async function requestForegroundPermissionsAsync(): Promise<LocationPermissionResponse> {
  const state = await permissionState();
  if (state === 'granted') return answer(PermissionStatus.GRANTED);
  if (state === 'denied') return answer(PermissionStatus.DENIED);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      () => resolve(answer(PermissionStatus.GRANTED)),
      (error) =>
        resolve(
          answer(
            error.code === error.PERMISSION_DENIED
              ? PermissionStatus.DENIED
              : PermissionStatus.GRANTED,
          ),
        ),
      { maximumAge: 60_000, timeout: 30_000 },
    );
  });
}
