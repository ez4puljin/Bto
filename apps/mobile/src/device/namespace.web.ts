import Constants from 'expo-constants';

// In a browser the staff app (`/m/`, ADR-0301) and «Bto300» (`/bto300/`, ADR-0303) are pages of one
// origin and so share its localStorage: «Bto300» keeps its keys under its own prefix, so a store's
// session, cart or saved phone never meets a staff member's on a shared browser. The staff app's
// keys stay as they were (its iPhones keep their sessions and unsent work).
const variant = (Constants.expoConfig?.extra as { variant?: unknown } | undefined)?.variant;
export const STORAGE_NAMESPACE = variant === 'customer' ? 'bto300:' : '';
