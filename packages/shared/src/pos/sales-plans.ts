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

/**
 * «Борлуулалтын биелэлт» (ADR-0394): what its charts and best sellers cover. WEEK is the last seven
 * days with today; the plans shown are those of the period's month.
 */
export const SALES_PROGRESS_PERIODS = ['TODAY', 'WEEK', 'MONTH', 'LAST_MONTH'] as const;
export type SalesProgressPeriod = (typeof SALES_PROGRESS_PERIODS)[number];

/**
 * How a plan stands: MET and MISSED are final (MISSED once its last day has passed), WAITING has not
 * begun; a running one is ON_TRACK when what is sold covers the days already over, else BEHIND.
 */
export const SALES_PROGRESS_STATES = ['MET', 'MISSED', 'WAITING', 'ON_TRACK', 'BEHIND'] as const;
export type SalesProgressState = (typeof SALES_PROGRESS_STATES)[number];

/** The best sellers listed, by amount and by count. */
export const SALES_PROGRESS_TOP = 20;
