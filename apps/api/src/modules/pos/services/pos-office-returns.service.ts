import { cityRatesForSale } from './pos-city-tax';
import { taxSplit, refundTaxSplit } from '@tugeel/shared/mn';
import { Inject, Injectable } from '@nestjs/common';
import type { GlRole } from '@tugeel/shared/finance';
import mn from '@tugeel/shared/i18n/mn.json';
import { formatDocNumber } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import {
  OFFICE_RETURN_DOC_TYPE,
  OFFICE_RETURN_LIMITS,
  type OfficeReturnBlock,
  type OfficeReturnMode,
  type OfficeReturnReceiptState,
  type OfficeReturnSide,
  officeReturnAmount,
  officeReturnDifference,
  withinReturnWindow,
} from '@tugeel/shared/pos';
import { businessDate, businessYear } from '@tugeel/shared/time';
import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound } from '../../../common/errors/app-error';
import { DEFAULT_PAGE_LIMIT, decodeCursor, toPage } from '../../../common/pagination/page';
import { CatalogService, TaxService } from '../../catalog';
import {
  GlAccountsService,
  type JournalLineInput,
  JournalService,
  MoneyAccountsService,
  PaymentsService,
  PosCreditService,
} from '../../finance';
import {
  AuditService,
  type AuthContext,
  NumberingService,
  OrgService,
  UserNamesService,
} from '../../identity';
import { BinsService, type Movement, StockPostingService } from '../../inventory';
import { CustomersService } from '../../partners';
import { PriceQuoteService } from '../../pricing';
import {
  posOfficeReturnLines,
  posOfficeReturnSettings,
  posOfficeReturns,
  posSaleLines,
  posSaleLoyalty,
  posSales,
  posTenders,
} from '../schema';
import { PosSettingsService } from './pos-settings.service';
import { PosTillsService } from './pos-tills.service';

const ZERO = new Decimal(0);
const MONEY_SCALE = 2;
const QTY_SCALE = 3;
/** A typed part of a receipt number is searched from this many characters on. */
const OFFICE_RETURN_SEARCH_MIN = 4;
const OFFICE_RETURN_SEARCH_MATCHES = 11;

export interface OfficeReturnSettings {
  moneyAccountId: number | null;
  moneyAccountCode: string | null;
  moneyAccountName: string | null;
  windowDays: number;
}

/** A sold line as the return screen shows it: what is left of it to take back. */
export interface ReturnableLine {
  saleLineId: number;
  lineNo: number;
  productId: number;
  productUnitId: number;
  sku: string;
  name: string;
  uomName: string;
  qty: Decimal;
  unitPrice: Decimal;
  total: Decimal;
  /** In the sold unit. */
  returnableQty: Decimal;
  /** The money of everything left of the line. */
  returnableAmount: Decimal;
}

export interface ReturnableSale {
  saleId: number;
  number: string;
  soldAt: Date;
  soldDay: string;
  tillName: string;
  warehouseId: number;
  warehouseName: string | null;
  total: Decimal;
  ebarimtStatus: string;
  windowDays: number;
  withinWindow: boolean;
  /** Why the office cannot take it back (it goes to its till); null when it can. */
  block: OfficeReturnBlock | null;
  /**
   * Sold wholly on credit (ADR-0364): it is returned in mode CREDIT and in no other, off the debt
   * of `creditCustomerName`.
   */
  creditOnly: boolean;
  creditCustomerName: string | null;
  lines: ReturnableLine[];
}

export interface OfficeReturnInput {
  saleId: number;
  mode: OfficeReturnMode;
  lines: readonly { saleLineId: number; qty: Decimal; damaged: boolean }[];
  /** The goods handed over in an exchange, in their units; empty in every other mode. */
  given: readonly { productUnitId: number; qty: Decimal }[];
  note: string | null;
}

/** What an input would move, before anything is written (the screen's live sums). */
export interface OfficeReturnQuote {
  returned: TaxedLine[];
  given: TaxedLine[];
  returnedTotal: Decimal;
  givenTotal: Decimal;
  /** Positive: paid to the customer; negative: taken from the customer. */
  difference: Decimal;
}

type TaxedLine = PricedLine & { cityTaxAmount: Decimal; cityTaxRatePct: Decimal };

export interface PricedLine {
  side: OfficeReturnSide;
  saleLineId: number | null;
  productId: number;
  productUnitId: number;
  sku: string;
  name: string;
  uomName: string;
  qty: Decimal;
  factorSnapshot: Decimal;
  qtyBase: Decimal;
  unitPrice: Decimal;
  total: Decimal;
  vatRatePct: Decimal;
  vatAmount: Decimal;
  damaged: boolean;
}

export interface OfficeReturnRow {
  id: number;
  number: string;
  saleId: number;
  saleNumber: string;
  warehouseId: number;
  warehouseName: string | null;
  mode: OfficeReturnMode;
  returnedDay: string;
  returnedTotal: Decimal;
  givenTotal: Decimal;
  difference: Decimal;
  moneyAccountName: string | null;
  paymentId: number | null;
  paymentNumber: string | null;
  journalNumber: string | null;
  /** The credit note of a CREDIT return (ADR-0364); null in the other modes. */
  creditNoteId: number | null;
  creditNoteNumber: string | null;
  receiptState: OfficeReturnReceiptState;
  note: string | null;
  createdByName: string | null;
  createdAt: Date;
}

