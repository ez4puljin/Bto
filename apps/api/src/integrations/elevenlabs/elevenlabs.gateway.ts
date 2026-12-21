import { Inject, Injectable } from '@nestjs/common';
import { ElevenLabsClient, type ElevenLabsVoice } from './elevenlabs.client';
import { ELEVENLABS_CONFIG, ELEVENLABS_FETCH } from './elevenlabs.tokens';
import {
  type ElevenLabsConfig,
  type ElevenLabsConversation,
  ElevenLabsError,
  type ElevenLabsFetch,
} from './elevenlabs.types';

/**
 * The phone line's agent at ElevenLabs (ADR-0232). Flow services and jobs inject it and call it
 * between transactions (TX_GUARD). Without `ELEVENLABS_API_KEY` and `ELEVENLABS_AGENT_ID` it is
 * not configured: every call throws NOT_CONFIGURED and the phone rings for staff.
 */
@Injectable()
export class ElevenLabsGateway {
  private readonly client: ElevenLabsClient | null;
  /** The agent's voice, read once per process (the owner changes it rarely, with push.mjs). */
  private voice: Promise<ElevenLabsVoice | null> | null = null;

  constructor(
    @Inject(ELEVENLABS_CONFIG) config: ElevenLabsConfig | null,
    @Inject(ELEVENLABS_FETCH) fetchFn: ElevenLabsFetch,
  ) {
    this.client = config ? new ElevenLabsClient(config, fetchFn) : null;
  }

  get configured(): boolean {
    return this.client !== null;
  }

  /** A signed URL for one conversation with the agent, within `timeoutMs` or an `ElevenLabsError`. */
  getSignedUrl(timeoutMs: number): Promise<string> {
    return this.ready().getSignedUrl(timeoutMs);
  }

  getConversation(conversationId: string): Promise<ElevenLabsConversation> {
    return this.ready().getConversation(conversationId);
  }

  /** A clip's Mongolian words (voice picking, ADR-0380). */
  transcribe(audio: Uint8Array, mimeType: string, keyterms: readonly string[]): Promise<string> {
    return this.ready().transcribe(audio, mimeType, keyterms);
  }

  /** An MP3 of a short Mongolian sentence in the phone line's voice; null when it has none. */
  async speak(text: string): Promise<Uint8Array | null> {
    const client = this.ready();
    this.voice ??= client.agentVoice().catch((error: unknown) => {
      this.voice = null;
      throw error;
    });
    const voice = await this.voice;
    if (!voice) return null;
    return client.speak(text, voice);
  }

  private ready(): ElevenLabsClient {
    if (!this.client) throw new ElevenLabsError('NOT_CONFIGURED', 'the agent is not configured');
    return this.client;
  }
}
