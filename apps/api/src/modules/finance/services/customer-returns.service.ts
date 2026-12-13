import { Inject, Injectable } from '@nestjs/common';
import {
  CUSTOMER_RETURN_LIMITS,
  type CustomerReturnBlock,
  customerReturnDeadline,
  type CustomerReturnFilter,
  customerReturnInWindow,
  type CustomerReturnPartStatus,
  type CustomerReturnStatus,
} from '@tugeel/shared/finance';
import { Decimal, toWholeMnt } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, exists, inArray, or, sql, type SQL } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { UnitConversionService } from '../../catalog';
import { EbarimtReceiptsService } from '../../ebarimt';
import {
  AuditService,
  type AuthContext,
  OrgService,
  ScopeService,
  UserNamesService,
} from '../../identity';
import { BinsService } from '../../inventory';
import { CustomersService } from '../../partners';
import { SalesOrderQueryService } from '../../sales';
import {
  creditNoteLines,
  creditNotes,
  customerReturnLines,
  customerReturnParts,
  customerReturns,
  invoiceLines,
  invoices,
} from '../schema';
import { CreditNotesService } from './credit-notes.service';
import { InvoiceEbarimtService } from './invoice-ebarimt.service';

const QTY_SCALE = 3;
/** How many of a customer's latest sales the picker shows. */
const RECENT_SALES = 50;
/** A return still open: a part of it may yet be closed. */
const OPEN: readonly CustomerReturnStatus[] = ['PENDING', 'PARTIAL'];

type InvoiceRow = typeof invoices.$inferSelect;
type InvoiceLineRow = typeof invoiceLines.$inferSelect;
type ReturnRow = typeof customerReturns.$inferSelect;
type PartRow = typeof customerReturnParts.$inferSelect;

export interface ReturnableLine {
  invoiceLineId: number;
  lineNo: number;
  productId: number;
  productSku: string;
  productName: string;
  /**
   * The product's base unit (a piece): a return counts in it whatever unit the line was sold in,
   * so single pieces of a box come back (owner 2026-12-13).
   */
  uomName: string;
  /** Sold, in base units. */
  qty: Decimal;
  /** Already taken back, in base units. */
  returned: Decimal;
  /** On returns whose warehouse has not answered yet, in base units. */
  pending: Decimal;
  /** What may still be put on a return, in base units. */
  available: Decimal;
  /** The price of one base unit: the line's price divided by its factor. */
  unitPrice: Decimal;
  /** As it was sold: the quantity in the line's unit, that unit, and its base units. */
  soldQty: Decimal;
  soldUomName: string;
  factor: Decimal;
  total: Decimal;
  warehouseId: number | null;
  warehouseName: string | null;
}

export interface ReturnableSaleSummary {
  invoiceId: number;
  number: string;
  orderNumber: string | null;
  customerId: number;
  customerCode: string;
  customerName: string;
  saleDate: string;
  /** The last day the sale may be put on a return. */
  deadline: string;
  total: Decimal;
  /** Why the sale cannot be returned here; null when it can. */
  block: CustomerReturnBlock | null;
}

export interface ReturnableSale extends ReturnableSaleSummary {
  lines: ReturnableLine[];
}

export interface CustomerReturnPartView {
  warehouseId: number;
  warehouseName: string;
  status: CustomerReturnPartStatus;
  closedAt: Date | null;
  closedByName: string | null;
  creditNoteId: number | null;
  creditNoteNumber: string | null;
  lineCount: number;
  /** The money of the part's received quantities once closed, of the recorded ones before. */
  amount: Decimal;
  /** The reader may close this part now: it waits, and the warehouse is theirs. */
  mayClose: boolean;
}

export interface CustomerReturnSummary {
  id: number;
  status: CustomerReturnStatus;
  invoiceId: number;
  invoiceNumber: string;
  orderNumber: string | null;
  saleDate: string;
  customerId: number;
  customerCode: string;
  customerName: string;
  reason: string;
  /** Of the parts the reader sees: received once closed, recorded before. */
  amount: Decimal;
  lineCount: number;
  /** How many of those lines are marked «Нярвын алдаа». */
  keeperErrorCount: number;
  /** The parts the reader sees: all of them for the accountant, their own for a keeper. */
  parts: CustomerReturnPartView[];
  createdAt: Date;
  createdByName: string | null;
  closedAt: Date | null;
  cancelledAt: Date | null;
  cancelledByName: string | null;
}

