import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { usdFine } from '../../common/db/types';
import { files, users } from '../identity/schema';

// Tables owned by the marketing module (docs/modules/marketing.md, ADR-0261).

const ref = (name: string) => bigint(name, { mode: 'number' });

/**
 * «Маркетингийн зураг» (ADR-0261), one row: the image service's key, sealed under AI_KEY_SECRET
 * like the AI's (ADR-0162), the model and the picture quality. Without a key no picture is made.
 * The pictures are kept in `marketing_images` (ADR-0264).
 */
export const marketingImageSettings = pgTable(
  'marketing_image_settings',
  {
    id: smallint('id').primaryKey(),
    apiKeySealed: text('api_key_sealed'),
    apiKeyHint: text('api_key_hint'),
    model: text('model').notNull().default('gpt-image-1'),
    quality: text('quality').notNull().default('medium'),
    /** The company's name written on every picture (ADR-0265); null writes none. */
    brandName: text('brand_name'),
    updatedBy: ref('updated_by').references(() => users.id),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('marketing_image_settings_single', sql`${t.id} = 1`),
    check(
      'marketing_image_settings_key',
      sql`(${t.apiKeySealed} IS NULL) = (${t.apiKeyHint} IS NULL)`,
    ),
    check('marketing_image_settings_quality', sql`${t.quality} IN ('low', 'medium', 'high')`),
    check('marketing_image_settings_model', sql`length(${t.model}) BETWEEN 1 AND 80`),
    check(
      'marketing_image_settings_brand',
      sql`${t.brandName} IS NULL OR length(btrim(${t.brandName})) BETWEEN 1 AND 80`,
    ),
  ],
);

/**
 * One advertising picture asked for (ADR-0262): who, which skill, with what, how it ended and what
 * it cost. Written when the picture starts and once more when it ends; never the prompt or the
 * typed values. Since ADR-0264 the finished picture is kept as a file for the gallery. `cost_usd`
 * is an estimate from the tokens the service reports, or from the model's list price by size and
 * quality when it reports none. The usage page reads it, and the daily limit counts it.
 */
export const marketingImages = pgTable(
  'marketing_images',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: ref('user_id').references(() => users.id),
    skillId: text('skill_id').notNull(),
    model: text('model').notNull(),
    quality: text('quality').notNull(),
    size: text('size').notNull(),
    withPhoto: boolean('with_photo').notNull().default(false),
    status: text('status').notNull().default('PENDING'),
    failureReason: text('failure_reason'),
    providerCode: text('provider_code'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costUsd: usdFine('cost_usd'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** The kept picture (ADR-0264): a private PNG, and its JPEG thumbnail for the gallery. */
    fileId: ref('file_id').references(() => files.id),
    thumbFileId: ref('thumb_file_id').references(() => files.id),
    /** Taken out of the gallery; the row stays for the usage page. */
    removedAt: timestamp('removed_at', { withTimezone: true }),
    removedBy: ref('removed_by').references(() => users.id),
  },
  (t) => [
    index('marketing_images_created_idx').on(t.createdAt),
    index('marketing_images_user_idx').on(t.userId, t.createdAt),
    index('marketing_images_gallery_idx')
      .on(t.id)
      .where(sql`${t.fileId} IS NOT NULL AND ${t.removedAt} IS NULL`),
    check('marketing_images_files', sql`(${t.fileId} IS NULL) = (${t.thumbFileId} IS NULL)`),
    check('marketing_images_status', sql`${t.status} IN ('PENDING', 'DONE', 'FAILED')`),
    check(
      'marketing_images_counts',
      sql`coalesce(${t.inputTokens}, 0) >= 0 AND coalesce(${t.outputTokens}, 0) >= 0 AND coalesce(${t.costUsd}, 0) >= 0`,
    ),
  ],
);
