import { useTranslation } from 'react-i18next';
import { useCustomer } from '../state/session';
import type { PendingSendWords } from '../ui/pending-send';

/** «Bto300»'s words for an unanswered send: its orders are on «Захиалга». */
export function usePendingWords(): PendingSendWords {
  const { t } = useTranslation();
  const { offline } = useCustomer();
  return {
    unknownHint: t('mobile.customer.cart.pending.unknownHint'),
    checkOrders: t('mobile.customer.cart.pending.checkOrders'),
    forgetHint: t('mobile.customer.cart.pending.forgetHint'),
    waiting: offline
      ? { title: t('mobile.customer.away.keptTitle'), hint: t('mobile.customer.away.keptHint') }
      : undefined,
  };
}
