import type { components } from '@tugeel/api-client';
import { useSignedIn } from '../state/session';
import { unwrap } from './problem';

// Voice picking (ADR-0380): one spoken command over what the screen shows, and a sentence spoken
// back in the phone line's voice. Nothing is written on the server: the screen applies the answer.

export type VoiceRequest = components['schemas']['SalesVoiceRequest'];
export type VoiceAnswer = components['schemas']['SalesVoiceAnswer'];
export type VoiceCount = components['schemas']['SalesVoiceCount'];
export type VoiceLineOption = components['schemas']['SalesVoiceLineOption'];
export type VoiceOrderOption = components['schemas']['SalesVoiceOrderOption'];

export function useVoiceApi() {
  const { session } = useSignedIn();
  return {
    understand: async (body: VoiceRequest): Promise<VoiceAnswer> =>
      unwrap(await session.client.POST('/api/v1/sales-voice/understand', { body })),
    speak: async (text: string): Promise<string | null> =>
      unwrap(await session.client.POST('/api/v1/sales-voice/speak', { body: { text } })).audio,
  };
}
