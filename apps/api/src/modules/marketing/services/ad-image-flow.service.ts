import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { businessDate } from '@tugeel/shared/time';
import { AppError, invalid } from '../../../common/errors/app-error';
import { normalisedPhoto, UnreadablePictureError } from '../../../common/images/product-picture';
import { ImageGenError, type ImageReference } from '../../../integrations/image-gen';
import { CatalogService } from '../../catalog';
import { actorUserId, type AuthContext, StorageService } from '../../identity';
import {
  FIELD_MAX_LENGTH,
  loadSkills,
  type MarketingSkill,
  renderPrompt,
  SHAPE_SIZE,
} from '../skills/skill-file';
import { ImageSettingsFlowService } from './image-settings-flow.service';

/** A person's pictures being made at once. */
export const MAX_PENDING_PER_USER = 2;
/** A person's pictures a day (since the process started), against a runaway bill. */
export const MAX_DAILY_PER_USER = 60;
/** A finished picture waits this long to be fetched, then is forgotten. */
const KEEP_MS = 30 * 60_000;
const PUBLIC_PREFIX = '/api/v1/files/public/';

export type AdImageStatus = 'PENDING' | 'DONE' | 'FAILED';

export interface AdImageFailure {
  reason: string;
  status: number | null;
  providerCode: string | null;
}

export interface AdImageView {
  id: string;
  status: AdImageStatus;
  /** The picture, a PNG in base64, once DONE. */
  image: string | null;
  failure: AdImageFailure | null;
}

interface Job {
  id: string;
  userId: number | null;
  status: AdImageStatus;
  image: Buffer | null;
  failure: AdImageFailure | null;
  createdAt: number;
}

export interface AdImageInput {
  skillId: string;
  values: Record<string, string>;
}

/**
 * «Маркетингийн зураг» (ADR-0261): the skills of `skills/*.md`, and a picture made from one with the
 * values the person typed. A picture takes up to two minutes, longer than the tunnel holds a
 * request, so `start` answers at once and the page asks `get` until it is done. The work and its
 * result live only in this process's memory (the route stays on the primary api, ADR-0192) and
 * nothing is stored: the person downloads what they keep. The prompt and the picture are never
 * logged.
 */
@Injectable()
export class AdImageFlowService implements OnModuleInit {
  private readonly logger = new Logger(AdImageFlowService.name);
  private skills: MarketingSkill[] = [];
  private common = '';
  private readonly jobs = new Map<string, Job>();
  private readonly daily = new Map<string, number>();

  constructor(
    private readonly settings: ImageSettingsFlowService,
    private readonly catalog: CatalogService,
    private readonly storage: StorageService,
  ) {}

  onModuleInit(): void {
    const loaded = loadSkills(join(__dirname, '..', 'skills'), (message) =>
      this.logger.error(`marketing skill skipped: ${message}`),
    );
    this.skills = loaded.skills;
    this.common = loaded.common;
  }

  list(): MarketingSkill[] {
    return this.skills;
  }

  async status(): Promise<{ configured: boolean }> {
    return { configured: (await this.settings.connection()) !== null };
  }

