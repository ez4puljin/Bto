import { Injectable } from '@nestjs/common';
import type { ReceivingPriceSummary } from '@tugeel/shared/notifications';
import type { Tx } from '../../../common/db/db.types';
import { PermissionHoldersService } from '../../identity';
import type { StoreReceivingListener, StoreReceivingPriceNotice } from '../../inventory';
import { userNotifications } from '../schema';

/** Who is told of a store receiving's changed prices (ADR-0272): an admin may tick it on a role. */
const RECIPIENT_PERMISSION = 'inventory.store_receivings.price_alerts';

/**
 * Tells the price-alert holders when a store receiving is approved at another price than the
 * product's last receipt (ADR-0272): one `user_notifications` row per active holder and receiving,
 * written in the approval's transaction. Bound to inventory's `STORE_RECEIVING_LISTENER`; inventory
 * never imports this module. A row per recipient and receiving, so a rerun changes nothing.
 */
@Injectable()
export class ReceivingPriceNotifier implements StoreReceivingListener {
  constructor(private readonly holders: PermissionHoldersService) {}

  async onPriceChanges(tx: Tx, notice: StoreReceivingPriceNotice): Promise<void> {
    if (notice.changes.length === 0) return;
    const userIds = await this.holders.activeHolders(RECIPIENT_PERMISSION, {}, tx);
    if (userIds.length === 0) return;
    const payload: ReceivingPriceSummary = {
      receivingId: notice.receivingId,
      receiptId: notice.receiptId,
      receiptNumber: notice.receiptNumber,
      supplierName: notice.supplierName,
      changeCount: notice.changes.length,
      changes: notice.changes.slice(0, 20),
    };
    await tx
      .insert(userNotifications)
      .values(
        userIds.map((userId) => ({
          userId,
          kind: 'RECEIVING_PRICE' as const,
          storeReceivingId: notice.receivingId,
          payload,
        })),
      )
      .onConflictDoNothing();
  }
}
