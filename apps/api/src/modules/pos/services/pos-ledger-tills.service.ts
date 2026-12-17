import { Inject, Injectable } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db } from '../../../common/db/db.types';
import type { LedgerTill, LedgerTills } from '../../finance';
import { posSales, posShifts } from '../schema';
import { PosTillsService } from './pos-tills.service';

/**
 * The till behind a till sale's invoice, a till return's credit note or a till shift's close, for
 * the ledger reports' «Үүсгэсэн» (owner 2026-12-17): «<till> - <hall>».
 */
@Injectable()
export class PosLedgerTillsService implements LedgerTills {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tills: PosTillsService,
  ) {}

  async tillsOf(ids: {
    invoiceIds: readonly number[];
    creditNoteIds: readonly number[];
    shiftIds: readonly number[];
  }): Promise<{
    invoices: Map<number, LedgerTill>;
    creditNotes: Map<number, LedgerTill>;
    shifts: Map<number, LedgerTill>;
  }> {
    const out = {
      invoices: new Map<number, LedgerTill>(),
      creditNotes: new Map<number, LedgerTill>(),
      shifts: new Map<number, LedgerTill>(),
    };
    const invoiceIds = [...new Set(ids.invoiceIds)];
    const creditNoteIds = [...new Set(ids.creditNoteIds)];
    const shiftIds = [...new Set(ids.shiftIds)];
    if (invoiceIds.length + creditNoteIds.length + shiftIds.length === 0) return out;
    const [byInvoice, byNote, byShift, tills] = await Promise.all([
      invoiceIds.length
        ? this.db
            .select({ id: posSales.invoiceId, tillId: posSales.tillId })
            .from(posSales)
            .where(inArray(posSales.invoiceId, invoiceIds))
        : [],
      creditNoteIds.length
        ? this.db
            .select({ id: posSales.creditNoteId, tillId: posSales.tillId })
            .from(posSales)
            .where(inArray(posSales.creditNoteId, creditNoteIds))
        : [],
      shiftIds.length
        ? this.db
            .select({ id: posShifts.id, tillId: posShifts.tillId })
            .from(posShifts)
            .where(inArray(posShifts.id, shiftIds))
        : [],
      this.tills.list(),
    ]);
    const tillById = new Map(
      tills.map((till) => [
        till.id,
        { tillId: till.id, label: tillLabel(till.name, till.warehouseName) },
      ]),
    );
    const fill = (
      target: Map<number, LedgerTill>,
      rows: { id: number | null; tillId: number }[],
    ) => {
      for (const row of rows) {
        const till = tillById.get(row.tillId);
        if (row.id !== null && till) target.set(row.id, till);
      }
    };
    fill(out.invoices, byInvoice);
    fill(out.creditNotes, byNote);
    fill(out.shifts, byShift);
    return out;
  }
}

/** «<hall> - <till>», as a hand-in names its place; the till alone when its name holds the hall. */
function tillLabel(tillName: string, hallName: string | null): string {
  const hall = hallName?.trim();
  const till = tillName.trim();
  return hall && !till.includes(hall) ? `${hall} - ${till}` : till;
}
