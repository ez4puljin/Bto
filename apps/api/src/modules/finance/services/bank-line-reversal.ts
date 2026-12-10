/**
 * The day a bank statement line's reversal is booked on (ADR-0322): the line's own day when the
 * live opening already holds that day (the line is not after the opening's day), so the balances of
 * the opening day stand as if the line had never been written; `undefined`, today, for every other
 * line (ADR-0169 #7).
 */
export function reversalDayOfLine(lineDay: string, openingDay: string | null): string | undefined {
  return openingDay !== null && lineDay <= openingDay ? lineDay : undefined;
}
