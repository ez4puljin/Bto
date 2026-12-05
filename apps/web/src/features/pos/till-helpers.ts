import type { TFunction } from 'i18next';
import { tillCodeUrlSegment } from '@tugeel/shared/pos';
import type { Till } from './api';

/** ADR-0138: the path that opens a POS on its edge's kiosk port without a code. */
export const tillPath = (code: string) => `/${tillCodeUrlSegment(code)}`;

/**
 * «3 кассчин · 1 хянагч · 2 ангилал», or «бүгд» for a till without lists (ADR-0124): the tills'
 * cards on «Посын тохиргоо» and the till's own page both say it.
 */
export function accessSummary(till: Till, t: TFunction): string {
  const parts: string[] = [];
  if (till.cashierUserIds.length) {
    parts.push(t('pos.tills.access.cashierCount', { count: till.cashierUserIds.length }));
  }
  if (till.supervisorUserIds.length) {
    parts.push(t('pos.tills.access.supervisorCount', { count: till.supervisorUserIds.length }));
  }
  if (till.categoryIds.length) {
    parts.push(t('pos.tills.access.categoryCount', { count: till.categoryIds.length }));
  }
  return parts.length ? parts.join(' · ') : t('pos.tills.access.everything');
}

/** ADR-0289: how many of the store's settings the till sets for itself. */
export function ownSettingsCount(till: Till): number {
  const overrides = [
    till.handoverMoneyAccountId,
    till.returnWindowDays,
    till.supervisorRequired,
    till.receiptTitle,
    till.receiptFooter,
    till.ebarimtDistrictCode,
    till.ebarimtClassificationCode,
  ].filter((value) => value !== null).length;
  return overrides + (till.paymentTypeIds.length ? 1 : 0);
}
