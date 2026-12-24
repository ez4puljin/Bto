import { Decimal } from '@tugeel/shared/money';

const SERIES = 5;

/** A till keeps its colour by its place in the list; more than five share the last. */
export const tillSlot = (index: number): number => Math.min(index, SERIES - 1);
export const tillColor = (index: number): string => `var(--series-${tillSlot(index) + 1})`;

/** A part of a whole as a percent with one decimal; nothing for a whole that is not above zero. */
export function shareOf(part: string, whole: string | Decimal): string | null {
  const all = new Decimal(whole);
  if (all.lte(0)) return null;
  return `${Decimal.max(0, part).times(100).div(all).toDecimalPlaces(1).toFixed()}%`;
}
