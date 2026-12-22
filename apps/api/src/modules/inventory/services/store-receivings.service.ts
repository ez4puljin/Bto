import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { StoreReceivingDeleteReason } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, type SQL, sql } from 'drizzle-orm';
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
import { ProductSuppliersService, SuppliersService } from '../../partners';
import {
  STORE_RECEIVING_LISTENER,
  type StoreReceivingListener,
  type StoreReceivingPriceChange,
} from '../hooks';
import {
  goodsReceipts,
  STORE_RECEIVING_STATUSES,
  storeReceivingBatches,
  storeReceivingLineCorrections,
  storeReceivingLines,
  storeReceivingStaffDaily,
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
  /** Who entered it (ADR-0307); null on lines of the older flow. */
  enteredById: number | null;
  enteredByName: string | null;
  /** How many times the floor organizer corrected it. */
  correctionCount: number;
  /** When it was first entered. */
  enteredAt: Date;
  /** The quantity before the organizer's first change of it (owner 2026-12-13); null: never. */
  qtyBefore: Decimal | null;
  /** The caller would delete a seller's line: the reason counts in the seller's KPI (ADR-0392). */
  deletionAsksReason: boolean;
}

export interface StoreReceivingSummary {
  id: number;
  warehouseId: number;
  warehouseName: string;
  /** Null: the day's goods whose supplier is not known yet (ADR-0307). */
  supplierId: number | null;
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
  /** The day's receiving it belongs to (ADR-0307); null: a seller's own note. */
  batchId: number | null;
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
  /** Only this batch's suppliers (ADR-0307); without it, only the sellers' own notes. */
  batchId?: number;
  cursor?: string;
  limit?: number;
}

export interface StoreReceivingCounts {
  /** Waiting for the organizer's review (the organizer's warning, ADR-0272). */
  submitted: number;
  /** Returned to the sellers to fix: OPEN with a return note. */
  returned: number;
}

