import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AiUsagePurpose } from '@tugeel/shared/ai';
import { AppConfig } from '../../common/config/app-config';
import { createLlmClient, llmConfigFromEnv } from './create-llm-client';
import { checkLlm, type LlmCheck } from './llm-check';
import { transcribeWithOpenAi } from './openai-transcribe';
import { LLM_CLIENT, LLM_FETCH } from './llm.tokens';
import {
  type FetchFn,
  type LlmClient,
  type LlmConfig,
  LlmError,
  type LlmErrorReason,
  type LlmRequest,
  type LlmResult,
} from './llm.types';

/** One piece of work that calls the model, for the usage page. */
export interface LlmWork {
  purpose: AiUsagePurpose;
  userId: number | null;
}

/** A call the provider answered, as the usage page counts it. */
export interface LlmCallFacts extends LlmWork {
  guide?: boolean;
  provider: LlmClient['provider'];
  /** The model asked for: it prices the call. */
  model: string;
  /** The model the provider says answered. */
  answeredModel: string;
  inputTokens: number;
  outputTokens: number;
}

/** The last call that failed, kept until one succeeds: the provider's code, never its text. */
export interface LlmFailure {
  reason: LlmErrorReason;
  status?: number;
  providerCode?: string;
  at: Date;
}

/**
 * What the saved settings say (ADR-0162): `off` switches the AI off whatever the environment says;
 * `config` overrides the environment; neither leaves the environment's client in force.
 */
export interface LlmSavedConnection {
  off: boolean;
  config: LlmConfig | null;
}

/** The ai module's side of the gateway, attached at start: the module sits above integrations. */
export interface LlmConnectionStore {
  saved(): Promise<LlmSavedConnection>;
  /** Refuses new work past the month's limit (an AppError). */
  assertWithinLimits(): Promise<void>;
  recordCall(facts: LlmCallFacts): Promise<void>;
}

/**
 * A second source of a model for work that allows it (owner 2026-12-03): the OpenAI key saved for
 * «Маркетингийн зураг», used by «AI ашиглах» on the registration form while no model is connected.
 */
export interface LlmFallbackSource {
  config(): Promise<LlmConfig | null>;
}

/**
 * The model in force for every caller (ADR-0162): the connection saved on the settings screen,
 * else the environment's. Read at every call, so a saved key works at once and no process keeps an
 * old one. Work takes a metered client: the limit is checked once before it starts, and each call
 * the provider answers is counted, so a question in progress always finishes.
 */
@Injectable()
export class LlmGateway {
  private readonly logger = new Logger(LlmGateway.name);
  private store: LlmConnectionStore | null = null;
  private fallback: LlmFallbackSource | null = null;
  private failure: LlmFailure | null = null;
  private guideMeterFailed = false;

  constructor(
    /** The client of the server's .env, in force while no connection is saved. */
    @Inject(LLM_CLIENT) readonly environment: LlmClient | null,
    @Inject(LLM_FETCH) private readonly fetchFn: FetchFn,
    private readonly config: AppConfig,
  ) {}

  attach(store: LlmConnectionStore): void {
    this.store = store;
  }

  /** The client in force, or null while the AI is off or not connected. */
  async current(): Promise<LlmClient | null> {
    const saved = await this.store?.saved();
    if (saved?.off) return null;
    if (saved?.config) return createLlmClient(saved.config, this.fetchFn);
    return this.environment;
  }

  attachFallback(source: LlmFallbackSource): void {
    this.fallback = source;
  }

  /** The connection in force, else, for work that allows it, the fallback's; null when neither. */
  async currentOrFallback(): Promise<LlmClient | null> {
    const client = await this.current();
    if (client) return client;
    return createLlmClient((await this.fallback?.config()) ?? null, this.fetchFn);
  }

  /**
   * The client for one piece of work; an AppError past the limit, null while the AI is off.
   * `fallback`: the work may use the fallback source when no model is connected.
   */
  async forWork(work: LlmWork, options: { fallback?: boolean } = {}): Promise<LlmClient | null> {
    const client = options.fallback ? await this.currentOrFallback() : await this.current();
    if (!client) return null;
    await this.store?.assertWithinLimits();
    return {
      provider: client.provider,
      model: client.model,
      complete: (request) => this.metered(client, work, request),
    };
  }

