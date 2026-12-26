import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type { StoreReceivingBatchStatus } from '@tugeel/shared/inventory';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  type SQL,
  sql,
} from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import {
  actorUserId,
  type AuthContext,
  AuditService,
  OrgService,
  UserNamesService,
} from '../../identity';
import { CatalogService, UnitConversionService } from '../../catalog';
import { ProductSuppliersService, SuppliersService } from '../../partners';
import {
  goodsReceipts,
  storeReceivingBatches,
  storeReceivingLineCorrections,
  storeReceivingLines,
  storeReceivingStaffDaily,
  storeReceivings,
} from '../schema';
import {
  checkLineInput,
  correctionReceivingId,
  MAX_STORE_RECEIVING_LINES,
  type StoreReceivingLineInput,
  StoreReceivingsService,
} from './store-receivings.service';
import { StoreReceivingHallsService } from './store-receiving-halls.service';
import { optionalText } from './support';

const MANAGE = 'inventory.store_receivings.manage';
const APPROVE = 'inventory.store_receivings.approve';
const PRICE_ALERTS = 'inventory.store_receivings.price_alerts';
const COSTS = 'inventory.costs.manage';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

type BatchRow = typeof storeReceivingBatches.$inferSelect;

export interface StoreReceivingBatchInput {
  warehouseId: number;
  /** YYYY-MM-DD, the Ulaanbaatar day of the deliveries. */
  businessDate: string;
  note?: string | null;
}

export interface StoreReceivingBatchSummary {
  id: number;
  warehouseId: number;
  warehouseName: string;
  businessDate: string;
  note: string | null;
  status: StoreReceivingBatchStatus;
  createdByName: string | null;
  createdAt: Date;
  closedAt: Date | null;
  /** When it went into the archive (ADR-0403); null: in the everyday list. */
  archivedAt: Date | null;
  /** Delivery notes with goods or matched (not cancelled). */
  supplierCount: number;
  /** Of them matched («Тулгасан»). */
  matchedCount: number;
  lineCount: number;
  totalAmount: Decimal;
}

export interface StoreReceivingBatchSupplier {
  /** The store receiving holding this supplier's goods. */
  receivingId: number;
  /** Null: the goods whose product has no main supplier yet (moved to one before matching). */
  supplierId: number | null;
  supplierName: string;
  status: 'OPEN' | 'SUBMITTED' | 'APPROVED' | 'CANCELLED';
  supplierDocNo: string | null;
  /** 1, 2, … among the supplier's notes of the day; null when it has only one (ADR-0403). */
  noteNo: number | null;
  lineCount: number;
  totalQtyBase: Decimal;
  totalAmount: Decimal;
  /** The sellers who entered its lines. */
  enteredByNames: string[];
  corrections: number;
  approvedAt: Date | null;
  approvedByName: string | null;
  receiptId: number | null;
  receiptNumber: string | null;
}

/** A line of the day, for the seller's scan screen: what is already entered for a product. */
export interface StoreReceivingBatchLine {
  receivingId: number;
  lineId: number;
  productId: number;
  productUnitId: number;
  unitName: string;
  enteredQty: Decimal;
  unitPrice: Decimal;
}

export interface StoreReceivingBatchDetail extends StoreReceivingBatchSummary {
  suppliers: StoreReceivingBatchSupplier[];
  /** The OPEN suppliers' lines (ADR-0307 as amended 2026-12-09). */
  lines: StoreReceivingBatchLine[];
}

/** Where a scanned line went: the supplier its product belongs to, or none yet. */
export interface StoreReceivingBatchScan {
  receivingId: number;
  supplierId: number | null;
  supplierName: string;
}

/** Where checked lines go (ADR-0403): a note that is there, or a new one. */
export interface StoreReceivingLinesMove {
  lineIds: readonly number[];
  /** An OPEN note of this day or of another open one. */
  toReceivingId?: number;
  /** Without `toReceivingId`: the open day of the new note; this day when absent. */
  toBatchId?: number;
  /** The new note's supplier; the lines' own when absent. */
  supplierId?: number;
  supplierDocNo?: string | null;
}

/** Where whole notes go: an open day, or one opened for them. */
export interface StoreReceivingNotesMove {
  receivingIds: readonly number[];
  toBatchId?: number;
  newBatch?: StoreReceivingBatchInput;
}

export interface StoreReceivingBatchQuery {
  status?: StoreReceivingBatchStatus;
  /** Only the archive; without it the everyday list, which leaves the archived days out. */
  archived?: boolean;
  warehouseId?: number;
  cursor?: string;
  limit?: number;
}

export interface StoreReceivingStaffStat {
  userId: number;
  name: string;
  linesMatched: number;
  qtyMatched: Decimal;
  amountMatched: Decimal;
  linesCorrected: number;
  corrections: number;
  suppliersMatched: number;
  /** Matched lines whose quantity the organizer changed: the seller's errors (owner 2026-12-13). */
  qtyErrors: number;
}

/** One person's work inside a day (owner 2026-12-13), matched or not yet. */
export interface StoreReceivingDayStaff {
  userId: number;
  name: string;
  lines: number;
  qtyBase: Decimal;
  amount: Decimal;
  linesMatched: number;
  /** Lines whose quantity the organizer changed after this person set it: their errors. */
  qtyErrors: number;
  qtyErrorsMatched: number;
  /** Lines of theirs the organizer removed. */
  removed: number;
  /** Lines whose price the organizer changed. */
  priceFixes: number;
  suppliers: number;
  firstAt: Date | null;
  lastAt: Date | null;
}

export interface StoreReceivingDayCorrection {
  id: number;
  userId: number;
  kind: 'CHANGE' | 'DELETE';
  productSku: string;
  productName: string;
  supplierName: string;
  beforeQty: Decimal;
  afterQty: Decimal | null;
  beforeUnitPrice: Decimal;
  afterUnitPrice: Decimal | null;
  correctedByName: string | null;
  at: Date;
}

export interface StoreReceivingDayWork {
  staff: StoreReceivingDayStaff[];
  corrections: StoreReceivingDayCorrection[];
}

export interface StoreReceivingStats {
  month: string;
  staff: StoreReceivingStaffStat[];
  days: { date: string; linesMatched: number; corrections: number; amountMatched: Decimal }[];
}

/**
 * The day's store receiving (ADR-0307): the floor organizer opens a batch for a day and a
 * supermarket place; sellers pick a supplier inside it and enter its goods (each supplier one
 * store receiving, ADR-0272's lines); the organizer matches each supplier against its delivery note
 * (`StoreReceivingsService.approve`), which posts its receipt, and closes the batch. The month's
 * work per person comes from `store_receiving_staff_daily`, kept for a later KPI system.
 */