/**
 * A sale sold wholly on credit (ADR-0364): its return takes the goods' money off the customer's
 * debt, the invoice the till's sale became.
 */
function soldOnCredit(sale: {
  total: Decimal;
  creditTotal: Decimal;
  invoiceId: number | null;
}): boolean {
  return sale.total.gt(0) && sale.creditTotal.eq(sale.total) && sale.invoiceId !== null;
}

export interface OfficeReturnDetail extends OfficeReturnRow {
  returnedVat: Decimal;
  givenVat: Decimal;
  lines: (PricedLine & { id: number; lineNo: number })[];
}

/**
 * The entry of an office return beside its cash voucher (ADR-0350). The voucher moves `paid`
 * (positive: out of the cash box, negative: into it) against the SALES_RETURN account; this entry
 * moves the VAT off it, and for an exchange books the goods given as a sale: signed (debit
 * positive) SALES_RETURN = returned net − paid, VAT_PAYABLE = returned VAT − given VAT,
 * POS_SALES = −(given net). Zero lines are left out; none at all when nothing is left to book.
 */
export function officeReturnJournalLines(input: {
  returnedTotal: Decimal;
  returnedVat: Decimal;
  givenTotal: Decimal;
  givenVat: Decimal;
  returnedCity?: Decimal;
  givenCity?: Decimal;
  cityBase?: Decimal;
  paid: Decimal;
}): JournalLineInput[] {
  const returnedNet = input.returnedTotal.minus(input.returnedVat).minus(input.returnedCity ?? 0);
  const givenNet = input.givenTotal.minus(input.givenVat).minus(input.givenCity ?? 0);
  const signed: { role: GlRole; amount: Decimal }[] = [
    { role: 'SALES_RETURN', amount: returnedNet.minus(input.paid) },
    { role: 'VAT_PAYABLE', amount: input.returnedVat.minus(input.givenVat) },
    { role: 'POS_SALES', amount: givenNet.negated() },
    { role: 'CITY_TAX_PAYABLE', amount: (input.returnedCity ?? ZERO).minus(input.givenCity ?? 0) },
  ];
  return signed
    .filter((entry) => !entry.amount.isZero())
    .map((entry) => ({
      role: entry.role,
      debit: entry.amount.gt(0) ? entry.amount : ZERO,
      credit: entry.amount.lt(0) ? entry.amount.negated() : ZERO,
      ...(entry.role === 'CITY_TAX_PAYABLE' ? { taxBase: input.cityBase } : {}),
      ...(entry.role === 'VAT_PAYABLE' ? { taxBase: returnedNet.minus(givenNet).abs() } : {}),
    }));
}

/**
 * «Супермаркет → Супермаркетын буцаалт» (ADR-0350): the floor organiser takes a till's sale back at
 * the office. The goods come back onto the hall the sale sold from (its DAMAGED bin when marked);
 * a cash return pays their money from the store's cash box at once (a voucher); an exchange hands
 * other goods over from the same hall at today's retail price and moves only the difference. A sale
 * sold wholly on credit (ADR-0364) has one way, CREDIT: the goods come back and a credit note takes
 * their money off the customer's debt; no money moves and nothing is given. One transaction: the
 * stock document PR, the entry and the voucher (or the credit note) stand or fall together. The
 * till's shift and its drawer are not touched.
 */
