import { useTranslation } from 'react-i18next';
import { useErxesOrderDeal } from './api';

/**
 * Who entered a copied order when no Bto user is the erxes creator (ADR-0218 #5): «Erxes: нэр».
 * Null for an order made in Bto and for one whose creator is a Bto user, so the order panel shows
 * its own «Оруулсан» name.
 */
export function useErxesCreatorName(orderId: number): string | null {
  const { t } = useTranslation();
  const deal = useErxesOrderDeal(orderId).data?.deal;
  if (!deal || deal.creatorUserId !== null) return null;
  return t('erxes.section.creator', { name: deal.creatorName ?? t('erxes.deal.unknown') });
}