export interface CustomerReturnLineView {
  id: number;
  lineNo: number;
  invoiceLineId: number;
  warehouseId: number;
  productId: number;
  productSku: string;
  productName: string;
  /** The product's base unit: `qty` and `qtyReceived` count in it. */
  uomName: string;
  /** As it was sold: the quantity in the line's unit, that unit, and its base units. */
  soldQty: Decimal;
  soldUomName: string;
  factor: Decimal;
  qty: Decimal;
  qtyReceived: Decimal | null;
  keeperError: boolean;
  unitPrice: Decimal;
  amount: Decimal;
}

export interface CustomerReturnDetail extends CustomerReturnSummary {
  lines: CustomerReturnLineView[];
}

export interface CustomerReturnInput {
  invoiceId: number;
  reason: string;
  lines: readonly { invoiceLineId: number; qty: Decimal; keeperError: boolean }[];
}

export interface CustomerReturnQuery {
  filter?: CustomerReturnFilter;
  keeperError?: boolean;
  customerId?: number;
  warehouseId?: number;
  cursor?: string;
  limit?: number;
}

const ENTER = 'inventory.customer_returns.enter';
const CONFIRM = 'inventory.customer_returns.confirm';

/** Either right opens the menu and reads its documents. */
export function mayReadCustomerReturns(ctx: AuthContext): boolean {
  return ctx.permissions.has(ENTER) || ctx.permissions.has(CONFIRM);
}

/**
 * «Агуулах → Агуулахын буцаалт» (ADR-0351): a wholesale customer's goods taken back against the
 * sale they were sold on, within a month of it, never for a sale with an e-Barimt receipt. The
 * accountant records ONE return for the sale, whatever warehouses its goods left from (PENDING:
 * nothing moves), marking each line that is the keeper's own mistake. Each warehouse's keeper
 * sees and closes only their own part: confirms what arrived (never more than recorded; the goods
 * go into that warehouse's stock in that transaction, `CN` / `RETURN_IN`) or marks it «Ирээгүй».
 * When the last part is closed the customer's receivable falls once, by everything received. No
 * money account is touched. Supplier returns are another document (`goods_issues`, ADR-0328).
 */