  /**
   * A clip's Mongolian words with an OpenAI key (voice picking, ADR-0380): the connection in force
   * when it is OpenAI's, else the key saved for «Маркетингийн зураг»; null without either.
   */
  async transcribe(audio: Uint8Array, mimeType: string, prompt: string): Promise<string | null> {
    const saved = await this.store?.saved();
    const config =
      saved?.config?.provider === 'openai'
        ? saved.config
        : ((await this.fallback?.config()) ?? null);
    if (config?.provider !== 'openai' || !config.apiKey) return null;
    return transcribeWithOpenAi(config, this.fetchFn, audio, mimeType, prompt);
  }

  /** Help never falls back to the more expensive reporting model or to a second provider. */
  async guideClient(userId: number): Promise<LlmClient | null> {
    const saved = await this.store?.saved();
    if (saved?.off || this.guideMeterFailed) return null;
    const config =
      saved?.config ??
      llmConfigFromEnv({
        LLM_PROVIDER: this.config.get('LLM_PROVIDER'),
        LLM_MODEL: this.config.get('LLM_MODEL'),
        LLM_API_KEY: this.config.get('LLM_API_KEY'),
        LLM_BASE_URL: this.config.get('LLM_BASE_URL'),
        LLM_TIMEOUT_MS: this.config.get('LLM_TIMEOUT_MS'),
      });
    if (config?.provider !== 'anthropic' || !this.store) return null;
    const client = createLlmClient({ ...config, model: 'claude-haiku-5-5' }, this.fetchFn);
    if (!client) return null;
    await this.store.assertWithinLimits();
    return {
      provider: client.provider,
      model: client.model,
      complete: (request) => this.metered(client, { purpose: 'ASK', userId }, request, true),
    };
  }

  /** The last failed call, until a later one succeeds. */
  get lastFailure(): LlmFailure | null {
    return this.failure;
  }

  /** Whether the connection in force answers: a free request that spends no tokens. */
  async check(): Promise<LlmCheck> {
    const saved = await this.store?.saved();
    if (saved?.config) return checkLlm(saved.config, this.fetchFn);
    const config = llmConfigFromEnv({
      LLM_PROVIDER: this.config.get('LLM_PROVIDER'),
      LLM_MODEL: this.config.get('LLM_MODEL'),
      LLM_API_KEY: this.config.get('LLM_API_KEY'),
      LLM_BASE_URL: this.config.get('LLM_BASE_URL'),
      LLM_TIMEOUT_MS: this.config.get('LLM_TIMEOUT_MS'),
    });
    // Only a test's scripted client has no configuration behind it.
    return config ? checkLlm(config, this.fetchFn) : { ok: true };
  }

  /** The same free request for values not saved yet. */
  checkConfig(config: LlmConfig): Promise<LlmCheck> {
    return checkLlm(config, this.fetchFn);
  }

  private async metered(
    client: LlmClient,
    work: LlmWork,
    request: LlmRequest,
    guide = false,
  ): Promise<LlmResult> {
    let result: LlmResult;
    try {
      result = await client.complete(request);
    } catch (error: unknown) {
      if (error instanceof LlmError) {
        if (guide && error.usage) {
          await this.recordUsage(client, work, { model: client.model, usage: error.usage }, true);
        }
        this.failure = {
          reason: error.reason,
          status: error.status,
          providerCode: error.providerCode,
          at: new Date(),
        };
      }
      throw error;
    }
    this.failure = null;
    await this.recordUsage(client, work, result, guide);
    return result;
  }

  private async recordUsage(
    client: LlmClient,
    work: LlmWork,
    result: Pick<LlmResult, 'model' | 'usage'>,
    guide: boolean,
  ) {
    try {
      await this.store?.recordCall({
        ...work,
        ...(guide && { guide: true }),
        provider: client.provider,
        model: client.model,
        answeredModel: result.model,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
      });
    } catch (error: unknown) {
      // A paid answer is not thrown away because its usage row failed.
      if (guide) this.guideMeterFailed = true;
      this.logger.warn({ err: error }, 'AI usage was not recorded');
    }
  }
}
