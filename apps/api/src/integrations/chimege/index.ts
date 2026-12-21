// Chimege's Mongolian speech-to-text for voice picking (ADR-0380).
export {
  CHIMEGE_BASE_URL,
  CHIMEGE_MIN_BYTES,
  CHIMEGE_TIMEOUT_MS,
  ChimegeClient,
  ChimegeError,
  type ChimegeErrorCode,
  type ChimegeFetch,
  paddedClip,
} from './chimege.client';
export {
  CHIMEGE_FETCH,
  CHIMEGE_TOKEN,
  ChimegeGateway,
  ChimegeIntegrationModule,
} from './chimege.module';
