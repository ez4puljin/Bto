import { Decimal } from '../money';

/** Physical quantity contains both paid and free units; incomplete bundles stay paid. */
export function bonusSplit(
  total: Decimal,
  n: Decimal,
  m: Decimal,
): { paid: Decimal; free: Decimal } {
  if (!total.gt(0) || !n.gt(0) || !m.gt(0)) return { paid: total, free: new Decimal(0) };
  const free = total.dividedToIntegerBy(n.plus(m)).times(m);
  return { paid: total.minus(free), free };
}
