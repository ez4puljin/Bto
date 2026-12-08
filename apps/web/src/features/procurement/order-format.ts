import { Decimal } from '@tugeel/shared/money';
import { splitBoxes } from '@tugeel/shared/procurement';
import type { TFunction } from 'i18next';
import { formatQty } from '@/lib/money';

/** `boxes · pieces` of a base quantity in units of `factor`; pieces alone for a piece unit. */
export function boxesText(base: string, factor: string): string {
  if (new Decimal(factor).lte(1)) return formatQty(base);
  const split = splitBoxes(base, factor);
  return `${formatQty(split.boxes.toFixed())} · ${formatQty(split.pieces.toFixed())}`;
}

/** A load's name: the truck, with «2-р ачилт» from its second trip on (ADR-0308). */
export function loadLabel(t: TFunction, load: { truckName: string; trip: number }): string {
  return load.trip > 1
    ? t('procurement.overview.tripOf', { name: load.truckName, trip: load.trip })
    : load.truckName;
}
