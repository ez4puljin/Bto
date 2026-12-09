import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Decimal } from '@tugeel/shared/money';
import { TRANSFER_CORRECTION_LIMITS } from '@tugeel/shared/sales';
import { asc, desc, eq, inArray, or } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { AuditService, type AuthContext, OrgService, UserNamesService } from '../../identity';
import {
  AdjustmentsService,
  BinsService,
  ProductLocationsService,
  StockPostingService,
  StockQueryService,
  type SystemAdjustmentLine,
  type TransferDetail,
  TransfersService,
} from '../../inventory';
import { DELIVERED_GOODS_USE, type DeliveredGoodsUse } from '../hooks';
import {
  salesOrderLines,
  salesOrders,
  salesTransferCorrectionLines,
  salesTransferCorrections,
} from '../schema';
import { SalesAccessService } from './sales-access.service';

type OrderRow = typeof salesOrders.$inferSelect;
type CorrectionRow = typeof salesTransferCorrections.$inferSelect;

const ZERO = new Decimal(0);

/** A product of one of the order's transfers, in base units. */
export interface CorrectionLine {
  productId: number;
  sku: string;
  name: string;
  unitName: string;
  /** What the transfer itself moved. */
  movedQty: Decimal;
  /** What it holds now: moved, with every correction since. */
  qty: Decimal;
  /** The document that already used the good in the hall (a posted conversion); null: none. */
  usedBy: string | null;
}

/** The order's push from one source warehouse (ADR-0125). */
export interface CorrectionTransfer {
  transferId: number;
  number: string;
  sourceWarehouseId: number;
  sourceWarehouseName: string;
  receivedAt: Date | null;
  lines: CorrectionLine[];
}

export interface CorrectionHistoryLine {
  productId: number;
  sku: string;
  name: string;
  unitName: string;
  qtyBefore: Decimal;
  qtyAfter: Decimal;
}

/** A posted correction with the pushes it made. */
export interface CorrectionHistory {
  id: number;
  orderId: number;
  orderNumber: string | null;
  transferNumber: string;
  /** The store back to the source: what was moved too much. */
  returnNumber: string | null;
  /** The source to the store: what was moved too little. */
  extraNumber: string | null;
  note: string;
  createdByName: string | null;
  createdAt: Date;
  lines: CorrectionHistoryLine[];
}

export interface TransferCorrectionDetail {
  orderId: number;
  orderNumber: string | null;
  pipelineName: string;
  destWarehouseId: number;
  destWarehouseName: string;
  deliveredAt: Date | null;
  transfers: CorrectionTransfer[];
  corrections: CorrectionHistory[];
}

export interface CorrectionInput {
  note: string;
  lines: readonly {
    transferId: number;
    productId: number;
    /** What the window showed: the posting refuses when it changed meanwhile. */
    expectedQty: Decimal;
    qty: Decimal;
  }[];
}

interface Change {
  productId: number;
  name: string;
  before: Decimal;
  after: Decimal;
}

/**
 * «Хөдөлгөөний засвар» (ADR-0314): the moved quantities of a transfer order are corrected after
 * the goods reached the store. The order's own pushes are never changed: what was moved too much
 * goes back from the store's sales floor to the source warehouse as a push of its own, what was
 * moved too little follows as another, each noted with the original's number. The order's
 * delivered quantities follow, so a conversion not yet posted uses the corrected ones. Only orders
 * of TRANSFER pipelines are found. Lock order: the order row FOR UPDATE, then the stock rows as
 * the picking takes them.
 */
@Injectable()
export class SalesTransferCorrectionsService implements OnModuleInit {
  private goodsUse: DeliveredGoodsUse | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: SalesAccessService,
    private readonly catalog: CatalogService,
    private readonly org: OrgService,
    private readonly names: UserNamesService,
    private readonly bins: BinsService,
    private readonly locations: ProductLocationsService,
    private readonly posting: StockPostingService,
    private readonly stock: StockQueryService,
    private readonly adjustments: AdjustmentsService,
    private readonly transfers: TransfersService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit(): void {
    try {
      this.goodsUse = this.moduleRef.get<DeliveredGoodsUse>(DELIVERED_GOODS_USE, {
        strict: false,
      });
    } catch {
      this.goodsUse = null;
    }
  }

