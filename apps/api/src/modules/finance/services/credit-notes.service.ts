import { Inject, Injectable } from '@nestjs/common';
import { FINANCE_LIMITS, taxSplit } from '@tugeel/shared/finance';
import { Decimal, toWholeMnt } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import {
  type Actor,
  AuditService,
  type AuthContext,
  OrgService,
  ScopeService,
  UserNamesService,
} from '../../identity';
import { UnitConversionService } from '../../catalog';
import { BinsService, type Movement, StockPostingService } from '../../inventory';
import { CustomersService } from '../../partners';
import { SalesOrdersService } from '../../sales';
import { FinReader } from '../../../finance-core';
import { BTO_SOURCE, FIN_DOC_TYPES, FinPartiesBridge } from '../../fin-bridge';
import { creditNoteLines, creditNotes, invoiceLines, invoices } from '../schema';
import { FinBooks } from './fin-books';
import { FinPosting } from './fin-posting';
import { FinanceSettingsService } from './finance-settings.service';
import { controlTotal, intakeLines, type RoleLine } from './intake-lines';
import { documentLabel, entryIdOf } from './invoicing.service';
import { assertNotFuture } from './journal.service';

export interface CreditNoteLineInput {
  invoiceLineId: number;
  /** In the invoice line's unit; left out when `qtyBase` is given. */
  qty?: Decimal;
  /** In base units (a warehouse return counts pieces of a line sold by the box); wins over `qty`. */
  qtyBase?: Decimal;
  /** ADR-0351: this line's own bin of the warehouse; null or absent = the note's bin. */
  binId?: number | null;
}

export interface CreditNoteInput {
  invoiceId: number;
  reason: string;
  noteDate: string | null;
  /** Where the goods go back; null = nothing comes back (a price correction). */
  warehouseId: number | null;
  /** The bin; null = the warehouse's RETURNS bin. */
  binId: number | null;
  lines: readonly CreditNoteLineInput[];
  /**
   * ADR-0351: the goods go in now, the entry (and so the receivable) waits: `postDeferredInTx`
   * posts it when the last warehouse of the note's return is closed.
   */
  deferPosting?: boolean;
}

export interface CreditNoteSummary {
  id: number;
  number: string;
  invoiceId: number;
  invoiceNumber: string;
  customerId: number;
  customerCode: string;
  customerName: string;
  noteDate: string;
  reason: string;
  warehouseId: number | null;
  warehouseName: string | null;
  binId: number | null;
  binCode: string | null;
  subtotal: Decimal;
  discountTotal: Decimal;
  total: Decimal;
  vatTotal: Decimal;
  cityTaxTotal: Decimal;
  /** What the note settled of the invoice; the rest is an advance of the customer. */
  allocatedAmount: Decimal;
  journalEntryId: number | null;
  journalNumber: string | null;
  lineCount: number;
  createdAt: Date;
  createdByName: string | null;
}

export interface CreditNoteLineView {
  id: number;
  lineNo: number;
  invoiceLineId: number;
  productId: number;
  productSku: string;
  productName: string;
  productUnitId: number;
  uomName: string;
  qty: Decimal;
  factorSnapshot: Decimal;
  qtyBase: Decimal;
  unitPrice: Decimal;
  subtotal: Decimal;
  discountAmount: Decimal;
  total: Decimal;
  vatAmount: Decimal;
  cityTaxAmount: Decimal;
}

export interface CreditNoteDetail extends CreditNoteSummary {
  lines: CreditNoteLineView[];
}

