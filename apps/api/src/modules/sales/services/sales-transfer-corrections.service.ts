import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Decimal } from '@tugeel/shared/money';
import { type OrderStatus, TRANSFER_CORRECTION_LIMITS } from '@tugeel/shared/sales';
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { CatalogService } from '../../catalog';
import { AuditService, type AuthContext, OrgService, UserNamesService } from '../../identity';
import {
  BinsService,
  ProductLocationsService,
  type TransferDetail,
  TransfersService,
} from '../../inventory';
import { DELIVERED_GOODS_USE, type DeliveredGoodsUse } from '../hooks';
import {
  salesOrderLines,
  salesOrders,
  salesTransferCorrectionLines,
  salesTransferCorrections,
  salesTransferCheckLines,
  salesTransferChecks,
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
  /** What the order asked of the warehouse. */
  orderedQty: Decimal;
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

/** A posted correction; one from before ADR-0432 with the pushes it made. */
export interface CorrectionHistory {
  id: number;
  orderId: number;
  orderNumber: string | null;
  transferId: number;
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

export interface DocumentCorrectionInput {
  note: string;
  lines: readonly (CorrectionInput['lines'][number] & { orderId: number })[];
}

interface Change {
  productId: number;
  name: string;
  before: Decimal;
  after: Decimal;
}

/** A transfer order's goods reach the hall when it is DELIVERED, or a part at a time (ADR-0376). */
const PUSHED_STATUSES: readonly OrderStatus[] = ['PICKING', 'PACKED', 'DELIVERED'];

/**
 * «Хөдөлгөөний засвар» (ADR-0314, in place since ADR-0432): the moved quantities of a transfer order
 * are corrected after the goods reached the store. The order's own push is edited: the difference
 * alone moves, from the store's sales floor back to the source's shelf or from that shelf on to the
 * floor, under the push's number, and the correction keeps who changed what and why. (Before
 * ADR-0432 the difference was a push of its own: `return_transfer_id`, `extra_transfer_id`.) The
 * order's delivered quantities follow, so a conversion not yet posted uses the corrected ones. Only
 * orders of TRANSFER pipelines are found. Lock order: the order row FOR UPDATE, then the transfer,
 * then the stock rows as the picking takes them.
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
      const { postedIds: _ids, ...detail } = await this.postInTx(tx, ctx, orderId, input);
      return detail;
    });
  }

  /**
   * A movement document as it stands (ADR-0432): its orders the caller sees, each with what its
   * transfers hold now and who changed what — a warehouse's keeper those of their own warehouses. An
   * order that sent nothing is left out.
   */
  async documents(
    ctx: AuthContext,
    orderIds: readonly number[],
  ): Promise<TransferCorrectionDetail[]> {
    const orders = await this.db
      .select()
      .from(salesOrders)
      .where(inArray(salesOrders.id, [...new Set(orderIds)]))
      .orderBy(asc(salesOrders.id));
    const access = await this.access.load(ctx);
    const result: TransferCorrectionDetail[] = [];
    for (const order of orders) {
      if (!access.canSee(order)) continue;
      const detail = await this.detailOf(ctx, this.db, order);
      if (!detail) continue;
      const own = access.warehousesOn(order);
      const transfers = detail.transfers.filter((push) => own?.has(push.sourceWarehouseId) ?? true);
      const shown = new Set(transfers.map((push) => push.transferId));
      result.push({
        ...detail,
        transfers,
        corrections: detail.corrections.filter((entry) => shown.has(entry.transferId)),
      });
    }
    return result;
  }

  /** The edited quantities of a movement document, of all its orders in one transaction. */
  postDocument(
    ctx: AuthContext,
    input: DocumentCorrectionInput,
  ): Promise<TransferCorrectionDetail[]> {
    const byOrder = Map.groupBy(input.lines, (line) => line.orderId);
    return inTransaction(this.db, async (tx) => {
      const result: TransferCorrectionDetail[] = [];
      for (const orderId of [...byOrder.keys()].sort((a, b) => a - b)) {
        const { postedIds: _ids, ...detail } = await this.postInTx(tx, ctx, orderId, {
          note: input.note,
          lines: byOrder.get(orderId) ?? [],
        });
        result.push(detail);
      }
      return result;
    });
  }

  /** The order's transfers as they hold now, inside a transaction (ADR-0375's check reads them). */
  async detailInTx(
    executor: Db | Tx,
    ctx: AuthContext,
    order: OrderRow,
  ): Promise<TransferCorrectionDetail | null> {
    return this.detailOf(ctx, executor, order);
  }

  /**
   * The correction inside the caller's transaction (ADR-0375: the keeper's confirm of a hall's
   * check posts its differences this way). Returns the corrections it wrote with the detail after.
   */
  async postInTx(
    tx: Tx,
    ctx: AuthContext,
    orderId: number,
    input: CorrectionInput,
  ): Promise<TransferCorrectionDetail & { postedIds: number[] }> {
    {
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

      const orderLines = await tx
        .select()
        .from(salesOrderLines)
        .where(eq(salesOrderLines.orderId, order.id))
        .orderBy(asc(salesOrderLines.id));
      const posted: Record<string, unknown>[] = [];
      const postedIds: number[] = [];

      for (const transferId of [...changes.keys()].sort((a, b) => a - b)) {
        const original = detail.transfers.find((entry) => entry.transferId === transferId);
        if (!original) throw new Error(`transfer ${transferId} vanished`);
        const own = changes.get(transferId) ?? [];
        const shelves = await this.sourceShelves(tx, original.sourceWarehouseId, own, orderLines);
        await this.transfers.revisePushInTx(
          tx,
          ctx,
          transferId,
          own.map((change) => ({
            productId: change.productId,
            delta: change.after.minus(change.before),
            sourceBinId: shelves(change.productId),
          })),
        );

        const [correction] = await tx
          .insert(salesTransferCorrections)
          .values({
            orderId: order.id,
            transferId,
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
        await this.followInCheck(tx, order.id, original.sourceWarehouseId, own);
        postedIds.push(correction.id);
        posted.push({
          correctionId: correction.id,
          transfer: original.number,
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
      return {
        ...after,
        postedIds,
      };
    }
  }

  /**
   * The order's transfers with what they hold now; null unless a TRANSFER pipeline delivered it or
   * (ADR-0376) pushed a warehouse's part into the hall ahead of the rest.
   */
  private async detailOf(
    ctx: AuthContext,
    executor: Db | Tx,
    order: OrderRow,
  ): Promise<TransferCorrectionDetail | null> {
    if (
      !PUSHED_STATUSES.includes(order.status) ||
      order.pipelineId === null ||
      order.number === null
    ) {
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
    // Newest first: what the last correction left is what the transfer holds, what the first one
    // found is what the warehouse sent.
    const edited = new Map<string, { sent: Decimal; now: Decimal }>();
    for (const [index, row] of rows.entries()) {
      for (const line of corrections[index]?.lines ?? []) {
        const key = `${row.transferId}:${line.productId}`;
        const last = edited.get(key);
        edited.set(key, { sent: line.qtyBefore, now: last?.now ?? line.qtyAfter });
      }
    }
    const used =
      this.goodsUse === null
        ? new Map<number, string>()
        : await this.goodsUse.usedProducts(executor, order.id);
    const warehouses = new Map(
      (await this.org.listWarehouses({}, executor)).map((w) => [w.id, w.name]),
    );
    const own = originals.filter((transfer) => transfer.destWarehouseId === first.destWarehouseId);
    const asked = await executor
      .select({
        warehouseId: salesOrderLines.warehouseId,
        productId: salesOrderLines.productId,
        qtyBase: salesOrderLines.qtyBase,
      })
      .from(salesOrderLines)
      .where(eq(salesOrderLines.orderId, order.id))
      .orderBy(asc(salesOrderLines.lineNo), asc(salesOrderLines.id));
    const orderedOf = (warehouseId: number, productId: number) =>
      asked
        .filter((line) => line.warehouseId === warehouseId && line.productId === productId)
        .reduce((sum, line) => sum.plus(line.qtyBase), ZERO);
    const unsent = await this.unsentProducts(executor, asked, own);
    return {
      orderId: order.id,
      orderNumber: order.number,
      pipelineName: pipeline.name,
      destWarehouseId: first.destWarehouseId,
      destWarehouseName: warehouses.get(first.destWarehouseId) ?? '',
      deliveredAt: order.deliveredAt,
      transfers: own.map((transfer) => ({
        transferId: transfer.id,
        number: transfer.number ?? '',
        sourceWarehouseId: transfer.sourceWarehouseId,
        sourceWarehouseName: warehouses.get(transfer.sourceWarehouseId) ?? '',
        receivedAt: transfer.receivedAt,
        lines: [
          ...transfer.lines.map((line) => {
            const held = line.receivedQtyBase ?? ZERO;
            const change = edited.get(`${transfer.id}:${line.productId}`);
            return {
              productId: line.productId,
              sku: line.productSku,
              name: line.productName,
              unitName: line.baseUnitName,
              orderedQty: orderedOf(transfer.sourceWarehouseId, line.productId),
              movedQty: change?.sent ?? held,
              qty: change?.now ?? held,
              usedBy: used.get(line.productId) ?? null,
            };
          }),
          ...(unsent.get(transfer.id) ?? []).map((line) => ({
            ...line,
            orderedQty: orderedOf(transfer.sourceWarehouseId, line.productId),
          })),
        ],
      })),
      corrections,
    };
  }

  /**
   * The products the order asked of a warehouse that its transfer did not carry (prepared as 0), at 0:
   * they can be edited in when the goods did come (ADR-0432). By transfer.
   */
  private async unsentProducts(
    executor: Db | Tx,
    lines: readonly { warehouseId: number; productId: number }[],
    own: readonly TransferDetail[],
  ): Promise<Map<number, Omit<CorrectionLine, 'orderedQty'>[]>> {
    const missing = new Map<number, number[]>();
    for (const line of lines) {
      const pushes = own.filter((transfer) => transfer.sourceWarehouseId === line.warehouseId);
      const last = pushes.at(-1);
      if (!last) continue;
      if (pushes.some((push) => push.lines.some((entry) => entry.productId === line.productId))) {
        continue;
      }
      const list = missing.get(last.id) ?? [];
      if (!list.includes(line.productId)) missing.set(last.id, [...list, line.productId]);
    }
    if (missing.size === 0) return new Map();
    const products = new Map(
      (await this.catalog.getMany([...new Set([...missing.values()].flat())], executor)).map(
        (product) => [product.id, product],
      ),
    );
    return new Map(
      [...missing].map(([transferId, ids]) => [
        transferId,
        ids.flatMap((productId): Omit<CorrectionLine, 'orderedQty'>[] => {
          const product = products.get(productId);
          if (!product) return [];
          return [
            {
              productId,
              sku: product.sku,
              name: product.name,
              unitName: product.baseUnit.uomName,
              movedQty: ZERO,
              qty: ZERO,
              usedBy: null,
            },
          ];
        }),
      ]),
    );
  }

  /**
   * The shelf of the source an edit moves each product from or back to: the one the order's goods
   * were picked from, else the product's fixed shelf, else RECEIVING.
   */
  private async sourceShelves(
    tx: Tx,
    warehouseId: number,
    changes: readonly Change[],
    orderLines: readonly (typeof salesOrderLines.$inferSelect)[],
  ): Promise<(productId: number) => number> {
    const picked = new Map<number, number>();
    for (const line of orderLines) {
      if (line.warehouseId !== warehouseId || line.pickBinId === null) continue;
      if (!picked.has(line.productId)) picked.set(line.productId, line.pickBinId);
    }
    const live = new Set(
      (await this.bins.getMany([...new Set(picked.values())], tx))
        .filter((bin) => bin.archivedAt === null && bin.warehouseId === warehouseId)
        .map((bin) => bin.id),
    );
    const fixed = await this.locations.defaultBinOf(
      warehouseId,
      changes.map((change) => change.productId),
      tx,
    );
    const receiving = await this.bins.systemBin(warehouseId, 'RECEIVING', tx);
    return (productId) => {
      const shelf = picked.get(productId);
      return shelf !== undefined && live.has(shelf)
        ? shelf
        : (fixed.get(productId) ?? receiving.id);
    };
  }

  /** A hall's check still being counted compares with what the transfer holds now (ADR-0375). */
  private async followInCheck(
    tx: Tx,
    orderId: number,
    warehouseId: number,
    changes: readonly Change[],
  ): Promise<void> {
    const [open] = await tx
      .select({ id: salesTransferChecks.id })
      .from(salesTransferChecks)
      .where(
        and(
          eq(salesTransferChecks.orderId, orderId),
          eq(salesTransferChecks.warehouseId, warehouseId),
          inArray(salesTransferChecks.status, ['COUNTING', 'RETURNED']),
        ),
      )
      .for('update');
    if (!open) return;
    for (const change of changes) {
      await tx
        .insert(salesTransferCheckLines)
        .values({ checkId: open.id, productId: change.productId, sentQty: change.after })
        .onConflictDoUpdate({
          target: [salesTransferCheckLines.checkId, salesTransferCheckLines.productId],
          set: { sentQty: change.after },
        });
    }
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
      transferId: row.transferId,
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
}