  /**
   * The transferred order behind a document number: the order's own number, the number of one of
   * its transfers, or of a correction's transfer. Null when nothing of a TRANSFER pipeline that
   * reached its store carries the number.
   */
  async find(ctx: AuthContext, number: string): Promise<TransferCorrectionDetail | null> {
    const wanted = number.trim();
    if (wanted === '') return null;
    let [order] = await this.db.select().from(salesOrders).where(eq(salesOrders.number, wanted));
    if (!order) {
      const transfer = await this.transfers.findByNumber(wanted.toUpperCase());
      if (!transfer) return null;
      const [correction] = await this.db
        .select({ orderId: salesTransferCorrections.orderId })
        .from(salesTransferCorrections)
        .where(
          or(
            eq(salesTransferCorrections.returnTransferId, transfer.id),
            eq(salesTransferCorrections.extraTransferId, transfer.id),
          ),
        );
      if (correction) {
        [order] = await this.db
          .select()
          .from(salesOrders)
          .where(eq(salesOrders.id, correction.orderId));
      } else if (transfer.origin === 'PUSH' && transfer.note) {
        [order] = await this.db
          .select()
          .from(salesOrders)
          .where(eq(salesOrders.number, transfer.note));
      }
    }
    if (!order) return null;
    return this.detailOf(ctx, this.db, order);
  }

  /** The latest corrections, newest first. */
  async recent(limit = 30): Promise<CorrectionHistory[]> {
    const rows = await this.db
      .select()
      .from(salesTransferCorrections)
      .orderBy(desc(salesTransferCorrections.id))
      .limit(limit);
    return this.history(this.db, rows);
  }