export interface CreditNoteQuery {
  invoiceId?: number;
  customerId?: number;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

type NoteRow = typeof creditNotes.$inferSelect;
const QTY_SCALE = 3;

/**
 * Credit notes (ADR-0060 #6): goods of an invoice taken back into a warehouse (`CN` / `RETURN_IN`
 * on the ledger, the RETURNS bin unless another is named) at the invoiced prices, the receivable
 * reduced and the invoice settled up to its open amount. The entry: Dr sales returns net of the
 * taxes, Dr the taxes payable, Cr receivables.
 */
@Injectable()
export class CreditNotesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
    private readonly org: OrgService,
    private readonly names: UserNamesService,
    private readonly bins: BinsService,
    private readonly posting: StockPostingService,
    private readonly customers: CustomersService,
    private readonly settings: FinanceSettingsService,
    private readonly intake: FinPosting,
    private readonly books: FinBooks,
    private readonly parties: FinPartiesBridge,
    private readonly reader: FinReader,
    private readonly sales: SalesOrdersService,
    private readonly units: UnitConversionService,
  ) {}

  async create(ctx: AuthContext, input: CreditNoteInput): Promise<CreditNoteDetail> {
    const id = await inTransaction(this.db, (tx) => this.createInTx(tx, ctx, input));
    return this.get(id);
  }

  /**
   * The credit note in the caller's transaction (ADR-0351: a warehouse return confirms and posts
   * in one transaction). Returns the note's id.
   */
  async createInTx(tx: Tx, ctx: AuthContext, input: CreditNoteInput): Promise<number> {
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > FINANCE_LIMITS.maxReason) {
      throw invalid('reason', 'length', `1 to ${FINANCE_LIMITS.maxReason} characters`);
    }
    if (input.lines.length === 0) throw invalid('lines', 'min', 'at least one line');
    if (input.lines.length > FINANCE_LIMITS.maxCreditNoteLines) {
      throw invalid('lines', 'max', `at most ${FINANCE_LIMITS.maxCreditNoteLines} lines`);
    }
    const seen = new Set<number>();
    input.lines.forEach((line, index) => {
      if (seen.has(line.invoiceLineId)) {
        throw invalid(`lines[${index}].invoiceLineId`, 'unique', 'listed once');
      }
      seen.add(line.invoiceLineId);
      const given = line.qtyBase ?? line.qty;
      if (!given || !given.gt(0) || given.decimalPlaces() > QTY_SCALE) {
        throw invalid(`lines[${index}].qty`, 'positive', 'a positive quantity with 3 decimals');
      }
    });
    const noteDate = input.noteDate ?? businessDate();
    assertNotFuture(noteDate, 'noteDate');
    if (input.warehouseId !== null) this.scope.assertCanWriteWarehouse(ctx, input.warehouseId);
    if (input.warehouseId === null && input.binId !== null) {
      throw invalid('binId', 'warehouse', 'a bin needs its warehouse');
    }
    input.lines.forEach((line, index) => {
      if (input.warehouseId === null && line.binId != null) {
        throw invalid(`lines[${index}].binId`, 'warehouse', 'a bin needs its warehouse');
      }
    });
    {
      const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, input.invoiceId));
      if (!invoice) throw notFound('invoice', input.invoiceId);
      this.assertIssued(invoice);
      const rows = await tx
        .select()
        .from(invoiceLines)
        .where(
          and(
            eq(invoiceLines.invoiceId, invoice.id),
            inArray(
              invoiceLines.id,
              input.lines.map((line) => line.invoiceLineId),
            ),
          ),
        );
      const byId = new Map(rows.map((row) => [row.id, row]));
      if (input.warehouseId !== null && invoice.orderId !== null) {
        await this.sales.lockExpiryReturnsInTx(
          tx,
          invoice.orderId,
          rows.flatMap((row) => (row.orderLineId === null ? [] : [row.orderLineId])),
        );
      }
      const refunded = await tx
        .select({
          lineId: creditNoteLines.invoiceLineId,
          total: sql<string>`sum(${creditNoteLines.total})::text`,
        })
        .from(creditNoteLines)
        .innerJoin(creditNotes, eq(creditNotes.id, creditNoteLines.creditNoteId))
        .where(eq(creditNotes.invoiceId, invoice.id))
        .groupBy(creditNoteLines.invoiceLineId);
      const refundedMoney = new Map(refunded.map((row) => [row.lineId, new Decimal(row.total)]));
      // A quantity given in base units of a line sold in a larger unit (pieces out of a box) is
      // written in the product base unit: a part of a box is no whole quantity of the box.
      const baseUnits = input.lines.some((line) => line.qtyBase !== undefined)
        ? await this.units.baseUnits([...new Set(rows.map((row) => row.productId))], tx)
        : new Map<number, { unitId: number; uomName: string }>();
      const lines = input.lines.map((line, index) => {
        const row = byId.get(line.invoiceLineId);
        if (!row) {
          throw invalid(`lines[${index}].invoiceLineId`, 'ofInvoice', 'a line of the invoice');
        }
        const base =
          line.qtyBase !== undefined && !row.factorSnapshot.eq(1)
            ? baseUnits.get(row.productId)
            : undefined;
        if (line.qtyBase !== undefined && !row.factorSnapshot.eq(1) && !base) {
          throw new Error(`product ${row.productId} has no base unit`);
        }
        // In the line's unit for the money; a quantity given in base units is divided back.
        const qty = line.qtyBase ? line.qtyBase.div(row.factorSnapshot) : (line.qty as Decimal);
        const qtyBase = line.qtyBase ?? qty.times(row.factorSnapshot);
        const remaining = row.qtyBase.minus(row.returnedBase);
        if (qtyBase.gt(remaining)) {
          throw invalid(
            `lines[${index}].qty`,
            'max',
            `at most ${remaining.div(row.factorSnapshot).toFixed()} ${row.uomName} left to return`,
          );
        }
        const subtotal = toWholeMnt(row.unitPrice.times(qty));
        const sharedDiscount = qty.eq(row.qty)
          ? row.discountAmount
          : toWholeMnt(row.discountAmount.times(qty).div(row.qty));
        const remainingTotal = Decimal.max(row.total.minus(refundedMoney.get(row.id) ?? 0), 0);
        // Bonus quantities are physical units, not additional paid units. The last return
        // takes the remaining amount, within its existing rounded subtotal ceiling.
        const total = qtyBase.eq(remaining)
          ? Decimal.min(subtotal, remainingTotal)
          : Decimal.min(Decimal.max(subtotal.minus(sharedDiscount), 0), remainingTotal);
        const discountAmount = subtotal.minus(total);
        const split = taxSplit(total, row.vatRatePct, row.cityTaxRatePct);
        return {
          lineNo: index + 1,
          invoiceLineId: row.id,
          productId: row.productId,
          productUnitId: base?.unitId ?? row.productUnitId,
          uomName: base?.uomName ?? row.uomName,
          qty: base ? qtyBase : qty,
          factorSnapshot: base ? new Decimal(1) : row.factorSnapshot,
          qtyBase,
          unitPrice: base
            ? row.unitPrice.div(row.factorSnapshot).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            : row.unitPrice,
          subtotal,
          discountAmount,
          total,
          vatAmount: split.vat,
          cityTaxAmount: split.cityTax,
          binId: line.binId ?? null,
        };
      });
      const sum = (pick: (line: (typeof lines)[number]) => Decimal) =>
        lines.reduce((acc, line) => acc.plus(pick(line)), new Decimal(0));
      const totals = {
        subtotal: sum((line) => line.subtotal),
        discountTotal: sum((line) => line.discountAmount),
        total: sum((line) => line.total),
        vatTotal: sum((line) => line.vatAmount),
        cityTaxTotal: sum((line) => line.cityTaxAmount),
      };
      if (!totals.total.gt(0)) throw invalid('lines', 'amount', 'the note amounts to nothing');
      const bin =
        input.warehouseId === null
          ? null
          : input.binId === null
            ? await this.bins.systemBin(input.warehouseId, 'RETURNS', tx)
            : await this.bins.get(input.binId, tx);
      if (bin && bin.warehouseId !== input.warehouseId) {
        throw invalid('binId', 'ofWarehouse', 'a bin of the warehouse');
      }
      for (const binId of new Set(
        lines.flatMap((line) => (line.binId === null ? [] : [line.binId])),
      )) {
        const own = await this.bins.get(binId, tx);
        if (own.warehouseId !== input.warehouseId) {
          throw invalid('lines', 'binOfWarehouse', 'every line bin is a bin of the warehouse');
        }
      }
      const number = await this.settings.allocateNumber(tx, 'CREDIT_NOTE', noteDate);
      const [note] = await tx
        .insert(creditNotes)
        .values({
          number,
          invoiceId: invoice.id,
          customerId: invoice.customerId,
          noteDate,
          reason,
          warehouseId: input.warehouseId,
          binId: bin?.id ?? null,
          ...totals,
          postingDeferred: input.deferPosting === true,
          createdBy: ctx.userId,
        })
        .returning({ id: creditNotes.id });
      if (!note) throw new Error('credit_notes insert returned no row');
      const inserted = await tx
        .insert(creditNoteLines)
        .values(lines.map((line) => ({ ...line, creditNoteId: note.id })))
        .returning({ id: creditNoteLines.id, lineNo: creditNoteLines.lineNo });
      const lineIds = new Map(inserted.map((row) => [row.lineNo, row.id]));
      // Lock order (docs/modules/finance.md §4): the stock first, then the customer, then the invoice.
      if (input.warehouseId !== null && bin) {
        const warehouseId = input.warehouseId;
        const movements: Movement[] = lines.map((line) => ({
          docType: 'CN',
          docId: note.id,
          docLineId: lineIds.get(line.lineNo) ?? 0,
          movementType: 'RETURN_IN',
          leg: 1,
          warehouseId,
          binId: line.binId ?? bin.id,
          productId: line.productId,
          qtyBase: line.qtyBase,
          enteredQty: line.qty,
          productUnitId: line.productUnitId,
          factorSnapshot: line.factorSnapshot,
        }));
        await this.posting.post(tx, ctx, {
          docs: [{ docType: 'CN', docId: note.id, external: true }],
          movements,
        });
        if (invoice.orderId !== null) {
          const returnedAt = new Date();
          for (const line of lines) {
            const original = byId.get(line.invoiceLineId);
            const returnLineId = lineIds.get(line.lineNo);
            if (original?.orderLineId == null || returnLineId === undefined) continue;
            await this.sales.recordExpiryReturnInTx(tx, ctx, {
              orderId: invoice.orderId,
              orderLineId: original.orderLineId,
              returnId: note.id,
              returnLineId,
              qtyBase: line.qtyBase,
              returnedAt,
            });
          }
        }
      }
      await this.customers.lockForUpdate(tx, invoice.customerId);
      const [locked] = await tx
        .select()
        .from(invoices)
        .where(eq(invoices.id, invoice.id))
        .for('update');
      if (!locked) throw notFound('invoice', invoice.id);
      this.assertIssued(locked);
      for (const line of lines) {
        const original = byId.get(line.invoiceLineId);
        if (!original) throw new Error('credit note source line disappeared');
        const [updated] = await tx
          .update(invoiceLines)
          .set({
            returnedBase: sql`${invoiceLines.returnedBase} + ${line.qtyBase.toFixed(3)}::numeric`,
          })
          .where(
            and(
              eq(invoiceLines.id, line.invoiceLineId),
              eq(invoiceLines.returnedBase, original.returnedBase),
            ),
          )
          .returning({ id: invoiceLines.id });
        // Preserve stock → customer → invoice lock order. If another return committed
        // after our source read, roll back its stale amounts, stock and expiry reversal.
        if (!updated) throw invalid('lines', 'changed', 'the invoice was returned; reload it');
      }
      // The note settles its own invoice up to what is open; the rest stays the customer's credit.
      // A deferred note (ADR-0351) settles nothing yet: its entry is posted by `postDeferredInTx`.
      const allocated = input.deferPosting
        ? new Decimal(0)
        : Decimal.min(totals.total, locked.openAmount);
      if (!input.deferPosting) {
        const entryId = await this.postCreditNoteInTx(tx, ctx, {
          id: note.id,
          number,
          customerId: invoice.customerId,
          invoiceId: invoice.id,
          noteDate,
          settles: allocated,
          branchId: invoice.branchId,
          ...totals,
        });
        await tx
          .update(creditNotes)
          .set({ journalEntryId: entryId })
          .where(eq(creditNotes.id, note.id));
      }
      await this.audit.record(tx, ctx, {
        action: 'CREATE',
        entity: 'credit_notes',
        entityId: note.id,
        after: {
          number,
          invoiceNumber: invoice.number,
          total: totals.total.toFixed(2),
          allocated: allocated.toFixed(2),
          warehouseId: input.warehouseId,
          lines: lines.map((line) => ({
            invoiceLineId: line.invoiceLineId,
            qty: line.qty.toFixed(),
          })),
        },
      });
      return note.id;
    }
  }

  /**
   * Posts the entries of notes made with `deferPosting` (ADR-0351: the last warehouse of a return
   * was closed), in id order, dated today: each settles its invoice up to what is still open, so
   * the receivable falls by all of them at once. Lock order: the customer, then the invoice.
   */
  async postDeferredInTx(tx: Tx, ctx: AuthContext, noteIds: readonly number[]): Promise<void> {
    if (noteIds.length === 0) return;
    const notes = await tx
      .select()
      .from(creditNotes)
      .where(inArray(creditNotes.id, [...noteIds]))
      .orderBy(asc(creditNotes.id));
    const noteDate = businessDate();
    for (const note of notes) {
      if (!note.postingDeferred) continue;
      await this.customers.lockForUpdate(tx, note.customerId);
      const [locked] = await tx
        .select()
        .from(invoices)
        .where(eq(invoices.id, note.invoiceId))
        .for('update');
      if (!locked) throw notFound('invoice', note.invoiceId);
      this.assertIssued(locked);
      const allocated = Decimal.min(note.total, locked.openAmount);
      const entryId = await this.postCreditNoteInTx(tx, ctx, {
        id: note.id,
        number: note.number,
        customerId: note.customerId,
        invoiceId: note.invoiceId,
        noteDate,
        settles: allocated,
        total: note.total,
        vatTotal: note.vatTotal,
        cityTaxTotal: note.cityTaxTotal,
        branchId: locked.branchId,
      });
      await tx
        .update(creditNotes)
        .set({ journalEntryId: entryId, postingDeferred: false, noteDate })
        .where(eq(creditNotes.id, note.id));
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'credit_notes',
        entityId: note.id,
        after: { posted: true, noteDate, allocated: allocated.toFixed(2) },
      });
    }
  }

  async list(
    query: CreditNoteQuery,
  ): Promise<{ data: CreditNoteSummary[]; nextCursor: string | null }> {
    const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
    const filters: SQL[] = [];
    if (query.invoiceId) filters.push(eq(creditNotes.invoiceId, query.invoiceId));
    if (query.customerId) filters.push(eq(creditNotes.customerId, query.customerId));
    if (query.from) filters.push(sql`${creditNotes.noteDate} >= ${query.from}`);
    if (query.to) filters.push(sql`${creditNotes.noteDate} <= ${query.to}`);
    const after = decodeCursor(query.cursor);
    if (typeof after?.id === 'number') filters.push(sql`${creditNotes.id} < ${after.id}`);
    const rows = await this.db
      .select(this.summaryColumns())
      .from(creditNotes)
      .leftJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
      .where(filters.length ? and(...filters) : undefined)
      .orderBy(desc(creditNotes.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.note.id }));
    return { data: await this.summaries(page.data), nextCursor: page.nextCursor };
  }

  async get(id: number): Promise<CreditNoteDetail> {
    const [row] = await this.db
      .select(this.summaryColumns())
      .from(creditNotes)
      .leftJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
      .where(eq(creditNotes.id, id));
    if (!row) throw notFound('credit_note', id);
    const [summary] = await this.summaries([row]);
    if (!summary) throw notFound('credit_note', id);
    const lines = await this.db
      .select({
        line: creditNoteLines,
        sku: invoiceLines.productSku,
        name: invoiceLines.productName,
      })
      .from(creditNoteLines)
      .innerJoin(invoiceLines, eq(invoiceLines.id, creditNoteLines.invoiceLineId))
      .where(eq(creditNoteLines.creditNoteId, id))
      .orderBy(asc(creditNoteLines.lineNo));
    return {
      ...summary,
      lines: lines.map(({ line, sku, name }) => ({
        id: line.id,
        lineNo: line.lineNo,
        invoiceLineId: line.invoiceLineId,
        productId: line.productId,
        productSku: sku,
        productName: name,
        productUnitId: line.productUnitId,
        uomName: line.uomName,
        qty: line.qty,
        factorSnapshot: line.factorSnapshot,
        qtyBase: line.qtyBase,
        unitPrice: line.unitPrice,
        subtotal: line.subtotal,
        discountAmount: line.discountAmount,
        total: line.total,
        vatAmount: line.vatAmount,
        cityTaxAmount: line.cityTaxAmount,
      })),
    };
  }

  private assertIssued(invoice: { number: string; status: string }): void {
    if (invoice.status !== 'ISSUED') {
      throw new AppError(
        'INVOICE_STATE_INVALID',
        `invoice ${invoice.number} is ${invoice.status}`,
        {
          number: invoice.number,
          status: invoice.status,
        },
      );
    }
  }

  private summaryColumns() {
    return {
      note: creditNotes,
      invoiceNumber: invoices.number,
      lineCount: sql<string>`(SELECT count(*) FROM credit_note_lines l WHERE l.credit_note_id = credit_notes.id)`,
    };
  }

  /**
   * Posts a credit note to the Finance Core as an AR_CREDIT of source BTO (ADR-0073 #3, ADR-0090):
   * the receivable's credit settles `settles` of its invoice's item, the rest stays an open credit.
   * Also used by the development re-post. Returns the journal entry's id.
   */
  async postCreditNoteInTx(
    tx: Tx,
    actor: Actor,
    note: {
      id: number;
      number: string;
      customerId: number;
      invoiceId: number;
      noteDate: string;
      settles: Decimal;
      total: Decimal;
      vatTotal: Decimal;
      cityTaxTotal: Decimal;
      branchId: number | null;
    },
  ): Promise<number | null> {
    const party = await this.parties.customerPartyIn(tx, note.customerId);
    const lines = creditNoteEntryLines(note);
    const result = await this.intake.submitInTx(
      tx,
      this.books.source(actor),
      {
        source: {
          system: BTO_SOURCE,
          docType: FIN_DOC_TYPES.SALES_RETURN.docType,
          docId: String(note.id),
          docNo: note.number,
        },
        body: {
          action: 'POST',
          documentType: FIN_DOC_TYPES.SALES_RETURN.code,
          documentDate: note.noteDate,
          currency: 'MNT',
          party,
          description: documentLabel(note.number, party.name),
          controlTotal: controlTotal(lines),
          lines: intakeLines(lines),
        },
      },
      note.branchId,
    );
    return entryIdOf(result);
  }

  private async summaries(
    rows: {
      note: NoteRow;
      invoiceNumber: string | null;
      lineCount: string;
    }[],
  ): Promise<CreditNoteSummary[]> {
    if (rows.length === 0) return [];
    const customers = new Map(
      (await this.customers.getMany(rows.map((row) => row.note.customerId))).map((customer) => [
        customer.id,
        customer,
      ]),
    );
    const warehouses = new Map((await this.org.listWarehouses()).map((w) => [w.id, w.name]));
    const binIds = rows.flatMap((row) => (row.note.binId === null ? [] : [row.note.binId]));
    const bins = new Map((await this.bins.getMany(binIds)).map((bin) => [bin.id, bin.code]));
    const names = await this.names.namesOf(
      rows.flatMap((row) => (row.note.createdBy === null ? [] : [row.note.createdBy])),
    );
    const documents = await this.reader.documentsOfSource(this.books.source(), {
      company: await this.books.company(),
      system: BTO_SOURCE,
      docType: FIN_DOC_TYPES.SALES_RETURN.docType,
      docIds: rows.map((row) => String(row.note.id)),
    });
    return rows.map(({ note, invoiceNumber, lineCount }) => {
      const document = documents.get(String(note.id));
      return {
        id: note.id,
        number: note.number,
        invoiceId: note.invoiceId,
        invoiceNumber: invoiceNumber ?? '',
        customerId: note.customerId,
        customerCode: customers.get(note.customerId)?.code ?? '',
        customerName: customers.get(note.customerId)?.name ?? '',
        noteDate: note.noteDate,
        reason: note.reason,
        warehouseId: note.warehouseId,
        warehouseName:
          note.warehouseId === null ? null : (warehouses.get(note.warehouseId) ?? null),
        binId: note.binId,
        binCode: note.binId === null ? null : (bins.get(note.binId) ?? null),
        subtotal: note.subtotal,
        discountTotal: note.discountTotal,
        total: note.total,
        vatTotal: note.vatTotal,
        cityTaxTotal: note.cityTaxTotal,
        allocatedAmount: document?.settled ?? new Decimal(0),
        journalEntryId: note.journalEntryId,
        journalNumber: document?.journalNo ?? null,
        lineCount: Number.parseInt(lineCount, 10),
        createdAt: note.createdAt,
        createdByName: note.createdBy === null ? null : (names.get(note.createdBy) ?? null),
      };
    });
  }
}

