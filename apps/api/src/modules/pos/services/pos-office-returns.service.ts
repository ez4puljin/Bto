import { cityRatesForSale } from './pos-city-tax';
import { taxSplit, refundTaxSplit } from '@tugeel/shared/mn';
import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { GlRole } from '@tugeel/shared/finance';
import mn from '@tugeel/shared/i18n/mn.json';
import { formatDocNumber } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import {
  OFFICE_RETURN_DOC_TYPE,
  OFFICE_RETURN_LIMITS,
  type OfficeReturnMode,
  type OfficeReturnReceiptState,
  type OfficeReturnReceiptView,
  type OfficeReturnSaleKind,
  type OfficeReturnSettlement,
  type OfficeReturnSide,
  officeReturnAmount,
  officeReturnDifference,
  officeReturnMoneyOnly,
  officeReturnSettlement,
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
import { EXPIRY_SALE_POSTING, type ExpirySalePosting } from '../../sales';
import {
  posOfficeReturnLines,
  posOfficeReturnSettings,
  posOfficeReturns,
  posSaleLines,
  posSales,
} from '../schema';
import { PosLoyaltyService } from './pos-loyalty.service';
import { PosReturnReceiptsService, receiptViewOf } from './pos-return-receipts.service';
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
  /** What its return settles beside money (ADR-0417); empty for a plain sale. */
  kinds: OfficeReturnSaleKind[];
  /** Its goods are not exchanged for others. */
  moneyOnly: boolean;
  /**
   * Sold wholly on credit (ADR-0364): it is returned in mode CREDIT and in no other, off the debt
   * of `creditCustomerName`.
   */
  creditOnly: boolean;
  /** The customer of a sale with credit, whole or partly. */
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
  /** The money: positive, paid to the customer; negative, taken from the customer. */
  difference: Decimal;
  /** Off the debt of a sale partly on credit, and back onto the bonus card (ADR-0417). */
  creditTotal: Decimal;
  pointsTotal: Decimal;
  settlement: OfficeReturnSettlement;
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

/** The receipt that corrects a sale's, as the return's row shows it. */
export interface OfficeReturnReceipt {
  view: OfficeReturnReceiptView;
  ddtd: string | null;
  total: Decimal | null;
  message: string | null;
  printable: boolean;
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
  creditTotal: Decimal;
  pointsTotal: Decimal;
  receiptState: OfficeReturnReceiptState;
  /** The sale's receipt after this return (ADR-0417); null when the return changes none. */
  receipt: OfficeReturnReceipt | null;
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

/** What of a sale its return settles beside money (ADR-0417). */
function saleKinds(
  sale: { creditTotal: Decimal; voucherTotal: Decimal },
  lines: readonly { expiryBarcode: string | null }[],
  card: boolean,
): OfficeReturnSaleKind[] {
  return [
    ...(sale.creditTotal.gt(0) ? (['CREDIT'] as const) : []),
    ...(sale.voucherTotal.gt(0) ? (['VOUCHER'] as const) : []),
    ...(card ? (['LOYALTY'] as const) : []),
    ...(lines.some((line) => line.expiryBarcode !== null) ? (['EXPIRY'] as const) : []),
  ];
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
 * POS_SALES = −(given net). ADR-0417: the points given back to a bonus card are owed to it again
 * (Cr LOYALTY_LIABILITY), the earned ones taken back are not (Dr LOYALTY_LIABILITY, Cr
 * LOYALTY_EXPENSE): no shift close books an office return. Zero lines are left out; none at all when
 * nothing is left to book.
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
  pointsBack?: Decimal;
  pointsClawback?: Decimal;
}): JournalLineInput[] {
  const pointsBack = input.pointsBack ?? ZERO;
  const clawback = input.pointsClawback ?? ZERO;
  const returnedNet = input.returnedTotal.minus(input.returnedVat).minus(input.returnedCity ?? 0);
  const givenNet = input.givenTotal.minus(input.givenVat).minus(input.givenCity ?? 0);
  const signed: { role: GlRole; amount: Decimal }[] = [
    { role: 'SALES_RETURN', amount: returnedNet.minus(input.paid) },
    { role: 'VAT_PAYABLE', amount: input.returnedVat.minus(input.givenVat) },
    { role: 'POS_SALES', amount: givenNet.negated() },
    { role: 'CITY_TAX_PAYABLE', amount: (input.returnedCity ?? ZERO).minus(input.givenCity ?? 0) },
    { role: 'LOYALTY_LIABILITY', amount: clawback.minus(pointsBack) },
    { role: 'LOYALTY_EXPENSE', amount: clawback.negated() },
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
 * their money off the customer's debt; no money moves and nothing is given. ADR-0417: since no till
 * returns any more, a sale partly on credit, paid by a partner voucher, with a bonus card or from an
 * expiry offer is taken back here too, by the rules the tills had, and the sale's VAT receipt is
 * corrected by itself (`PosReturnReceiptsService`). One transaction: the stock document PR, the
 * entry and the voucher (or the credit note) stand or fall together. The till's shift and its drawer
 * are not touched.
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
    private readonly loyalty: PosLoyaltyService,
    private readonly saleReceipts: PosReturnReceiptsService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private expiry(): ExpirySalePosting {
    return this.moduleRef.get<ExpirySalePosting>(EXPIRY_SALE_POSTING, { strict: false });
  }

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
      sale.creditTotal.gt(0) && sale.customerId !== null
        ? await this.customers.getMany([sale.customerId], executor)
        : [];
    const kinds = saleKinds(sale, lines, (await this.loyalty.soldWith(executor, saleId)) !== null);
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
      kinds,
      moneyOnly: officeReturnMoneyOnly(kinds),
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
      const { sale, soldLines, member, priced } = await this.price(tx, input, true);
      const { settlement } = priced;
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
      // CASH pays what the debt and the points do not take (ADR-0417); an exchange only the
      // difference, either way; a return of a sale wholly on credit moves no money (ADR-0364).
      const paid = input.mode === 'CREDIT' ? ZERO : priced.difference;
      if (!paid.isZero() && settings.moneyAccountId === null) {
        throw new AppError('POS_OFFICE_RETURN_NOT_SET', 'the returns name no cash box', {});
      }
      // The customer and the card before the stock, in the order a till's sale is accepted in.
      if (sale.customerId !== null && (input.mode === 'CREDIT' || priced.creditTotal.gt(0))) {
        await this.customers.lockForUpdate(tx, sale.customerId);
      }
      const card =
        input.mode === 'CASH' && member && settlement.loyalty
          ? await this.loyalty.officeReturnInTx(tx, {
              saleId: sale.id,
              memberId: member.memberId,
              split: settlement.loyalty,
            })
          : null;
      const clawback = card ? (settlement.loyalty?.clawback ?? ZERO) : ZERO;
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
          creditTotal: priced.creditTotal,
          pointsTotal: priced.pointsTotal,
          pointsClawback: clawback,
          spendBack: card ? (settlement.loyalty?.spendDelta.negated() ?? ZERO) : ZERO,
          // A money return changes the sale's receipt (ADR-0417); an exchange leaves it as it is
          // (owner 2026-12-12). `saleReceipts` settles which, below.
          receiptState: input.mode === 'CASH' ? 'QUEUED' : 'NONE',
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

      await this.expiryBack(tx, ctx, sale, soldLines, priced.returned, header.id, till.warehouseId);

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
      // A sale partly on credit books the whole return the same way: what is paid in money meets
      // the voucher on SALES_RETURN (ADR-0417).
      const credited = input.mode === 'CREDIT' ? priced.returnedTotal : priced.creditTotal;
      const creditNote = credited.gt(0)
        ? await this.creditNoteOf(tx, ctx, sale, number, priced, credited)
        : null;
      const journalLines =
        creditNote !== null
          ? officeReturnJournalLines({
              returnedTotal: priced.pointsTotal,
              returnedVat: ZERO,
              givenTotal: ZERO,
              givenVat: ZERO,
              paid: ZERO,
              pointsBack: priced.pointsTotal,
              pointsClawback: clawback,
            })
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
              pointsBack: priced.pointsTotal,
              pointsClawback: clawback,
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
          credit: priced.creditTotal.toFixed(MONEY_SCALE),
          points: priced.pointsTotal.toFixed(0),
          clawback: clawback.toFixed(0),
          cardBalance: card?.balance.toFixed(0) ?? null,
          lines: lines.length,
        },
      });
      if (input.mode === 'CASH') await this.saleReceipts.settleInTx(tx, ctx, sale.id);
      return header.id;
    });
  }

  // ------------------------------------------------------------------------------ helpers

  /** ADR-0417: the goods of an expiry offer go back to its budget and its loss is taken back. */
  private async expiryBack(
    tx: Tx,
    ctx: AuthContext,
    sale: typeof posSales.$inferSelect,
    soldLines: readonly (typeof posSaleLines.$inferSelect)[],
    returned: readonly TaxedLine[],
    returnId: number,
    warehouseId: number,
  ): Promise<void> {
    const sold = new Map(soldLines.map((line) => [line.id, line]));
    const offered = returned
      .flatMap((line) => {
        const from = line.saleLineId === null ? undefined : sold.get(line.saleLineId);
        return from?.expiryBarcode ? [{ line, from, barcode: from.expiryBarcode }] : [];
      })
      .sort((a, b) => a.barcode.localeCompare(b.barcode) || a.from.lineNo - b.from.lineNo);
    for (const { line, from, barcode } of offered) {
      await this.expiry().recordReturnInTx(tx, ctx, {
        sourceKind: 'POS',
        saleId: String(sale.id),
        lineId: String(from.lineNo),
        // The tills' returns are named by their sale's id: an office return never meets one.
        returnId: `${OFFICE_RETURN_DOC_TYPE}:${returnId}`,
        returnLineId: String(from.lineNo),
        expiryContext: {
          barcode,
          productId: from.productId,
          productUnitId: from.productUnitId,
          warehouseId,
          contextId: sale.tillId,
        },
        qtyBase: line.qtyBase,
        returnedAt: new Date(),
      });
    }
  }

  /**
   * ADR-0364: the credit note of a returned credit sale, on the invoice the sale became. The whole
   * returned money is credited to the customer's receivable; it settles the invoice up to what is
   * still open of it, and what is over (the debt was paid meanwhile) stays an open credit of the
   * customer, as with the till's return (ADR-0109). ADR-0417: of a sale partly on credit only
   * `credited` comes off the debt; the rest is what the cash voucher pays.
   */
  private async creditNoteOf(
    tx: Tx,
    ctx: AuthContext,
    sale: typeof posSales.$inferSelect,
    number: string,
    priced: OfficeReturnQuote,
    credited: Decimal,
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
      credit: credited,
      cash: priced.returnedTotal.minus(credited),
      cashRole: 'SALES_RETURN',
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
  ): Promise<{
    sale: typeof posSales.$inferSelect;
    soldLines: (typeof posSaleLines.$inferSelect)[];
    member: Awaited<ReturnType<PosLoyaltyService['soldWith']>>;
    priced: OfficeReturnQuote;
  }> {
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
    const member = await this.loyalty.soldWith(tx, sale.id);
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
    if (
      input.mode === 'EXCHANGE' &&
      officeReturnMoneyOnly(saleKinds(sale, soldLines, member !== null))
    ) {
      throw invalid('mode', 'moneyOnly', 'a debt, a voucher or a bonus card is not exchanged');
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
    const settlement = officeReturnSettlement({
      returned: returnedTotal,
      sale: {
        total: sale.total,
        // A sale wholly on credit is mode CREDIT's: nothing of it is split.
        credit: input.mode === 'CASH' ? sale.creditTotal : ZERO,
        voucher: sale.voucherTotal,
        loyalty: input.mode === 'CASH' ? member : null,
      },
      earlier: await this.earlierOf(tx, sale.id),
    });
    if (settlement.refundable !== null && returnedTotal.gt(settlement.refundable)) {
      throw new AppError(
        'POS_RETURN_VOUCHER_PART',
        `sale ${sale.number}: its voucher part is not refunded`,
        { number: sale.number, refundable: settlement.refundable.toFixed(MONEY_SCALE) },
      );
    }
    return {
      sale,
      soldLines,
      member,
      priced: {
        returned,
        given,
        returnedTotal,
        givenTotal,
        difference: officeReturnDifference(settlement.money, givenTotal),
        creditTotal: settlement.credit,
        pointsTotal: settlement.points,
        settlement,
      },
    };
  }

  /** What the sale's earlier returns settled, the tills' and the office's together (ADR-0417). */
  private async earlierOf(tx: Tx, saleId: number) {
    const [till] = await tx
      .select({
        total: sql<string>`coalesce(sum(${posSales.total}), 0)`,
        credit: sql<string>`coalesce(sum(${posSales.creditTotal}), 0)`,
      })
      .from(posSales)
      .where(and(eq(posSales.refundsSaleId, saleId), eq(posSales.kind, 'RETURN')));
    const [office] = await tx
      .select({
        total: sql<string>`coalesce(sum(${posOfficeReturns.returnedTotal}), 0)`,
        credit: sql<string>`coalesce(sum(${posOfficeReturns.creditTotal}), 0)`,
        points: sql<string>`coalesce(sum(${posOfficeReturns.pointsTotal}), 0)`,
        clawback: sql<string>`coalesce(sum(${posOfficeReturns.pointsClawback}), 0)`,
        spend: sql<string>`coalesce(sum(${posOfficeReturns.spendBack}), 0)`,
      })
      .from(posOfficeReturns)
      .where(eq(posOfficeReturns.saleId, saleId));
    const card = await this.loyalty.tillReturnsOf(tx, saleId);
    return {
      total: new Decimal(till?.total ?? 0).plus(office?.total ?? 0),
      credit: new Decimal(till?.credit ?? 0).plus(office?.credit ?? 0),
      givenBack: card.givenBack.plus(office?.points ?? 0),
      clawedBack: card.clawedBack.plus(office?.clawback ?? 0),
      spendBack: card.spendBack.plus(office?.spend ?? 0),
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
    const receipts = await this.saleReceipts.viewsOf(
      rows.flatMap((row) => row.receiptId ?? []),
      executor,
    );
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
          ? row.returnedTotal.minus(row.creditTotal).minus(row.pointsTotal)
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
      creditTotal: row.creditTotal,
      pointsTotal: row.pointsTotal,
      receiptState: row.receiptState,
      receipt: receiptViewOf(
        row.receiptState,
        row.receiptId === null ? null : (receipts.get(row.receiptId) ?? null),
      ),
      note: row.note,
      createdByName: users.get(row.createdBy) ?? null,
      createdAt: row.createdAt,
    }));
  }
}