  post(
    ctx: AuthContext,
    orderId: number,
    input: CorrectionInput,
  ): Promise<TransferCorrectionDetail> {
    return inTransaction(this.db, async (tx) => {
      const [order] = await tx
        .select()
        .from(salesOrders)
        .where(eq(salesOrders.id, orderId))
        .for('update');
      if (!order) throw notFound('sales order', orderId);
      const detail = await this.detailOf(ctx, tx, order);
      if (!detail) throw notFound('transferred order', orderId);
      const note = input.note.trim();
      if (note.length < 1 || note.length > TRANSFER_CORRECTION_LIMITS.maxNote) {
        throw invalid('note', 'length', 'a note says why the transfer is corrected');
      }

      const changes = new Map<number, Change[]>();
      const seen = new Set<string>();
      for (const [index, line] of input.lines.entries()) {
        const key = `${line.transferId}:${line.productId}`;
        if (seen.has(key)) throw invalid(`lines.${index}`, 'duplicate', 'each product once');
        seen.add(key);
        const transfer = detail.transfers.find((entry) => entry.transferId === line.transferId);
        const own = transfer?.lines.find((entry) => entry.productId === line.productId);
        if (!transfer || !own) {
          throw invalid(`lines.${index}.productId`, 'line', 'a product of the order’s transfers');
        }
        if (line.qty.isNegative() || line.qty.decimalPlaces() > 3) {
          throw invalid(`lines.${index}.qty`, 'qty', 'zero or more, at most 3 decimals');
        }
        if (!line.expectedQty.eq(own.qty)) {
          throw new AppError(
            'TRANSFER_CORRECTION_STALE',
            `product ${line.productId} of transfer ${transfer.number} now holds ${own.qty.toFixed()}`,
            { product: own.name, qty: own.qty.toFixed() },
          );
        }
        if (line.qty.eq(own.qty)) continue;
        if (line.qty.lt(own.qty) && own.usedBy !== null) {
          throw new AppError(
            'TRANSFER_CORRECTION_CONVERTED',
            `product ${line.productId} was used by ${own.usedBy}`,
            { product: own.name, document: own.usedBy },
          );
        }
        const list = changes.get(transfer.transferId) ?? [];
        list.push({ productId: own.productId, name: own.name, before: own.qty, after: line.qty });
        changes.set(transfer.transferId, list);
      }
      if (changes.size === 0) throw invalid('lines', 'unchanged', 'no quantity was changed');

      const productIds = [...new Set([...changes.values()].flat().map((c) => c.productId))];
      const products = new Map((await this.catalog.getMany(productIds, tx)).map((p) => [p.id, p]));
      const baseOf = (productId: number): number => {
        const base = products.get(productId)?.baseUnit;
        if (!base) throw notFound('product', productId);
        return base.id;
      };
      const orderLines = await tx
        .select()
        .from(salesOrderLines)
        .where(eq(salesOrderLines.orderId, order.id))
        .orderBy(asc(salesOrderLines.id));
      const floor = await this.bins.systemBin(detail.destWarehouseId, 'SALESFLOOR', tx);
      const posted: Record<string, unknown>[] = [];

      for (const transferId of [...changes.keys()].sort((a, b) => a - b)) {
        const original = detail.transfers.find((entry) => entry.transferId === transferId);
        if (!original) throw new Error(`transfer ${transferId} vanished`);
        const own = changes.get(transferId) ?? [];
        const text = `${original.number} · ${order.number ?? order.id} · ${note}`;
        const downs = own.filter((change) => change.after.lt(change.before));
        const ups = own.filter((change) => change.after.gt(change.before));

        let returned: TransferDetail | null = null;
        if (downs.length > 0) {
          // The store's floor back to the source: what the books lack on the floor is adjusted in
          // first as a SURPLUS, as a till's shortfall is (ADR-0063 #5).
          const lines = downs.map((change) => ({
            productId: change.productId,
            qty: change.before.minus(change.after),
            binId: floor.id,
          }));
          await this.fill(tx, ctx, detail.destWarehouseId, lines, baseOf, original.number);
          returned = await this.transfers.pushInTx(tx, ctx, {
            sourceWarehouseId: detail.destWarehouseId,
            destWarehouseId: original.sourceWarehouseId,
            note: text,
            lines: lines.map((line) => ({
              productUnitId: baseOf(line.productId),
              qty: line.qty,
              binId: line.binId,
            })),
          });
          await this.fillFree(tx, ctx, detail.destWarehouseId, lines, baseOf, original.number);
        }

        let extra: TransferDetail | null = null;
        if (ups.length > 0) {
          // The source to the store: from the shelf the order's goods were picked from, else the
          // product's fixed shelf, else RECEIVING; a lack is adjusted in as the picking does
          // (owner 2026-12-08).
          const fixed = await this.locations.defaultBinOf(
            original.sourceWarehouseId,
            ups.map((change) => change.productId),
            tx,
          );
          const receiving = await this.bins.systemBin(original.sourceWarehouseId, 'RECEIVING', tx);
          const lines = ups.map((change) => ({
            productId: change.productId,
            qty: change.after.minus(change.before),
            binId:
              orderLines.find(
                (line) =>
                  line.warehouseId === original.sourceWarehouseId &&
                  line.productId === change.productId &&
                  line.pickBinId !== null,
              )?.pickBinId ??
              fixed.get(change.productId) ??
              receiving.id,
          }));
          await this.fill(tx, ctx, original.sourceWarehouseId, lines, baseOf, original.number);
          extra = await this.transfers.pushInTx(tx, ctx, {
            sourceWarehouseId: original.sourceWarehouseId,
            destWarehouseId: detail.destWarehouseId,
            note: text,
            lines: lines.map((line) => ({
              productUnitId: baseOf(line.productId),
              qty: line.qty,
              binId: line.binId,
            })),
          });
          await this.fillFree(tx, ctx, original.sourceWarehouseId, lines, baseOf, original.number);
        }

        const [correction] = await tx
          .insert(salesTransferCorrections)
          .values({
            orderId: order.id,
            transferId,
            returnTransferId: returned?.id ?? null,
            extraTransferId: extra?.id ?? null,
            note,
            createdBy: ctx.userId,
          })
          .returning();
        if (!correction) throw new Error('transfer correction insert returned no row');
        await tx.insert(salesTransferCorrectionLines).values(
          own.map((change) => ({
            correctionId: correction.id,
            productId: change.productId,
            qtyBefore: change.before,
            qtyAfter: change.after,
          })),
        );

        // The order's delivered quantities follow: a rise lands on the product's first line of
        // that warehouse, a fall is taken from its last lines.
        for (const change of own) {
          const lines = orderLines.filter(
            (line) =>
              line.warehouseId === original.sourceWarehouseId &&
              line.productId === change.productId,
          );
          let delta = change.after.minus(change.before);
          const ordered = delta.gt(0) ? lines : [...lines].reverse();
          for (const line of ordered) {
            if (delta.isZero()) break;
            const held = line.qtyDelivered ?? ZERO;
            const next = delta.gt(0) ? held.plus(delta) : Decimal.max(held.plus(delta), ZERO);
            delta = delta.minus(next.minus(held));
            line.qtyDelivered = next;
            await tx
              .update(salesOrderLines)
              .set({ qtyDelivered: next })
              .where(eq(salesOrderLines.id, line.id));
          }
          if (!delta.isZero()) {
            throw new Error(`order ${order.id} holds no line for product ${change.productId}`);
          }
        }
        posted.push({
          correctionId: correction.id,
          transfer: original.number,
          returned: returned?.number ?? null,
          extra: extra?.number ?? null,
          lines: own.map((change) => ({
            productId: change.productId,
            before: change.before.toFixed(),
            after: change.after.toFixed(),
          })),
        });
      }
      await tx
        .update(salesOrders)
        .set({ updatedAt: new Date() })
        .where(eq(salesOrders.id, order.id));
      await this.audit.record(tx, ctx, {
        action: 'CORRECT_TRANSFER',
        entity: 'sales_orders',
        entityId: order.id,
        after: { number: order.number, note, corrections: posted },
      });
      const after = await this.detailOf(ctx, tx, order);
      if (!after) throw new Error(`order ${order.id} lost its transfers`);
      return after;
    });
  }

