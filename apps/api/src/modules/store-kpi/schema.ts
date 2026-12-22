import { SALES_PLAN_MODES, SALES_PLAN_STATUSES, type SalesPlanStatus } from '@tugeel/shared/pos';
import { sql } from 'drizzle-orm';
import { bigint, check, date, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { jsonValue, money } from '../../common/db/types';
import { users } from '../identity/schema';
import { posTills } from '../pos/schema';

// Tables owned by the store-kpi module (ADR-0386, docs/modules/store-kpi.md): how a till's sales are
// planned and the plans themselves. Rows are never deleted (DELETE and TRUNCATE are revoked).

const ref = (name: string) => bigint(name, { mode: 'number' });
const userRef = (name: string) => ref(name).references(() => users.id);
const at = (name: string) => timestamp(name, { withTimezone: true });

/**
 * How a till is planned: one plan for the till, or one for each of its cashiers. `position_ids` are
 * the positions (hr) its plan is measured for: a hall's sellers, cashiers and organiser share the
 * till's plan; with PERSON the holders of those positions each have their own. No mode: no plan.
 */
export const storeSalesPlanPlaces = pgTable(
  'store_sales_plan_places',
  {
    tillId: ref('till_id')
      .primaryKey()
      .references(() => posTills.id),
    mode: text('mode', { enum: SALES_PLAN_MODES }),
    positionIds: bigint('position_ids', { mode: 'number' })
      .array()
      .notNull()
      .default(sql`'{}'::bigint[]`),
    updatedBy: userRef('updated_by').notNull(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'store_sales_plan_places_mode',
      sql`${t.mode} IS NULL OR ${t.mode} IN ('PLACE', 'PERSON')`,
    ),
  ],
);

/** What a plan said before a change, who changed it and why. */
export interface SalesPlanChange {
  at: string;
  by: number;
  from: string;
  to: string;
  amount: string;
  status: SalesPlanStatus;
  reason: string | null;
}

/** A month's plan of a till (`user_id` null) or of one of its cashiers. */
export const storeSalesPlans = pgTable(
  'store_sales_plans',
  {
    id: ref('id').primaryKey().generatedAlwaysAsIdentity(),
    /** The payroll month it is paid in, `YYYY-MM`; its days lie inside it. */
    month: text('month').notNull(),
    tillId: ref('till_id')
      .notNull()
      .references(() => posTills.id),
    userId: userRef('user_id'),
    fromDate: date('from_date', { mode: 'string' }).notNull(),
    toDate: date('to_date', { mode: 'string' }).notNull(),
    amount: money('amount').notNull(),
    status: text('status', { enum: SALES_PLAN_STATUSES }).notNull(),
    approvedBy: userRef('approved_by'),
    approvedAt: at('approved_at'),
    history: jsonValue('history')
      .$type<SalesPlanChange[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdBy: userRef('created_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('store_sales_plans_key').on(t.month, t.tillId, t.userId).nullsNotDistinct(),
    check('store_sales_plans_month', sql`${t.month} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      'store_sales_plans_days',
      sql`${t.fromDate} <= ${t.toDate} AND to_char(${t.fromDate}, 'YYYY-MM') = ${t.month} AND to_char(${t.toDate}, 'YYYY-MM') = ${t.month}`,
    ),
    check('store_sales_plans_amount', sql`${t.amount} > 0`),
    check('store_sales_plans_status', sql`${t.status} IN ('DRAFT', 'APPROVED')`),
    check(
      'store_sales_plans_approved',
      sql`(${t.status} = 'APPROVED') = (${t.approvedBy} IS NOT NULL) AND (${t.approvedBy} IS NULL) = (${t.approvedAt} IS NULL)`,
    ),
    check('store_sales_plans_history', sql`jsonb_typeof(${t.history}) = 'array'`),
  ],
);
