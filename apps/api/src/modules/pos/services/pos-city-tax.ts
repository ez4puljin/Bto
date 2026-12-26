import { Decimal } from '@tugeel/shared/money';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../../common/db/db.types';
import { posLineCityTax } from '../city-tax-schema';
import { posSaleLines, posSales } from '../schema';

export async function cityRatesForSale(db: Db | Tx, saleId: number) {
  const rows = await db
    .select({ id: posSaleLines.id, rate: posLineCityTax.ratePct })
    .from(posSaleLines)
    .innerJoin(posLineCityTax, eq(posLineCityTax.saleLineId, posSaleLines.id))
    .where(eq(posSaleLines.saleId, saleId));
  return new Map(rows.map((row) => [row.id, row.rate]));
}

/** Exclude sales with their own invoice and refunds with their own credit note. */
export async function shiftCityTax(tx: Tx, shiftId: number) {
  const rows = await tx
    .select({
      kind: posSales.kind,
      amount: sql<string>`sum(${posLineCityTax.amount})::text`,
      base: sql<string>`sum(${posSaleLines.total}-${posSaleLines.vatAmount}-${posLineCityTax.amount})::text`,
    })
    .from(posSales)
    .innerJoin(posSaleLines, eq(posSaleLines.saleId, posSales.id))
    .innerJoin(posLineCityTax, eq(posLineCityTax.saleLineId, posSaleLines.id))
    .where(
      and(eq(posSales.shiftId, shiftId), isNull(posSales.invoiceId), isNull(posSales.creditNoteId)),
    )
    .groupBy(posSales.kind);
  const sales = rows.find((r) => r.kind === 'SALE');
  const refunds = rows.find((r) => r.kind === 'RETURN');
  return {
    sales: new Decimal(sales?.amount ?? 0),
    returns: new Decimal(refunds?.amount ?? 0),
    base: new Decimal(sales?.base ?? 0).minus(refunds?.base ?? 0).abs(),
  };
}
