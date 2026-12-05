import { Inject, Injectable } from '@nestjs/common';
import { PRICE_LABELS_KEY_PREFIX, type PriceLabelsSummary } from '@tugeel/shared/notifications';
import { addDays, businessDate } from '@tugeel/shared/time';
import { sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import { PermissionHoldersService } from '../../identity';
import { LabelFollowUpService } from '../../printing';
import { userPriceNotifications } from '../schema';

/** Who is told of the labels nobody printed (ADR-0288): an admin may tick it on a position. */
const RECIPIENT_PERMISSION = 'pricing.labels.followup';

/**
 * The morning notice of the price labels (ADR-0288 #4): yesterday's products whose price changed
 * and how many of their labels nobody printed yet, told to every active holder of
 * `pricing.labels.followup`. Nothing is written for a day when every label was printed. One row
 * per day and person (the key `labels:<day>`), so a second run changes nothing.
 */
@Injectable()
export class LabelFollowUpNotifier {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly holders: PermissionHoldersService,
    private readonly followUp: LabelFollowUpService,
  ) {}

  async remind(today: string = businessDate()): Promise<{ told: number }> {
    const date = addDays(today, -1);
    const counts = await this.followUp.countsOn(date);
    if (counts.pending === 0) return { told: 0 };
    const recipients = await this.holders.activeHolders(RECIPIENT_PERMISSION);
    if (recipients.length === 0) return { told: 0 };
    const payload: PriceLabelsSummary = {
      date,
      changed: counts.changed,
      pending: counts.pending,
    };
    const key = PRICE_LABELS_KEY_PREFIX + date;
    // Explicit columns: app may insert only these three (migration 0130's grants).
    const written = await this.db.execute(sql`
      INSERT INTO ${userPriceNotifications} (user_id, price_change_key, payload)
      VALUES ${sql.join(
        recipients.map((userId) => sql`(${userId}, ${key}, ${JSON.stringify(payload)}::jsonb)`),
        sql`, `,
      )}
      ON CONFLICT (price_change_key, user_id) DO NOTHING
    `);
    return { told: written.rowCount ?? 0 };
  }
}