  /** The order's transfers with what they hold now; null unless a TRANSFER pipeline delivered it. */
  private async detailOf(
    ctx: AuthContext,
    executor: Db | Tx,
    order: OrderRow,
  ): Promise<TransferCorrectionDetail | null> {
    if (order.status !== 'DELIVERED' || order.pipelineId === null || order.number === null) {
      return null;
    }
    const pipeline = (await this.access.load(ctx, executor)).pipeline(order.pipelineId);
    if (!pipeline || pipeline.kind !== 'TRANSFER') return null;
    const originals = await this.transfers.pushesNoted(order.number, executor);
    const [first] = originals;
    if (!first) return null;

    const rows = await executor
      .select()
      .from(salesTransferCorrections)
      .where(eq(salesTransferCorrections.orderId, order.id))
      .orderBy(desc(salesTransferCorrections.id));
    const corrections = await this.history(executor, rows);
    const delta = new Map<string, Decimal>();
    for (const row of rows) {
      const lines = corrections.find((entry) => entry.id === row.id)?.lines ?? [];
      for (const line of lines) {
        const key = `${row.transferId}:${line.productId}`;
        delta.set(key, (delta.get(key) ?? ZERO).plus(line.qtyAfter.minus(line.qtyBefore)));
      }
    }
    const used =
      this.goodsUse === null
        ? new Map<number, string>()
        : await this.goodsUse.usedProducts(executor, order.id);
    const warehouses = new Map(
      (await this.org.listWarehouses({}, executor)).map((w) => [w.id, w.name]),
    );
    return {
      orderId: order.id,
      orderNumber: order.number,
      pipelineName: pipeline.name,
      destWarehouseId: first.destWarehouseId,
      destWarehouseName: warehouses.get(first.destWarehouseId) ?? '',
      deliveredAt: order.deliveredAt,
      transfers: originals
        .filter((transfer) => transfer.destWarehouseId === first.destWarehouseId)
        .map((transfer) => ({
          transferId: transfer.id,
          number: transfer.number ?? '',
          sourceWarehouseId: transfer.sourceWarehouseId,
          sourceWarehouseName: warehouses.get(transfer.sourceWarehouseId) ?? '',
          receivedAt: transfer.receivedAt,
          lines: transfer.lines.map((line) => {
            const moved = line.receivedQtyBase ?? ZERO;
            return {
              productId: line.productId,
              sku: line.productSku,
              name: line.productName,
              unitName: line.baseUnitName,
              movedQty: moved,
              qty: moved.plus(delta.get(`${transfer.id}:${line.productId}`) ?? ZERO),
              usedBy: used.get(line.productId) ?? null,
            };
          }),
        })),
      corrections,
    };
  }

