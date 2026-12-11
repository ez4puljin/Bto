import type { ExpirySaleOffer } from '@tugeel/shared/expiry';
import type { Db, Tx } from '../../common/db/db.types';

/** Public approved offers only; no source cost or employee liability crosses this port. */
export const POS_EXPIRY_OFFERS = Symbol('POS_EXPIRY_OFFERS');
export interface PosExpiryOffers {
  rememberPrices(
    executor: Db | Tx,
    evidence: readonly {
      nodeId: number;
      snapshotVersion: string;
      markdownId: number;
      unitPrice: string;
      issuedAt: Date;
    }[],
  ): Promise<void>;
  snapshots(
    executor: Db | Tx,
    filter?: { warehouseId?: number; channel?: 'RETAIL' | 'WHOLESALE'; contextId?: number },
  ): Promise<ExpirySaleOffer[]>;
}
