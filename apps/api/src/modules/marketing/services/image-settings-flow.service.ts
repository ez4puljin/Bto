import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { AppConfig } from '../../../common/config/app-config';
import { maskSecret, openSealed, seal } from '../../../common/crypto/secret-box';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError } from '../../../common/errors/app-error';
import {
  DEFAULT_IMAGE_MODEL,
  IMAGE_ERROR_REASONS,
  IMAGE_QUALITIES,
  ImageGenError,
  type ImageQuality,
  OpenAiImageClient,
} from '../../../integrations/image-gen';
import { type LlmConfig, LlmGateway } from '../../../integrations/llm';
import {
  type BackgroundRemover,
  PictureError,
  PictureGateway,
  type PicturePhoto,
} from '../../../integrations/picture';
import { type AuthContext, AuditService, UserNamesService } from '../../identity';
import { marketingImageSettings } from '../schema';

/** Binds the sealed key to its column (ADR-0162): it cannot be moved to another use. */
const KEY_CONTEXT = 'marketing_image_settings.api_key';
const KEY_HINT_LENGTH = 4;
/**
 * The model that reads a new product's photos with this key while no AI model is connected
 * (owner 2026-12-03): OpenAI's small model, which reads pictures and keeps to a JSON schema.
 */
export const PRODUCT_READ_MODEL = 'gpt-5-mini';
const PRODUCT_READ_TIMEOUT_MS = 120_000;

/** The qualities a picture is made at, for the DTOs (which do not import integrations). */
export { IMAGE_QUALITIES, type ImageQuality };

export const IMAGE_CHECK_REASONS = [...IMAGE_ERROR_REASONS, 'NO_KEY', 'KEY_UNREADABLE'] as const;

type SettingsRow = typeof marketingImageSettings.$inferSelect;

export interface ImageSettingsView {
  /** The saved key's last characters; the key itself never leaves the server. */
  keyHint: string | null;
  /** The saved key's first characters, then ****; the whole value never leaves the server. */
  keyMask: string | null;
  keyUnreadable: boolean;
  secretReady: boolean;
  model: string;
  quality: ImageQuality;
  brandName: string | null;
  updatedAt: Date | null;
  updatedBy: string | null;
}

export interface ImageSettingsInput {
  /** A new key; null removes the saved one. */
  apiKey?: string | null;
  model?: string;
  quality?: ImageQuality;
  /** The name on every picture; null or empty writes none. */
  brandName?: string | null;
}

export interface ImageCheck {
  ok: boolean;
  reason: (typeof IMAGE_CHECK_REASONS)[number] | null;
  status: number | null;
  providerCode: string | null;
}

/** What a picture is made with: the client and the quality saved. */
export interface ImageConnection {
  client: OpenAiImageClient;
  model: string;
  quality: ImageQuality;
  brandName: string | null;
}

/**
 * The image service of «Маркетингийн зураг» (ADR-0261): OpenAI's key, sealed under AI_KEY_SECRET
 * like the AI's (ADR-0162), the model and the quality. A flow service: the check calls the
 * service, between transactions. The key goes only to the service's own address and never into a
 * response, an audit row or a log.
 */
@Injectable()
export class ImageSettingsFlowService implements OnModuleInit {
  private readonly logger = new Logger(ImageSettingsFlowService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly pictures: PictureGateway,
    private readonly llm: LlmGateway,
  ) {}

  /**
   * «AI ашиглах» on the registration form works with this key too (owner 2026-12-03, «Маркетингийн
   * зураг ai түлхүүрээр «Шинэ бараа» дээрх «AI ашиглах» ашиглагддаг байна»): the image model cuts
   * the product out, and OpenAI's small model reads the photos while no AI model is connected.
   */
  onModuleInit(): void {
    this.pictures.attachImageService({ remover: () => this.remover() });
    this.llm.attachFallback({ config: () => this.readerConfig() });
  }

  /** The image model as the registration form's background service, or null without a key. */
  async remover(): Promise<BackgroundRemover | null> {
    const connection = await this.connection();
    if (!connection) return null;
    const { client } = connection;
    return {
      provider: 'openai',
      cutOut: async (photo: PicturePhoto) => {
        try {
          return { png: (await client.cutOut(photo)).png, creditsCharged: null };
        } catch (error: unknown) {
          if (!(error instanceof ImageGenError)) throw error;
          throw new PictureError(error.reason, error.message, {
            status: error.status,
            providerCode: error.providerCode,
          });
        }
      },
      account: () => Promise.resolve({ credits: null, freeCalls: null }),
    };
  }

  /** The OpenAI reader of a new product's photos with this key, or null without one. */
  async readerConfig(): Promise<LlmConfig | null> {
    const row = await this.row();
    const apiKey = row ? this.keyOf(row) : undefined;
    if (!apiKey) return null;
    return {
      provider: 'openai',
      model: PRODUCT_READ_MODEL,
      apiKey,
      timeoutMs: PRODUCT_READ_TIMEOUT_MS,
    };
  }