  private async history(
    executor: Db | Tx,
    rows: readonly CorrectionRow[],
  ): Promise<CorrectionHistory[]> {
    if (rows.length === 0) return [];
    const lines = await executor
      .select()
      .from(salesTransferCorrectionLines)
      .where(
        inArray(
          salesTransferCorrectionLines.correctionId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(asc(salesTransferCorrectionLines.id));
    const products = new Map(
      (await this.catalog.getMany([...new Set(lines.map((line) => line.productId))], executor)).map(
        (product) => [product.id, product],
      ),
    );
    const orders = new Map(
      (
        await executor
          .select({ id: salesOrders.id, number: salesOrders.number })
          .from(salesOrders)
          .where(inArray(salesOrders.id, [...new Set(rows.map((row) => row.orderId))]))
      ).map((order) => [order.id, order.number]),
    );
    const numbers = new Map<number, string>();
    const transferIds = [
      ...new Set(
        rows.flatMap((row) =>
          [row.transferId, row.returnTransferId, row.extraTransferId].filter(
            (value): value is number => value !== null,
          ),
        ),
      ),
    ];
    for (const transferId of transferIds) {
      numbers.set(transferId, (await this.transfers.get(transferId, executor)).number ?? '');
    }
    const names = await this.names.namesOf(
      rows.map((row) => row.createdBy),
      executor,
    );
    return rows.map((row) => ({
      id: row.id,
      orderId: row.orderId,
      orderNumber: orders.get(row.orderId) ?? null,
      transferNumber: numbers.get(row.transferId) ?? '',
      returnNumber:
        row.returnTransferId === null ? null : (numbers.get(row.returnTransferId) ?? ''),
      extraNumber: row.extraTransferId === null ? null : (numbers.get(row.extraTransferId) ?? ''),
      note: row.note,
      createdByName: names.get(row.createdBy) ?? null,
      createdAt: row.createdAt,
      lines: lines
        .filter((line) => line.correctionId === row.id)
        .map((line) => ({
          productId: line.productId,
          sku: products.get(line.productId)?.sku ?? '',
          name: products.get(line.productId)?.name ?? '',
          unitName: products.get(line.productId)?.baseUnit?.uomName ?? '',
          qtyBefore: line.qtyBefore,
          qtyAfter: line.qtyAfter,
        })),
    }));
  }

  /**
   * What the bins lack for these lines is adjusted in as a SURPLUS before the push, under the
   * posting's own lock order: missing rows, warehouse balances, then bins (architecture §5.3).
   */
  private async fill(
    tx: Tx,
    ctx: AuthContext,
    warehouseId: number,
    lines: readonly { productId: number; qty: Decimal; binId: number }[],
    baseOf: (productId: number) => number,
    reference: string,
  ): Promise<void> {
    const binIds = [...new Set(lines.map((line) => line.binId))].sort((a, b) => a - b);
    for (const binId of binIds) {
      await this.posting.ensureBalanceRows(
        tx,
        warehouseId,
        binId,
        lines.filter((line) => line.binId === binId).map((line) => line.productId),
      );
    }
    await this.stock.lockWarehouseBalances(
      tx,
      warehouseId,
      [...new Set(lines.map((line) => line.productId))].sort((a, b) => a - b),
    );
    const shortages: { productId: number; qty: Decimal; binId: number }[] = [];
    for (const binId of binIds) {
      const own = lines.filter((line) => line.binId === binId);
      const onHand = await this.stock.lockOnHandInBin(
        tx,
        binId,
        own.map((line) => line.productId),
      );
      for (const line of own) {
        const short = line.qty.minus(onHand.get(line.productId) ?? ZERO);
        if (short.gt(0)) shortages.push({ productId: line.productId, qty: short, binId });
      }
    }
    await this.surplus(tx, ctx, warehouseId, shortages, baseOf, reference);
  }

  /** Where the push left the warehouse's free stock below zero, that much is adjusted in too. */
  private async fillFree(
    tx: Tx,
    ctx: AuthContext,
    warehouseId: number,
    lines: readonly { productId: number; qty: Decimal; binId: number }[],
    baseOf: (productId: number) => number,
    reference: string,
  ): Promise<void> {
    const free = await this.stock.freeInTx(
      tx,
      warehouseId,
      lines.map((line) => line.productId),
    );
    const shortages = lines.flatMap((line) => {
      const left = free.get(line.productId) ?? ZERO;
      return left.isNegative()
        ? [{ productId: line.productId, qty: left.negated(), binId: line.binId }]
        : [];
    });
    await this.surplus(tx, ctx, warehouseId, shortages, baseOf, reference);
  }

  private async surplus(
    tx: Tx,
    ctx: AuthContext,
    warehouseId: number,
    shortages: readonly { productId: number; qty: Decimal; binId: number }[],
    baseOf: (productId: number) => number,
    reference: string,
  ): Promise<void> {
    if (shortages.length === 0) return;
    const lines: SystemAdjustmentLine[] = shortages.map((short) => ({
      productId: short.productId,
      productUnitId: baseOf(short.productId),
      enteredQty: short.qty,
      factorSnapshot: new Decimal(1),
      binId: short.binId,
      unitCost: null,
    }));
    await this.adjustments.postSystemInTx(tx, ctx, {
      warehouseId,
      reason: 'SURPLUS',
      note: `TR ${reference}`,
      lines,
    });
  }
}
