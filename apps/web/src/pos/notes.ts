/** At most this many notes of one kind: the field takes digits only. */
export const COUNT_DIGITS = 5;

/** A banknote field's count: its digits, 0 when empty or not a count. */
export function countOf(text: string | undefined): number {
  const value = Number.parseInt(text ?? '', 10);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