@Injectable()
export class CustomerReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
    private readonly org: OrgService,
    private readonly names: UserNamesService,
    private readonly bins: BinsService,
    private readonly customers: CustomersService,
    private readonly orders: SalesOrderQueryService,
    private readonly notes: CreditNotesService,
    private readonly invoiceReceipts: InvoiceEbarimtService,
    private readonly receipts: EbarimtReceiptsService,
    private readonly units: UnitConversionService,
  ) {}

  // ------------------------------------------------------------------ the sale

  /** The sale of a typed number: its own number («Н-…») or its order's (`20261015_0001`). */
  async saleByNumber(number: string): Promise<ReturnableSale> {
    const wanted = number.trim();
    if (wanted.length === 0) throw invalid('number', 'required', 'a sale or order number');
    const [invoice] = await this.db
      .select()
      .from(invoices)
      .where(or(eq(invoices.number, wanted), eq(invoices.orderNumber, wanted)))
      .orderBy(desc(invoices.id))
      .limit(1);
    if (!invoice) {
      throw new AppError('NOT_FOUND', `no sale numbered ${wanted}`, { number: wanted });
    }
    return this.saleOf(invoice, this.db);
  }

  async sale(invoiceId: number): Promise<ReturnableSale> {
    const [invoice] = await this.db.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!invoice) throw notFound('invoice', invoiceId);
    return this.saleOf(invoice, this.db);
  }

  /** A customer's latest sales still inside the return window, newest first. */
  async salesOfCustomer(customerId: number): Promise<ReturnableSaleSummary[]> {
    const today = businessDate();
    const rows = await this.db
      .select()
      .from(invoices)
      .where(and(eq(invoices.customerId, customerId), eq(invoices.status, 'ISSUED')))
      .orderBy(desc(invoices.invoiceDate), desc(invoices.id))
      .limit(RECENT_SALES);
    const inWindow = rows.filter((row) => customerReturnInWindow(row.invoiceDate, today));
    const out: ReturnableSaleSummary[] = [];
    for (const row of inWindow) out.push(await this.summaryOfSale(row, this.db));
    return out;
  }

  // ------------------------------------------------------------------ record

  /** The accountant records what the customer says comes back: PENDING, nothing moves. */
  async create(ctx: AuthContext, input: CustomerReturnInput): Promise<CustomerReturnDetail> {
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > CUSTOMER_RETURN_LIMITS.maxReason) {
      throw invalid('reason', 'length', `1 to ${CUSTOMER_RETURN_LIMITS.maxReason} characters`);
    }
    if (input.lines.length === 0) throw invalid('lines', 'min', 'at least one line');
    if (input.lines.length > CUSTOMER_RETURN_LIMITS.maxLines) {
      throw invalid('lines', 'max', `at most ${CUSTOMER_RETURN_LIMITS.maxLines} lines`);
    }
    const seen = new Set<number>();
    input.lines.forEach((line, index) => {
      if (seen.has(line.invoiceLineId)) {
        throw invalid(`lines[${index}].invoiceLineId`, 'unique', 'listed once');
      }
      seen.add(line.invoiceLineId);
      if (!line.qty.gt(0) || line.qty.decimalPlaces() > QTY_SCALE) {
        throw invalid(`lines[${index}].qty`, 'positive', 'a positive quantity with 3 decimals');
      }
    });
    const id = await inTransaction(this.db, async (tx) => {
      // The sale's row is the lock two recordings of the same sale wait on.
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(eq(invoices.id, input.invoiceId))
        .for('update');
      if (!invoice) throw notFound('invoice', input.invoiceId);
      const sale = await this.saleOf(invoice, tx);
      if (sale.block !== null) {
        throw invalid('invoiceId', `block${sale.block}`, `sale ${sale.number} cannot be returned`);
      }
      const byId = new Map(sale.lines.map((line) => [line.invoiceLineId, line]));
      const chosen = input.lines.map((line, index) => {
        const sold = byId.get(line.invoiceLineId);
        if (!sold) {
          throw invalid(`lines[${index}].invoiceLineId`, 'ofSale', 'a line of the sale');
        }
        if (line.qty.gt(sold.available)) {
          throw invalid(
            `lines[${index}].qty`,
            'max',
            `at most ${sold.available.toFixed()} ${sold.uomName} left to return`,
          );
        }
        if (sold.warehouseId === null) {
          throw invalid(`lines[${index}].invoiceLineId`, 'warehouse', 'the line has no warehouse');
        }
        return { ...line, warehouseId: sold.warehouseId };
      });
      const warehouseIds = [...new Set(chosen.map((line) => line.warehouseId))].sort(
        (a, b) => a - b,
      );
      const [created] = await tx
        .insert(customerReturns)
        .values({
          invoiceId: invoice.id,
          customerId: invoice.customerId,
          reason,
          createdBy: ctx.userId,
        })
        .returning({ id: customerReturns.id });
      if (!created) throw new Error('customer_returns insert returned no row');
      await tx
        .insert(customerReturnParts)
        .values(warehouseIds.map((warehouseId) => ({ returnId: created.id, warehouseId })));
      await tx.insert(customerReturnLines).values(
        chosen.map((line, index) => ({
          returnId: created.id,
          lineNo: index + 1,
          invoiceLineId: line.invoiceLineId,
          warehouseId: line.warehouseId,
          qty: line.qty,
          keeperError: line.keeperError,
        })),
      );
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'customer_returns',
        entityId: created.id,
        after: {
          invoiceNumber: invoice.number,
          warehouseIds,
          reason,
          lines: chosen.map((line) => ({
            invoiceLineId: line.invoiceLineId,
            qty: line.qty.toFixed(),
            keeperError: line.keeperError,
          })),
        },
      });
      return created.id;
    });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ a warehouse's part

  /**
   * A keeper received their warehouse's goods: each line's received quantity (never more than
   * recorded; a line left out counts as recorded; zero for a line that did not come). The goods go
   * into the warehouse's stock now, by a credit note whose entry waits; when this was the last
   * open part, every part's entry is posted and the receivable falls once. Lock order: the
   * return's row, then as a credit note locks (stock, the customer, the invoice).
   */
  async confirmPart(
    ctx: AuthContext,
    id: number,
    warehouseId: number,
    received: readonly { lineId: number; qty: Decimal }[],
  ): Promise<CustomerReturnDetail> {
    received.forEach((line, index) => {
      if (line.qty.lt(0) || line.qty.decimalPlaces() > QTY_SCALE) {
        throw invalid(`lines[${index}].qty`, 'min', 'zero or more with 3 decimals');
      }
    });
    await inTransaction(this.db, async (tx) => {
      const { row, part } = await this.lockOpenPart(tx, ctx, id, warehouseId);
      const lines = await tx
        .select()
        .from(customerReturnLines)
        .where(
          and(
            eq(customerReturnLines.returnId, id),
            eq(customerReturnLines.warehouseId, warehouseId),
          ),
        )
        .orderBy(asc(customerReturnLines.lineNo));
      const byLine = new Map(lines.map((line) => [line.id, line]));
      const given = new Map<number, Decimal>();
      received.forEach((line, index) => {
        const own = byLine.get(line.lineId);
        if (!own) {
          throw invalid(`lines[${index}].lineId`, 'ofPart', "a line of the warehouse's part");
        }
        if (given.has(line.lineId)) {
          throw invalid(`lines[${index}].lineId`, 'unique', 'listed once');
        }
        if (line.qty.gt(own.qty)) {
          throw invalid(`lines[${index}].qty`, 'max', `at most the recorded ${own.qty.toFixed()}`);
        }
        given.set(line.lineId, line.qty);
      });
      const final = lines.map((line) => ({ line, qty: given.get(line.id) ?? line.qty }));
      const arrived = final.filter((entry) => entry.qty.gt(0));
      if (arrived.length === 0) {
        throw invalid(
          'lines',
          'nothingReceived',
          'nothing was received: mark the part not arrived',
        );
      }
      const binOf = await this.binsOfLines(
        tx,
        warehouseId,
        arrived.map((entry) => entry.line.invoiceLineId),
      );
      for (const entry of final) {
        await tx
          .update(customerReturnLines)
          .set({
            qtyReceived: entry.qty,
            binId: entry.qty.gt(0) ? (binOf.get(entry.line.invoiceLineId) ?? null) : null,
          })
          .where(eq(customerReturnLines.id, entry.line.id));
      }
      const firstBin = binOf.get(arrived[0]?.line.invoiceLineId ?? 0) ?? null;
      const noteId = await this.notes.createInTx(tx, ctx, {
        invoiceId: row.invoiceId,
        reason: row.reason,
        noteDate: null,
        warehouseId,
        binId: firstBin,
        deferPosting: true,
        lines: arrived.map((entry) => ({
          invoiceLineId: entry.line.invoiceLineId,
          qtyBase: entry.qty,
          binId: binOf.get(entry.line.invoiceLineId) ?? null,
        })),
      });
      await tx
        .update(customerReturnParts)
        .set({
          status: 'CONFIRMED',
          closedBy: ctx.userId,
          closedAt: new Date(),
          creditNoteId: noteId,
        })
        .where(eq(customerReturnParts.id, part.id));
      await this.audit.record(tx, ctx, {
        action: 'CONFIRM',
        entity: 'customer_returns',
        entityId: id,
        after: {
          warehouseId,
          creditNoteId: noteId,
          lines: final.map((entry) => ({
            lineId: entry.line.id,
            recorded: entry.line.qty.toFixed(),
            received: entry.qty.toFixed(),
          })),
        },
      });
      await this.closeWhenDone(tx, ctx, id);
    });
    return this.get(ctx, id);
  }

  /** «Ирээгүй»: nothing of the warehouse's part came. Nothing moves for it. */
  async markNotArrived(
    ctx: AuthContext,
    id: number,
    warehouseId: number,
  ): Promise<CustomerReturnDetail> {
    await inTransaction(this.db, async (tx) => {
      const { part } = await this.lockOpenPart(tx, ctx, id, warehouseId);
      await tx
        .update(customerReturnLines)
        .set({ qtyReceived: new Decimal(0) })
        .where(
          and(
            eq(customerReturnLines.returnId, id),
            eq(customerReturnLines.warehouseId, warehouseId),
          ),
        );
      await tx
        .update(customerReturnParts)
        .set({ status: 'NOT_ARRIVED', closedBy: ctx.userId, closedAt: new Date() })
        .where(eq(customerReturnParts.id, part.id));
      await this.audit.record(tx, ctx, {
        action: 'CONFIRM',
        entity: 'customer_returns',
        entityId: id,
        after: { warehouseId, status: 'NOT_ARRIVED' },
      });
      await this.closeWhenDone(tx, ctx, id);
    });
    return this.get(ctx, id);
  }

  /** A return no keeper has answered yet is dropped; afterwards it never is. */
  async cancel(ctx: AuthContext, id: number): Promise<CustomerReturnDetail> {
    await inTransaction(this.db, async (tx) => {
      const row = await this.lock(tx, id);
      if (row.status !== 'PENDING') throw stateInvalid(id, row.status);
      await tx
        .update(customerReturns)
        .set({ status: 'CANCELLED', cancelledBy: ctx.userId, cancelledAt: new Date() })
        .where(eq(customerReturns.id, id));
      await this.audit.record(tx, ctx, {
        action: 'CANCEL',
        entity: 'customer_returns',
        entityId: id,
        after: { status: 'CANCELLED' },
      });
    });
    return this.get(ctx, id);
  }

  // ------------------------------------------------------------------ reads

  async list(
    ctx: AuthContext,
    query: CustomerReturnQuery,
  ): Promise<{ data: CustomerReturnSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const own = this.warehousesOf(ctx);
    if (own !== null && own.length === 0) return { data: [], nextCursor: null };
    const partOf = (...more: SQL[]) =>
      exists(
        this.db
          .select({ one: sql`1` })
          .from(customerReturnParts)
          .where(
            and(
              eq(customerReturnParts.returnId, customerReturns.id),
              ...(own === null ? [] : [inArray(customerReturnParts.warehouseId, own)]),
              ...more,
            ),
          ),
      );
    const filters: SQL[] = [];
    if (own !== null) filters.push(partOf());
    const filter = query.filter ?? 'ALL';
    if (filter === 'WAITING') {
      filters.push(inArray(customerReturns.status, [...OPEN]));
      // A keeper waits only for their own warehouses' parts.
      if (own !== null) filters.push(partOf(eq(customerReturnParts.status, 'PENDING')));
    } else if (filter !== 'ALL') {
      filters.push(eq(customerReturns.status, filter));
    }
    if (query.keeperError) {
      filters.push(
        exists(
          this.db
            .select({ one: sql`1` })
            .from(customerReturnLines)
            .where(
              and(
                eq(customerReturnLines.returnId, customerReturns.id),
                eq(customerReturnLines.keeperError, true),
                ...(own === null ? [] : [inArray(customerReturnLines.warehouseId, own)]),
              ),
            ),
        ),
      );
    }
    if (query.customerId) filters.push(eq(customerReturns.customerId, query.customerId));
    if (query.warehouseId) {
      filters.push(partOf(eq(customerReturnParts.warehouseId, query.warehouseId)));
    }
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(sql`${customerReturns.id} < ${after.id}`);
    const rows = await this.db
      .select()
      .from(customerReturns)
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(customerReturns.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    const details = await this.details(ctx, page.data);
    return {
      data: details.map(({ lines: _lines, ...summary }) => summary),
      nextCursor: page.nextCursor,
    };
  }

  /** One return: all of it for the accountant, only their own warehouses' part for a keeper. */
  async get(ctx: AuthContext, id: number): Promise<CustomerReturnDetail> {
    const [row] = await this.db.select().from(customerReturns).where(eq(customerReturns.id, id));
    if (!row) throw notFound('customer_return', id);
    const [detail] = await this.details(ctx, [row]);
    if (!detail || detail.parts.length === 0) throw notFound('customer_return', id);
    return detail;
  }

  // ------------------------------------------------------------------ inside

  /**
   * The warehouses whose parts the reader sees: null = every one (who records returns, and a
   * keeper of every warehouse); else a keeper's own.
   */
  private warehousesOf(ctx: AuthContext): number[] | null {
    if (ctx.permissions.has(ENTER) || ctx.writableWarehouseIds === null) return null;
    return [...ctx.writableWarehouseIds];
  }

  private async lock(tx: Tx, id: number): Promise<ReturnRow> {
    const [row] = await tx
      .select()
      .from(customerReturns)
      .where(eq(customerReturns.id, id))
      .for('update');
    if (!row) throw notFound('customer_return', id);
    return row;
  }

  /** The return's row locked, and the keeper's own part of it still waiting. */
  private async lockOpenPart(
    tx: Tx,
    ctx: AuthContext,
    id: number,
    warehouseId: number,
  ): Promise<{ row: ReturnRow; part: PartRow }> {
    const row = await this.lock(tx, id);
    const [part] = await tx
      .select()
      .from(customerReturnParts)
      .where(
        and(eq(customerReturnParts.returnId, id), eq(customerReturnParts.warehouseId, warehouseId)),
      );
    if (!part) throw notFound('customer_return_part', warehouseId);
    this.scope.assertCanWriteWarehouse(ctx, warehouseId);
    if (!OPEN.includes(row.status)) throw stateInvalid(id, row.status);
    if (part.status !== 'PENDING') throw stateInvalid(id, part.status);
    return { row, part };
  }

  /**
   * After a part was closed: PARTIAL while others wait; once none does, the parts' notes are
   * posted together (the receivable falls once) and the return is CONFIRMED, or NOT_ARRIVED when
   * nothing came anywhere.
   */
  private async closeWhenDone(tx: Tx, ctx: AuthContext, id: number): Promise<void> {
    const parts = await tx
      .select()
      .from(customerReturnParts)
      .where(eq(customerReturnParts.returnId, id));
    if (parts.some((part) => part.status === 'PENDING')) {
      await tx.update(customerReturns).set({ status: 'PARTIAL' }).where(eq(customerReturns.id, id));
      return;
    }
    const noteIds = parts.flatMap((part) =>
      part.creditNoteId === null ? [] : [part.creditNoteId],
    );
    await this.notes.postDeferredInTx(tx, ctx, noteIds);
    const status: CustomerReturnStatus = noteIds.length > 0 ? 'CONFIRMED' : 'NOT_ARRIVED';
    await tx
      .update(customerReturns)
      .set({ status, closedAt: new Date() })
      .where(eq(customerReturns.id, id));
    await this.audit.record(tx, ctx, {
      action: 'UPDATE',
      entity: 'customer_returns',
      entityId: id,
      after: { status, creditNoteIds: noteIds },
    });
  }

  private async blockOf(
    invoice: InvoiceRow,
    executor: Db | Tx,
  ): Promise<CustomerReturnBlock | null> {
    if (invoice.status !== 'ISSUED') return 'VOID';
    if (!customerReturnInWindow(invoice.invoiceDate, businessDate())) return 'WINDOW';
    // Owner 2026-12-13: a sale with an e-Barimt receipt is not returned here in the first version.
    const receipt = await this.receipts.bySourceInTx(
      executor,
      await this.invoiceReceipts.sourceOf(invoice.id),
    );
    if (receipt && receipt.status !== 'CANCELLED') return 'EBARIMT';
    return null;
  }

  private async summaryOfSale(
    invoice: InvoiceRow,
    executor: Db | Tx,
  ): Promise<ReturnableSaleSummary> {
    const customer = await this.customers.get(invoice.customerId, executor);
    return {
      invoiceId: invoice.id,
      number: invoice.number,
      orderNumber: invoice.orderNumber,
      customerId: invoice.customerId,
      customerCode: customer.code,
      customerName: customer.name,
      saleDate: invoice.invoiceDate,
      deadline: customerReturnDeadline(invoice.invoiceDate),
      total: invoice.total,
      block: await this.blockOf(invoice, executor),
    };
  }

  private async saleOf(invoice: InvoiceRow, executor: Db | Tx): Promise<ReturnableSale> {
    const summary = await this.summaryOfSale(invoice, executor);
    const lines = await executor
      .select()
      .from(invoiceLines)
      .where(eq(invoiceLines.invoiceId, invoice.id))
      .orderBy(asc(invoiceLines.lineNo));
    // What waits: lines of open returns whose own warehouse has not answered yet.
    const waiting = await executor
      .select({
        lineId: customerReturnLines.invoiceLineId,
        qty: sql<string>`sum(${customerReturnLines.qty})::text`,
      })
      .from(customerReturnLines)
      .innerJoin(customerReturns, eq(customerReturns.id, customerReturnLines.returnId))
      .innerJoin(
        customerReturnParts,
        and(
          eq(customerReturnParts.returnId, customerReturnLines.returnId),
          eq(customerReturnParts.warehouseId, customerReturnLines.warehouseId),
        ),
      )
      .where(
        and(
          eq(customerReturns.invoiceId, invoice.id),
          inArray(customerReturns.status, [...OPEN]),
          eq(customerReturnParts.status, 'PENDING'),
        ),
      )
      .groupBy(customerReturnLines.invoiceLineId);
    const pendingOf = new Map(waiting.map((row) => [row.lineId, new Decimal(row.qty)]));
    const baseUnits = await this.units.baseUnits(
      [...new Set(lines.map((line) => line.productId))],
      executor,
    );
    const warehouses = new Map(
      (await this.org.listWarehouses({}, executor)).map((warehouse) => [
        warehouse.id,
        warehouse.name,
      ]),
    );
    return {
      ...summary,
      lines: lines.map((line) => {
        const returned = line.returnedBase;
        const pending = pendingOf.get(line.id) ?? new Decimal(0);
        return {
          invoiceLineId: line.id,
          lineNo: line.lineNo,
          productId: line.productId,
          productSku: line.productSku,
          productName: line.productName,
          uomName: baseNameOf(line, baseUnits.get(line.productId)?.uomName),
          qty: line.qtyBase,
          returned,
          pending,
          available: Decimal.max(line.qtyBase.minus(returned).minus(pending), 0),
          unitPrice: line.unitPrice.div(line.factorSnapshot),
          soldQty: line.qty,
          soldUomName: line.uomName,
          factor: line.factorSnapshot,
          total: line.total,
          warehouseId: line.warehouseId,
          warehouseName:
            line.warehouseId === null ? null : (warehouses.get(line.warehouseId) ?? null),
        };
      }),
    };
  }

  /**
   * Where each sold line's goods go in, inside the warehouse (the stock ledger wants a place;
   * people only see the warehouse, owner 2026-12-13): the place its order line was taken from
   * while that is still in use, else the warehouse's first sellable place, so the goods count in
   * the warehouse's stock that can be sold; RETURNS only when the warehouse has none.
   */
  private async binsOfLines(
    tx: Tx,
    warehouseId: number,
    invoiceLineIds: readonly number[],
  ): Promise<Map<number, number>> {
    if (invoiceLineIds.length === 0) return new Map();
    const sold = await tx
      .select({ id: invoiceLines.id, orderLineId: invoiceLines.orderLineId })
      .from(invoiceLines)
      .where(inArray(invoiceLines.id, [...invoiceLineIds]));
    const picked = await this.orders.pickBinsOfLines(
      sold.flatMap((line) => (line.orderLineId === null ? [] : [line.orderLineId])),
      tx,
    );
    const usable = new Set(
      (await this.bins.getMany([...new Set(picked.values())], tx))
        .filter((bin) => bin.warehouseId === warehouseId && bin.status === 'ACTIVE')
        .map((bin) => bin.id),
    );
    let fallback: number | null = null;
    const out = new Map<number, number>();
    for (const line of sold) {
      const binId = line.orderLineId === null ? undefined : picked.get(line.orderLineId);
      if (binId !== undefined && usable.has(binId)) {
        out.set(line.id, binId);
        continue;
      }
      fallback ??= await this.sellableBin(warehouseId);
      out.set(line.id, fallback);
    }
    return out;
  }

  private async sellableBin(warehouseId: number): Promise<number> {
    for (const type of ['STORAGE', 'PICKING', 'SALESFLOOR'] as const) {
      const page = await this.bins.list({ warehouseId, type, limit: 50 });
      const bin = page.data.find((entry) => entry.status === 'ACTIVE');
      if (bin) return bin.id;
    }
    return (await this.bins.systemBin(warehouseId, 'RETURNS')).id;
  }

  /** The returns as `ctx` sees them: a keeper only their own warehouses' parts and lines. */
  private async details(ctx: AuthContext, rows: ReturnRow[]): Promise<CustomerReturnDetail[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const own = this.warehousesOf(ctx);
    const sees = (warehouseId: number) => own === null || own.includes(warehouseId);
    const sales = new Map(
      (
        await this.db
          .select({
            id: invoices.id,
            number: invoices.number,
            orderNumber: invoices.orderNumber,
            invoiceDate: invoices.invoiceDate,
          })
          .from(invoices)
          .where(inArray(invoices.id, [...new Set(rows.map((row) => row.invoiceId))]))
      ).map((sale) => [sale.id, sale]),
    );
    const parts = (
      await this.db
        .select()
        .from(customerReturnParts)
        .where(inArray(customerReturnParts.returnId, ids))
        .orderBy(asc(customerReturnParts.warehouseId))
    ).filter((part) => sees(part.warehouseId));
    const lines = (
      await this.db
        .select({ line: customerReturnLines, sold: invoiceLines })
        .from(customerReturnLines)
        .innerJoin(invoiceLines, eq(invoiceLines.id, customerReturnLines.invoiceLineId))
        .where(inArray(customerReturnLines.returnId, ids))
        .orderBy(asc(customerReturnLines.lineNo))
    ).filter(({ line }) => sees(line.warehouseId));
    const baseUnits = await this.units.baseUnits([
      ...new Set(lines.map(({ sold }) => sold.productId)),
    ]);
    const noteIds = parts.flatMap((part) =>
      part.creditNoteId === null ? [] : [part.creditNoteId],
    );
    const notes = new Map(
      noteIds.length === 0
        ? []
        : (
            await this.db
              .select({ id: creditNotes.id, number: creditNotes.number })
              .from(creditNotes)
              .where(inArray(creditNotes.id, noteIds))
          ).map((note) => [note.id, note.number]),
    );
    // A received line's money is its credit note line's; before that, the recorded share.
    const posted = new Map(
      noteIds.length === 0
        ? []
        : (
            await this.db
              .select({
                noteId: creditNoteLines.creditNoteId,
                invoiceLineId: creditNoteLines.invoiceLineId,
                total: creditNoteLines.total,
              })
              .from(creditNoteLines)
              .where(inArray(creditNoteLines.creditNoteId, noteIds))
          ).map((line) => [`${line.noteId}:${line.invoiceLineId}`, line.total]),
    );
    const customers = new Map(
      (await this.customers.getMany([...new Set(rows.map((row) => row.customerId))])).map(
        (customer) => [customer.id, customer],
      ),
    );
    const warehouses = new Map((await this.org.listWarehouses()).map((w) => [w.id, w.name]));
    const names = await this.names.namesOf(
      [
        ...rows.flatMap((row) => [row.createdBy, row.cancelledBy]),
        ...parts.map((part) => part.closedBy),
      ].filter((userId): userId is number => userId !== null),
    );
    const nameOf = (userId: number | null) =>
      userId === null ? null : (names.get(userId) ?? null);
    return rows.map((row) => {
      const sale = sales.get(row.invoiceId);
      const open = OPEN.includes(row.status);
      const ownParts = parts.filter((part) => part.returnId === row.id);
      const noteOf = new Map(ownParts.map((part) => [part.warehouseId, part.creditNoteId]));
      const ownLines: CustomerReturnLineView[] = lines
        .filter(({ line }) => line.returnId === row.id)
        .map(({ line, sold }) => {
          const noteId = noteOf.get(line.warehouseId) ?? null;
          return {
            id: line.id,
            lineNo: line.lineNo,
            invoiceLineId: line.invoiceLineId,
            warehouseId: line.warehouseId,
            productId: sold.productId,
            productSku: sold.productSku,
            productName: sold.productName,
            uomName: baseNameOf(sold, baseUnits.get(sold.productId)?.uomName),
            soldQty: sold.qty,
            soldUomName: sold.uomName,
            factor: sold.factorSnapshot,
            qty: line.qty,
            qtyReceived: line.qtyReceived,
            keeperError: line.keeperError,
            unitPrice: sold.unitPrice.div(sold.factorSnapshot),
            amount:
              (noteId === null ? undefined : posted.get(`${noteId}:${line.invoiceLineId}`)) ??
              shareOf(sold, line.qtyReceived ?? line.qty),
          };
        });
      const sum = (list: CustomerReturnLineView[]) =>
        list.reduce((acc, line) => acc.plus(line.amount), new Decimal(0));
      return {
        id: row.id,
        status: row.status,
        invoiceId: row.invoiceId,
        invoiceNumber: sale?.number ?? '',
        orderNumber: sale?.orderNumber ?? null,
        saleDate: sale?.invoiceDate ?? '',
        customerId: row.customerId,
        customerCode: customers.get(row.customerId)?.code ?? '',
        customerName: customers.get(row.customerId)?.name ?? '',
        reason: row.reason,
        amount: sum(ownLines),
        lineCount: ownLines.length,
        keeperErrorCount: ownLines.filter((line) => line.keeperError).length,
        parts: ownParts.map((part) => {
          const partLines = ownLines.filter((line) => line.warehouseId === part.warehouseId);
          return {
            warehouseId: part.warehouseId,
            warehouseName: warehouses.get(part.warehouseId) ?? '',
            status: part.status,
            closedAt: part.closedAt,
            closedByName: nameOf(part.closedBy),
            creditNoteId: part.creditNoteId,
            creditNoteNumber:
              part.creditNoteId === null ? null : (notes.get(part.creditNoteId) ?? null),
            lineCount: partLines.length,
            amount: sum(partLines),
            mayClose:
              open &&
              part.status === 'PENDING' &&
              ctx.permissions.has(CONFIRM) &&
              this.scope.canWriteWarehouse(ctx, part.warehouseId),
          };
        }),
        createdAt: row.createdAt,
        createdByName: nameOf(row.createdBy),
        closedAt: row.closedAt,
        cancelledAt: row.cancelledAt,
        cancelledByName: nameOf(row.cancelledBy),
        lines: ownLines,
      };
    });
  }
}

function stateInvalid(id: number, status: string): AppError {
  return new AppError('DOC_STATE_INVALID', `customer return ${id} is ${status}`, { id, status });
}

/** A sold line's money for `qty` base units of it, in whole MNT: what the screen shows before the posting. */
function shareOf(sold: InvoiceLineRow, qty: Decimal): Decimal {
  if (qty.gte(sold.qtyBase)) return sold.total;
  return toWholeMnt(sold.total.times(qty).div(sold.qtyBase));
}

/** The unit a return of the line counts in: its own when sold in base units, else the product's. */
function baseNameOf(sold: InvoiceLineRow, baseName: string | undefined): string {
  return sold.factorSnapshot.eq(1) ? sold.uomName : (baseName ?? sold.uomName);
}
