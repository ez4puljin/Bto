import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Decimal } from '@tugeel/shared/money';
import { and, count, desc, eq, inArray, isNotNull, lt, type SQL, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { BarcodeService, CatalogService, UnitConversionService } from '../../catalog';
import {
  actorUserId,
  type AuthContext,
  AuditService,
  OrgService,
  ScopeService,
  StorageService,
  UserNamesService,
} from '../../identity';
import { SuppliersService } from '../../partners';
import {
  STORE_RECEIVING_LISTENER,
  type StoreReceivingListener,
  type StoreReceivingPriceChange,
} from '../hooks';
import {
  goodsReceipts,
  STORE_RECEIVING_STATUSES,
  storeReceivingLines,
  storeReceivings,
} from '../schema';
import { ReceiptsService } from './receipts.service';
import { optionalText } from './support';

export type StoreReceivingStatus = (typeof STORE_RECEIVING_STATUSES)[number];

const MANAGE = 'inventory.store_receivings.manage';
const APPROVE = 'inventory.store_receivings.approve';
const PRICE_ALERTS = 'inventory.store_receivings.price_alerts';
const COSTS = 'inventory.costs.manage';
/** The file kind of a delivery note's photo, shared with the goods receipts (ADR-0115). */
const NOTE_PHOTO = 'inventory.receipt_note';
/** Most products on one delivery note. */
export const MAX_STORE_RECEIVING_LINES = 300;
/** A price that differs from the last one by less than this is the same price (rounding). */
const PRICE_TOLERANCE = new Decimal(1);

type ReceivingRow = typeof storeReceivings.$inferSelect;
type LineRow = typeof storeReceivingLines.$inferSelect;

export interface StoreReceivingContext {
  /** The STORE warehouses the caller may receive into. */
  storeWarehouses: { id: number; name: string }[];
  mayManage: boolean;
  mayApprove: boolean;
  /** Whether the previous prices are shown (organizers, price-alert and cost holders). */
  maySeePrices: boolean;
}

export interface StoreReceivingInput {
  warehouseId: number;
  supplierId: number;
  supplierDocNo?: string | null;
  note?: string | null;
}

export interface StoreReceivingPatch {
  supplierId?: number;
  supplierDocNo?: string | null;
  note?: string | null;
  /** An uploaded photo of the delivery note (kind `inventory.receipt_note`); null removes it. */
  notePhotoFileId?: number | null;
}

export interface StoreReceivingLineInput {
  productUnitId: number;
  qty: Decimal;
  unitPrice: Decimal;
}

export interface StoreReceivingPrevious {
  /** Per the line's unit, VAT included as printed. */
  unitPrice: Decimal;
  date: string;
  receiptNumber: string;
  supplierName: string;
}

export interface StoreReceivingLine {
  id: number;
  productId: number;
  productSku: string;
  productName: string;
  productUnitId: number;
  unitName: string;
  barcode: string | null;
  enteredQty: Decimal;
  qtyBase: Decimal;
  unitPrice: Decimal;
  amount: Decimal;
  /** The product's last receipt price, for those who may see prices; null: none or hidden. */
  previous: StoreReceivingPrevious | null;
  /** The price differs from the previous one (only when `previous` is shown). */
  priceChanged: boolean;
}

export interface StoreReceivingSummary {
  id: number;
  warehouseId: number;
  warehouseName: string;
  supplierId: number;
  supplierName: string;
  status: StoreReceivingStatus;
  supplierDocNo: string | null;
  note: string | null;
  returnNote: string | null;
  hasPhoto: boolean;
  lineCount: number;
  totalAmount: Decimal;
  createdByName: string | null;
  createdAt: Date;
  submittedAt: Date | null;
  approvedAt: Date | null;
  approvedByName: string | null;
  receiptId: number | null;
  receiptNumber: string | null;
  updatedAt: Date;
}

export interface StoreReceivingDetail extends StoreReceivingSummary {
  totalQtyBase: Decimal;
  priceChangedCount: number;
  lines: StoreReceivingLine[];
}

export interface StoreReceivingQuery {
  status?: StoreReceivingStatus;
  warehouseId?: number;
  supplierId?: number;
  /** Only what the caller created. */
  mine?: boolean;
  cursor?: string;
  limit?: number;
}

export interface StoreReceivingCounts {
  /** Waiting for the organizer's review (the organizer's warning, ADR-0271). */
  submitted: number;
  /** Returned to the sellers to fix: OPEN with a return note. */
  returned: number;
}

/**
 * Store receivings (ADR-0271): the supermarket's sellers enter a supplier's delivery note on the
 * staff app (the supplier, the products by barcode with the note's quantities and prices, a photo
 * of the note) and submit it; the floor organizer reviews it, may fix it or return it, and approves
 * it, which makes and posts a goods receipt into the store warehouse. One supplier may bring several
 * notes, each its own receiving. Before the approval nothing moves stock or money.
 */
@Injectable()
export class StoreReceivingsService implements OnModuleInit {
  private listener: StoreReceivingListener | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly catalog: CatalogService,
    private readonly barcodes: BarcodeService,
    private readonly units: UnitConversionService,
    private readonly org: OrgService,
    private readonly scope: ScopeService,
    private readonly storage: StorageService,
    private readonly suppliers: SuppliersService,
    private readonly userNames: UserNamesService,
    private readonly receipts: ReceiptsService,
    private readonly moduleRef: ModuleRef,
  ) {}

  onModuleInit(): void {
    try {
      this.listener = this.moduleRef.get<StoreReceivingListener>(STORE_RECEIVING_LISTENER, {
        strict: false,
      });
    } catch {
      this.listener = null;
    }
  }

  async context(ctx: AuthContext): Promise<StoreReceivingContext> {
    const mayManage = ctx.permissions.has(MANAGE);
    const mayApprove = ctx.permissions.has(APPROVE);
    const stores =
      mayManage || mayApprove
        ? (await this.org.listWarehouses({ kind: 'STORE' })).filter(
            (warehouse) =>
              warehouse.status === 'ACTIVE' && this.scope.canWriteWarehouse(ctx, warehouse.id),
          )
        : [];
    return {
      storeWarehouses: stores.map((warehouse) => ({ id: warehouse.id, name: warehouse.name })),
      mayManage,
      mayApprove,
      maySeePrices: maySeePrices(ctx),
    };
  }

  /** The organizer's warning and the sellers' returned notes (ADR-0271). */
  async counts(ctx: AuthContext): Promise<StoreReceivingCounts> {
    const visible = this.visibleWarehouses(ctx);
    const scoped = visible === null ? undefined : await visible;
    if (scoped && scoped.length === 0) return { submitted: 0, returned: 0 };
    const where = scoped ? inArray(storeReceivings.warehouseId, scoped) : undefined;
    const rows = await this.db
      .select({
        submitted: sql<number>`count(*) FILTER (WHERE ${storeReceivings.status} = 'SUBMITTED')::int`,
        returned: sql<number>`count(*) FILTER (WHERE ${storeReceivings.status} = 'OPEN'
          AND ${storeReceivings.returnNote} IS NOT NULL)::int`,
      })
      .from(storeReceivings)
      .where(where);
    return {
      submitted: ctx.permissions.has(APPROVE) ? (rows[0]?.submitted ?? 0) : 0,
      returned: ctx.permissions.has(MANAGE) ? (rows[0]?.returned ?? 0) : 0,
    };
  }

  async list(
    ctx: AuthContext,
    query: StoreReceivingQuery,
  ): Promise<{ data: StoreReceivingSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [];
    const visible = this.visibleWarehouses(ctx);
    if (visible !== null) {
      const ids = await visible;
      if (ids.length === 0) return { data: [], nextCursor: null };
      filters.push(inArray(storeReceivings.warehouseId, ids));
    }
    if (query.status) filters.push(eq(storeReceivings.status, query.status));
    if (query.warehouseId) filters.push(eq(storeReceivings.warehouseId, query.warehouseId));
    if (query.supplierId) filters.push(eq(storeReceivings.supplierId, query.supplierId));
    if (query.mine) filters.push(eq(storeReceivings.createdBy, ctx.userId));
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(lt(storeReceivings.id, after.id));
    const rows = await this.db
      .select()
      .from(storeReceivings)
      .where(and(...filters))
      .orderBy(desc(storeReceivings.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    return { data: await this.summaries(this.db, page.data), nextCursor: page.nextCursor };
  }

  async get(
    ctx: AuthContext,
    id: number,
    executor: Db | Tx = this.db,
  ): Promise<StoreReceivingDetail> {
    const [row] = await executor.select().from(storeReceivings).where(eq(storeReceivings.id, id));
    if (!row) throw notFound('store receiving', id);
    this.assertVisible(ctx, row);
    const [summary] = await this.summaries(executor, [row]);
    if (!summary) throw notFound('store receiving', id);
    const lines = await this.describeLines(executor, row, await this.linesOf(executor, id), ctx);
    return {
      ...summary,
      totalQtyBase: lines.reduce((sum, line) => sum.plus(line.qtyBase), new Decimal(0)),
      priceChangedCount: lines.filter((line) => line.priceChanged).length,
      lines,
    };
  }

  async create(ctx: AuthContext, input: StoreReceivingInput): Promise<StoreReceivingDetail> {
    return inTransaction(this.db, async (tx) => {
      await this.assertStore(tx, ctx, input.warehouseId);
      await this.suppliers.assertActive(tx, input.supplierId);
      const [row] = await tx
        .insert(storeReceivings)
        .values({
          warehouseId: input.warehouseId,
          supplierId: input.supplierId,
          supplierDocNo: textOf('supplierDocNo', input.supplierDocNo, 50),
          note: textOf('note', input.note, 500),
          createdBy: actorUserId(ctx),
        })
        .returning();
      if (!row) throw new Error('store receiving insert returned no row');
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'store_receivings',
        entityId: row.id,
        after: row,
      });
      return this.get(ctx, row.id, tx);
    });
  }

  async update(
    ctx: AuthContext,
    id: number,
    patch: StoreReceivingPatch,
  ): Promise<StoreReceivingDetail> {
    // The photo must have arrived before the transaction (an HTTP HEAD with Spaces).
    if (patch.notePhotoFileId) await this.storage.verifyUploaded(patch.notePhotoFileId, NOTE_PHOTO);
    return inTransaction(this.db, async (tx) => {
      const row = await this.lockEditable(tx, ctx, id);
      if (patch.supplierId !== undefined && patch.supplierId !== row.supplierId) {
        await this.suppliers.assertActive(tx, patch.supplierId);
      }
      if (patch.notePhotoFileId !== undefined && patch.notePhotoFileId !== row.notePhotoFileId) {
        if (patch.notePhotoFileId !== null) {
          await this.storage.confirm(tx, patch.notePhotoFileId, NOTE_PHOTO);
        }
        if (row.notePhotoFileId !== null) await this.storage.markDeleted(tx, row.notePhotoFileId);
      }
      if (patch.notePhotoFileId === null && row.status === 'SUBMITTED') {
        throw invalid('notePhotoFileId', 'required', 'a submitted receiving keeps its photo');
      }
      const [updated] = await tx
        .update(storeReceivings)
        .set({
          ...(patch.supplierId === undefined ? {} : { supplierId: patch.supplierId }),
          ...(patch.supplierDocNo === undefined
            ? {}
            : { supplierDocNo: textOf('supplierDocNo', patch.supplierDocNo, 50) }),
          ...(patch.note === undefined ? {} : { note: textOf('note', patch.note, 500) }),
          ...(patch.notePhotoFileId === undefined
            ? {}
            : { notePhotoFileId: patch.notePhotoFileId }),
          updatedAt: sql`now()`,
        })
        .where(eq(storeReceivings.id, id))
        .returning();
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'store_receivings',
        entityId: id,
        before: row,
        after: updated,
      });
      return this.get(ctx, id, tx);
    });
  }

  /** Adds a product or replaces its line (one line per product). */
  async putLine(
    ctx: AuthContext,
    id: number,
    input: StoreReceivingLineInput,
  ): Promise<StoreReceivingDetail> {
    if (!input.qty.gt(0)) throw invalid('qty', 'positive', 'the quantity must be above zero');
    if (input.unitPrice.isNegative() || input.unitPrice.decimalPlaces() > 2) {
      throw invalid('unitPrice', 'money', 'a non-negative amount with at most two decimals');
    }
    return inTransaction(this.db, async (tx) => {
      await this.lockEditable(tx, ctx, id);
      const converted = await this.units.toBase(input.productUnitId, input.qty, tx);
      const values = {
        productUnitId: converted.unitId,
        enteredQty: input.qty,
        factorSnapshot: converted.factorSnapshot,
        qtyBase: converted.qtyBase,
        unitPrice: input.unitPrice,
        amount: input.unitPrice.times(input.qty).toDecimalPlaces(2),
      };
      const [existing] = await tx
        .select({ id: storeReceivingLines.id })
        .from(storeReceivingLines)
        .where(
          and(
            eq(storeReceivingLines.receivingId, id),
            eq(storeReceivingLines.productId, converted.productId),
          ),
        );
      if (existing) {
        await tx
          .update(storeReceivingLines)
          .set({ ...values, updatedAt: sql`now()` })
          .where(eq(storeReceivingLines.id, existing.id));
      } else {
        const [{ lines } = { lines: 0 }] = await tx
          .select({ lines: count() })
          .from(storeReceivingLines)
          .where(eq(storeReceivingLines.receivingId, id));
        if (lines >= MAX_STORE_RECEIVING_LINES) {
          throw invalid('lines', 'tooMany', `at most ${MAX_STORE_RECEIVING_LINES} products`);
        }
        await tx
          .insert(storeReceivingLines)
          .values({ receivingId: id, productId: converted.productId, ...values });
      }
      await this.touch(tx, id);
      return this.get(ctx, id, tx);
    });
  }

  async deleteLine(ctx: AuthContext, id: number, lineId: number): Promise<StoreReceivingDetail> {
    return inTransaction(this.db, async (tx) => {
      await this.lockEditable(tx, ctx, id);
      const removed = await tx
        .delete(storeReceivingLines)
        .where(and(eq(storeReceivingLines.id, lineId), eq(storeReceivingLines.receivingId, id)))
        .returning({ id: storeReceivingLines.id });
      if (removed.length === 0) throw notFound('store receiving line', lineId);
      await this.touch(tx, id);
      return this.get(ctx, id, tx);
    });
  }

  /** OPEN → SUBMITTED: at least one product and the note's photo. */
  async submit(ctx: AuthContext, id: number): Promise<StoreReceivingDetail> {
    return inTransaction(this.db, async (tx) => {
      const row = await this.lock(tx, id);
      assertStatus(row, ['OPEN']);
      this.assertMayWrite(ctx, row);
      await this.assertHasLines(tx, id);
      if (row.notePhotoFileId === null) {
        throw new AppError('STORE_RECEIVING_PHOTO_MISSING', `receiving ${id} has no photo`);
      }
      await tx
        .update(storeReceivings)
        .set({
          status: 'SUBMITTED',
          submittedAt: sql`now()`,
          submittedBy: actorUserId(ctx),
          returnNote: null,
          updatedAt: sql`now()`,
        })
        .where(eq(storeReceivings.id, id));
      await this.audit.record(tx, ctx, {
        action: 'SUBMIT',
        entity: 'store_receivings',
        entityId: id,
        before: row,
      });
      return this.get(ctx, id, tx);
    });
  }

  /** SUBMITTED → OPEN with the organizer's reason, for the sellers to fix. */
  async returnToSeller(
    ctx: AuthContext,
    id: number,
    reason: string,
  ): Promise<StoreReceivingDetail> {
    const returnNote = textOf('reason', reason, 500);
    if (!returnNote) throw invalid('reason', 'required', 'say what to fix');
    return inTransaction(this.db, async (tx) => {
      const row = await this.lock(tx, id);
      assertStatus(row, ['SUBMITTED']);
      this.assertMayApprove(ctx, row);
      await tx
        .update(storeReceivings)
        .set({ status: 'OPEN', returnNote, submittedAt: null, updatedAt: sql`now()` })
        .where(eq(storeReceivings.id, id));
      await this.audit.record(tx, ctx, {
        action: 'RETURN',
        entity: 'store_receivings',
        entityId: id,
        before: row,
        after: { returnNote },
      });
      return this.get(ctx, id, tx);
    });
  }

  /** OPEN (a seller or an organizer) or SUBMITTED (an organizer) → CANCELLED. */
  async cancel(ctx: AuthContext, id: number): Promise<StoreReceivingDetail> {
    return inTransaction(this.db, async (tx) => {
      const row = await this.lock(tx, id);
      assertStatus(row, ['OPEN', 'SUBMITTED']);
      if (row.status === 'SUBMITTED') this.assertMayApprove(ctx, row);
      else this.assertMayWrite(ctx, row);
      await tx
        .update(storeReceivings)
        .set({ status: 'CANCELLED', updatedAt: sql`now()` })
        .where(eq(storeReceivings.id, id));
      await this.audit.record(tx, ctx, {
        action: 'CANCEL',
        entity: 'store_receivings',
        entityId: id,
        before: row,
      });
      return this.get(ctx, id, tx);
    });
  }

  /**
   * SUBMITTED → APPROVED (the organizer): a goods receipt of origin STORE is made and posted into
   * the store warehouse with the approved lines and the note's photo; a price that differs from the
   * product's last receipt price is told to the price-alert holders in the same transaction.
   */
  async approve(ctx: AuthContext, id: number): Promise<StoreReceivingDetail> {
    return inTransaction(this.db, async (tx) => {
      const row = await this.lock(tx, id);
      assertStatus(row, ['SUBMITTED']);
      this.assertMayApprove(ctx, row);
      const lines = await this.linesOf(tx, id);
      if (lines.length === 0) throw invalid('lines', 'empty', 'a receiving needs a product');
      // Compared before the receipt exists, so the previous price is never its own.
      const described = await this.describeLines(tx, row, lines, null);
      const supplier = (await this.suppliers.getMany([row.supplierId], tx))[0];
      const receipt = await this.receipts.createStoreReceiptInTx(tx, ctx, {
        supplierId: row.supplierId,
        warehouseId: row.warehouseId,
        supplierDocNo: row.supplierDocNo,
        note: row.note,
        originRef: referenceOf(id),
        notePhotoFileId: row.notePhotoFileId,
        lines: lines.map((line) => ({
          productUnitId: line.productUnitId,
          enteredQty: line.enteredQty,
          unitPrice: line.unitPrice,
        })),
      });
      await tx
        .update(storeReceivings)
        .set({
          status: 'APPROVED',
          approvedAt: sql`now()`,
          approvedBy: actorUserId(ctx),
          receiptId: receipt.id,
          updatedAt: sql`now()`,
        })
        .where(eq(storeReceivings.id, id));
      await this.audit.record(tx, ctx, {
        action: 'APPROVE',
        entity: 'store_receivings',
        entityId: id,
        before: row,
        after: { receiptId: receipt.id, receiptNumber: receipt.number },
      });
      const changes: StoreReceivingPriceChange[] = described.flatMap((line) =>
        line.priceChanged && line.previous
          ? [
              {
                productId: line.productId,
                productName: line.productName,
                unitName: line.unitName,
                previousPrice: line.previous.unitPrice.toFixed(2),
                newPrice: line.unitPrice.toFixed(2),
              },
            ]
          : [],
      );
      if (changes.length > 0 && this.listener) {
        await this.listener.onPriceChanges(tx, {
          receivingId: id,
          receiptId: receipt.id,
          receiptNumber: receipt.number,
          supplierName: supplier?.name ?? '',
          changes,
        });
      }
      return this.get(ctx, id, tx);
    });
  }

  /** The delivery note's photo. */
  async notePhoto(ctx: AuthContext, id: number) {
    const [row] = await this.db.select().from(storeReceivings).where(eq(storeReceivings.id, id));
    if (!row) throw notFound('store receiving', id);
    this.assertVisible(ctx, row);
    if (row.notePhotoFileId === null) throw notFound('delivery note photo', id);
    return this.storage.openPrivate(row.notePhotoFileId, NOTE_PHOTO);
  }

  // ------------------------------------------------------------------------------------------

  /**
   * The STORE warehouses a caller with a warehouse scope may see; null: every one (no scope, or
   * the price-alert and cost holders, who read every store's receivings).
   */
  private visibleWarehouses(ctx: AuthContext): Promise<number[]> | null {
    if (ctx.permissions.has(PRICE_ALERTS) || ctx.permissions.has(COSTS)) return null;
    return this.org
      .listWarehouses({ kind: 'STORE' })
      .then((stores) =>
        stores
          .filter((warehouse) => this.scope.canWriteWarehouse(ctx, warehouse.id))
          .map((warehouse) => warehouse.id),
      );
  }

  private assertVisible(ctx: AuthContext, row: ReceivingRow): void {
    if (ctx.permissions.has(PRICE_ALERTS) || ctx.permissions.has(COSTS)) return;
    this.scope.assertCanWriteWarehouse(ctx, row.warehouseId);
  }

  private async assertStore(tx: Tx, ctx: AuthContext, warehouseId: number): Promise<void> {
    const warehouse = await this.org.getWarehouse(warehouseId, tx);
    if (warehouse.kind !== 'STORE' || warehouse.status !== 'ACTIVE') {
      throw invalid('warehouseId', 'store', 'goods are received here only into a store warehouse');
    }
    this.scope.assertCanWriteWarehouse(ctx, warehouseId);
  }

  private assertMayWrite(ctx: AuthContext, row: ReceivingRow): void {
    if (!ctx.permissions.has(MANAGE) && !ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'store receivings are the sellers’ and organizers’', {
        permission: MANAGE,
      });
    }
    this.scope.assertCanWriteWarehouse(ctx, row.warehouseId);
  }

  private assertMayApprove(ctx: AuthContext, row: ReceivingRow): void {
    if (!ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'only the floor organizer reviews a receiving', {
        permission: APPROVE,
      });
    }
    this.scope.assertCanWriteWarehouse(ctx, row.warehouseId);
  }

  /** OPEN: the sellers and organizers; SUBMITTED: the organizers, who may fix it while reviewing. */
  private async lockEditable(tx: Tx, ctx: AuthContext, id: number): Promise<ReceivingRow> {
    const row = await this.lock(tx, id);
    assertStatus(row, ['OPEN', 'SUBMITTED']);
    if (row.status === 'SUBMITTED') this.assertMayApprove(ctx, row);
    else this.assertMayWrite(ctx, row);
    return row;
  }

  private async lock(tx: Tx, id: number): Promise<ReceivingRow> {
    const [row] = await tx
      .select()
      .from(storeReceivings)
      .where(eq(storeReceivings.id, id))
      .for('update');
    if (!row) throw notFound('store receiving', id);
    return row;
  }

  private async assertHasLines(tx: Tx, id: number): Promise<void> {
    const [{ lines } = { lines: 0 }] = await tx
      .select({ lines: count() })
      .from(storeReceivingLines)
      .where(eq(storeReceivingLines.receivingId, id));
    if (lines === 0) throw invalid('lines', 'empty', 'a receiving needs a product');
  }

  private async touch(tx: Tx, id: number): Promise<void> {
    await tx
      .update(storeReceivings)
      .set({ updatedAt: sql`now()` })
      .where(eq(storeReceivings.id, id));
  }

  private linesOf(executor: Db | Tx, id: number): Promise<LineRow[]> {
    return executor
      .select()
      .from(storeReceivingLines)
      .where(eq(storeReceivingLines.receivingId, id))
      .orderBy(storeReceivingLines.id);
  }

  private async summaries(
    executor: Db | Tx,
    rows: readonly ReceivingRow[],
  ): Promise<StoreReceivingSummary[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const totals = new Map(
      (
        await executor
          .select({
            id: storeReceivingLines.receivingId,
            lines: count(),
            amount: sql<string>`coalesce(sum(${storeReceivingLines.amount}), 0)::text`,
          })
          .from(storeReceivingLines)
          .where(inArray(storeReceivingLines.receivingId, ids))
          .groupBy(storeReceivingLines.receivingId)
      ).map((row) => [row.id, row]),
    );
    const receiptIds = rows.flatMap((row) => (row.receiptId === null ? [] : [row.receiptId]));
    const receiptNumbers = new Map(
      receiptIds.length === 0
        ? []
        : (
            await executor
              .select({ id: goodsReceipts.id, number: goodsReceipts.number })
              .from(goodsReceipts)
              .where(and(inArray(goodsReceipts.id, receiptIds), isNotNull(goodsReceipts.number)))
          ).map((row) => [row.id, row.number]),
    );
    const suppliers = new Map(
      (await this.suppliers.getMany([...new Set(rows.map((row) => row.supplierId))], executor)).map(
        (supplier) => [supplier.id, supplier.name],
      ),
    );
    const warehouseNames = new Map<number, string>();
    for (const warehouseId of new Set(rows.map((row) => row.warehouseId))) {
      warehouseNames.set(warehouseId, (await this.org.getWarehouse(warehouseId, executor)).name);
    }
    const names = await this.userNames.namesOf(
      [
        ...new Set(
          rows.flatMap((row) => [row.createdBy, row.approvedBy]).filter((id) => id !== null),
        ),
      ],
      executor,
    );
    return rows.map((row) => {
      const total = totals.get(row.id);
      return {
        id: row.id,
        warehouseId: row.warehouseId,
        warehouseName: warehouseNames.get(row.warehouseId) ?? '',
        supplierId: row.supplierId,
        supplierName: suppliers.get(row.supplierId) ?? '',
        status: row.status,
        supplierDocNo: row.supplierDocNo,
        note: row.note,
        returnNote: row.returnNote,
        hasPhoto: row.notePhotoFileId !== null,
        lineCount: total?.lines ?? 0,
        totalAmount: new Decimal(total?.amount ?? 0),
        createdByName: row.createdBy === null ? null : (names.get(row.createdBy) ?? null),
        createdAt: row.createdAt,
        submittedAt: row.submittedAt,
        approvedAt: row.approvedAt,
        approvedByName: row.approvedBy === null ? null : (names.get(row.approvedBy) ?? null),
        receiptId: row.receiptId,
        receiptNumber: row.receiptId === null ? null : (receiptNumbers.get(row.receiptId) ?? null),
        updatedAt: row.updatedAt,
      };
    });
  }

  /**
   * The lines with their products and units; for `ctx` null (the approval) or a caller who may see
   * prices, each product's last receipt price before this receiving's own receipt, per the line's
   * unit, and whether the line's price differs from it by a tugrik or more.
   */
  private async describeLines(
    executor: Db | Tx,
    row: ReceivingRow,
    lines: readonly LineRow[],
    ctx: AuthContext | null,
  ): Promise<StoreReceivingLine[]> {
    if (lines.length === 0) return [];
    const productIds = [...new Set(lines.map((line) => line.productId))];
    const unitIds = [...new Set(lines.map((line) => line.productUnitId))];
    const products = new Map(
      (await this.catalog.getMany(productIds, executor)).map((product) => [product.id, product]),
    );
    const units = await this.units.describe(unitIds, executor);
    const barcodeOf = new Map<number, string>();
    for (const code of await this.barcodes.ofUnits(unitIds, executor)) {
      if (code.isPrimary || !barcodeOf.has(code.productUnitId)) {
        barcodeOf.set(code.productUnitId, code.code);
      }
    }
    const showPrices = ctx === null || maySeePrices(ctx);
    const last = showPrices
      ? new Map(
          (
            await this.receipts.lastPrices(
              productIds,
              row.receiptId === null
                ? {}
                : { exceptReceiptId: row.receiptId, postedBefore: row.approvedAt },
              executor,
            )
          ).map((price) => [price.productId, price]),
        )
      : new Map<number, never>();
    return lines.map((line) => {
      const price = last.get(line.productId);
      const previous: StoreReceivingPrevious | null = price
        ? {
            unitPrice: price.basePrice.times(line.factorSnapshot).toDecimalPlaces(2),
            date: price.date,
            receiptNumber: price.receiptNumber,
            supplierName: price.supplierName,
          }
        : null;
      return {
        id: line.id,
        productId: line.productId,
        productSku: products.get(line.productId)?.sku ?? '',
        productName: products.get(line.productId)?.name ?? '',
        productUnitId: line.productUnitId,
        unitName: units.get(line.productUnitId)?.uomName ?? '',
        barcode: barcodeOf.get(line.productUnitId) ?? null,
        enteredQty: line.enteredQty,
        qtyBase: line.qtyBase,
        unitPrice: line.unitPrice,
        amount: line.amount,
        previous,
        priceChanged:
          previous !== null && previous.unitPrice.minus(line.unitPrice).abs().gte(PRICE_TOLERANCE),
      };
    });
  }
}

/** The organizers, the price-alert holders and the cost holders see the previous prices. */
function maySeePrices(ctx: AuthContext): boolean {
  return (
    ctx.permissions.has(APPROVE) || ctx.permissions.has(PRICE_ALERTS) || ctx.permissions.has(COSTS)
  );
}

/** The receiving's reference on its goods receipt. */
export function referenceOf(id: number): string {
  return `SR-${id}`;
}

function assertStatus(row: ReceivingRow, allowed: readonly StoreReceivingStatus[]): void {
  if (!allowed.includes(row.status)) {
    throw new AppError('STORE_RECEIVING_STATUS', `receiving ${row.id} is ${row.status}`, {
      status: row.status,
    });
  }
}

function textOf(field: string, value: string | null | undefined, max: number): string | null {
  const text = optionalText(value) ?? null;
  if (text !== null && text.length > max) {
    throw invalid(field, 'tooLong', `at most ${max} characters`);
  }
  return text;
}