/**
 * A credit note's lines (ADR-0060 #6): Dr sales returns net of the taxes, Dr the taxes payable
 * with their base, Cr receivables settling its invoice for `settles` (none when nothing is open);
 * zero lines skipped.
 */
export function creditNoteEntryLines(note: {
  invoiceId: number;
  settles: Decimal;
  total: Decimal;
  vatTotal: Decimal;
  cityTaxTotal: Decimal;
}): RoleLine[] {
  const zero = new Decimal(0);
  const lines: RoleLine[] = [];
  const net = note.total.minus(note.vatTotal).minus(note.cityTaxTotal);
  if (net.gt(0)) lines.push({ role: 'SALES_RETURN', debit: net, credit: zero });
  if (note.vatTotal.gt(0)) {
    lines.push({ role: 'VAT_PAYABLE', debit: note.vatTotal, credit: zero, taxBase: net });
  }
  if (note.cityTaxTotal.gt(0)) {
    lines.push({ role: 'CITY_TAX_PAYABLE', debit: note.cityTaxTotal, credit: zero, taxBase: net });
  }
  lines.push({
    role: 'AR',
    debit: zero,
    credit: note.total,
    ...(note.settles.gt(0)
      ? {
          extra: {
            settles: [
              {
                target: {
                  system: BTO_SOURCE,
                  docType: FIN_DOC_TYPES.SALES_INVOICE.docType,
                  docId: String(note.invoiceId),
                },
                amount: note.settles.toFixed(2),
              },
            ],
          },
        }
      : {}),
  });
  return lines;
}
