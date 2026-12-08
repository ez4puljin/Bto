// The phone's position for the staff app's screens: expo-location as it is on a phone. In a browser
// (`location.web.ts`, the iPhones' copy, ADR-0301) the watch and the one-off read are the browser's own.
export {
  Accuracy,
  enableNetworkProviderAsync,
  getCurrentPositionAsync,
  getForegroundPermissionsAsync,
  getLastKnownPositionAsync,
  requestForegroundPermissionsAsync,
  watchPositionAsync,
} from 'expo-location';
export type { LocationObject, LocationSubscription } from 'expo-location';
