// The numbers of the receiving work tables (owner 2026-12-13): shared by the day's «Худалдагчаар»
// and the month's «Гүйцэтгэл».

/** «Хамгийн алдаагүй» is named only among people with this many matched lines (owner 2026-12-13). */
export const CLEANEST_MIN_LINES = 20;

/** The share of matched lines the organizer did not have to fix, one decimal; null: none matched. */
export function cleanPercent(matched: number, errors: number): string | null {
  if (matched <= 0) return null;
  return ((Math.max(matched - errors, 0) * 100) / matched).toFixed(1);
}

/** Who received the most lines, and who of those with enough matched lines erred least. */
export function leaders<Row extends { name: string }>(
  rows: readonly Row[],
  linesOf: (row: Row) => number,
  matchedOf: (row: Row) => number,
  errorsOf: (row: Row) => number,
): { most: Row | null; cleanest: Row | null } {
  const most = rows.reduce<Row | null>(
    (best, row) =>
      linesOf(row) > 0 && (best === null || linesOf(row) > linesOf(best)) ? row : best,
    null,
  );
  const share = (row: Row) => (matchedOf(row) - errorsOf(row)) / matchedOf(row);
  const cleanest = rows
    .filter((row) => matchedOf(row) >= CLEANEST_MIN_LINES)
    .reduce<Row | null>(
      (best, row) =>
        best === null ||
        share(row) > share(best) ||
        (share(row) === share(best) && matchedOf(row) > matchedOf(best))
          ? row
          : best,
      null,
    );
  return { most, cleanest };
}
