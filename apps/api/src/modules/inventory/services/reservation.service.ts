import { Inject, Injectable } from '@nestjs/common';
import type { StockDocType } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import { and, eq, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { stockReservations } from '../schema';
import { notifyStockChanged } from './stock-notify';
import { StockQueryService } from './stock-query.service';

const ZERO = new Decimal(0);

export interface ReservationLine {
  /** The document line the reservation belongs to. */
  lineId: number;
  warehouseId: number;
  productId: number;
  qtyBase: Decimal;
}

export interface ReservedLine {
  lineId: number;
  reserved: Decimal;
  /** What was wanted beyond the available stock (SPEC §6.4 #4). */
  backordered: Decimal;
}

/** A product's available stock in one warehouse. */
export interface Availability {
  warehouseId: number;
  available: Decimal;
}

type LockedRow = {
  id: string;
  warehouse_id: string;
  product_id: string;
  sellable_on_hand: string;
  reserved: string;
};

/**
 * Warehouse-level reservations (architecture §5.3, ADR-0055). A document reserves inside its own
 * transaction: the `warehouse_stock` rows of its (warehouse, product) pairs are locked in key
 * order and each line reserves its WHOLE quantity, whatever the stock (ADR-0316, owner 2026-12-10:
 * «үлдэгдэлгүй байсан ч нөөц хасагддаг»), so `reserved` may stand above the sellable stock and what
 * is free is never below zero (`StockQueryService`). The answer still splits each line, in line
 * order, into what the free stock covered at that moment (`reserved`) and what it lacked
 * (`backordered`): information for the order's line, the stock problems and the store's notice,
 * never a smaller reservation. The cache's `reserved` and the ACTIVE rows of `stock_reservations`
 * change together
 * (the nightly reconciliation compares them). Lots come with ADR-0019: today the lot-less row is
 * the one reserved.
 */
@Injectable()
export class ReservationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly stock: StockQueryService,
  ) {}

  async reserveInTx(
    tx: Tx,
    input: { docType: StockDocType; docId: number; lines: readonly ReservationLine[] },
  ): Promise<ReservedLine[]> {
    if (input.lines.length === 0) return [];
    await this.ensureRows(tx, input.lines);
    const rows = await this.lockRows(tx, input.lines);
    const left = new Map<string, Decimal>();
    for (const row of rows) {
      left.set(
        `${row.warehouse_id}:${row.product_id}`,
        Decimal.max(ZERO, new Decimal(row.sellable_on_hand).minus(row.reserved)),
      );
    }
    const taken = new Map<string, Decimal>();
    const result = input.lines.map((line): ReservedLine => {
      const key = `${line.warehouseId}:${line.productId}`;
      const available = left.get(key) ?? ZERO;
      const reserved = Decimal.min(available, line.qtyBase);
      left.set(key, available.minus(reserved));
      // The cache and the row take the whole line (ADR-0316); the split only says what the stock covered.
      taken.set(key, (taken.get(key) ?? ZERO).plus(line.qtyBase));
      return { lineId: line.lineId, reserved, backordered: line.qtyBase.minus(reserved) };
    });
    const updates = rows.flatMap((row) => {
      const qty = taken.get(`${row.warehouse_id}:${row.product_id}`);
      return qty ? [{ id: row.id, qty: qty.toFixed(3) }] : [];
    });
    await this.addReserved(tx, updates);
    const byLine = new Map(input.lines.map((line) => [line.lineId, line]));
    const inserts = result.flatMap((entry) => {
      const line = byLine.get(entry.lineId);
      return line
        ? [
            {
              warehouseId: line.warehouseId,
              productId: line.productId,
              docType: input.docType,
              docId: input.docId,
              docLineId: line.lineId,
              qtyBase: line.qtyBase,
            },
          ]
        : [];
    });
    if (inserts.length > 0) await tx.insert(stockReservations).values(inserts);
    return result;
  }

  /** The documents of this type that still hold ACTIVE reservations (a board card's label). */
  async activeDocsOf(docType: StockDocType, docIds: readonly number[]): Promise<Set<number>> {
    if (docIds.length === 0) return new Set();
    const ids = [...new Set(docIds)];
    const { rows } = await this.db.execute<{ doc_id: string }>(sql`
      SELECT DISTINCT doc_id::text FROM stock_reservations
       WHERE doc_type = ${docType} AND status = 'ACTIVE'
         AND doc_id = ANY(${sql.param(ids)}::bigint[])`);
    return new Set(rows.map((row) => Number.parseInt(row.doc_id, 10)));
  }

  /** Releases a document's ACTIVE reservations (a cancelled order); returns the rows released. */
  async releaseInTx(tx: Tx, docType: StockDocType, docId: number): Promise<number> {
    const { rows: held } = await tx.execute<{ warehouse_id: string; product_id: string }>(sql`
      SELECT DISTINCT warehouse_id::text, product_id::text FROM stock_reservations
       WHERE doc_type = ${docType} AND doc_id = ${docId} AND status = 'ACTIVE'`);
    if (held.length === 0) return 0;
    const rows = await this.lockRows(
      tx,
      held.map((row) => ({
        warehouseId: Number.parseInt(row.warehouse_id, 10),
        productId: Number.parseInt(row.product_id, 10),
      })),
    );
    const { rows: released } = await tx.execute<{
      warehouse_id: string;
      product_id: string;
      qty: string;
    }>(sql`
      WITH released AS (
        UPDATE stock_reservations SET status = 'RELEASED', updated_at = now()
         WHERE doc_type = ${docType} AND doc_id = ${docId} AND status = 'ACTIVE'
        RETURNING warehouse_id, product_id, qty_base)
      SELECT warehouse_id::text, product_id::text, sum(qty_base)::text AS qty
        FROM released GROUP BY warehouse_id, product_id`);
    const byKey = new Map(rows.map((row) => [`${row.warehouse_id}:${row.product_id}`, row.id]));
    const updates = released.flatMap((row) => {
      const id = byKey.get(`${row.warehouse_id}:${row.product_id}`);
      return id ? [{ id, qty: new Decimal(row.qty).negated().toFixed(3) }] : [];
    });
    await this.addReserved(tx, updates);
    return released.length;
  }

  /**
   * Replaces a document's reservations with new lines in one lock pass (an edited order, ADR-0056
   * #4): the old and the new (warehouse, product) keys are locked together in key order, the old
   * rows RELEASED, the new lines reserved against what is then available, and each row's
   * `reserved` moved by the net difference. Two separate passes could take rows out of the global
   * order and deadlock against a submit.
   */
  async replaceInTx(
    tx: Tx,
    input: { docType: StockDocType; docId: number; lines: readonly ReservationLine[] },
  ): Promise<ReservedLine[]> {
    const { rows: held } = await tx.execute<{ warehouse_id: string; product_id: string }>(sql`
      SELECT DISTINCT warehouse_id::text, product_id::text FROM stock_reservations
       WHERE doc_type = ${input.docType} AND doc_id = ${input.docId} AND status = 'ACTIVE'`);
    await this.ensureRows(tx, input.lines);
    const rows = await this.lockRows(tx, [
      ...held.map((row) => ({
        warehouseId: Number.parseInt(row.warehouse_id, 10),
        productId: Number.parseInt(row.product_id, 10),
      })),
      ...input.lines,
    ]);
    const { rows: released } = await tx.execute<{
      warehouse_id: string;
      product_id: string;
      qty: string;
    }>(sql`
      WITH released AS (
        UPDATE stock_reservations SET status = 'RELEASED', updated_at = now()
         WHERE doc_type = ${input.docType} AND doc_id = ${input.docId} AND status = 'ACTIVE'
        RETURNING warehouse_id, product_id, qty_base)
      SELECT warehouse_id::text, product_id::text, sum(qty_base)::text AS qty
        FROM released GROUP BY warehouse_id, product_id`);
    const freed = new Map(
      released.map((row) => [`${row.warehouse_id}:${row.product_id}`, new Decimal(row.qty)]),
    );
    const left = new Map<string, Decimal>();
    for (const row of rows) {
      const key = `${row.warehouse_id}:${row.product_id}`;
      const reserved = new Decimal(row.reserved).minus(freed.get(key) ?? ZERO);
      left.set(key, Decimal.max(ZERO, new Decimal(row.sellable_on_hand).minus(reserved)));
    }
    const taken = new Map<string, Decimal>();
    const result = input.lines.map((line): ReservedLine => {
      const key = `${line.warehouseId}:${line.productId}`;
      const available = left.get(key) ?? ZERO;
      const reserved = Decimal.min(available, line.qtyBase);
      left.set(key, available.minus(reserved));
      // The cache and the row take the whole line (ADR-0316); the split only says what the stock covered.
      taken.set(key, (taken.get(key) ?? ZERO).plus(line.qtyBase));
      return { lineId: line.lineId, reserved, backordered: line.qtyBase.minus(reserved) };
    });
    const updates = rows.flatMap((row) => {
      const key = `${row.warehouse_id}:${row.product_id}`;
      const delta = (taken.get(key) ?? ZERO).minus(freed.get(key) ?? ZERO);
      return delta.isZero() ? [] : [{ id: row.id, qty: delta.toFixed(3) }];
    });
    await this.addReserved(tx, updates);
    const byLine = new Map(input.lines.map((line) => [line.lineId, line]));
    const inserts = result.flatMap((entry) => {
      const line = byLine.get(entry.lineId);
      return line
        ? [
            {
              warehouseId: line.warehouseId,
              productId: line.productId,
              docType: input.docType,
              docId: input.docId,
              docLineId: line.lineId,
              qtyBase: line.qtyBase,
            },
          ]
        : [];
    });
    if (inserts.length > 0) await tx.insert(stockReservations).values(inserts);
    return result;
  }

  /** Each product's available stock per warehouse (warehouses holding none are left out). */
  async availableOf(productIds: readonly number[]): Promise<Map<number, Availability[]>> {
    const balances = await this.stock.balancesOf(productIds);
    return new Map(
      [...balances].map(([productId, list]) => [
        productId,
        list.map((balance) => ({ warehouseId: balance.warehouseId, available: balance.available })),
      ]),
    );
  }

  /**
   * A document's ACTIVE reservations follow its lines when they are written again under new ids
   * (a sales order line picked again after it was put back); quantities and the cache stay.
   */
  async relineInTx(
    tx: Tx,
    doc: { docType: StockDocType; docId: number },
    moves: readonly { from: number; to: number }[],
  ): Promise<void> {
    for (const move of moves) {
      await tx
        .update(stockReservations)
        .set({ docLineId: move.to, updatedAt: sql`now()` })
        .where(
          and(
            eq(stockReservations.docType, doc.docType),
            eq(stockReservations.docId, doc.docId),
            eq(stockReservations.docLineId, move.from),
            eq(stockReservations.status, 'ACTIVE'),
          ),
        );
    }
  }

  /**
   * A lot-less `warehouse_stock` row at zero for every pair that has none yet, written in
   * (warehouse, product) order: a product never received in its warehouse is reserved all the same
   * (ADR-0316), and the reservation needs a row to stand on.
   */
  private async ensureRows(
    tx: Tx,
    pairs: readonly { warehouseId: number; productId: number }[],
  ): Promise<void> {
    const keys = [
      ...new Map(pairs.map((p) => [`${p.warehouseId}:${p.productId}`, p])).values(),
    ].sort((a, b) => a.warehouseId - b.warehouseId || a.productId - b.productId);
    if (keys.length === 0) return;
    await tx.execute(sql`
      INSERT INTO warehouse_stock (warehouse_id, product_id, lot_id)
      SELECT k.w, k.p, NULL::bigint
        FROM unnest(${sql.param(keys.map((key) => key.warehouseId))}::bigint[],
                    ${sql.param(keys.map((key) => key.productId))}::bigint[]) AS k(w, p)
       ORDER BY k.w, k.p
      ON CONFLICT ON CONSTRAINT warehouse_stock_key DO NOTHING`);
  }

  /**
   * The lot-less `warehouse_stock` rows of these pairs, locked FOR UPDATE in (warehouse, product)
   * order, the lock order of every stock writer (architecture §5.3).
   */
  private async lockRows(
    tx: Tx,
    pairs: readonly { warehouseId: number; productId: number }[],
  ): Promise<LockedRow[]> {
    const keys = [
      ...new Map(pairs.map((p) => [`${p.warehouseId}:${p.productId}`, p])).values(),
    ].sort((a, b) => a.warehouseId - b.warehouseId || a.productId - b.productId);
    const warehouses = keys.map((key) => key.warehouseId);
    const products = keys.map((key) => key.productId);
    const { rows } = await tx.execute<LockedRow>(sql`
      SELECT ws.id::text, ws.warehouse_id::text, ws.product_id::text,
             ws.sellable_on_hand::text, ws.reserved::text
        FROM warehouse_stock ws
        JOIN unnest(${sql.param(warehouses)}::bigint[], ${sql.param(products)}::bigint[]) AS k(w, p)
          ON ws.warehouse_id = k.w AND ws.product_id = k.p
       WHERE ws.lot_id IS NULL
       ORDER BY ws.warehouse_id, ws.product_id
         FOR UPDATE OF ws`);
    return rows;
  }

  private async addReserved(
    tx: Tx,
    updates: readonly { id: string; qty: string }[],
  ): Promise<void> {
    if (updates.length === 0) return;
    const { rows } = await tx.execute<{ product_id: string }>(sql`
      UPDATE warehouse_stock ws SET reserved = ws.reserved + v.qty, updated_at = now()
        FROM unnest(${sql.param(updates.map((u) => u.id))}::bigint[],
                    ${sql.param(updates.map((u) => u.qty))}::numeric[]) AS v(id, qty)
       WHERE ws.id = v.id
      RETURNING ws.product_id::text AS product_id`);
    // What is free changed: the apps' live stock hears it at commit (ADR-0173 #4).
    await notifyStockChanged(
      tx,
      rows.map((row) => Number.parseInt(row.product_id, 10)),
    );
  }
}
