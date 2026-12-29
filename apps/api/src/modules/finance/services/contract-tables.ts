import {
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgSchema,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type { SupplierTermsDto } from '../dto/supplier-terms.dto';

// Private schema: no grants to the reporting/assistant role. Rules are append-only.
const contracts = pgSchema('supplier_private');
export const terms = contracts.table('terms', {
  supplierId: integer('supplier_id').notNull(),
  revision: integer('revision').notNull(),
  rules: jsonb('rules').$type<SupplierTermsDto>().notNull(),
  savedBy: integer('saved_by').notNull(),
  savedAt: timestamp('saved_at', { withTimezone: true }).defaultNow().notNull(),
});
export const calculations = contracts.table('calculation', {
  receiptId: integer('receipt_id').notNull(),
  version: integer('version').notNull(),
  supplierId: integer('supplier_id').notNull(),
  revision: integer('revision').notNull(),
  number: text('number').notNull(),
  date: date('doc_date').notNull(),
  byLine: jsonb('by_line').$type<Record<string, string>>().notNull(),
  gross: numeric('gross').notNull(),
  discount: numeric('discount').notNull(),
  vat: numeric('vat').notNull(),
  vatBase: numeric('vat_base').notNull(),
  manual: boolean('manual').notNull(),
});