/**
 * Store receivings (ADR-0272): the supermarket's sellers enter a supplier's delivery note on the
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
    private readonly productSuppliers: ProductSuppliersService,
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

  /** The organizer's warning and the sellers' returned notes (ADR-0272). */
  async counts(ctx: AuthContext): Promise<StoreReceivingCounts> {
    const visible = this.visibleWarehouses(ctx);
    const scoped = visible === null ? undefined : await visible;
    if (scoped && scoped.length === 0) return { submitted: 0, returned: 0 };
    const where = and(
      isNull(storeReceivings.batchId),
      scoped ? inArray(storeReceivings.warehouseId, scoped) : undefined,
    );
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
    filters.push(
      query.batchId === undefined
        ? isNull(storeReceivings.batchId)
        : eq(storeReceivings.batchId, query.batchId),
    );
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
    checkLineInput(input);
    return inTransaction(this.db, async (tx) => {
      await this.putLineInTx(tx, ctx, id, input);
      return this.get(ctx, id, tx);
    });
  }

  /**
   * `putLine` inside the caller's transaction (the day's scan, ADR-0307, puts the line into the
   * supplier the product belongs to); the quantity and price are checked by the caller.
   *
   * Owner 2026-12-13: the line belongs to whoever set its quantity last, so a seller who enters
   * another's product again takes it over (the organizer's change stays a correction against the
   * one who entered it); and a product with no supplier at all, added to a supplier of the day,
   * is linked to that supplier (its main one), as moving it there does.
   */
  async putLineInTx(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    input: StoreReceivingLineInput,
  ): Promise<void> {
    checkLineInput(input);
    const row = await this.lockEditable(tx, ctx, id);
    if (row.batchId !== null) await this.assertBatchOpen(tx, row.batchId);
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
      .select()
      .from(storeReceivingLines)
      .where(
        and(
          eq(storeReceivingLines.receivingId, id),
          eq(storeReceivingLines.productId, converted.productId),
        ),
      );
    if (existing) {
      const changed =
        existing.productUnitId !== values.productUnitId ||
        !existing.enteredQty.eq(values.enteredQty) ||
        !existing.unitPrice.eq(values.unitPrice);
      const corrected = changed && this.isCorrection(ctx, existing);
      const actor = actorUserId(ctx);
      const takenOver =
        !corrected &&
        actor !== null &&
        actor !== existing.enteredBy &&
        (existing.productUnitId !== values.productUnitId ||
          !existing.enteredQty.eq(values.enteredQty));
      if (corrected) {
        await tx.insert(storeReceivingLineCorrections).values({
          receivingId: id,
          lineId: existing.id,
          productId: existing.productId,
          kind: 'CHANGE',
          enteredBy: existing.enteredBy,
          correctedBy: actorUserId(ctx),
          beforeQty: existing.enteredQty,
          beforeUnitPrice: existing.unitPrice,
          afterQty: values.enteredQty,
          afterUnitPrice: values.unitPrice,
        });
      }
      await tx
        .update(storeReceivingLines)
        .set({
          ...values,
          ...(corrected
            ? { correctionCount: sql`${storeReceivingLines.correctionCount} + 1` }
            : {}),
          ...(takenOver ? { enteredBy: actor } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(storeReceivingLines.id, existing.id));
    } else {
      const [{ lines } = { lines: 0 }] = await tx
        .select({ lines: count() })
        .from(storeReceivingLines)
        .where(eq(storeReceivingLines.receivingId, id));
      if (lines >= MAX_STORE_RECEIVING_LINES) {
        throw invalid('lines', 'tooMany', `at most ${MAX_STORE_RECEIVING_LINES} products`);
      }
      await tx.insert(storeReceivingLines).values({
        receivingId: id,
        productId: converted.productId,
        ...values,
        enteredBy: actorUserId(ctx),
      });
      if (row.batchId !== null && row.supplierId !== null) {
        const links = await this.productSuppliers.ofProductIds([converted.productId], tx);
        if (links.length === 0) {
          await this.productSuppliers.linkInTx(tx, ctx, converted.productId, row.supplierId);
        }
      }
    }
    await this.touch(tx, id);
  }

  /** `reason` is asked of the organizer deleting a seller's line (ADR-0392). */
  async deleteLine(
    ctx: AuthContext,
    id: number,
    lineId: number,
    reason: StoreReceivingDeleteReason | null = null,
  ): Promise<StoreReceivingDetail> {
    return inTransaction(this.db, async (tx) => {
      const row = await this.lockEditable(tx, ctx, id);
      if (row.batchId !== null) await this.assertBatchOpen(tx, row.batchId);
      const removed = await tx
        .delete(storeReceivingLines)
        .where(and(eq(storeReceivingLines.id, lineId), eq(storeReceivingLines.receivingId, id)))
        .returning();
      const [line] = removed;
      if (!line) throw notFound('store receiving line', lineId);
      if (this.isCorrection(ctx, line)) {
        await tx.insert(storeReceivingLineCorrections).values({
          receivingId: id,
          lineId: line.id,
          productId: line.productId,
          kind: 'DELETE',
          enteredBy: line.enteredBy,
          correctedBy: actorUserId(ctx),
          beforeQty: line.enteredQty,
          beforeUnitPrice: line.unitPrice,
          deleteReason: reason,
        });
      }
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
      if (row.batchId !== null) {
        // A batch's supplier goes straight to the organizer's matching (ADR-0307).
        throw new AppError('STORE_RECEIVING_STATUS', `receiving ${id} is matched, not submitted`, {
          status: row.status,
        });
      }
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
      // A batch's supplier is matched straight from OPEN (ADR-0307); a seller's note is reviewed.
      assertStatus(row, row.batchId === null ? ['SUBMITTED'] : ['OPEN', 'SUBMITTED']);
      this.assertMayApprove(ctx, row);
      if (row.batchId !== null) await this.assertBatchOpen(tx, row.batchId);
      const lines = await this.linesOf(tx, id);
      if (lines.length === 0) throw invalid('lines', 'empty', 'a receiving needs a product');
      // Compared before the receipt exists, so the previous price is never its own.
      const described = await this.describeLines(tx, row, lines, null);
      if (row.supplierId === null) {
        throw new AppError('STORE_RECEIVING_NO_SUPPLIER', `store receiving ${id} has no supplier`);
      }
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
      await this.recordStaffDayInTx(tx, ctx, id, lines);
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

  /**
   * A change or a delete counts against the seller (ADR-0307) when the floor organizer makes it on
   * a line someone else entered.
   */
  private isCorrection(ctx: AuthContext, line: LineRow): boolean {
    return ctx.permissions.has(APPROVE) && line.enteredBy !== null && line.enteredBy !== ctx.userId;
  }

  private async assertBatchOpen(tx: Tx, batchId: number): Promise<void> {
    const [batch] = await tx
      .select({ status: storeReceivingBatches.status })
      .from(storeReceivingBatches)
      .where(eq(storeReceivingBatches.id, batchId))
      .for('share');
    if (batch?.status !== 'OPEN') {
      throw new AppError('STORE_RECEIVING_BATCH_STATUS', `batch ${batchId} is not open`, {
        status: batch?.status ?? 'NONE',
      });
    }
  }

  /**
   * The matched supplier's work, added to each person's day (ADR-0307): the sellers' lines (count,
   * base quantity, amount) and the organizer's corrections of them, and one matched supplier for
   * the organizer. Runs inside the approval, so a rerun after a deadlock adds once.
   */
  private async recordStaffDayInTx(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    lines: readonly LineRow[],
  ): Promise<void> {
    const day = businessDate();
    interface Work {
      linesMatched: number;
      qtyMatched: Decimal;
      amountMatched: Decimal;
      linesCorrected: number;
      corrections: number;
      suppliersMatched: number;
    }
    const work = new Map<number, Work>();
    const of = (userId: number): Work => {
      let entry = work.get(userId);
      if (!entry) {
        entry = {
          linesMatched: 0,
          qtyMatched: new Decimal(0),
          amountMatched: new Decimal(0),
          linesCorrected: 0,
          corrections: 0,
          suppliersMatched: 0,
        };
        work.set(userId, entry);
      }
      return entry;
    };
    for (const line of lines) {
      if (line.enteredBy === null) continue;
      const entry = of(line.enteredBy);
      entry.linesMatched += 1;
      entry.qtyMatched = entry.qtyMatched.plus(line.qtyBase);
      entry.amountMatched = entry.amountMatched.plus(line.amount);
    }
    const corrected = await tx
      .select({
        enteredBy: storeReceivingLineCorrections.enteredBy,
        corrections: sql<number>`count(*)::int`,
        lines: sql<number>`count(DISTINCT ${storeReceivingLineCorrections.lineId})::int`,
      })
      .from(storeReceivingLineCorrections)
      .where(eq(storeReceivingLineCorrections.receivingId, id))
      .groupBy(storeReceivingLineCorrections.enteredBy);
    for (const row of corrected) {
      if (row.enteredBy === null) continue;
      const entry = of(row.enteredBy);
      entry.linesCorrected += row.lines;
      entry.corrections += row.corrections;
    }
    const approver = actorUserId(ctx);
    if (approver !== null) of(approver).suppliersMatched += 1;
    for (const userId of [...work.keys()].sort((a, b) => a - b)) {
      const entry = of(userId);
      await tx
        .insert(storeReceivingStaffDaily)
        .values({ userId, workDate: day, ...entry })
        .onConflictDoUpdate({
          target: [storeReceivingStaffDaily.userId, storeReceivingStaffDaily.workDate],
          set: {
            linesMatched: sql`${storeReceivingStaffDaily.linesMatched} + ${entry.linesMatched}`,
            qtyMatched: sql`${storeReceivingStaffDaily.qtyMatched} + ${entry.qtyMatched.toFixed()}`,
            amountMatched: sql`${storeReceivingStaffDaily.amountMatched} + ${entry.amountMatched.toFixed(2)}`,
            linesCorrected: sql`${storeReceivingStaffDaily.linesCorrected} + ${entry.linesCorrected}`,
            corrections: sql`${storeReceivingStaffDaily.corrections} + ${entry.corrections}`,
            suppliersMatched: sql`${storeReceivingStaffDaily.suppliersMatched} + ${entry.suppliersMatched}`,
            updatedAt: sql`now()`,
          },
        });
    }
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
      (
        await this.suppliers.getMany(
          [...new Set(rows.flatMap((row) => (row.supplierId === null ? [] : [row.supplierId])))],
          executor,
        )
      ).map((supplier) => [supplier.id, supplier.name]),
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
        supplierName: row.supplierId === null ? '' : (suppliers.get(row.supplierId) ?? ''),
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
        batchId: row.batchId,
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
    const enteredNames = await this.userNames.namesOf(
      [...new Set(lines.flatMap((line) => (line.enteredBy === null ? [] : [line.enteredBy])))],
      executor,
    );
    // The seller's own quantity, before the organizer first changed it («10 → 12»).
    const qtyBefore = new Map<number, Decimal>();
    for (const fix of await executor
      .select({
        lineId: storeReceivingLineCorrections.lineId,
        beforeQty: storeReceivingLineCorrections.beforeQty,
        afterQty: storeReceivingLineCorrections.afterQty,
      })
      .from(storeReceivingLineCorrections)
      .where(
        and(
          eq(storeReceivingLineCorrections.receivingId, row.id),
          eq(storeReceivingLineCorrections.kind, 'CHANGE'),
        ),
      )
      .orderBy(storeReceivingLineCorrections.id)) {
      if (fix.afterQty !== null && !fix.beforeQty.eq(fix.afterQty) && !qtyBefore.has(fix.lineId)) {
        qtyBefore.set(fix.lineId, fix.beforeQty);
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
        enteredById: line.enteredBy,
        enteredByName: line.enteredBy === null ? null : (enteredNames.get(line.enteredBy) ?? null),
        correctionCount: line.correctionCount,
        enteredAt: line.createdAt,
        qtyBefore: qtyBefore.get(line.id) ?? null,
        deletionAsksReason: ctx !== null && this.isCorrection(ctx, line),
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

/** A line's quantity is above zero and its price a non-negative amount in tugrik and möngö. */
export function checkLineInput(input: StoreReceivingLineInput): void {
  if (!input.qty.gt(0)) throw invalid('qty', 'positive', 'the quantity must be above zero');
  if (input.unitPrice.isNegative() || input.unitPrice.decimalPlaces() > 2) {
    throw invalid('unitPrice', 'money', 'a non-negative amount with at most two decimals');
  }
}
