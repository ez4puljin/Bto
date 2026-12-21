import { randomInt, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { businessDate, businessInstant } from '@tugeel/shared/time';
import { and, count, eq, gte, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { AppError, invalid } from '../../../common/errors/app-error';
import { inTransaction } from '../../../common/db/transaction';
import {
  normalisedPhoto,
  stampedAd,
  thumbnailOf,
  UnreadablePictureError,
} from '../../../common/images/product-picture';
import {
  ImageGenError,
  type ImageReference,
  type ImageResult,
} from '../../../integrations/image-gen';
import { PictureGateway } from '../../../integrations/picture';
import { CatalogService } from '../../catalog';
import { actorUserId, type AuthContext, StorageService } from '../../identity';
import {
  FIELD_MAX_LENGTH,
  loadSkills,
  type MarketingSkill,
  renderPrompt,
  SHAPE_SIZE,
} from '../skills/skill-file';
import { marketingImages } from '../schema';
import { imageCostUsd } from './image-cost';
import { ImageSettingsFlowService } from './image-settings-flow.service';

/** How many products one picture may show (owner 2026-12-21). */
export const MAX_PICTURE_PRODUCTS = 8;
/** A person's pictures being made at once. */
export const MAX_PENDING_PER_USER = 2;
/** A person's pictures a Ulaanbaatar day, against a runaway bill (counted in marketing_images). */
export const MAX_DAILY_PER_USER = 60;
/** A finished picture waits this long to be fetched, then is forgotten. */
const KEEP_MS = 30 * 60_000;
const PUBLIC_PREFIX = '/api/v1/files/public/';
/** The kept picture and its thumbnail (ADR-0264). */
export const MARKETING_IMAGE = 'marketing.image';
export const MARKETING_THUMB = 'marketing.thumb';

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
  /** Its id in the gallery once it is kept there (ADR-0264); null until then or when keeping failed. */
  savedId: number | null;
}

interface Job {
  id: string;
  userId: number | null;
  status: AdImageStatus;
  image: Buffer | null;
  failure: AdImageFailure | null;
  savedId: number | null;
  createdAt: number;
}

export interface AdImageInput {
  skillId: string;
  values: Record<string, string>;
  /** Photos the person uploaded (kind marketing.photo), shown to the model (ADR-0263). */
  photoFileIds?: number[];
  /**
   * The products on the picture with the price written beside each (owner 2026-12-21), in place
   * of the skill's product field: one fills the skill's price fields, several are listed together.
   */
  products?: readonly { productId: number; price: string }[];
}

/** The skill fields a product's price fills; several products carry their own prices instead. */
const PRICE_FACTS: ReadonlySet<string> = new Set(['price', 'regularPrice', 'discount']);

/** The file kind of a photo given to «Маркетингийн зураг», private and never attached. */
export const MARKETING_PHOTO = 'marketing.photo';
/** What stands for the product in the prompt when only an uploaded photo shows it. */
const PHOTO_PRODUCT = 'the product shown in the attached photo';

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
  private styles: string[] = [];
  private readonly jobs = new Map<string, Job>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: ImageSettingsFlowService,
    private readonly catalog: CatalogService,
    private readonly storage: StorageService,
    private readonly pictures: PictureGateway,
  ) {}

  onModuleInit(): void {
    const loaded = loadSkills(join(__dirname, '..', 'skills'), (message) =>
      this.logger.error(`marketing skill skipped: ${message}`),
    );
    this.skills = loaded.skills;
    this.common = loaded.common;
    this.styles = loaded.styles;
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
    const used = await this.usedToday(userId);
    if (used >= MAX_DAILY_PER_USER) {
      throw new AppError('MARKETING_DAILY_LIMIT', 'the day has no pictures left', {
        limit: MAX_DAILY_PER_USER,
      });
    }

    const uploaded: ImageReference[] = [];
    for (const fileId of [...new Set(input.photoFileIds ?? [])].slice(0, 3)) {
      uploaded.push(await this.uploadedPhoto(ctx, fileId));
    }
    const productField = skill.fields.find((field) => field.type === 'product');
    const listed = productField ? distinctProducts(input.products ?? []) : [];
    const raw: Record<string, string> = { ...input.values };
    const dropped = new Set<string>();
    if (productField && listed.length > 0) {
      raw[productField.key] = String(listed[0]?.productId);
      for (const field of skill.fields) {
        if (!field.fill || !PRICE_FACTS.has(field.fill)) continue;
        if (listed.length > 1) {
          // each product carries its own price in the list below
          dropped.add(field.key);
          delete raw[field.key];
        } else if (field.fill === 'price' && listed[0]?.price) {
          raw[field.key] = listed[0].price;
        }
      }
    }
    const values = this.checked(skill, raw, uploaded.length > 0, dropped);
    const references: ImageReference[] = [];
    const shown: { name: string; price: string }[] = [];
    if (productField && listed.length > 1) {
      for (const item of listed) {
        const product = await this.catalog.get(item.productId);
        shown.push({ name: product.name, price: item.price });
        const photo = await this.productPhoto(product.images);
        if (photo) references.push(photo);
      }
      values[productField.key] = shown.map((item) => item.name).join('; ');
    } else if (productField && values[productField.key]) {
      const productId = Number.parseInt(values[productField.key] ?? '', 10);
      const product = await this.catalog.get(productId);
      values[productField.key] = product.name;
      const photo = await this.productPhoto(product.images);
      if (photo) references.push(photo);
      // a skill with no price field of its own: the product's price goes beside it
      const price = listed[0]?.price;
      if (price && !skill.fields.some((field) => field.fill === 'price')) {
        shown.push({ name: product.name, price });
      }
    } else if (productField && uploaded.length > 0) {
      values[productField.key] = PHOTO_PRODUCT;
    }
    references.push(...uploaded);
    // ADR-0265: a look at random unless the skill has its own «style» field, the company's name
    // and the corner left for its logo, which is drawn on afterwards
    const logo = await this.logo();
    const ownStyle = skill.fields.some((field) => field.key === 'style');
    const style =
      ownStyle || this.styles.length === 0
        ? null
        : (this.styles[randomInt(this.styles.length)] ?? null);
    const prompt = renderPrompt(skill, values, this.common, {
      style,
      brand: connection.brandName,
      logo: logo !== null,
      products: shown,
    });

    const size = SHAPE_SIZE[skill.shape];
    const { quality } = connection;
    const [logged] = await this.db
      .insert(marketingImages)
      .values({
        userId,
        skillId: skill.id,
        model: connection.model,
        quality,
        size,
        withPhoto: references.length > 0,
      })
      .returning({ id: marketingImages.id });
    if (!logged) throw new Error('marketing_images insert returned no row');
    const job: Job = {
      id: randomUUID(),
      userId,
      status: 'PENDING',
      image: null,
      failure: null,
      savedId: null,
      createdAt: Date.now(),
    };
    this.jobs.set(job.id, job);
    void connection.client.generate({ prompt, size, quality, references }).then(
      async (made) => {
        const result = logo ? { ...made, png: await this.withLogo(made.png, logo) } : made;
        job.image = result.png;
        // DONE only once it is kept, so the window can offer the gallery's sharing at once
        void this.finish(logged.id, result, null, () =>
          imageCostUsd(result.usage, size, quality),
        ).then((kept) => {
          job.savedId = kept ? logged.id : null;
          job.status = 'DONE';
        });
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
        void this.finish(logged.id, null, job.failure, null);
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
      image: job.status === 'DONE' && job.image ? job.image.toString('base64') : null,
      failure: job.failure,
      savedId: job.savedId,
    };
  }

  /** The person's pictures since the Ulaanbaatar day began. */
  private async usedToday(userId: number | null): Promise<number> {
    const since = businessInstant(`${businessDate()} 00:00:00`);
    const [row] = await this.db
      .select({ n: count() })
      .from(marketingImages)
      .where(
        and(
          userId === null
            ? sql`${marketingImages.userId} IS NULL`
            : eq(marketingImages.userId, userId),
          gte(marketingImages.createdAt, since),
        ),
      );
    return row?.n ?? 0;
  }

  /**
   * Records how a picture ended and keeps a made one as a file for the gallery (ADR-0264); true
   * when it was kept. A failed write is logged, never thrown at the person: they still see and
   * download the picture.
   */
  private async finish(
    id: number,
    result: ImageResult | null,
    failure: AdImageFailure | null,
    cost: (() => ReturnType<typeof imageCostUsd>) | null,
  ): Promise<boolean> {
    const ended = {
      status: failure ? 'FAILED' : 'DONE',
      failureReason: failure?.reason ?? null,
      providerCode: failure?.providerCode ?? null,
      inputTokens: result?.usage?.inputTokens ?? null,
      outputTokens: result?.usage?.outputTokens ?? null,
      costUsd: cost ? cost() : null,
      finishedAt: sql`now()`,
    };
    try {
      const kept = result ? await this.keep(id, result.png) : null;
      await inTransaction(this.db, async (tx) => {
        if (kept) {
          await this.storage.confirm(tx, kept.fileId, MARKETING_IMAGE);
          await this.storage.confirm(tx, kept.thumbFileId, MARKETING_THUMB);
        }
        await tx
          .update(marketingImages)
          .set({ ...ended, ...(kept ?? {}) })
          .where(eq(marketingImages.id, id));
      });
      return kept !== null;
    } catch (error: unknown) {
      this.logger.warn({ err: error }, 'a marketing picture row was not finished');
      return false;
    }
  }

  /** The picture and its thumbnail stored as pending files; null when they could not be. */
  private async keep(
    id: number,
    png: Buffer,
  ): Promise<{ fileId: number; thumbFileId: number } | null> {
    try {
      const [row] = await this.db
        .select({ userId: marketingImages.userId })
        .from(marketingImages)
        .where(eq(marketingImages.id, id));
      const ownerId = row?.userId ?? null;
      const file = await this.storage.ingest({
        kind: MARKETING_IMAGE,
        contentType: 'image/png',
        bytes: png,
        ownerId,
      });
      const thumb = await this.storage.ingest({
        kind: MARKETING_THUMB,
        contentType: 'image/jpeg',
        bytes: await thumbnailOf(png),
        ownerId,
      });
      return { fileId: file.id, thumbFileId: thumb.id };
    } catch (error: unknown) {
      this.logger.warn({ err: error }, 'a marketing picture was not kept');
      return null;
    }
  }

  /** The company's logo (the one of «AI → Барааны зураг», ADR-0198), or null. */
  private async logo(): Promise<Buffer | null> {
    try {
      const fileId = await this.pictures.stampFileId();
      if (fileId === null) return null;
      const file = await this.storage.get(fileId);
      if (!file) return null;
      const opened = await this.storage.openPublic(file.key);
      return opened ? await bytesOf(opened.body) : null;
    } catch (error: unknown) {
      this.logger.warn({ err: error }, 'the logo for a marketing picture was not read');
      return null;
    }
  }

  /** The picture with the logo drawn on; the picture alone when that fails. */
  private async withLogo(png: Buffer, logo: Buffer): Promise<Buffer> {
    try {
      return await stampedAd(png, logo);
    } catch (error: unknown) {
      this.logger.warn({ err: error }, 'the logo was not drawn on a marketing picture');
      return png;
    }
  }

  /** The values of the skill's fields, trimmed and checked; a field-level 422 otherwise. */
  private checked(
    skill: MarketingSkill,
    raw: Record<string, string>,
    withPhoto: boolean,
    dropped: ReadonlySet<string> = new Set(),
  ): Record<string, string> {
    const values: Record<string, string> = {};
    for (const field of skill.fields) {
      if (dropped.has(field.key)) continue;
      const given = raw[field.key];
      const value = typeof given === 'string' ? given.trim() : '';
      const path = `values.${field.key}`;
      if (!value) {
        // An uploaded photo stands for the product (ADR-0263).
        const shown = field.type === 'product' && withPhoto;
        if (field.required && !shown) throw invalid(path, 'required', `${field.key} is required`);
        continue;
      }
      if (value.length > FIELD_MAX_LENGTH[field.type]) {
        throw invalid(path, 'maxLength', `${field.key} is too long`);
      }
      if (field.type === 'product' && !/^[1-9]\d{0,15}$/.test(value)) {
        throw invalid(path, 'product', `${field.key} is not a product id`);
      }
      if (field.type === 'check') {
        if (['1', 'yes', 'true'].includes(value.toLowerCase())) values[field.key] = '1';
        continue;
      }
      if (field.type === 'select' && !field.options.includes(value)) {
        throw invalid(path, 'option', `${field.key} is not one of its choices`);
      }
      values[field.key] = value;
    }
    return values;
  }

  /** A photo the person uploaded for this picture, as a JPEG for the model. */
  private async uploadedPhoto(ctx: AuthContext, fileId: number): Promise<ImageReference> {
    const { file, body } = await this.storage.openUploaded(fileId, MARKETING_PHOTO);
    if (file.ownerId !== actorUserId(ctx)) {
      throw new AppError('NOT_FOUND', `file ${fileId} not found`, { id: fileId });
    }
    try {
      return { data: await normalisedPhoto(await bytesOf(body)), mediaType: 'image/jpeg' };
    } catch (error: unknown) {
      if (!(error instanceof UnreadablePictureError)) throw error;
      throw new AppError('UNSUPPORTED_MEDIA_TYPE', `file ${fileId} is not a readable photo`, {
        id: fileId,
      });
    }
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
      return { data: await normalisedPhoto(await bytesOf(opened.body)), mediaType: 'image/jpeg' };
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
  }
}

/** The products in the order given, each once, at most MAX_PICTURE_PRODUCTS. */
function distinctProducts(
  products: readonly { productId: number; price: string }[],
): { productId: number; price: string }[] {
  const seen = new Set<number>();
  const out: { productId: number; price: string }[] = [];
  for (const item of products) {
    if (seen.has(item.productId)) continue;
    seen.add(item.productId);
    out.push({ productId: item.productId, price: item.price.trim() });
    if (out.length >= MAX_PICTURE_PRODUCTS) break;
  }
  return out;
}

async function bytesOf(body: AsyncIterable<unknown>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}