  /** The connection in force, or null while no usable key is saved. */
  async connection(): Promise<ImageConnection | null> {
    const row = await this.row();
    if (!row) return null;
    const apiKey = this.keyOf(row);
    if (apiKey === null) {
      this.logger.error('the saved image service key cannot be opened: check AI_KEY_SECRET');
      return null;
    }
    if (apiKey === undefined) return null;
    return {
      client: new OpenAiImageClient(apiKey, row.model),
      model: row.model,
      quality: row.quality as ImageQuality,
      brandName: row.brandName,
    };
  }

  async view(): Promise<ImageSettingsView> {
    const row = await this.row();
    const names = row?.updatedBy ? await this.names.namesOf([row.updatedBy]) : null;
    return {
      keyHint: row?.apiKeyHint ?? null,
      keyMask: row ? maskSecret(this.keyOf(row)) : null,
      keyUnreadable: row ? this.keyOf(row) === null : false,
      secretReady: Boolean(this.config.get('AI_KEY_SECRET')),
      model: row?.model ?? DEFAULT_IMAGE_MODEL,
      quality: (row?.quality ?? 'medium') as ImageQuality,
      brandName: row?.brandName ?? null,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: row?.updatedBy ? (names?.get(row.updatedBy) ?? null) : null,
    };
  }

  async update(actor: AuthContext, input: ImageSettingsInput): Promise<ImageSettingsView> {
    const secret = this.config.get('AI_KEY_SECRET');
    if (typeof input.apiKey === 'string' && !secret) {
      throw new AppError('AI_KEY_SECRET_MISSING', 'AI_KEY_SECRET is not set on the server');
    }
    await inTransaction(this.db, async (tx) => {
      const [before] = await tx
        .select()
        .from(marketingImageSettings)
        .where(eq(marketingImageSettings.id, 1))
        .for('update');
      const next = {
        apiKeySealed: before?.apiKeySealed ?? null,
        apiKeyHint: before?.apiKeyHint ?? null,
        model: input.model ?? before?.model ?? DEFAULT_IMAGE_MODEL,
        quality: input.quality ?? before?.quality ?? 'medium',
        brandName:
          input.brandName === undefined
            ? (before?.brandName ?? null)
            : input.brandName?.replace(/\s+/g, ' ').trim() || null,
      };
      if (typeof input.apiKey === 'string' && secret) {
        next.apiKeySealed = seal(input.apiKey, secret, KEY_CONTEXT);
        next.apiKeyHint = input.apiKey.slice(-KEY_HINT_LENGTH);
      } else if (input.apiKey === null) {
        next.apiKeySealed = null;
        next.apiKeyHint = null;
      }
      if (before) {
        await tx
          .update(marketingImageSettings)
          .set({ ...next, updatedBy: actor.userId, updatedAt: sql`now()` })
          .where(eq(marketingImageSettings.id, 1));
      } else {
        await tx.insert(marketingImageSettings).values({ id: 1, ...next, updatedBy: actor.userId });
      }
      await this.audit.record(tx, actor, {
        action: before ? 'UPDATE' : 'CREATE',
        entity: 'marketing_image_settings',
        entityId: 1,
        ...(before ? { before: facts(before) } : {}),
        after: { ...facts(next), keyChanged: input.apiKey !== undefined },
      });
    });
    return this.view();
  }

  /** A free request with a typed key (not saved yet), or with the saved one. */
  async test(typedKey: string | undefined, typedModel: string | undefined): Promise<ImageCheck> {
    const failed = (reason: ImageCheck['reason']): ImageCheck => ({
      ok: false,
      reason,
      status: null,
      providerCode: null,
    });
    const row = await this.row();
    let apiKey = typedKey;
    if (!apiKey) {
      const saved = row ? this.keyOf(row) : undefined;
      if (saved === null) return failed('KEY_UNREADABLE');
      if (saved === undefined) return failed('NO_KEY');
      apiKey = saved;
    }
    const model = typedModel ?? row?.model ?? DEFAULT_IMAGE_MODEL;
    try {
      await new OpenAiImageClient(apiKey, model).check();
      return { ok: true, reason: null, status: null, providerCode: null };
    } catch (error: unknown) {
      if (!(error instanceof ImageGenError)) throw error;
      return {
        ...failed(error.reason),
        status: error.status ?? null,
        providerCode: error.providerCode ?? null,
      };
    }
  }

  private async row(): Promise<SettingsRow | null> {
    const [row] = await this.db
      .select()
      .from(marketingImageSettings)
      .where(eq(marketingImageSettings.id, 1));
    return row ?? null;
  }

  /** undefined: no key is saved; null: one is saved and AI_KEY_SECRET does not open it. */
  private keyOf(row: SettingsRow): string | null | undefined {
    if (!row.apiKeySealed) return undefined;
    const secret = this.config.get('AI_KEY_SECRET');
    return secret ? openSealed(row.apiKeySealed, secret, KEY_CONTEXT) : null;
  }
}

/** What an audit row keeps of the settings: never the sealed key or its last characters. */
function facts(row: Pick<SettingsRow, 'apiKeySealed' | 'model' | 'quality' | 'brandName'>) {
  return {
    hasKey: row.apiKeySealed !== null,
    model: row.model,
    quality: row.quality,
    brandName: row.brandName,
  };
}
