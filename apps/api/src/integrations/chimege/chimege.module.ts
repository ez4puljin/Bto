import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { AppConfig } from '../../common/config/app-config';
import { ChimegeClient, ChimegeError, type ChimegeFetch } from './chimege.client';

/** `fetch` as the client uses it; tests give a scripted one, never the network. */
export const CHIMEGE_FETCH = Symbol('CHIMEGE_FETCH');
/** The token from the environment, or null when Chimege is not configured. */
export const CHIMEGE_TOKEN = Symbol('CHIMEGE_TOKEN');

/**
 * Chimege's Mongolian speech-to-text (ADR-0380). Only `voice-pick-flow.service.ts` calls it, between
 * transactions. Without `CHIMEGE_API_TOKEN` it is not configured and the other recognisers take over.
 */
@Injectable()
export class ChimegeGateway {
  private readonly client: ChimegeClient | null;

  constructor(
    @Inject(CHIMEGE_TOKEN) token: string | null,
    @Inject(CHIMEGE_FETCH) fetchFn: ChimegeFetch,
  ) {
    this.client = token ? new ChimegeClient(token, fetchFn) : null;
  }

  get configured(): boolean {
    return this.client !== null;
  }

  transcribe(audio: Uint8Array): Promise<string> {
    if (!this.client) throw new ChimegeError('NOT_CONFIGURED', 'Chimege is not configured');
    return this.client.transcribe(audio);
  }
}

/** Imported only by the api's composition root. */
@Global()
@Module({
  providers: [
    {
      provide: CHIMEGE_FETCH,
      useValue: ((url, init) => fetch(url, init)) satisfies ChimegeFetch,
    },
    {
      provide: CHIMEGE_TOKEN,
      inject: [AppConfig],
      useFactory: (config: AppConfig): string | null => config.get('CHIMEGE_API_TOKEN') ?? null,
    },
    ChimegeGateway,
  ],
  exports: [ChimegeGateway],
})
export class ChimegeIntegrationModule {}