  async start(ctx: AuthContext, input: AdImageInput): Promise<{ id: string }> {
    const skill = this.skills.find((candidate) => candidate.id === input.skillId);
    if (!skill) {
      throw new AppError('MARKETING_SKILL_NOT_FOUND', `skill ${input.skillId} not found`, {
        skillId: input.skillId,
      });
    }
    const connection = await this.settings.connection();
    if (!connection) {
      throw new AppError('MARKETING_NOT_CONFIGURED', 'no image service key is saved');
    }
    const userId = actorUserId(ctx);
    this.forgetOld();
    const pending = [...this.jobs.values()].filter(
      (job) => job.userId === userId && job.status === 'PENDING',
    ).length;
    if (pending >= MAX_PENDING_PER_USER) {
      throw new AppError('MARKETING_BUSY', 'pictures of this person are still being made', {
        limit: MAX_PENDING_PER_USER,
      });
    }
    const dayKey = `${userId ?? 0}:${businessDate()}`;
    const used = this.daily.get(dayKey) ?? 0;
    if (used >= MAX_DAILY_PER_USER) {
      throw new AppError('MARKETING_DAILY_LIMIT', 'the day has no pictures left', {
        limit: MAX_DAILY_PER_USER,
      });
    }

    const values = this.checked(skill, input.values);
    const references: ImageReference[] = [];
    const productField = skill.fields.find((field) => field.type === 'product');
    if (productField && values[productField.key]) {
      const productId = Number.parseInt(values[productField.key] ?? '', 10);
      const product = await this.catalog.get(productId);
      values[productField.key] = product.name;
      const photo = await this.productPhoto(product.images);
      if (photo) references.push(photo);
    }
    const prompt = renderPrompt(skill, values, this.common);

    this.daily.set(dayKey, used + 1);
    const job: Job = {
      id: randomUUID(),
      userId,
      status: 'PENDING',
      image: null,
      failure: null,
      createdAt: Date.now(),
    };
    this.jobs.set(job.id, job);
    void connection.client
      .generate({ prompt, size: SHAPE_SIZE[skill.shape], quality: connection.quality, references })
      .then(
        (png) => {
          job.status = 'DONE';
          job.image = png;
        },
        (error: unknown) => {
          job.status = 'FAILED';
          job.failure =
            error instanceof ImageGenError
              ? {
                  reason: error.reason,
                  status: error.status ?? null,
                  providerCode: error.providerCode ?? null,
                }
              : { reason: 'INTERNAL', status: null, providerCode: null };
          this.logger.warn(
            { skill: skill.id, ...job.failure },
            'an advertising picture was not made',
          );
          if (!(error instanceof ImageGenError)) {
            this.logger.error({ err: error }, 'advertising picture failed unexpectedly');
          }
        },
      );
    return { id: job.id };
  }

  get(ctx: AuthContext, id: string): AdImageView {
    const job = this.jobs.get(id);
    if (!job || job.userId !== actorUserId(ctx)) {
      throw new AppError('NOT_FOUND', `picture ${id} not found`, { id });
    }
    return {
      id: job.id,
      status: job.status,
      image: job.image ? job.image.toString('base64') : null,
      failure: job.failure,
    };
  }

  /** The values of the skill's fields, trimmed and checked; a field-level 422 otherwise. */
  private checked(skill: MarketingSkill, raw: Record<string, string>): Record<string, string> {
    const values: Record<string, string> = {};
    for (const field of skill.fields) {
      const given = raw[field.key];
      const value = typeof given === 'string' ? given.trim() : '';
      const path = `values.${field.key}`;
      if (!value) {
        if (field.required) throw invalid(path, 'required', `${field.key} is required`);
        continue;
      }
      if (value.length > FIELD_MAX_LENGTH[field.type]) {
        throw invalid(path, 'maxLength', `${field.key} is too long`);
      }
      if (field.type === 'product' && !/^[1-9]\d{0,15}$/.test(value)) {
        throw invalid(path, 'product', `${field.key} is not a product id`);
      }
      if (field.type === 'select' && !field.options.includes(value)) {
        throw invalid(path, 'option', `${field.key} is not one of its choices`);
      }
      values[field.key] = value;
    }
    return values;
  }

  /** The product's main photo as a JPEG for the model, or null when it has none readable. */
  private async productPhoto(
    images: readonly { url: string | null; isPrimary: boolean }[],
  ): Promise<ImageReference | null> {
    const main = images.find((image) => image.isPrimary) ?? images[0];
    if (!main?.url?.startsWith(PUBLIC_PREFIX)) return null;
    const opened = await this.storage.openPublic(main.url.slice(PUBLIC_PREFIX.length));
    if (!opened) return null;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of opened.body) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
      }
      return { data: await normalisedPhoto(Buffer.concat(chunks)), mediaType: 'image/jpeg' };
    } catch (error: unknown) {
      if (error instanceof UnreadablePictureError) return null;
      throw error;
    }
  }

  private forgetOld(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      if (job.status !== 'PENDING' && now - job.createdAt > KEEP_MS) this.jobs.delete(id);
      // A call that never returned is bounded by the client's timeout; this is a last guard.
      if (job.status === 'PENDING' && now - job.createdAt > 4 * KEEP_MS) this.jobs.delete(id);
    }
    const today = businessDate();
    for (const key of this.daily.keys()) {
      if (!key.endsWith(today)) this.daily.delete(key);
    }
  }
}
