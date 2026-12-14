import { Injectable } from '@nestjs/common';
import type { VoucherMemoLabels } from '../../finance';
import { firstHandinText, handinText, oldHandinTill } from './pos-shifts.service';
import { PosTillsService } from './pos-tills.service';

/**
 * A till hand-in posted before 2026-12-14's text reads like the new ones in the ledger reports
 * (owner 2026-12-14): «2026-12-08 Пос1 - Үндсэн заал - тушаасан бэлэн мөнгө» and the same
 * morning's «Үндсэн заал - Пос1 - Үндсэн заал бэлэн мөнгө» → «Пос1 - Үндсэн заал - <cashier>
 * тушаасан бэлэн мөнгө», the cashier from the voucher's «who handed it in». The posted text is not
 * changed; a till name that two tills share stays as it was written.
 */
@Injectable()
export class PosHandinLabelsService implements VoucherMemoLabels {
  constructor(private readonly tills: PosTillsService) {}

  async labels(
    vouchers: readonly { memo: string; counterparty: string | null }[],
  ): Promise<(string | null)[]> {
    if (vouchers.length === 0) return [];
    type Known = { name: string; hall: string | null };
    const byName = new Map<string, Known | null>();
    const byFirst = new Map<string, Known | null>();
    for (const till of await this.tills.list()) {
      const known = { name: till.name, hall: till.warehouseName };
      const first = firstHandinText(till.warehouseName, till.name);
      // A name (or a text) two tills share names neither.
      byName.set(till.name, byName.has(till.name) ? null : known);
      byFirst.set(first, byFirst.has(first) ? null : known);
    }
    return vouchers.map(({ memo, counterparty }) => {
      const text = memo.trim();
      const oldName = oldHandinTill(text);
      const till = (oldName ? byName.get(oldName) : byFirst.get(text)) ?? null;
      return till ? handinText(till.hall, till.name, counterparty) : null;
    });
  }
}