@Injectable()
export class StoreReceivingBatchesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly org: OrgService,
    private readonly halls: StoreReceivingHallsService,
    private readonly suppliers: SuppliersService,
    private readonly userNames: UserNamesService,
    private readonly units: UnitConversionService,
    private readonly catalog: CatalogService,
    private readonly productSuppliers: ProductSuppliersService,
    private readonly receivings: StoreReceivingsService,
  ) {}

  async list(
    ctx: AuthContext,
    query: StoreReceivingBatchQuery,
  ): Promise<{ data: StoreReceivingBatchSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [];
    const visible = await this.halls.visible(ctx);
    if (visible !== null) {
      if (visible.length === 0) return { data: [], nextCursor: null };
      filters.push(inArray(storeReceivingBatches.warehouseId, visible));
    }
    if (query.status) filters.push(eq(storeReceivingBatches.status, query.status));
    filters.push(
      query.archived
        ? isNotNull(storeReceivingBatches.archivedAt)
        : isNull(storeReceivingBatches.archivedAt),
    );
    if (query.warehouseId) filters.push(eq(storeReceivingBatches.warehouseId, query.warehouseId));
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(lt(storeReceivingBatches.id, after.id));
    const rows = await this.db
      .select()
      .from(storeReceivingBatches)
      .where(and(...filters))
      .orderBy(desc(storeReceivingBatches.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    return { data: await this.summaries(this.db, page.data), nextCursor: page.nextCursor };
  }

  async get(
    ctx: AuthContext,
    id: number,
    executor: Db | Tx = this.db,
  ): Promise<StoreReceivingBatchDetail> {
    const row = await this.row(executor, id);
    await this.assertVisible(ctx, row);
    const [summary] = await this.summaries(executor, [row]);
    if (!summary) throw notFound('store receiving batch', id);
    return {
      ...summary,
      suppliers: await this.suppliersOf(executor, id),
      lines: await this.linesOf(executor, id),
    };
  }

  async create(
    ctx: AuthContext,
    input: StoreReceivingBatchInput,
  ): Promise<StoreReceivingBatchDetail> {
    this.assertMayApprove(ctx);
    return inTransaction(this.db, async (tx) => {
      const row = await this.createInTx(tx, ctx, input);
      return this.get(ctx, row.id, tx);
    });
  }

  private async createInTx(
    tx: Tx,
    ctx: AuthContext,
    input: StoreReceivingBatchInput,
  ): Promise<BatchRow> {
    if (!DAY.test(input.businessDate)) {
      throw invalid('businessDate', 'date', 'a day as YYYY-MM-DD');
    }
    const note = optionalText(input.note) ?? null;
    if (note !== null && note.length > 500)
      throw invalid('note', 'tooLong', 'at most 500 characters');
    const warehouse = await this.org.getWarehouse(input.warehouseId, tx);
    if (warehouse.kind !== 'STORE' || warehouse.status !== 'ACTIVE') {
      throw invalid('warehouseId', 'store', 'goods are received here only into a store warehouse');
    }
    await this.halls.assertMayEnter(ctx, input.warehouseId, tx);
    const [row] = await tx
      .insert(storeReceivingBatches)
      .values({
        warehouseId: input.warehouseId,
        businessDate: input.businessDate,
        note,
        createdBy: actorUserId(ctx),
      })
      .returning();
    if (!row) throw new Error('store receiving batch insert returned no row');
    await this.audit.record(tx, ctx, {
      action: 'CREATE',
      entity: 'store_receiving_batches',
      entityId: row.id,
      after: row,
    });
    return row;
  }

  /**
   * A seller (or the organizer) starts or joins a supplier inside an OPEN batch: its OPEN store
   * receiving, made the first time. Two sellers choosing the same supplier at once land in one.
   * `separate` (the organizer, ADR-0403): one more delivery note of the supplier beside the others.
   */
  async openSupplier(
    ctx: AuthContext,
    id: number,
    supplierId: number,
    options: { separate?: boolean; supplierDocNo?: string | null } = {},
  ): Promise<{ receivingId: number }> {
    if (options.separate) this.assertMayApprove(ctx);
    else this.assertMayEnter(ctx);
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      await this.halls.assertMayEnter(ctx, batch.warehouseId, tx);
      assertOpen(batch);
      const receivingId = options.separate
        ? await this.newReceiving(tx, ctx, batch, supplierId, docNoOf(options.supplierDocNo))
        : await this.receivingFor(tx, ctx, batch, supplierId);
      await this.touch(tx, id);
      return { receivingId };
    });
  }

  /**
   * The OPEN receiving of a supplier (null: the goods without one) in a locked, open batch, made
   * the first time; two sellers on the same supplier land in one (the batch row is locked). Of a
   * supplier's several notes (ADR-0403) it is the oldest that holds goods.
   */
  private async receivingFor(
    tx: Tx,
    ctx: AuthContext,
    batch: BatchRow,
    supplierId: number | null,
  ): Promise<number> {
    const [existing] = await tx
      .select({ id: storeReceivings.id })
      .from(storeReceivings)
      .where(
        and(
          eq(storeReceivings.batchId, batch.id),
          supplierId === null
            ? isNull(storeReceivings.supplierId)
            : eq(storeReceivings.supplierId, supplierId),
          eq(storeReceivings.status, 'OPEN'),
        ),
      )
      .orderBy(
        sql`EXISTS (SELECT 1 FROM store_receiving_lines held
                     WHERE held.receiving_id = ${storeReceivings.id}) DESC`,
        storeReceivings.id,
      )
      .limit(1);
    if (existing) return existing.id;
    return this.newReceiving(tx, ctx, batch, supplierId, null);
  }

  private async newReceiving(
    tx: Tx,
    ctx: AuthContext,
    batch: BatchRow,
    supplierId: number | null,
    supplierDocNo: string | null,
  ): Promise<number> {
    if (supplierId !== null) await this.suppliers.assertActive(tx, supplierId);
    const [row] = await tx
      .insert(storeReceivings)
      .values({
        warehouseId: batch.warehouseId,
        supplierId,
        supplierDocNo,
        batchId: batch.id,
        note: batch.note,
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
    return row.id;
  }

  private assertMayEnter(ctx: AuthContext): void {
    if (!ctx.permissions.has(MANAGE) && !ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'store receivings are the sellers’ and organizers’', {
        permission: MANAGE,
      });
    }
  }

  /** The OPEN suppliers' lines with their unit's name. */
  private async linesOf(executor: Db | Tx, batchId: number): Promise<StoreReceivingBatchLine[]> {
    const rows = await executor
      .select({
        receivingId: storeReceivingLines.receivingId,
        lineId: storeReceivingLines.id,
        productId: storeReceivingLines.productId,
        productUnitId: storeReceivingLines.productUnitId,
        enteredQty: storeReceivingLines.enteredQty,
        unitPrice: storeReceivingLines.unitPrice,
      })
      .from(storeReceivingLines)
      .innerJoin(storeReceivings, eq(storeReceivings.id, storeReceivingLines.receivingId))
      .where(and(eq(storeReceivings.batchId, batchId), eq(storeReceivings.status, 'OPEN')))
      .orderBy(storeReceivingLines.id);
    const units = await this.units.describe(
      [...new Set(rows.map((row) => row.productUnitId))],
      executor,
    );
    return rows.map((row) => ({ ...row, unitName: units.get(row.productUnitId)?.uomName ?? '' }));
  }

  /**
   * The seller scans a product straight into the day (owner 2026-12-09): the line goes to the
   * supplier the product was already put under in this day, else to its main (active) supplier,
   * else to the day's «Нийлүүлэгч тодорхойгүй» goods; that supplier's receiving is made the first
   * time. The line itself is `StoreReceivingsService.putLineInTx` (one line per product).
   */
  async scanLine(
    ctx: AuthContext,
    id: number,
    input: StoreReceivingLineInput,
  ): Promise<StoreReceivingBatchScan> {
    this.assertMayEnter(ctx);
    checkLineInput(input);
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      await this.halls.assertMayEnter(ctx, batch.warehouseId, tx);
      assertOpen(batch);
      const { productId } = await this.units.toBase(input.productUnitId, input.qty, tx);
      const [already] = await tx
        .select({ receivingId: storeReceivings.id, supplierId: storeReceivings.supplierId })
        .from(storeReceivingLines)
        .innerJoin(storeReceivings, eq(storeReceivings.id, storeReceivingLines.receivingId))
        .where(
          and(
            eq(storeReceivings.batchId, id),
            eq(storeReceivings.status, 'OPEN'),
            eq(storeReceivingLines.productId, productId),
          ),
        )
        // The same product on two notes: the first line, the one the scan screen shows.
        .orderBy(storeReceivingLines.id)
        .limit(1);
      let supplierId: number | null;
      let receivingId: number;
      if (already) {
        supplierId = already.supplierId;
        receivingId = already.receivingId;
      } else {
        const links = await this.productSuppliers.ofProductIds([productId], tx);
        const main = links.find((link) => link.isMain && link.supplier.status === 'ACTIVE');
        supplierId = main?.supplier.id ?? null;
        receivingId = await this.receivingFor(tx, ctx, batch, supplierId);
      }
      await this.receivings.putLineInTx(tx, ctx, receivingId, input);
      await this.touch(tx, id);
      const supplierName =
        supplierId === null
          ? ''
          : ((await this.suppliers.getMany([supplierId], tx))[0]?.name ?? '');
      return { receivingId, supplierId, supplierName };
    });
  }

  /**
   * Moves a line of an OPEN supplier of the day to another supplier (a product that had none, or
   * was grouped under the wrong one). A product with no supplier at all is linked to the chosen one,
   * which becomes its main supplier, so its next delivery groups by itself; a product that has
   * other suppliers gets the chosen one as one more (owner 2026-12-13), its main one unchanged.
   */
  async moveLine(
    ctx: AuthContext,
    id: number,
    lineId: number,
    supplierId: number,
  ): Promise<StoreReceivingBatchScan> {
    this.assertMayEnter(ctx);
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      await this.halls.assertMayEnter(ctx, batch.warehouseId, tx);
      assertOpen(batch);
      const [line] = await tx
        .select({
          id: storeReceivingLines.id,
          productId: storeReceivingLines.productId,
          receivingId: storeReceivingLines.receivingId,
          fromSupplierId: storeReceivings.supplierId,
        })
        .from(storeReceivingLines)
        .innerJoin(storeReceivings, eq(storeReceivings.id, storeReceivingLines.receivingId))
        .where(
          and(
            eq(storeReceivingLines.id, lineId),
            eq(storeReceivings.batchId, id),
            eq(storeReceivings.status, 'OPEN'),
          ),
        )
        .for('update');
      if (!line) throw notFound('store receiving line', lineId);
      await this.suppliers.assertActive(tx, supplierId);
      const supplierName = (await this.suppliers.getMany([supplierId], tx))[0]?.name ?? '';
      if (line.fromSupplierId === supplierId) {
        return { receivingId: line.receivingId, supplierId, supplierName };
      }
      const receivingId = await this.receivingFor(tx, ctx, batch, supplierId);
      const [taken] = await tx
        .select({ id: storeReceivingLines.id })
        .from(storeReceivingLines)
        .where(
          and(
            eq(storeReceivingLines.receivingId, receivingId),
            eq(storeReceivingLines.productId, line.productId),
          ),
        );
      if (taken)
        throw invalid('supplierId', 'productTaken', 'the supplier already has this product');
      await tx
        .update(storeReceivingLines)
        .set({ receivingId, updatedAt: sql`now()` })
        .where(eq(storeReceivingLines.id, line.id));
      await tx
        .update(storeReceivings)
        .set({ updatedAt: sql`now()` })
        .where(inArray(storeReceivings.id, [line.receivingId, receivingId]));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'store_receiving_lines',
        entityId: line.id,
        before: { receivingId: line.receivingId, supplierId: line.fromSupplierId },
        after: { receivingId, supplierId },
      });
      const links = await this.productSuppliers.ofProductIds([line.productId], tx);
      if (!links.some((link) => link.supplier.id === supplierId)) {
        await this.productSuppliers.linkInTx(tx, ctx, line.productId, supplierId);
      }
      await this.touch(tx, id);
      return { receivingId, supplierId, supplierName };
    });
  }

  /**
   * The organizer moves checked lines of one note at once (owner 2026-12-26, ADR-0403): to a note
   * that is there, or to a new note of the same or another supplier, in this open day or another
   * one. A supplier's goods are split over its delivery notes this way. All of them move or none:
   * a product already on the chosen note is refused by name.
   */
  async moveLines(
    ctx: AuthContext,
    id: number,
    input: StoreReceivingLinesMove,
  ): Promise<{ batchId: number; receivingId: number }> {
    this.assertMayApprove(ctx);
    const lineIds = [...new Set(input.lineIds)];
    if (lineIds.length === 0) throw invalid('lineIds', 'empty', 'choose at least one line');
    return inTransaction(this.db, async (tx) => {
      let toBatchId = input.toBatchId ?? id;
      if (input.toReceivingId !== undefined) {
        const [target] = await tx
          .select({ batchId: storeReceivings.batchId })
          .from(storeReceivings)
          .where(eq(storeReceivings.id, input.toReceivingId));
        if (!target || target.batchId === null) {
          throw notFound('store receiving', input.toReceivingId);
        }
        toBatchId = target.batchId;
      }
      const batches = await this.lockOpen(tx, ctx, [id, toBatchId]);
      const toBatch = batches.get(toBatchId);
      if (!toBatch) throw notFound('store receiving batch', toBatchId);
      const lines = await tx
        .select({
          id: storeReceivingLines.id,
          productId: storeReceivingLines.productId,
          receivingId: storeReceivingLines.receivingId,
          supplierId: storeReceivings.supplierId,
        })
        .from(storeReceivingLines)
        .innerJoin(storeReceivings, eq(storeReceivings.id, storeReceivingLines.receivingId))
        .where(
          and(
            inArray(storeReceivingLines.id, lineIds),
            eq(storeReceivings.batchId, id),
            eq(storeReceivings.status, 'OPEN'),
          ),
        )
        .orderBy(storeReceivings.id, storeReceivingLines.id)
        .for('update');
      if (lines.length !== lineIds.length) throw notFound('store receiving line', lineIds[0] ?? 0);
      const source = lines[0];
      if (!source || lines.some((line) => line.receivingId !== source.receivingId)) {
        throw invalid('lineIds', 'oneNote', 'lines of one delivery note');
      }

      let supplierId: number | null;
      let receivingId: number;
      if (input.toReceivingId !== undefined) {
        const [target] = await tx
          .select()
          .from(storeReceivings)
          .where(eq(storeReceivings.id, input.toReceivingId))
          .for('update');
        if (target?.status !== 'OPEN' || target.batchId !== toBatchId) {
          throw new AppError('STORE_RECEIVING_STATUS', `receiving ${input.toReceivingId} moved`, {
            status: target?.status ?? 'NONE',
          });
        }
        if (target.id === source.receivingId) {
          throw invalid('toReceivingId', 'sameNote', 'the lines are on this note already');
        }
        supplierId = target.supplierId;
        receivingId = target.id;
      } else {
        supplierId = input.supplierId ?? source.supplierId;
        if (supplierId === null) {
          throw invalid('supplierId', 'required', 'a new delivery note has a supplier');
        }
        receivingId = await this.newReceiving(
          tx,
          ctx,
          toBatch,
          supplierId,
          docNoOf(input.supplierDocNo),
        );
      }
      await this.putLinesInto(tx, ctx, receivingId, lines);
      if (supplierId !== null && supplierId !== source.supplierId) {
        const linked = await this.productSuppliers.ofProductIds(
          lines.map((line) => line.productId),
          tx,
        );
        for (const { productId } of lines) {
          if (
            !linked.some((link) => link.productId === productId && link.supplier.id === supplierId)
          ) {
            await this.productSuppliers.linkInTx(tx, ctx, productId, supplierId);
          }
        }
      }
      await this.touch(tx, id);
      if (toBatchId !== id) await this.touch(tx, toBatchId);
      return { batchId: toBatchId, receivingId };
    });
  }

  /**
   * The organizer moves whole OPEN notes to another open day, or to one opened for them (owner
   * 2026-12-26, ADR-0403): goods received under the wrong hall go to their own. A note takes the
   * place of the day it comes to; a matched one stays, its goods are booked. The goods without a
   * supplier join those of the other day.
   */
  async moveNotes(
    ctx: AuthContext,
    id: number,
    input: StoreReceivingNotesMove,
  ): Promise<{ batchId: number }> {
    this.assertMayApprove(ctx);
    const receivingIds = [...new Set(input.receivingIds)];
    if (receivingIds.length === 0) throw invalid('receivingIds', 'empty', 'choose a supplier');
    if ((input.toBatchId === undefined) === (input.newBatch === undefined)) {
      throw invalid('toBatchId', 'oneTarget', 'an open day or a new one');
    }
    if (input.toBatchId === id) throw invalid('toBatchId', 'sameDay', 'another day');
    return inTransaction(this.db, async (tx) => {
      const batches = await this.lockOpen(
        tx,
        ctx,
        input.toBatchId === undefined ? [id] : [id, input.toBatchId],
      );
      const from = batches.get(id);
      const target = input.newBatch
        ? await this.createInTx(tx, ctx, input.newBatch)
        : batches.get(input.toBatchId ?? 0);
      if (!from || !target) throw notFound('store receiving batch', id);
      const notes = await tx
        .select()
        .from(storeReceivings)
        .where(and(inArray(storeReceivings.id, receivingIds), eq(storeReceivings.batchId, id)))
        .orderBy(storeReceivings.id)
        .for('update');
      if (notes.length !== receivingIds.length) {
        throw notFound('store receiving', receivingIds[0] ?? 0);
      }
      const done = notes.find((note) => note.status !== 'OPEN');
      if (done) {
        throw new AppError('STORE_RECEIVING_STATUS', `receiving ${done.id} is ${done.status}`, {
          status: done.status,
        });
      }
      for (const note of notes) {
        if (note.supplierId === null) {
          const [waiting] = await tx
            .select({ id: storeReceivings.id })
            .from(storeReceivings)
            .where(
              and(
                eq(storeReceivings.batchId, target.id),
                isNull(storeReceivings.supplierId),
                eq(storeReceivings.status, 'OPEN'),
              ),
            );
          if (waiting) {
            const lines = await tx
              .select({
                id: storeReceivingLines.id,
                productId: storeReceivingLines.productId,
                receivingId: storeReceivingLines.receivingId,
              })
              .from(storeReceivingLines)
              .where(eq(storeReceivingLines.receivingId, note.id));
            await this.putLinesInto(tx, ctx, waiting.id, lines);
            await this.cancelChildren(tx, ctx, [note.id]);
            continue;
          }
        }
        const after = {
          batchId: target.id,
          warehouseId: target.warehouseId,
          // The day's own remark was copied onto the note; the new day's takes its place.
          note: note.note === from.note ? target.note : note.note,
        };
        await tx
          .update(storeReceivings)
          .set({ ...after, updatedAt: sql`now()` })
          .where(eq(storeReceivings.id, note.id));
        await this.audit.record(tx, ctx, {
          action: 'UPDATE',
          entity: 'store_receivings',
          entityId: note.id,
          before: { batchId: note.batchId, warehouseId: note.warehouseId, note: note.note },
          after,
        });
      }
      await this.touch(tx, id);
      await this.touch(tx, target.id);
      return { batchId: target.id };
    });
  }

  /** Puts lines on another OPEN note (locked by the caller); refuses a product it already has. */
  private async putLinesInto(
    tx: Tx,
    ctx: AuthContext,
    receivingId: number,
    lines: readonly { id: number; productId: number; receivingId: number }[],
  ): Promise<void> {
    if (lines.length === 0) return;
    const held = new Set(
      (
        await tx
          .select({ productId: storeReceivingLines.productId })
          .from(storeReceivingLines)
          .where(eq(storeReceivingLines.receivingId, receivingId))
      ).map((row) => row.productId),
    );
    const taken = lines.filter((line) => held.has(line.productId));
    if (taken.length > 0) {
      const names = (
        await this.catalog.getMany(
          taken.map((line) => line.productId),
          tx,
        )
      ).map((product) => product.name);
      throw new AppError(
        'STORE_RECEIVING_PRODUCT_TAKEN',
        `receiving ${receivingId} already has ${taken.length} of the products`,
        { products: names.slice(0, 5).join(', '), count: taken.length },
      );
    }
    if (held.size + lines.length > MAX_STORE_RECEIVING_LINES) {
      throw invalid('lines', 'tooMany', `at most ${MAX_STORE_RECEIVING_LINES} products`);
    }
    await tx
      .update(storeReceivingLines)
      .set({ receivingId, updatedAt: sql`now()` })
      .where(
        inArray(
          storeReceivingLines.id,
          lines.map((line) => line.id),
        ),
      );
    const sources = [...new Set(lines.map((line) => line.receivingId))];
    await tx
      .update(storeReceivings)
      .set({ updatedAt: sql`now()` })
      .where(inArray(storeReceivings.id, [...sources, receivingId]));
    await this.audit.record(tx, ctx, {
      action: 'UPDATE',
      entity: 'store_receivings',
      entityId: receivingId,
      before: { lineIds: lines.map((line) => line.id), receivingIds: sources },
      after: { lineIds: lines.map((line) => line.id), receivingId },
    });
  }

  /** Locks open days in id order, so two moves between the same days never wait for each other. */
  private async lockOpen(
    tx: Tx,
    ctx: AuthContext,
    ids: readonly number[],
  ): Promise<Map<number, BatchRow>> {
    const locked = new Map<number, BatchRow>();
    for (const id of [...new Set(ids)].sort((a, b) => a - b)) {
      const batch = await this.lock(tx, id);
      await this.halls.assertMayEnter(ctx, batch.warehouseId, tx);
      assertOpen(batch);
      locked.set(id, batch);
    }
    return locked;
  }

  /** Puts a finished day into the archive, or back into the everyday list (ADR-0403). */
  async setArchived(
    ctx: AuthContext,
    id: number,
    archived: boolean,
  ): Promise<StoreReceivingBatchDetail> {
    this.assertMayApprove(ctx);
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      await this.halls.assertMayEnter(ctx, batch.warehouseId, tx);
      if (batch.status === 'OPEN') {
        throw new AppError('STORE_RECEIVING_ARCHIVE_OPEN', `batch ${id} is still open`);
      }
      if ((batch.archivedAt !== null) !== archived) {
        await tx
          .update(storeReceivingBatches)
          .set({
            archivedAt: archived ? sql`now()` : null,
            archivedBy: archived ? actorUserId(ctx) : null,
            updatedAt: sql`now()`,
          })
          .where(eq(storeReceivingBatches.id, id));
        await this.audit.record(tx, ctx, {
          action: archived ? 'ARCHIVE' : 'UNARCHIVE',
          entity: 'store_receiving_batches',
          entityId: id,
        });
      }
      return this.get(ctx, id, tx);
    });
  }

  /**
   * OPEN → CLOSED: every supplier with goods is matched; suppliers left empty are cancelled.
   */
  async close(ctx: AuthContext, id: number): Promise<StoreReceivingBatchDetail> {
    this.assertMayApprove(ctx);
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      await this.halls.assertMayEnter(ctx, batch.warehouseId, tx);
      assertOpen(batch);
      const open = await this.openChildren(tx, id);
      if (open.some((child) => child.lines > 0)) {
        throw new AppError(
          'STORE_RECEIVING_BATCH_OPEN_SUPPLIERS',
          `batch ${id} has open suppliers`,
          {
            count: open.filter((child) => child.lines > 0).length,
          },
        );
      }
      await this.cancelChildren(
        tx,
        ctx,
        open.map((child) => child.id),
      );
      await this.finish(tx, ctx, batch, 'CLOSED');
      return this.get(ctx, id, tx);
    });
  }

  /** OPEN → CANCELLED while nothing in it is matched; its open suppliers are cancelled with it. */
  async cancel(ctx: AuthContext, id: number): Promise<StoreReceivingBatchDetail> {
    this.assertMayApprove(ctx);
    return inTransaction(this.db, async (tx) => {
      const batch = await this.lock(tx, id);
      await this.halls.assertMayEnter(ctx, batch.warehouseId, tx);
      assertOpen(batch);
      const [matched] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(storeReceivings)
        .where(and(eq(storeReceivings.batchId, id), eq(storeReceivings.status, 'APPROVED')));
      if ((matched?.n ?? 0) > 0) {
        throw new AppError('STORE_RECEIVING_BATCH_STATUS', `batch ${id} has matched suppliers`, {
          status: 'MATCHED',
        });
      }
      const open = await this.openChildren(tx, id);
      await this.cancelChildren(
        tx,
        ctx,
        open.map((child) => child.id),
      );
      await this.finish(tx, ctx, batch, 'CANCELLED');
      return this.get(ctx, id, tx);
    });
  }

  /**
   * Each person's work inside one day (owner 2026-12-13), for the organizer: the lines that are
   * theirs (whoever set the quantity last), matched or not, and the organizer's corrections of
   * them. An error is a line whose quantity the organizer changed; a removed line and a changed
   * price are counted apart. The corrections themselves are listed, newest first.
   */
  async dayWork(ctx: AuthContext, id: number): Promise<StoreReceivingDayWork> {
    this.assertMayReadWork(ctx);
    const batch = await this.row(this.db, id);
    await this.assertVisible(ctx, batch);
    const inDay = and(
      eq(storeReceivings.batchId, id),
      sql`${storeReceivings.status} <> 'CANCELLED'`,
    );
    const lines = await this.db
      .select({
        userId: storeReceivingLines.enteredBy,
        lines: sql<number>`count(*)::int`,
        qtyBase: sql<string>`coalesce(sum(${storeReceivingLines.qtyBase}), 0)::text`,
        amount: sql<string>`coalesce(sum(${storeReceivingLines.amount}), 0)::text`,
        linesMatched: sql<number>`count(*) FILTER (WHERE ${storeReceivings.status} = 'APPROVED')::int`,
        suppliers: sql<number>`count(DISTINCT ${storeReceivings.id})::int`,
        firstAt: sql<Date | null>`min(${storeReceivingLines.createdAt})`,
        lastAt: sql<Date | null>`max(${storeReceivingLines.createdAt})`,
      })
      .from(storeReceivingLines)
      .innerJoin(storeReceivings, eq(storeReceivings.id, storeReceivingLines.receivingId))
      .where(inDay)
      .groupBy(storeReceivingLines.enteredBy);
    const fixes = await this.db
      .select({
        id: storeReceivingLineCorrections.id,
        userId: storeReceivingLineCorrections.enteredBy,
        correctedBy: storeReceivingLineCorrections.correctedBy,
        kind: storeReceivingLineCorrections.kind,
        lineId: storeReceivingLineCorrections.lineId,
        productId: storeReceivingLineCorrections.productId,
        beforeQty: storeReceivingLineCorrections.beforeQty,
        afterQty: storeReceivingLineCorrections.afterQty,
        beforeUnitPrice: storeReceivingLineCorrections.beforeUnitPrice,
        afterUnitPrice: storeReceivingLineCorrections.afterUnitPrice,
        at: storeReceivingLineCorrections.createdAt,
        supplierId: storeReceivings.supplierId,
        matched: sql<boolean>`${storeReceivings.status} = 'APPROVED'`,
      })
      .from(storeReceivingLineCorrections)
      .innerJoin(storeReceivings, eq(storeReceivings.id, correctionReceivingId))
      .where(inDay)
      .orderBy(desc(storeReceivingLineCorrections.id));

    interface Tally {
      qtyErrors: Set<number>;
      qtyErrorsMatched: Set<number>;
      priceFixes: Set<number>;
      removed: number;
    }
    const tallies = new Map<number, Tally>();
    const tallyOf = (userId: number): Tally => {
      let tally = tallies.get(userId);
      if (!tally) {
        tally = {
          qtyErrors: new Set(),
          qtyErrorsMatched: new Set(),
          priceFixes: new Set(),
          removed: 0,
        };
        tallies.set(userId, tally);
      }
      return tally;
    };
    for (const fix of fixes) {
      if (fix.userId === null) continue;
      const tally = tallyOf(fix.userId);
      if (fix.kind === 'DELETE') {
        tally.removed += 1;
        continue;
      }
      if (fix.afterQty !== null && !fix.beforeQty.eq(fix.afterQty)) {
        tally.qtyErrors.add(fix.lineId);
        if (fix.matched) tally.qtyErrorsMatched.add(fix.lineId);
      }
      if (fix.afterUnitPrice !== null && !fix.beforeUnitPrice.eq(fix.afterUnitPrice)) {
        tally.priceFixes.add(fix.lineId);
      }
    }

    const userIds = new Set<number>();
    for (const row of lines) if (row.userId !== null) userIds.add(row.userId);
    for (const fix of fixes) {
      if (fix.userId !== null) userIds.add(fix.userId);
      if (fix.correctedBy !== null) userIds.add(fix.correctedBy);
    }
    const names = await this.userNames.namesOf([...userIds]);
    const products = new Map(
      (await this.catalog.getMany([...new Set(fixes.map((fix) => fix.productId))])).map(
        (product) => [product.id, product],
      ),
    );
    const supplierNames = new Map(
      (
        await this.suppliers.getMany([
          ...new Set(fixes.flatMap((fix) => (fix.supplierId === null ? [] : [fix.supplierId]))),
        ])
      ).map((supplier) => [supplier.id, supplier.name]),
    );
    const byUser = new Map(
      lines.flatMap((row) => (row.userId === null ? [] : [[row.userId, row]])),
    );
    const staff: StoreReceivingDayStaff[] = [...new Set([...byUser.keys(), ...tallies.keys()])]
      .map((userId) => {
        const row = byUser.get(userId);
        const tally = tallies.get(userId);
        return {
          userId,
          name: names.get(userId) ?? '',
          lines: row?.lines ?? 0,
          qtyBase: new Decimal(row?.qtyBase ?? 0),
          amount: new Decimal(row?.amount ?? 0),
          linesMatched: row?.linesMatched ?? 0,
          qtyErrors: tally?.qtyErrors.size ?? 0,
          qtyErrorsMatched: tally?.qtyErrorsMatched.size ?? 0,
          removed: tally?.removed ?? 0,
          priceFixes: tally?.priceFixes.size ?? 0,
          suppliers: row?.suppliers ?? 0,
          firstAt: row?.firstAt ? new Date(row.firstAt) : null,
          lastAt: row?.lastAt ? new Date(row.lastAt) : null,
        };
      })
      .sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name));
    return {
      staff,
      corrections: fixes.flatMap((fix) =>
        fix.userId === null
          ? []
          : [
              {
                id: fix.id,
                userId: fix.userId,
                kind: fix.kind,
                productSku: products.get(fix.productId)?.sku ?? '',
                productName: products.get(fix.productId)?.name ?? '',
                supplierName:
                  fix.supplierId === null ? '' : (supplierNames.get(fix.supplierId) ?? ''),
                beforeQty: fix.beforeQty,
                afterQty: fix.afterQty,
                beforeUnitPrice: fix.beforeUnitPrice,
                afterUnitPrice: fix.afterUnitPrice,
                correctedByName:
                  fix.correctedBy === null ? null : (names.get(fix.correctedBy) ?? null),
                at: fix.at,
              },
            ],
      ),
    };
  }

  private assertMayReadWork(ctx: AuthContext): void {
    if (
      !ctx.permissions.has(APPROVE) &&
      !ctx.permissions.has(PRICE_ALERTS) &&
      !ctx.permissions.has(COSTS)
    ) {
      throw new AppError('FORBIDDEN', 'the organizers read the receiving work', {
        permission: APPROVE,
      });
    }
  }

  /**
   * A month's work per person (ADR-0307) from the kept daily numbers: lines matched, their base
   * quantity and amount, lines the organizer corrected, and suppliers matched; and, read from the
   * corrections themselves, the matched lines whose quantity the organizer changed (the seller's
   * errors, owner 2026-12-13), by the Ulaanbaatar day of the match.
   */
  async stats(ctx: AuthContext, month: string): Promise<StoreReceivingStats> {
    if (!MONTH.test(month)) throw invalid('month', 'month', 'a month as YYYY-MM');
    this.assertMayReadWork(ctx);
    const from = `${month}-01`;
    const to = lastDayOf(month);
    const range = and(
      gte(storeReceivingStaffDaily.workDate, from),
      lte(storeReceivingStaffDaily.workDate, to),
    );
    const people = await this.db
      .select({
        userId: storeReceivingStaffDaily.userId,
        linesMatched: sql<number>`sum(${storeReceivingStaffDaily.linesMatched})::int`,
        qtyMatched: sql<string>`sum(${storeReceivingStaffDaily.qtyMatched})::text`,
        amountMatched: sql<string>`sum(${storeReceivingStaffDaily.amountMatched})::text`,
        linesCorrected: sql<number>`sum(${storeReceivingStaffDaily.linesCorrected})::int`,
        corrections: sql<number>`sum(${storeReceivingStaffDaily.corrections})::int`,
        suppliersMatched: sql<number>`sum(${storeReceivingStaffDaily.suppliersMatched})::int`,
      })
      .from(storeReceivingStaffDaily)
      .where(range)
      .groupBy(storeReceivingStaffDaily.userId);
    const days = await this.db
      .select({
        date: storeReceivingStaffDaily.workDate,
        linesMatched: sql<number>`sum(${storeReceivingStaffDaily.linesMatched})::int`,
        corrections: sql<number>`sum(${storeReceivingStaffDaily.corrections})::int`,
        amountMatched: sql<string>`sum(${storeReceivingStaffDaily.amountMatched})::text`,
      })
      .from(storeReceivingStaffDaily)
      .where(range)
      .groupBy(storeReceivingStaffDaily.workDate)
      .orderBy(storeReceivingStaffDaily.workDate);
    const matchDay = sql`(${storeReceivings.approvedAt} AT TIME ZONE 'Asia/Ulaanbaatar')::date`;
    const errors = new Map(
      (
        await this.db
          .select({
            userId: storeReceivingLineCorrections.enteredBy,
            lines: sql<number>`count(DISTINCT ${storeReceivingLineCorrections.lineId})::int`,
          })
          .from(storeReceivingLineCorrections)
          .innerJoin(storeReceivings, eq(storeReceivings.id, correctionReceivingId))
          .where(
            and(
              eq(storeReceivings.status, 'APPROVED'),
              eq(storeReceivingLineCorrections.kind, 'CHANGE'),
              sql`${storeReceivingLineCorrections.afterQty} <> ${storeReceivingLineCorrections.beforeQty}`,
              sql`${matchDay} >= ${from}::date AND ${matchDay} <= ${to}::date`,
            ),
          )
          .groupBy(storeReceivingLineCorrections.enteredBy)
      ).flatMap((row) => (row.userId === null ? [] : [[row.userId, row.lines] as const])),
    );
    const names = await this.userNames.namesOf(people.map((row) => row.userId));
    return {
      month,
      staff: people
        .map((row) => ({
          qtyErrors: errors.get(row.userId) ?? 0,
          userId: row.userId,
          name: names.get(row.userId) ?? '',
          linesMatched: row.linesMatched,
          qtyMatched: new Decimal(row.qtyMatched ?? 0),
          amountMatched: new Decimal(row.amountMatched ?? 0),
          linesCorrected: row.linesCorrected,
          corrections: row.corrections,
          suppliersMatched: row.suppliersMatched,
        }))
        .sort((a, b) => b.linesMatched - a.linesMatched || a.name.localeCompare(b.name)),
      days: days.map((row) => ({
        date: row.date,
        linesMatched: row.linesMatched,
        corrections: row.corrections,
        amountMatched: new Decimal(row.amountMatched ?? 0),
      })),
    };
  }

  // ------------------------------------------------------------------------------------------

  private async assertVisible(ctx: AuthContext, row: BatchRow): Promise<void> {
    if (ctx.permissions.has(PRICE_ALERTS) || ctx.permissions.has(COSTS)) return;
    if (!ctx.permissions.has(MANAGE) && !ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'store receivings are the sellers’ and organizers’', {
        permission: MANAGE,
      });
    }
    await this.halls.assertMayEnter(ctx, row.warehouseId);
  }

  private assertMayApprove(ctx: AuthContext): void {
    if (!ctx.permissions.has(APPROVE)) {
      throw new AppError('FORBIDDEN', 'only the floor organizer opens and closes a receiving', {
        permission: APPROVE,
      });
    }
  }

  private async row(executor: Db | Tx, id: number): Promise<BatchRow> {
    const [row] = await executor
      .select()
      .from(storeReceivingBatches)
      .where(eq(storeReceivingBatches.id, id));
    if (!row) throw notFound('store receiving batch', id);
    return row;
  }

  private async lock(tx: Tx, id: number): Promise<BatchRow> {
    const [row] = await tx
      .select()
      .from(storeReceivingBatches)
      .where(eq(storeReceivingBatches.id, id))
      .for('update');
    if (!row) throw notFound('store receiving batch', id);
    return row;
  }

  private async touch(tx: Tx, id: number): Promise<void> {
    await tx
      .update(storeReceivingBatches)
      .set({ updatedAt: sql`now()` })
      .where(eq(storeReceivingBatches.id, id));
  }

  private async openChildren(tx: Tx, id: number): Promise<{ id: number; lines: number }[]> {
    const children = await tx
      .select({ id: storeReceivings.id })
      .from(storeReceivings)
      .where(
        and(
          eq(storeReceivings.batchId, id),
          inArray(storeReceivings.status, ['OPEN', 'SUBMITTED']),
        ),
      )
      .orderBy(storeReceivings.id)
      .for('update');
    if (children.length === 0) return [];
    const counts = new Map(
      (
        await tx
          .select({ id: storeReceivingLines.receivingId, lines: sql<number>`count(*)::int` })
          .from(storeReceivingLines)
          .where(
            inArray(
              storeReceivingLines.receivingId,
              children.map((child) => child.id),
            ),
          )
          .groupBy(storeReceivingLines.receivingId)
      ).map((row) => [row.id, row.lines]),
    );
    return children.map((child) => ({ id: child.id, lines: counts.get(child.id) ?? 0 }));
  }

  private async cancelChildren(tx: Tx, ctx: AuthContext, ids: readonly number[]): Promise<void> {
    for (const childId of ids) {
      await tx
        .update(storeReceivings)
        .set({ status: 'CANCELLED', updatedAt: sql`now()` })
        .where(eq(storeReceivings.id, childId));
      await this.audit.record(tx, ctx, {
        action: 'CANCEL',
        entity: 'store_receivings',
        entityId: childId,
      });
    }
  }

  private async finish(
    tx: Tx,
    ctx: AuthContext,
    batch: BatchRow,
    status: 'CLOSED' | 'CANCELLED',
  ): Promise<void> {
    await tx
      .update(storeReceivingBatches)
      .set({ status, closedAt: sql`now()`, closedBy: actorUserId(ctx), updatedAt: sql`now()` })
      .where(eq(storeReceivingBatches.id, batch.id));
    await this.audit.record(tx, ctx, {
      action: status === 'CLOSED' ? 'CLOSE' : 'CANCEL',
      entity: 'store_receiving_batches',
      entityId: batch.id,
      before: batch,
    });
  }

  private async summaries(
    executor: Db | Tx,
    rows: readonly BatchRow[],
  ): Promise<StoreReceivingBatchSummary[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const totals = new Map(
      (
        await executor
          .select({
            batchId: storeReceivings.batchId,
            suppliers: sql<number>`count(DISTINCT ${storeReceivings.id})
              FILTER (WHERE ${storeReceivings.status} NOT IN ('OPEN', 'CANCELLED')
                         OR (${storeReceivings.status} = 'OPEN'
                             AND ${storeReceivingLines.id} IS NOT NULL))::int`,
            matched: sql<number>`count(DISTINCT ${storeReceivings.id})
              FILTER (WHERE ${storeReceivings.status} = 'APPROVED')::int`,
            lines: sql<number>`count(${storeReceivingLines.id})
              FILTER (WHERE ${storeReceivings.status} <> 'CANCELLED')::int`,
            amount: sql<string>`coalesce(sum(${storeReceivingLines.amount})
              FILTER (WHERE ${storeReceivings.status} <> 'CANCELLED'), 0)::text`,
          })
          .from(storeReceivings)
          .leftJoin(storeReceivingLines, eq(storeReceivingLines.receivingId, storeReceivings.id))
          .where(inArray(storeReceivings.batchId, ids))
          .groupBy(storeReceivings.batchId)
      ).map((row) => [row.batchId, row]),
    );
    const warehouseNames = new Map<number, string>();
    for (const warehouseId of new Set(rows.map((row) => row.warehouseId))) {
      warehouseNames.set(warehouseId, (await this.org.getWarehouse(warehouseId, executor)).name);
    }
    const names = await this.userNames.namesOf(
      [...new Set(rows.flatMap((row) => (row.createdBy === null ? [] : [row.createdBy])))],
      executor,
    );
    return rows.map((row) => {
      const total = totals.get(row.id);
      return {
        id: row.id,
        warehouseId: row.warehouseId,
        warehouseName: warehouseNames.get(row.warehouseId) ?? '',
        businessDate: row.businessDate,
        note: row.note,
        status: row.status,
        createdByName: row.createdBy === null ? null : (names.get(row.createdBy) ?? null),
        createdAt: row.createdAt,
        closedAt: row.closedAt,
        archivedAt: row.archivedAt,
        supplierCount: total?.suppliers ?? 0,
        matchedCount: total?.matched ?? 0,
        lineCount: total?.lines ?? 0,
        totalAmount: new Decimal(total?.amount ?? 0),
      };
    });
  }

  private async suppliersOf(
    executor: Db | Tx,
    batchId: number,
  ): Promise<StoreReceivingBatchSupplier[]> {
    const rows = await executor
      .select()
      .from(storeReceivings)
      .where(eq(storeReceivings.batchId, batchId))
      .orderBy(storeReceivings.id);
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const totals = new Map(
      (
        await executor
          .select({
            id: storeReceivingLines.receivingId,
            lines: sql<number>`count(*)::int`,
            qty: sql<string>`coalesce(sum(${storeReceivingLines.qtyBase}), 0)::text`,
            amount: sql<string>`coalesce(sum(${storeReceivingLines.amount}), 0)::text`,
            enteredBy: sql<
              (number | string)[]
            >`array_remove(array_agg(DISTINCT ${storeReceivingLines.enteredBy}), NULL)`,
          })
          .from(storeReceivingLines)
          .where(inArray(storeReceivingLines.receivingId, ids))
          .groupBy(storeReceivingLines.receivingId)
      ).map((row) => [row.id, row]),
    );
    const corrections = new Map(
      (
        await executor
          .select({
            id: correctionReceivingId.mapWith(Number).as('receiving'),
            n: sql<number>`count(*)::int`,
          })
          .from(storeReceivingLineCorrections)
          .where(inArray(correctionReceivingId, ids))
          .groupBy(sql`1`)
      ).map((row) => [row.id, row.n]),
    );
    const receiptIds = rows.flatMap((row) => (row.receiptId === null ? [] : [row.receiptId]));
    const receiptNumbers = new Map(
      receiptIds.length === 0
        ? []
        : (
            await executor
              .select({ id: goodsReceipts.id, number: goodsReceipts.number })
              .from(goodsReceipts)
              .where(inArray(goodsReceipts.id, receiptIds))
          ).map((row) => [row.id, row.number]),
    );
    const supplierNames = new Map(
      (
        await this.suppliers.getMany(
          [...new Set(rows.flatMap((row) => (row.supplierId === null ? [] : [row.supplierId])))],
          executor,
        )
      ).map((supplier) => [supplier.id, supplier.name]),
    );
    const enteredIds = (id: number): number[] =>
      (totals.get(id)?.enteredBy ?? []).map((value) => Number.parseInt(String(value), 10));
    const userIds = new Set<number>();
    for (const row of rows) {
      for (const userId of enteredIds(row.id)) userIds.add(userId);
      if (row.approvedBy !== null) userIds.add(row.approvedBy);
    }
    const names = await this.userNames.namesOf([...userIds], executor);
    // A supplier's notes are numbered only when it has several to tell apart.
    const notesOf = new Map<number, number[]>();
    for (const row of rows) {
      const shown =
        row.status !== 'CANCELLED' &&
        (row.status !== 'OPEN' || row.supplierDocNo !== null || totals.has(row.id));
      if (!shown || row.supplierId === null) continue;
      notesOf.set(row.supplierId, [...(notesOf.get(row.supplierId) ?? []), row.id]);
    }
    const noteNoOf = (row: { id: number; supplierId: number | null }): number | null => {
      const notes = row.supplierId === null ? [] : (notesOf.get(row.supplierId) ?? []);
      const at = notes.indexOf(row.id);
      return notes.length > 1 && at >= 0 ? at + 1 : null;
    };
    return rows.map((row) => {
      const total = totals.get(row.id);
      return {
        receivingId: row.id,
        supplierId: row.supplierId,
        supplierName: row.supplierId === null ? '' : (supplierNames.get(row.supplierId) ?? ''),
        status: row.status,
        supplierDocNo: row.supplierDocNo,
        noteNo: noteNoOf(row),
        lineCount: total?.lines ?? 0,
        totalQtyBase: new Decimal(total?.qty ?? 0),
        totalAmount: new Decimal(total?.amount ?? 0),
        enteredByNames: enteredIds(row.id)
          .map((userId) => names.get(userId) ?? '')
          .filter((name) => name !== ''),
        corrections: corrections.get(row.id) ?? 0,
        approvedAt: row.approvedAt,
        approvedByName: row.approvedBy === null ? null : (names.get(row.approvedBy) ?? null),
        receiptId: row.receiptId,
        receiptNumber: row.receiptId === null ? null : (receiptNumbers.get(row.receiptId) ?? null),
      };
    });
  }
}

function assertOpen(batch: BatchRow): void {
  if (batch.status !== 'OPEN') {
    throw new AppError('STORE_RECEIVING_BATCH_STATUS', `batch ${batch.id} is ${batch.status}`, {
      status: batch.status,
    });
  }
}

function docNoOf(value: string | null | undefined): string | null {
  const text = optionalText(value) ?? null;
  if (text !== null && text.length > 50) {
    throw invalid('supplierDocNo', 'tooLong', 'at most 50 characters');
  }
  return text;
}

/** The last day of a YYYY-MM month. */
function lastDayOf(month: string): string {
  const [year, mon] = month.split('-').map((part) => Number.parseInt(part, 10));
  const days = new Date(Date.UTC(year ?? 2000, mon ?? 1, 0)).getUTCDate();
  return `${month}-${String(days).padStart(2, '0')}`;
}
