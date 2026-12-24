import Constants from 'expo-constants';

/** Tells one build of the app from another: what one build stored, another does not read. */
export const BUILD_ID = Constants.expoConfig?.version ?? '0';
