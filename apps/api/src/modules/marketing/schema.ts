import { sql } from 'drizzle-orm';
import { bigint, check, pgTable, smallint, text, timestamp } from 'drizzle-orm/pg-core';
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