@Injectable()
export class PosOfficeReturnsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly names: UserNamesService,
    private readonly org: OrgService,
    private readonly catalog: CatalogService,
    private readonly tax: TaxService,
    private readonly quotes: PriceQuoteService,
    private readonly bins: BinsService,
    private readonly posting: StockPostingService,
    private readonly accounts: GlAccountsService,
    private readonly moneyAccounts: MoneyAccountsService,
    private readonly journal: JournalService,
    private readonly payments: PaymentsService,
    private readonly tills: PosTillsService,
    private readonly credit: PosCreditService,
    private readonly posSettings: PosSettingsService,
    private readonly customers: CustomersService,
  ) {}

  // ------------------------------------------------------------------------------ settings

  async settings(executor: Db | Tx = this.db): Promise<OfficeReturnSettings> {
    const [row] = await executor
      .select()
      .from(posOfficeReturnSettings)
      .where(eq(posOfficeReturnSettings.id, 1));
    const moneyAccountId = row?.moneyAccountId ?? null;
    const account =
      moneyAccountId === null ? null : await this.moneyAccounts.get(moneyAccountId, executor);
    return {
      moneyAccountId,
      moneyAccountCode: account?.code ?? null,
      moneyAccountName: account?.name ?? null,
      windowDays: row?.windowDays ?? OFFICE_RETURN_LIMITS.defaultWindowDays,
    };
  }

  async saveSettings(
    ctx: AuthContext,
    input: { moneyAccountId: number | null; windowDays: number },
  ): Promise<OfficeReturnSettings> {
    if (
      !Number.isInteger(input.windowDays) ||
      input.windowDays < 0 ||
      input.windowDays > OFFICE_RETURN_LIMITS.maxWindowDays
    ) {
      throw invalid('windowDays', 'range', `0 to ${OFFICE_RETURN_LIMITS.maxWindowDays}`);
    }
    await inTransaction(this.db, async (tx) => {
      if (input.moneyAccountId !== null) {
        const account = await this.moneyAccounts.get(input.moneyAccountId, tx);
        if (account.kind !== 'CASH' || account.status !== 'ACTIVE') {
          throw invalid('moneyAccountId', 'cash', 'an active cash box');
        }
      }
      const before = await this.settings(tx);
      await tx
        .insert(posOfficeReturnSettings)
        .values({
          id: 1,
          moneyAccountId: input.moneyAccountId,
          windowDays: input.windowDays,
          updatedBy: ctx.userId,
        })
        .onConflictDoUpdate({
          target: posOfficeReturnSettings.id,
          set: {
            moneyAccountId: input.moneyAccountId,
            windowDays: input.windowDays,
            updatedBy: ctx.userId,
            updatedAt: sql`now()`,
          },
        });
      await this.audit.record(tx, ctx, {
        action: 'UPDATE',
        entity: 'pos_office_return_settings',
        entityId: 1,
        before: { moneyAccountId: before.moneyAccountId, windowDays: before.windowDays },
        after: { moneyAccountId: input.moneyAccountId, windowDays: input.windowDays },
      });
    });
    return this.settings();
  }

  // ------------------------------------------------------------------------------ reading

  /**
   * The sale the return screen opens for what was typed: the receipt whose number is exactly that,
   * else the newest whose number contains it («261212-0866» finds «К1-261212-0866», owner
   * 2026-12-13); the other receipts that contain it are named so the screen can offer them. A Latin
   * «K» finds till «К».
   */
  async findSale(number: string): Promise<ReturnableSale & { others: string[] }> {
    const typed = number.trim();
    const candidates = [...new Set([typed, typed.toUpperCase().replace(/K/g, 'К')])];
    const [exact] = await this.db
      .select({ id: posSales.id })
      .from(posSales)
      .where(and(inArray(posSales.number, candidates), eq(posSales.kind, 'SALE')))
      .orderBy(desc(posSales.id))
      .limit(1);
    if (exact) return { ...(await this.returnable(exact.id)), others: [] };
    const found =
      typed.length < OFFICE_RETURN_SEARCH_MIN
        ? []
        : await this.db
            .select({ id: posSales.id, number: posSales.number })
            .from(posSales)
            .where(
              and(
                or(
                  ...candidates.map(
                    (candidate) =>
                      sql`${posSales.number} ILIKE ${`%${candidate.replace(/[\\%_]/g, '\\$&')}%`}`,
                  ),
                ),
                eq(posSales.kind, 'SALE'),
              ),
            )
            .orderBy(desc(posSales.id))
            .limit(OFFICE_RETURN_SEARCH_MATCHES);
    const [first, ...rest] = found;
    if (!first) {
      throw new AppError('NOT_FOUND', `pos sale ${typed} not found`, { number: typed });
    }
    return { ...(await this.returnable(first.id)), others: rest.map((sale) => sale.number) };
  }

  async returnable(saleId: number, executor: Db | Tx = this.db): Promise<ReturnableSale> {
    const [sale] = await executor.select().from(posSales).where(eq(posSales.id, saleId));
    if (!sale || sale.kind !== 'SALE') throw notFound('pos_sale', saleId);
    const lines = await executor
      .select()
      .from(posSaleLines)
      .where(eq(posSaleLines.saleId, saleId))
      .orderBy(asc(posSaleLines.lineNo));
    const refunded = await this.refundedOf(executor, saleId);
    const settings = await this.settings(executor);
    const till = await this.tills.get(sale.tillId, executor);
    const warehouses = new Map((await this.org.listWarehouses()).map((w) => [w.id, w.name]));
    const creditOnly = soldOnCredit(sale);
    const [charged] =
      creditOnly && sale.customerId !== null
        ? await this.customers.getMany([sale.customerId], executor)
        : [];
    return {
      saleId: sale.id,
      number: sale.number,
      soldAt: sale.soldAt,
      soldDay: sale.soldDay,
      tillName: till.name,
      warehouseId: till.warehouseId,
      warehouseName: warehouses.get(till.warehouseId) ?? null,
      total: sale.total,
      ebarimtStatus: sale.ebarimtStatus,
      windowDays: settings.windowDays,
      withinWindow: withinReturnWindow(sale.soldDay, businessDate(), settings.windowDays),
      block: await this.blockOf(executor, sale, lines),
      creditOnly,
      creditCustomerName: charged?.name ?? null,
      lines: lines.map((line) => {
        const remaining = line.qtyBase.minus(line.returnedBase);
        return {
          saleLineId: line.id,
          lineNo: line.lineNo,
          productId: line.productId,
          productUnitId: line.productUnitId,
          sku: line.productSku,
          name: line.productName,
          uomName: line.uomName,
          qty: line.qty,
          unitPrice: line.unitPrice,
          total: line.total,
          returnableQty: remaining.div(line.factorSnapshot),
          returnableAmount: officeReturnAmount({
            lineTotal: line.total,
            lineQtyBase: line.qtyBase,
            returnedBase: line.returnedBase,
            refunded: refunded.get(line.id) ?? ZERO,
            qtyBase: remaining,
          }),
        };
      }),
    };
  }

  /** What an input would move: the screen's sums while the organiser chooses. Writes nothing. */
  async quote(input: OfficeReturnInput): Promise<OfficeReturnQuote> {
    return inTransaction(this.db, async (tx) => {
      const { priced } = await this.price(tx, input, false);
      return priced;
    });
  }

  async list(query: {
    saleId?: number;
    cursor?: string;
    limit?: number;
  }): Promise<{ data: OfficeReturnRow[]; nextCursor: string | null }> {
    const limit = Math.min(query.limit ?? DEFAULT_PAGE_LIMIT, 50);
    const after = decodeCursor(query.cursor);
    const conditions = [];
    if (query.saleId) conditions.push(eq(posOfficeReturns.saleId, query.saleId));
    if (after && typeof after.id === 'number') conditions.push(lt(posOfficeReturns.id, after.id));
    const rows = await this.db
      .select()
      .from(posOfficeReturns)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(posOfficeReturns.id))
      .limit(limit + 1);
    const page = toPage(rows, limit, (row) => ({ id: row.id }));
    return { data: await this.rowsOf(page.data, this.db), nextCursor: page.nextCursor };
  }

  async get(id: number, executor: Db | Tx = this.db): Promise<OfficeReturnDetail> {
    const [row] = await executor.select().from(posOfficeReturns).where(eq(posOfficeReturns.id, id));
    if (!row) throw notFound('pos_office_return', id);
    const [summary] = await this.rowsOf([row], executor);
    if (!summary) throw notFound('pos_office_return', id);
    const lines = await executor
      .select()
      .from(posOfficeReturnLines)
      .where(eq(posOfficeReturnLines.returnId, id))
      .orderBy(asc(posOfficeReturnLines.lineNo));
    return {
      ...summary,
      returnedVat: row.returnedVat,
      givenVat: row.givenVat,
      lines: lines.map((line) => ({
        id: line.id,
        lineNo: line.lineNo,
        side: line.side,
        saleLineId: line.saleLineId,
        productId: line.productId,
        productUnitId: line.productUnitId,
        sku: line.productSku,
        name: line.productName,
        uomName: line.uomName,
        qty: line.qty,
        factorSnapshot: line.factorSnapshot,
        qtyBase: line.qtyBase,
        unitPrice: line.unitPrice,
        total: line.total,
        vatRatePct: line.vatRatePct,
        vatAmount: line.vatAmount,
        damaged: line.damaged,
      })),
    };
  }

  // ------------------------------------------------------------------------------ posting

  /**
   * «Буцаалт хийх»: the goods, the entry and the cash voucher in one transaction; for a sale on
   * credit the goods and its credit note (ADR-0364).
   */
  async create(ctx: AuthContext, input: OfficeReturnInput): Promise<number> {
    return inTransaction(this.db, async (tx) => {
      const { sale, priced } = await this.price(tx, input, true);
      const settings = await this.settings(tx);
      const till = await this.tills.get(sale.tillId, tx);
      const today = businessDate();
      const cityBase = (rows: typeof priced.returned) =>
        rows.reduce(
          (sum, row) =>
            row.cityTaxRatePct.gt(0)
              ? sum.plus(row.total).minus(row.vatAmount).minus(row.cityTaxAmount)
              : sum,
          ZERO,
        );
      const returnedVat = priced.returned.reduce((sum, line) => sum.plus(line.vatAmount), ZERO);
      const givenVat = priced.given.reduce((sum, line) => sum.plus(line.vatAmount), ZERO);
      // CASH pays everything returned; an exchange only the difference, either way; a return of a
      // credit sale moves no money (ADR-0364).
      const paid =
        input.mode === 'CASH'
          ? priced.returnedTotal
          : input.mode === 'CREDIT'
            ? ZERO
            : priced.difference;
      if (!paid.isZero() && settings.moneyAccountId === null) {
        throw new AppError('POS_OFFICE_RETURN_NOT_SET', 'the returns name no cash box', {});
      }
      const year = businessYear(new Date());
      const number = formatDocNumber(
        OFFICE_RETURN_DOC_TYPE,
        year,
        await this.numbering.next(tx, OFFICE_RETURN_DOC_TYPE, year),
      );
      const [header] = await tx
        .insert(posOfficeReturns)
        .values({
          number,
          saleId: sale.id,
          warehouseId: till.warehouseId,
          mode: input.mode,
          returnedDay: today,
          returnedTotal: priced.returnedTotal,
          returnedVat,
          givenTotal: priced.givenTotal,
          givenVat,
          moneyAccountId: paid.isZero() ? null : settings.moneyAccountId,
          // ADR-0350 #6: a cash return of a sale with a receipt in force cancels it and issues one
          // for the goods kept; an exchange leaves the receipt as it is (owner 2026-12-12).
          receiptState:
            input.mode === 'CASH' && sale.ebarimtStatus === 'CONFIRMED' ? 'PENDING' : 'NONE',
          note: input.note,
          createdBy: ctx.userId,
        })
        .returning({ id: posOfficeReturns.id });
      if (!header) throw new Error('pos_office_returns insert returned no row');
      const lines = await tx
        .insert(posOfficeReturnLines)
        .values(
          [...priced.returned, ...priced.given].map((line, index) => ({
            returnId: header.id,
            lineNo: index + 1,
            side: line.side,
            saleLineId: line.saleLineId,
            productId: line.productId,
            productUnitId: line.productUnitId,
            productSku: line.sku,
            productName: line.name,
            uomName: line.uomName,
            qty: line.qty,
            factorSnapshot: line.factorSnapshot,
            qtyBase: line.qtyBase,
            unitPrice: line.unitPrice,
            total: line.total,
            vatRatePct: line.vatRatePct,
            vatAmount: line.vatAmount,
            damaged: line.damaged,
          })),
        )
        .returning();
      // The sold lines remember what went back, so neither the till nor the office takes it twice.
      const taken = new Map<number, Decimal>();
      for (const line of priced.returned) {
        if (line.saleLineId === null) continue;
        taken.set(line.saleLineId, (taken.get(line.saleLineId) ?? ZERO).plus(line.qtyBase));
      }
      for (const [saleLineId, qtyBase] of [...taken].sort(([a], [b]) => a - b)) {
        await tx
          .update(posSaleLines)
          .set({
            returnedBase: sql`${posSaleLines.returnedBase} + ${qtyBase.toFixed(QTY_SCALE)}::numeric`,
          })
          .where(eq(posSaleLines.id, saleLineId));
      }

      // The hall the sale sold from: the goods come back onto it, the goods given leave it.
      const salesfloor = await this.bins.systemBin(till.warehouseId, 'SALESFLOOR', tx);
      const damaged = lines.some((line) => line.damaged)
        ? await this.bins.systemBin(till.warehouseId, 'DAMAGED', tx)
        : null;
      const movements: Movement[] = lines.map((line) => ({
        docType: OFFICE_RETURN_DOC_TYPE,
        docId: header.id,
        docLineId: line.id,
        movementType: line.side === 'RETURNED' ? ('RETURN_IN' as const) : ('POS_SALE' as const),
        leg: 1,
        warehouseId: till.warehouseId,
        binId: line.damaged && damaged ? damaged.id : salesfloor.id,
        productId: line.productId,
        qtyBase: line.side === 'RETURNED' ? line.qtyBase : line.qtyBase.negated(),
        enteredQty: line.qty,
        productUnitId: line.productUnitId,
        factorSnapshot: line.factorSnapshot,
      }));
      const posted = await this.posting.post(tx, ctx, {
        docs: [{ docType: OFFICE_RETURN_DOC_TYPE, docId: header.id, external: true }],
        movements,
      });
      for (const line of lines) {
        const type = line.side === 'RETURNED' ? 'RETURN_IN' : 'POS_SALE';
        const unitCost = posted.unitCosts.get(`${line.id}:${type}:1`);
        if (unitCost === undefined) continue;
        await tx
          .update(posOfficeReturnLines)
          .set({ unitCost })
          .where(eq(posOfficeReturnLines.id, line.id));
      }

      const text = `${number} · ${sale.number} - ${
        input.mode === 'CASH' ? mn.pos.officeReturns.cashText : mn.pos.officeReturns.exchangeText
      }`.slice(0, 300);
      // ADR-0364: the return of a credit sale is booked by its credit note alone (Dr sales returns
      // and VAT, Cr the customer's receivable), as the till's return of such a sale is.
      const creditNote =
        input.mode === 'CREDIT' ? await this.creditNoteOf(tx, ctx, sale, number, priced) : null;
      const journalLines =
        input.mode === 'CREDIT'
          ? []
          : officeReturnJournalLines({
              returnedTotal: priced.returnedTotal,
              returnedVat,
              givenTotal: priced.givenTotal,
              givenVat,
              returnedCity: priced.returned.reduce(
                (sum, line) => sum.plus(line.cityTaxAmount),
                ZERO,
              ),
              givenCity: priced.given.reduce((sum, line) => sum.plus(line.cityTaxAmount), ZERO),
              cityBase: cityBase(priced.returned).minus(cityBase(priced.given)).abs(),
              paid,
            });
      const entry =
        journalLines.length === 0
          ? null
          : await this.journal.post(tx, ctx, {
              entryDate: today,
              warehouseIds: [till.warehouseId],
              description: text,
              source: 'AUTO_POS_RETURN',
              sourceType: 'POS_RETURN',
              sourceId: header.id,
              lines: journalLines,
            });
      const voucher =
        paid.isZero() || settings.moneyAccountId === null
          ? null
          : await this.payments.recordInTx(
              tx,
              ctx,
              {
                kind: paid.gt(0) ? 'OTHER_OUT' : 'OTHER_IN',
                moneyAccountId: settings.moneyAccountId,
                customerId: null,
                glAccountId: (await this.accounts.byRole('SALES_RETURN', tx)).id,
                amount: paid.abs(),
                paidOn: today,
                description: text,
                reference: number,
                counterpartyName: sale.customerName,
                collectedBy: null,
              },
              // The route asked for `pos.returns.manage`; the voucher's own right is lent for this
              // call alone, as for a till's handed-in cash (ADR-0346).
              { tillHandin: true },
            );
      await tx
        .update(posOfficeReturns)
        .set({
          paymentId: voucher?.id ?? null,
          paymentNumber: voucher?.number ?? null,
          journalEntryId: entry?.id ?? null,
          journalNumber: entry?.number ?? null,
          creditNoteId: creditNote?.creditNoteId ?? null,
          creditNoteNumber: creditNote?.number ?? null,
        })
        .where(eq(posOfficeReturns.id, header.id));
      await this.audit.record(tx, ctx, {
        action: 'POST',
        entity: 'pos_office_returns',
        entityId: header.id,
        after: {
          number,
          sale: sale.number,
          mode: input.mode,
          returnedTotal: priced.returnedTotal.toFixed(MONEY_SCALE),
          givenTotal: priced.givenTotal.toFixed(MONEY_SCALE),
          paid: paid.toFixed(MONEY_SCALE),
          voucher: voucher?.number ?? null,
          entry: entry?.number ?? null,
          creditNote: creditNote?.number ?? null,
          lines: lines.length,
        },
      });
      return header.id;
    });
  }

  // ------------------------------------------------------------------------------ helpers

  /**
   * ADR-0364: the credit note of a returned credit sale, on the invoice the sale became. The whole
   * returned money is credited to the customer's receivable; it settles the invoice up to what is
   * still open of it, and what is over (the debt was paid meanwhile) stays an open credit of the
   * customer, as with the till's return (ADR-0109). No money is paid back here.
   */
  private async creditNoteOf(
    tx: Tx,
    ctx: AuthContext,
    sale: typeof posSales.$inferSelect,
    number: string,
    priced: OfficeReturnQuote,
  ): Promise<{ creditNoteId: number; number: string }> {
    if (sale.invoiceId === null) throw new Error(`credit sale ${sale.number} has no invoice`);
    const sold = new Map(
      (
        await tx
          .select({ id: posSaleLines.id, lineNo: posSaleLines.lineNo })
          .from(posSaleLines)
          .where(eq(posSaleLines.saleId, sale.id))
      ).map((line) => [line.id, line.lineNo]),
    );
    return this.credit.creditReturnInTx(tx, ctx, {
      number,
      invoiceId: sale.invoiceId,
      lines: priced.returned.map((line) => {
        const soldLineNo = line.saleLineId === null ? undefined : sold.get(line.saleLineId);
        if (soldLineNo === undefined) throw new Error('a returned line names its sold line');
        return {
          soldLineNo,
          qty: line.qty,
          total: line.total,
          vatAmount: line.vatAmount,
          cityTaxAmount: line.cityTaxAmount,
        };
      }),
      credit: priced.returnedTotal,
      cash: ZERO,
      // ADR-0300: as the till's return passes it (no cash line here, so it names no party).
      tillPartyCustomerId: (await this.posSettings.get(tx)).tillPartyCustomerId,
    });
  }

  /**
   * Checks an input against its sale and prices it. With `lock` the sale and its lines are held FOR
   * UPDATE (the posting); without, it only reads (the screen's sums).
   */
  private async price(
    tx: Tx,
    input: OfficeReturnInput,
    lock: boolean,
  ): Promise<{ sale: typeof posSales.$inferSelect; priced: OfficeReturnQuote }> {
    const saleQuery = tx.select().from(posSales).where(eq(posSales.id, input.saleId));
    const [sale] = lock ? await saleQuery.for('update') : await saleQuery;
    if (!sale || sale.kind !== 'SALE') throw notFound('pos_sale', input.saleId);
    const settings = await this.settings(tx);
    const today = businessDate();
    if (!withinReturnWindow(sale.soldDay, today, settings.windowDays)) {
      throw new AppError('POS_RETURN_WINDOW', `sale ${sale.number} is outside the return window`, {
        number: sale.number,
        soldDay: sale.soldDay,
        windowDays: settings.windowDays,
      });
    }
    const lineQuery = tx
      .select()
      .from(posSaleLines)
      .where(eq(posSaleLines.saleId, sale.id))
      .orderBy(asc(posSaleLines.id));
    const soldLines = lock ? await lineQuery.for('update') : await lineQuery;
    const block = await this.blockOf(tx, sale, soldLines);
    if (block) {
      throw new AppError('POS_OFFICE_RETURN_BLOCKED', `sale ${sale.number}: ${block}`, {
        number: sale.number,
        reason: block,
      });
    }
    if (input.lines.length === 0) throw invalid('lines', 'min', 'choose what comes back');
    if (input.lines.length + input.given.length > OFFICE_RETURN_LIMITS.maxLines) {
      throw invalid('lines', 'max', `at most ${OFFICE_RETURN_LIMITS.maxLines} lines`);
    }
    // ADR-0364: a sale sold wholly on credit comes off the debt, and only such a sale does.
    if (soldOnCredit(sale) !== (input.mode === 'CREDIT')) {
      throw invalid(
        'mode',
        'credit',
        soldOnCredit(sale)
          ? 'a sale on credit is returned off the debt (CREDIT)'
          : 'only a sale on credit is returned off a debt',
      );
    }
    if (input.mode !== 'EXCHANGE' && input.given.length > 0) {
      throw invalid('given', 'mode', 'only an exchange gives goods');
    }
    if (input.mode === 'EXCHANGE' && input.given.length === 0) {
      throw invalid('given', 'min', 'choose the goods given instead');
    }
    const cityRates = await cityRatesForSale(tx, sale.id);
    const byId = new Map(soldLines.map((line) => [line.id, line]));
    const refunded = await this.refundedOf(tx, sale.id);
    const seen = new Set<number>();
    const returned: TaxedLine[] = input.lines.map((line, index) => {
      const sold = byId.get(line.saleLineId);
      if (!sold) throw invalid(`lines[${index}].saleLineId`, 'exists', 'a line of the sale');
      if (seen.has(sold.id)) throw invalid(`lines[${index}].saleLineId`, 'unique', 'once per line');
      seen.add(sold.id);
      if (!line.qty.gt(0) || line.qty.decimalPlaces() > QTY_SCALE) {
        throw invalid(`lines[${index}].qty`, 'qty', 'a positive quantity');
      }
      const qtyBase = line.qty.times(sold.factorSnapshot);
      const remaining = sold.qtyBase.minus(sold.returnedBase);
      if (qtyBase.decimalPlaces() > QTY_SCALE || qtyBase.gt(remaining)) {
        throw new AppError('POS_RETURN_EXCEEDS', `line ${sold.lineNo}: more than was sold`, {
          lineNo: sold.lineNo,
          remaining: remaining.toFixed(QTY_SCALE),
          requested: qtyBase.toFixed(QTY_SCALE),
        });
      }
      const total = officeReturnAmount({
        lineTotal: sold.total,
        lineQtyBase: sold.qtyBase,
        returnedBase: sold.returnedBase,
        refunded: refunded.get(sold.id) ?? ZERO,
        qtyBase,
      });
      const cityRate = cityRates.get(sold.id) ?? ZERO;
      const split = cityRate.gt(0)
        ? refundTaxSplit(total, refunded.get(sold.id) ?? ZERO, sold.vatRatePct, cityRate)
        : taxSplit(total, sold.vatRatePct, 0);
      return {
        side: 'RETURNED',
        saleLineId: sold.id,
        productId: sold.productId,
        productUnitId: sold.productUnitId,
        sku: sold.productSku,
        name: sold.productName,
        uomName: sold.uomName,
        qty: line.qty,
        factorSnapshot: sold.factorSnapshot,
        qtyBase,
        unitPrice: sold.unitPrice,
        total,
        vatRatePct: sold.vatRatePct,
        vatAmount: split.vat,
        cityTaxRatePct: cityRate,
        cityTaxAmount: split.cityTax,
        damaged: line.damaged,
      };
    });
    const returnedTotal = returned.reduce((sum, line) => sum.plus(line.total), ZERO);
    if (!returnedTotal.gt(0))
      throw invalid('lines', 'money', 'nothing of these lines is left to pay back');
    const given =
      input.given.length === 0 ? [] : await this.priceGiven(tx, input.given, today, sale.tillId);
    const givenTotal = given.reduce((sum, line) => sum.plus(line.total), ZERO);
    return {
      sale,
      priced: {
        returned,
        given,
        returnedTotal,
        givenTotal,
        difference: officeReturnDifference(returnedTotal, givenTotal),
      },
    };
  }

  /** The goods given at RETAIL today on the sale's till, the VAT as the company's rates say. */
  private async priceGiven(
    tx: Tx,
    lines: readonly { productUnitId: number; qty: Decimal }[],
    today: string,
    tillId: number,
  ): Promise<TaxedLine[]> {
    lines.forEach((line, index) => {
      if (!line.qty.gt(0) || line.qty.decimalPlaces() > QTY_SCALE) {
        throw invalid(`given[${index}].qty`, 'qty', 'a positive quantity');
      }
    });
    const quote = await this.quotes.quote(
      { list: 'RETAIL', date: today, tillId, lines: [...lines] },
      tx,
    );
    const company = await this.tax.companyRates(today, tx);
    const products = new Map(
      (
        await this.catalog.getMany(
          quote.lines.map((line) => line.productId),
          tx,
        )
      ).map((product) => [product.id, product]),
    );
    const result: TaxedLine[] = [];
    quote.lines.forEach((line, index) => {
      if (!line.result.priced) {
        throw new AppError('PRICE_MISSING', `product ${line.productId} has no price`, {
          productId: line.productId,
        });
      }
      const product = products.get(line.productId);
      if (!product) throw notFound('product', line.productId);
      const rates = this.tax.ratesFor(product, company);
      if (line.result.parts.length === 0) {
        throw invalid(`given[${index}]`, 'parts', 'the quote returned no part');
      }
      for (const part of line.result.parts) {
        const split = taxSplit(part.total, rates.vatRatePct, rates.cityTaxRatePct);
        result.push({
          side: 'GIVEN',
          saleLineId: null,
          productId: line.productId,
          productUnitId: part.unitId,
          sku: product.sku,
          name: product.name,
          uomName: part.uomName,
          qty: part.qty,
          factorSnapshot: part.factorSnapshot,
          qtyBase: part.qty.times(part.factorSnapshot),
          unitPrice: part.unitPrice,
          total: part.total,
          vatRatePct: rates.vatRatePct,
          vatAmount: split.vat,
          cityTaxAmount: split.cityTax,
          cityTaxRatePct: rates.cityTaxRatePct,
          damaged: false,
        });
      }
    });
    return result;
  }

  /**
   * The money already given back per sold line: by the tills' returns and by the office's.
   */
  private async refundedOf(executor: Db | Tx, saleId: number): Promise<Map<number, Decimal>> {
    const result = new Map<number, Decimal>();
    const add = (lineId: number | null, total: string) => {
      if (lineId === null) return;
      result.set(lineId, (result.get(lineId) ?? ZERO).plus(total));
    };
    const tillRows = await executor
      .select({
        lineId: posSaleLines.refundsLineId,
        total: sql<string>`sum(${posSaleLines.total})::text`,
      })
      .from(posSaleLines)
      .innerJoin(posSales, eq(posSales.id, posSaleLines.saleId))
      .where(and(eq(posSales.refundsSaleId, saleId), eq(posSales.kind, 'RETURN')))
      .groupBy(posSaleLines.refundsLineId);
    for (const row of tillRows) add(row.lineId, row.total);
    const officeRows = await executor
      .select({
        lineId: posOfficeReturnLines.saleLineId,
        total: sql<string>`sum(${posOfficeReturnLines.total})::text`,
      })
      .from(posOfficeReturnLines)
      .innerJoin(posOfficeReturns, eq(posOfficeReturns.id, posOfficeReturnLines.returnId))
      .where(and(eq(posOfficeReturns.saleId, saleId), eq(posOfficeReturnLines.side, 'RETURNED')))
      .groupBy(posOfficeReturnLines.saleLineId);
    for (const row of officeRows) add(row.lineId, row.total);
    return result;
  }

  /**
   * What the office does not take back (ADR-0350 #8): a sale partly on credit, a partner voucher,
   * bonus points earned or spent, or goods sold from an expiry offer. Their rules (the debt first,
   * the voucher's part kept, the points taken back, the offer's budget) live at the till. A sale
   * wholly on credit is taken back here, off the debt (ADR-0364).
   */
  private async blockOf(
    executor: Db | Tx,
    sale: typeof posSales.$inferSelect,
    lines: readonly (typeof posSaleLines.$inferSelect)[],
  ): Promise<OfficeReturnBlock | null> {
    if (sale.creditTotal.gt(0) && !soldOnCredit(sale)) return 'CREDIT';
    if (sale.voucherTotal.gt(0)) return 'VOUCHER';
    const [member] = await executor
      .select({ saleId: posSaleLoyalty.saleId })
      .from(posSaleLoyalty)
      .where(eq(posSaleLoyalty.saleId, sale.id))
      .limit(1);
    if (member) return 'LOYALTY';
    const [points] = await executor
      .select({ saleId: posTenders.saleId })
      .from(posTenders)
      .where(and(eq(posTenders.saleId, sale.id), eq(posTenders.kind, 'POINTS')))
      .limit(1);
    if (points) return 'LOYALTY';
    if (lines.some((line) => line.expiryBarcode !== null)) return 'EXPIRY';
    return null;
  }

  private async rowsOf(
    rows: readonly (typeof posOfficeReturns.$inferSelect)[],
    executor: Db | Tx,
  ): Promise<OfficeReturnRow[]> {
    if (rows.length === 0) return [];
    const sales = new Map(
      (
        await executor
          .select({ id: posSales.id, number: posSales.number })
          .from(posSales)
          .where(inArray(posSales.id, [...new Set(rows.map((row) => row.saleId))]))
      ).map((sale) => [sale.id, sale.number]),
    );
    const warehouses = new Map((await this.org.listWarehouses()).map((w) => [w.id, w.name]));
    const users = await this.names.namesOf(rows.map((row) => row.createdBy));
    const boxes = new Map<number, string>();
    for (const id of new Set(rows.flatMap((row) => row.moneyAccountId ?? []))) {
      boxes.set(id, (await this.moneyAccounts.get(id, executor)).name);
    }
    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      saleId: row.saleId,
      saleNumber: sales.get(row.saleId) ?? '',
      warehouseId: row.warehouseId,
      warehouseName: warehouses.get(row.warehouseId) ?? null,
      mode: row.mode,
      returnedDay: row.returnedDay,
      returnedTotal: row.returnedTotal,
      givenTotal: row.givenTotal,
      difference:
        row.mode === 'CASH'
          ? row.returnedTotal
          : row.mode === 'CREDIT'
            ? ZERO
            : officeReturnDifference(row.returnedTotal, row.givenTotal),
      moneyAccountName:
        row.moneyAccountId === null ? null : (boxes.get(row.moneyAccountId) ?? null),
      paymentId: row.paymentId,
      paymentNumber: row.paymentNumber,
      journalNumber: row.journalNumber,
      creditNoteId: row.creditNoteId,
      creditNoteNumber: row.creditNoteNumber,
      receiptState: row.receiptState,
      note: row.note,
      createdByName: users.get(row.createdBy) ?? null,
      createdAt: row.createdAt,
    }));
  }
}
