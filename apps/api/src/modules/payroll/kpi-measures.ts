import type { Decimal } from '@tugeel/shared/money';
import type {
  KpiBasis,
  KpiCountedSpan,
  KpiSource,
  PayrollSalaryDays,
} from '@tugeel/shared/payroll';

/**
 * What payroll asks for one person's KPI item that Bto measures (ADR-0386): the item as the position
 * defines it, the month's counted days of their employment, and the planned workdays of someone who
 * joined or left inside the month (null: the whole month, or no week plan known).
 */
export interface KpiMeasureRequest {
  userId: number;
  positionId: number;
  itemKey: string;
  source: KpiSource;
  /** What a full score pays this person: their own KPI amount's share of the position's item. */
  amount: string;
  thresholdPercent: string;
  /** SALES_RACE: the prizes by rank. */
  prizes: readonly string[];
  /** TILL_VOIDS, RECEIPT_EDITS: what each thing found takes off (ADR-0392); else null. */
  unitCut: string | null;
  span: KpiCountedSpan;
  share: PayrollSalaryDays | null;
}

/** A score Bto found by itself, and what it was made of. */
export interface MeasuredKpiScore {
  /** The month's score; null while it cannot be told (no plan, the month still running). */
  scorePercent: Decimal | null;
  basis: KpiBasis;
}

export interface KpiMeasured extends MeasuredKpiScore {
  userId: number;
  itemKey: string;
}

/**
 * The automatic measures payroll does not know how to read (the tills' sales …): payroll depends on
 * identity and hr only, so the composition root binds the module that measures (`store-kpi`). Without
 * a binding those items are scored by hand.
 */
export interface KpiMeasures {
  measure(month: string, requests: readonly KpiMeasureRequest[]): Promise<KpiMeasured[]>;
}
export const KPI_MEASURES = Symbol('KPI_MEASURES');
