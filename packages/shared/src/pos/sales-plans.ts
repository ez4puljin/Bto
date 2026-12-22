/*
 * «Борлуулалтын төлөвлөгөө» (ADR-0386): a till's sales plan for a month. The amounts are typed by
 * hand and approved; the positions a plan is measured for read it as their KPI.
 */

/** PLACE: one plan for the whole till; PERSON: each cashier of the till has a plan of their own. */
export const SALES_PLAN_MODES = ['PLACE', 'PERSON'] as const;
export type SalesPlanMode = (typeof SALES_PLAN_MODES)[number];

/** Only an approved plan is measured; a draft holds the month's pay back until it is approved. */
export const SALES_PLAN_STATUSES = ['DRAFT', 'APPROVED'] as const;
export type SalesPlanStatus = (typeof SALES_PLAN_STATUSES)[number];

/** What one bar of the plan's chart covers. */
export const SALES_PLAN_UNITS = ['DAY', 'MONTH', 'YEAR'] as const;
export type SalesPlanUnit = (typeof SALES_PLAN_UNITS)[number];

export const SALES_PLAN_LIMITS = {
  reason: 300,
  positions: 50,
  places: 100,
  /** A suggestion looks this many days back. */
  pastDays: 60,
} as const;

/** A plan's amount as text: up to 999 999 999 999, at most two decimals. */
export const SALES_PLAN_AMOUNT_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
