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
import { users } from '../identity/schema';

// Tables owned by the marketing module (docs/modules/marketing.md, ADR-0261).

const ref = (name: string) => bigint(name, { mode: 'number' });

/**
 * «Маркетингийн зураг» (ADR-0261), one row: the image service's key, sealed under AI_KEY_SECRET
 * like the AI's (ADR-0162), the model and the picture quality. Without a key no picture is made.
 * The pictures themselves are never stored: the person downloads what they keep.
 */
export const marketingImageSettings = pgTable(
  'marketing_image_settings',
  {
    id: smallint('id').primaryKey(),
    apiKeySealed: text('api_key_sealed'),
    apiKeyHint: text('api_key_hint'),
    model: text('model').notNull().default('gpt-image-1'),
    quality: text('quality').notNull().default('medium'),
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
  ],
);

/**
 * One advertising picture asked for (ADR-0262): who, which skill, with what, how it ended and what
 * it cost. Written when the picture starts and once more when it ends; never the prompt, the typed
 * values or the picture. `cost_usd` is an estimate from the tokens the service reports, or from the
 * model's list price by size and quality when it reports none. The usage page reads it, and the
 * daily limit counts it.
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
  },
  (t) => [
    index('marketing_images_created_idx').on(t.createdAt),
    index('marketing_images_user_idx').on(t.userId, t.createdAt),
    check('marketing_images_status', sql`${t.status} IN ('PENDING', 'DONE', 'FAILED')`),
    check(
      'marketing_images_counts',
      sql`coalesce(${t.inputTokens}, 0) >= 0 AND coalesce(${t.outputTokens}, 0) >= 0 AND coalesce(${t.costUsd}, 0) >= 0`,
    ),
  ],
);
