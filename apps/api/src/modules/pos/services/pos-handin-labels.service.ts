import { Injectable } from '@nestjs/common';
import type { VoucherMemoLabels } from '../../finance';
import { handinText, oldHandinTill } from './pos-shifts.service';
import { PosTillsService } from './pos-tills.service';

/**
 * A till hand-in posted before 2026-12-14 reads like the new ones in the ledger reports (owner
 * 2026-12-14): «2026-12-08 Пос1 - тушаасан бэлэн мөнгө» → «Үндсэн заал - Пос1 бэлэн мөнгө». The
 * posted text is not changed; a till name that two tills share stays as it was written.
 */
@Injectable()
export class PosHandinLabelsService implements VoucherMemoLabels {
  constructor(private readonly tills: PosTillsService) {}

  async labels(memos: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const wanted = memos.flatMap((memo) => {
      const till = oldHandinTill(memo);
      return till ? [{ memo, till }] : [];
    });
    if (wanted.length === 0) return out;
    const byName = new Map<string, { hall: string | null; count: number }>();
    for (const till of await this.tills.list()) {
      const same = byName.get(till.name);
      byName.set(till.name, { hall: till.warehouseName, count: (same?.count ?? 0) + 1 });
    }
    for (const { memo, till } of wanted) {
      const found = byName.get(till);
      if (found?.count === 1) out.set(memo, handinText(found.hall, till));
    }
    return out;
  }
}
