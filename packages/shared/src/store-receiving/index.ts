// Apart from `inventory`, which the phone cannot load (ADR-0061): the staff app asks these too.

/**
 * Why the organizer deleted a seller's line (ADR-0392). Only `SELLER_ERROR` counts against the
 * seller's receiving accuracy: goods that did not come, or another supplier's, are not their error.
 */
export const STORE_RECEIVING_DELETE_REASONS = [
  'SELLER_ERROR',
  'NOT_DELIVERED',
  'OTHER_SUPPLIER',
  'OTHER',
] as const;
export type StoreReceivingDeleteReason = (typeof STORE_RECEIVING_DELETE_REASONS)[number];
