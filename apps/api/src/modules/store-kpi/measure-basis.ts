import type { KpiBasis } from '@tugeel/shared/payroll';
import type { KpiMeasureRequest } from '../payroll';

type Details = Pick<
  KpiBasis,
  | 'plan'
  | 'race'
  | 'share'
  | 'cuts'
  | 'accuracy'
  | 'shelf'
  | 'days'
  | 'weeks'
  | 'counts'
  | 'charges'
> & { missing?: number };

/** What a measure keeps on the payslip's item: the counted days and its own details. */
export function basisOf(
  kind: KpiBasis['kind'],
  { span }: KpiMeasureRequest,
  measuredPercent: string | null,
  rest: Details,
): KpiBasis {
  return {
    kind,
    from: span.from,
    to: span.to,
    fullDays: span.fullDays,
    monthDays: span.monthDays,
    good: 0,
    fair: 0,
    poor: 0,
    notWorked: 0,
    missing: 0,
    measuredPercent,
    ...rest,
  };
}
