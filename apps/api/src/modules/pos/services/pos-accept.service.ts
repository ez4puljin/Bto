import { cityRatesForSale } from './pos-city-tax';
import { posLineCityTax } from '../city-tax-schema';
import { refundTaxSplit, taxSplit } from '@tugeel/shared/mn';
import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Decimal } from '@tugeel/shared/money';
import {
  CONSUMER_NO_PATTERN,
  creditPart,
  effectiveTillSettings,
  lineMoney,
  lineSubtotalMatches,
  POS_LIMITS,
  refundSplit,
  saleTotals,
  tenderKindOfPaymentType,
  tendersTotal,
  voucherSaleRefundable,
  withinReturnWindow,
} from '@tugeel/shared/pos';
import { businessDate } from '@tugeel/shared/time';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { inTransaction } from '../../../common/db/transaction';
import { AppError, invalid, notFound, type ProblemParams } from '../../../common/errors/app-error';
import { databaseErrorOf } from '../../../common/errors/problem-details';
import {
  CatalogService,
  type ProductSummary,
  TaxService,
  UnitConversionService,
} from '../../catalog';
import { PosCreditService } from '../../finance';
import { EXPIRY_SALE_POSTING, type ExpirySalePosting } from '../../sales';
import { type Actor, AuditService, OrgService, UserNamesService } from '../../identity';
import {
  AdjustmentsService,
  BinsService,
  type Movement,
  StockPostingService,
  StockQueryService,
} from '../../inventory';
import { CustomersService, type LockedCustomer } from '../../partners';
import { encodeEvent } from '../event-codec';
import type {
  Accepted,
  ReceiptStatusDoc,
  SaleDoc,
  SaleDocLine,
  SyncEvent,
  SyncOutcome,
  TillBoundDoc,
} from '../sale-doc';
import {
  posSaleLines,
  posSales,
  posShortfalls,
  posSyncRejections,
  posTenders,
  posTillDevices,
} from '../schema';
import { PosCashiersService } from './pos-cashiers.service';
import { PosCustomersService } from './pos-customers.service';
import { PosDayCountsService } from './pos-day-counts.service';
import { PosLoyaltyService } from './pos-loyalty.service';
import { PosPaymentTypesService } from './pos-payment-types.service';
import { PosQpayService } from './pos-qpay.service';
import { PosSaleDeletionsService } from './pos-sale-deletions.service';
import type { EdgeNode } from './pos-edge-nodes.service';
import { PosSettingsService } from './pos-settings.service';
import { PosShiftsService } from './pos-shifts.service';
import { PosTillsService } from './pos-tills.service';
import { PosVoidsService } from './pos-voids.service';
import { PosVouchersService } from './pos-vouchers.service';

type SaleRow = typeof posSales.$inferSelect;
type LineRow = typeof posSaleLines.$inferSelect;
type RefundBasis = { vatRatePct: Decimal; cityTaxRatePct: Decimal; refunded: Decimal };

const MONEY_SCALE = 2;
const QTY_SCALE = 3;
/** Failures the edge should try again later rather than park (a shelf under count, a lock). */
const RETRYABLE = new Set<string>(['BIN_LOCKED_FOR_COUNT', 'STOCK_INSUFFICIENT']);

/**
 * Accepts the documents a till produced (ADR-0063 #4, #5): each in its own transaction, once per
 * `client_id`; a sale posts `POS_SALE` from SALESFLOOR after an automatic `POS_SHORTFALL`
 * adjustment filled what the shelf lacked; a return posts `RETURN_IN` onto the shelf (or DAMAGED).
 * The money is as the till computed it: the centre checks the arithmetic and the tax rates and
 * refuses, never re-prices.
 */
@Injectable()
export class PosAcceptService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly names: UserNamesService,
    private readonly catalog: CatalogService,
    private readonly units: UnitConversionService,
    private readonly tax: TaxService,
    private readonly bins: BinsService,
    private readonly posting: StockPostingService,
    private readonly adjustments: AdjustmentsService,
    private readonly stock: StockQueryService,
    private readonly tills: PosTillsService,
    private readonly cashiers: PosCashiersService,
    private readonly shifts: PosShiftsService,
    private readonly settings: PosSettingsService,
    private readonly voids: PosVoidsService,
    private readonly org: OrgService,
    private readonly customers: CustomersService,
    private readonly credit: PosCustomersService,
    private readonly books: PosCreditService,
    private readonly vouchers: PosVouchersService,
    private readonly paymentTypes: PosPaymentTypesService,
    private readonly dayCounts: PosDayCountsService,
    private readonly loyalty: PosLoyaltyService,
    private readonly qpay: PosQpayService,
    private readonly moduleRef: ModuleRef,
    private readonly deletions: PosSaleDeletionsService,
  ) {}

  private expiry(): ExpirySalePosting {
    return this.moduleRef.get<ExpirySalePosting>(EXPIRY_SALE_POSTING, { strict: false });
  }

  /**
   * One replayed document: APPLIED or DUPLICATE on success; REJECTED (and logged) on a refusal the
   * edge cannot cure by trying again; anything else is thrown so the edge resends the batch.
   */
  /**
   * One replayed document in its own transaction. A refusal is logged for the admin, unless it is
   * the admin's own replay of a logged one (ADR-0140): a replay that fails again adds no row.
   */
  async applyEvent(
    node: EdgeNode,
    actor: Actor,
    event: SyncEvent,
    options: { logRejection?: boolean } = {},
  ): Promise<SyncOutcome> {
    const outcome = (
      status: SyncOutcome['status'],
      rest: Partial<Pick<SyncOutcome, 'id' | 'number' | 'code' | 'params'>>,
    ): SyncOutcome => ({
      clientId: event.clientId,
      kind: event.kind,
      status,
      id: null,
      number: null,
      code: null,
      params: null,
      ...rest,
    });
    try {
      const accepted = await inTransaction(this.db, async (tx) => {
        const done = await this.apply(tx, actor, node, event);
        // ADR-0284: the edge sent a refused document again (with its shift) and it went in now:
        // its earlier refusals are answered and leave the admin's list.
        if (done.created) {
          await tx
            .update(posSyncRejections)
            .set({ replayedAt: sql`now()` })
            .where(
              and(
                eq(posSyncRejections.edgeNodeId, node.id),
                eq(posSyncRejections.clientId, event.clientId),
                eq(posSyncRejections.kind, event.kind),
                isNull(posSyncRejections.replayedAt),
              ),
            );
        }
        return done;
      });
      return outcome(accepted.created ? 'APPLIED' : 'DUPLICATE', {
        id: accepted.id,
        number: accepted.number,
      });
    } catch (error) {
      if (!(error instanceof AppError) || RETRYABLE.has(error.code)) throw error;
      const params: ProblemParams | null =
        error.params ??
        (error.errors?.[0]
          ? { path: error.errors[0].path, constraint: error.errors[0].constraint }
          : null);
      if (options.logRejection === false) return outcome('REJECTED', { code: error.code, params });
      await this.db.insert(posSyncRejections).values({
        edgeNodeId: node.id,
        clientId: event.clientId,
        kind: event.kind,
        payload: encodeEvent(event),
        code: error.code,
        params,
      });
      return outcome('REJECTED', { code: error.code, params });
    }
  }

  async apply(tx: Tx, actor: Actor, node: EdgeNode, event: SyncEvent): Promise<Accepted> {
    switch (event.kind) {
      case 'SALE':
      case 'RETURN':
        return this.acceptSale(tx, actor, node, event.payload);
      case 'SHIFT_OPENED':
        return this.shifts.acceptOpen(tx, actor, node, event.payload);
      case 'SHIFT_CLOSED':
        return this.shifts.acceptClose(tx, actor, node, event.payload);
      case 'RECEIPT_STATUS':
        return this.recordReceiptStatus(tx, actor, node, event.payload);
      case 'TILL_BOUND':
        return this.recordTillBound(tx, actor, node, event.payload);
      case 'VOID':
        return this.voids.acceptVoid(tx, actor, node, event.payload);
      case 'DAY_COUNT':
        return this.dayCounts.acceptDayCount(tx, actor, node, event.payload);
    }
  }

  async acceptSale(tx: Tx, actor: Actor, node: EdgeNode, doc: SaleDoc): Promise<Accepted> {
    const existing = await this.saleByClientId(tx, node.id, doc.clientId);
    if (existing) return { id: existing.id, number: existing.number, created: false };
    // ADR-0367: a sale deleted at the office never comes back from the edge that still holds it.
    const deleted = await this.deletions.deletedInTx(tx, node.id, doc.clientId);
    if (deleted) return { id: deleted.saleId, number: deleted.number, created: false };
    this.checkShape(doc);
    const till = await this.tills.activeByCode(node.id, doc.tillCode, tx);
    const shift = await this.shifts.lockOpen(tx, node.id, doc.shiftClientId);
    if (shift.tillId !== till.id) {
      throw new AppError('POS_SHIFT_STATE_INVALID', `shift ${shift.number} is of another till`, {
        status: 'OTHER_TILL',
        number: shift.number,
      });
    }
    await this.cashiers.assertActive(doc.cashierUserId, tx);
    // ADR-0124: the till's own lists of who works it and what it sells.
    const access = await this.tills.accessOf(till.id, tx);
    if (access.cashiers && !access.cashiers.has(doc.cashierUserId)) {
      throw new AppError(
        'POS_CASHIER_NOT_ON_TILL',
        `cashier ${doc.cashierUserId} is not on ${till.code}`,
        {
          userId: doc.cashierUserId,
          tillCode: till.code,
        },
      );
    }
    await this.cashiers.assertWorksTill(tx, doc.cashierUserId, till);
    if (
      doc.approvedByUserId !== null &&
      access.supervisors &&
      !access.supervisors.has(doc.approvedByUserId)
    ) {
      throw new AppError(
        'POS_SUPERVISOR_NOT_ON_TILL',
        `user ${doc.approvedByUserId} does not approve at ${till.code}`,
        { userId: doc.approvedByUserId, tillCode: till.code },
      );
    }
    // ADR-0289: the rules of the till that took the document, over the store's.
    const settings = effectiveTillSettings(await this.settings.get(tx), till);
    if (doc.kind === 'RETURN' && settings.supervisorRequired && doc.approvedByUserId === null) {
      throw invalid('approvedByUserId', 'required', 'a return needs a supervisor');
    }
    if (doc.approvedByUserId !== null) {
      if (!(await this.names.namesOf([doc.approvedByUserId])).size) {
        throw invalid('approvedByUserId', 'exists', `user ${doc.approvedByUserId} does not exist`);
      }
    }
    const soldDay = businessDate(doc.soldAt);
    const paymentNames = await this.checkPaymentTypes(tx, doc);
    const products = await this.productsOf(tx, doc.lines);
    if (access.categories && doc.kind === 'SALE') {
      const outside = doc.lines.find((line) => {
        const product = products.get(line.productId);
        return product !== undefined && !access.categories?.has(product.categoryId);
      });
      if (outside) {
        throw new AppError(
          'POS_PRODUCT_NOT_ON_TILL',
          `product ${outside.productId} is not sold at ${till.code}`,
          {
            productId: outside.productId,
            tillCode: till.code,
          },
        );
      }
    }
    await this.checkUnits(tx, doc.lines);
    const original =
      doc.kind === 'RETURN' ? await this.checkReturn(tx, node, doc, soldDay, settings) : null;
    await this.checkMoney(tx, doc, soldDay, products, original?.refunds);
    // ADR-0109: the customer row is locked after the shift and the refunded sale, before the shelf.
    const credit = creditPart(doc.tenders);
    const charged = await this.creditOf(tx, doc, credit, original?.sale ?? null);
    // ADR-0110: a sale's codes and the partners they bill, locked after the customer, before the shelf.
    const locked = await this.vouchers.lockForSaleInTx(tx, doc, soldDay);
    if (original) await this.checkVoucherRefund(tx, doc, original.sale);
    // ADR-0112: the bonus card member, locked after the codes, before the shelf.
    const member = await this.loyalty.lockForSaleInTx(tx, doc, original?.sale ?? null);
    // ADR-0290: the QPay invoices that paid it, locked after the member, before the shelf.
    const qpayInvoices = await this.qpay.lockForSaleInTx(tx, node.id, doc);
    const voucherTotal = doc.tenders
      .filter((tender) => tender.kind === 'VOUCHER')
      .reduce((sum, tender) => sum.plus(tender.amount), new Decimal(0));
    const voucherIds = new Map(doc.vouchers.map((voucher) => [voucher.code, voucher.voucherId]));

    const [sale] = await tx
      .insert(posSales)
      .values({
        clientId: doc.clientId,
        edgeNodeId: node.id,
        tillId: till.id,
        shiftId: shift.id,
        cashierUserId: doc.cashierUserId,
        approvedBy: doc.approvedByUserId,
        number: doc.number,
        kind: doc.kind,
        refundsSaleId: original?.sale.id ?? null,
        soldAt: doc.soldAt,
        soldDay,
        subtotal: doc.subtotal,
        discountTotal: doc.discountTotal,
        total: doc.total,
        vatTotal: doc.vatTotal,
        receiptType: doc.receiptType,
        customerTin: doc.customerTin,
        customerName: doc.customerName,
        consumerNo: doc.consumerNo,
        ebarimtStatus: doc.ebarimt?.status ?? 'NONE',
        ddtd: doc.ebarimt?.ddtd ?? null,
        posapiDate: doc.ebarimt?.posapiDate ?? null,
        billIdSuffix: doc.ebarimt?.billIdSuffix ?? null,
        inactiveId: doc.ebarimt?.inactiveId ?? null,
        snapshotVersion: doc.snapshotVersion,
        note: doc.note,
        customerId: doc.customerId,
        creditTotal: credit,
        creditExcess: charged?.excess ?? null,
        voucherTotal,
      })
      .onConflictDoNothing({ target: [posSales.edgeNodeId, posSales.clientId] })
      .returning({ id: posSales.id, number: posSales.number })
      .catch((error: unknown) => {
        const database = databaseErrorOf(error);
        if (database?.code === '23505' && database.constraint === 'pos_sales_number') {
          throw new AppError('POS_NUMBER_TAKEN', `number ${doc.number} is taken on this edge`, {
            number: doc.number,
          });
        }
        throw error;
      });
    if (!sale) {
      const raced = await this.saleByClientId(tx, node.id, doc.clientId);
      if (!raced) throw new Error('pos_sales insert returned no row');
      return { id: raced.id, number: raced.number, created: false };
    }
    const expiryExceptions = new Map<number, string>();
    // Stable document ordinal identities exist before immutable sale lines are inserted.
    // Source locks are taken in the same order at every till, before the stock rows.
    for (const line of [...doc.lines].sort(
      (a, b) => (a.expiryBarcode ?? '').localeCompare(b.expiryBarcode ?? '') || a.lineNo - b.lineNo,
    )) {
      if (original) {
        const sold =
          line.refundsLineNo === null ? undefined : original.lines.get(line.refundsLineNo);
        if (sold?.expiryBarcode)
          await this.expiry().recordReturnInTx(tx, actor, {
            sourceKind: 'POS',
            saleId: String(original.sale.id),
            lineId: String(sold.lineNo),
            returnId: String(sale.id),
            returnLineId: String(line.lineNo),
            expiryContext: {
              barcode: sold.expiryBarcode,
              productId: sold.productId,
              productUnitId: sold.productUnitId,
              warehouseId: till.warehouseId,
              contextId: till.id,
            },
            qtyBase: line.qty.times(line.factorSnapshot),
            returnedAt: doc.soldAt,
          });
      } else if (line.expiryBarcode) {
        const allocation = await this.expiry().recordSaleInTx(tx, actor, {
          barcode: line.expiryBarcode,
          sourceKind: 'POS',
          saleId: String(sale.id),
          lineId: String(line.lineNo),
          productId: line.productId,
          productUnitId: line.productUnitId,
          warehouseId: till.warehouseId,
          channel: 'RETAIL',
          contextId: till.id,
          qtyBase: line.qty.times(line.factorSnapshot),
          baseUnitPrice: line.unitPrice.div(line.factorSnapshot),
          edgeNodeId: node.id,
          snapshotVersion: doc.snapshotVersion,
          grossAmount: line.total,
          revenueAmount: line.total.minus(line.vatAmount).minus(line.cityTaxAmount ?? 0),
          soldAt: doc.soldAt,
        });
        if (!allocation.allocated)
          expiryExceptions.set(line.lineNo, allocation.reason ?? 'EXPIRY_UNALLOCATED');
      }
    }
    const lines = await tx
      .insert(posSaleLines)
      .values(
        doc.lines.map((line) => {
          const product = products.get(line.productId);
          if (!product) throw notFound('product', line.productId);
          return {
            saleId: sale.id,
            lineNo: line.lineNo,
            productId: line.productId,
            productUnitId: line.productUnitId,
            productSku: product.sku,
            productName: product.name,
            uomName: product.unitNames.get(line.productUnitId) ?? product.baseUnit.uomName,
            qty: line.qty,
            factorSnapshot: line.factorSnapshot,
            qtyBase: line.qty.times(line.factorSnapshot),
            basis: line.basis,
            listPrice: line.listPrice,
            unitPrice: line.unitPrice,
            discountAmount: line.discountAmount,
            subtotal: line.subtotal,
            total: line.total,
            vatType: product.vatType,
            vatRatePct: line.vatRatePct,
            vatAmount: line.vatAmount,
            applied: line.applied,
            refundsLineId:
              line.refundsLineNo === null
                ? null
                : (original?.lines.get(line.refundsLineNo)?.id ?? null),
            damaged: line.damaged,
            expiryBarcode: original
              ? (original.lines.get(line.refundsLineNo ?? 0)?.expiryBarcode ?? null)
              : (line.expiryBarcode ?? null),
            expiryException: expiryExceptions.get(line.lineNo) ?? null,
          };
        }),
      )
      .returning();
    const byNumber = new Map(doc.lines.map((item) => [item.lineNo, item]));
    const cityLines = lines.flatMap((row) => {
      const item = byNumber.get(row.lineNo);
      if (!item?.cityTaxRatePct?.gt(0) || !item.cityTaxAmount) return [];
      return [{ saleLineId: row.id, ratePct: item.cityTaxRatePct, amount: item.cityTaxAmount }];
    });
    if (cityLines.length) await tx.insert(posLineCityTax).values(cityLines);
    await tx.insert(posTenders).values(
      doc.tenders.map((tender, index) => ({
        saleId: sale.id,
        tenderNo: index + 1,
        kind: tender.kind,
        paymentTypeId: tender.paymentTypeId,
        paymentTypeName:
          tender.paymentTypeId === null ? null : (paymentNames.get(tender.paymentTypeId) ?? null),
        amount: tender.amount,
        tendered: tender.tendered,
        terminalId: tender.terminalId,
        rrn: tender.rrn,
        maskedPan: tender.maskedPan,
        voucherId:
          tender.kind === 'VOUCHER' ? (voucherIds.get(tender.voucherCode ?? '') ?? null) : null,
      })),
    );
    await this.qpay.markUsedInTx(tx, qpayInvoices, doc.clientId, sale.id);
    if (original) await this.takeBack(tx, original.lines, doc.lines);

    // ADR-0123: the goods leave (and come back onto) the till's own sales floor.
    const salesfloor = await this.bins.systemBin(till.warehouseId, 'SALESFLOOR', tx);
    // ADR-0341 (owner 2026-12-11): a sale of what the shelf lacks takes it below zero; nothing is
    // adjusted in for it any more. What it lacked is still listed for the storekeeper.
    if (doc.kind === 'SALE') {
      await this.recordShortfalls(tx, till.warehouseId, sale.id, lines, salesfloor.id);
    }
    const damaged = lines.some((line) => line.damaged)
      ? await this.bins.systemBin(till.warehouseId, 'DAMAGED', tx)
      : null;
    const movements: Movement[] = lines.map((line) => ({
      docType: 'POS' as const,
      docId: sale.id,
      docLineId: line.id,
      movementType: doc.kind === 'SALE' ? ('POS_SALE' as const) : ('RETURN_IN' as const),
      leg: 1,
      warehouseId: till.warehouseId,
      binId: line.damaged && damaged ? damaged.id : salesfloor.id,
      productId: line.productId,
      qtyBase: doc.kind === 'SALE' ? line.qtyBase.negated() : line.qtyBase,
      enteredQty: line.qty,
      productUnitId: line.productUnitId,
      factorSnapshot: line.factorSnapshot,
    }));
    await this.posting.post(tx, actor, {
      docs: [{ docType: 'POS', docId: sale.id, external: true }],
      movements,
    });
    const booked =
      charged && credit.gt(0)
        ? await this.bookCredit(tx, actor, till.warehouseId, doc, sale.id, lines, credit, original)
        : null;
    const billed =
      locked.uses.length > 0
        ? await this.vouchers.recordInTx(
            tx,
            actor,
            {
              id: sale.id,
              number: doc.number,
              branchId: locked.uses.some((use) => use.kind === 'PARTNER')
                ? await this.org.branchOfWarehouses([till.warehouseId], tx)
                : null,
            },
            locked,
          )
        : null;
    const points = member ? await this.loyalty.recordInTx(tx, sale.id, member) : null;
    await this.tills.touchSale(till.id, doc.soldAt, tx);
    await this.audit.record(tx, actor, {
      action: 'ACCEPT',
      entity: 'pos_sales',
      entityId: sale.id,
      after: {
        number: doc.number,
        kind: doc.kind,
        tillCode: till.code,
        shiftNumber: shift.number,
        cashierUserId: doc.cashierUserId,
        total: doc.total.toFixed(MONEY_SCALE),
        lines: lines.length,
        shortfall: null,
        refunds: original?.sale.number ?? null,
        ...(charged
          ? {
              customerId: doc.customerId,
              credit: credit.toFixed(MONEY_SCALE),
              creditExcess: charged.excess?.toFixed(MONEY_SCALE) ?? null,
              creditReason: charged.reason,
              booked: booked?.number ?? null,
            }
          : {}),
        ...(locked.uses.length > 0
          ? {
              vouchers: locked.uses.map((use) => ({
                code: use.code,
                kind: use.kind,
                amount: use.amount.toFixed(MONEY_SCALE),
                issue: use.issue,
              })),
              voucherInvoices: billed?.invoices ?? [],
            }
          : {}),
        ...(member && doc.loyalty
          ? {
              loyalty: {
                memberId: member.member.id,
                earned: doc.loyalty.earned.toFixed(0),
                spent: doc.loyalty.spent.toFixed(0),
                givenBack: doc.loyalty.givenBack.toFixed(0),
                clawback: doc.loyalty.clawback.toFixed(0),
                balance: points?.balance.toFixed(0) ?? null,
                issue: member.issue,
              },
            }
          : {}),
      },
    });
    return { id: sale.id, number: sale.number, created: true };
  }

  /** The edge learnt more about a receipt (confirmed, cancelled, …) after it replayed the sale. */
  async recordReceiptStatus(
    tx: Tx,
    actor: Actor,
    node: EdgeNode,
    doc: ReceiptStatusDoc,
  ): Promise<Accepted> {
    const [sale] = await tx
      .select({
        id: posSales.id,
        number: posSales.number,
        status: posSales.ebarimtStatus,
        ddtd: posSales.ddtd,
      })
      .from(posSales)
      .where(and(eq(posSales.edgeNodeId, node.id), eq(posSales.clientId, doc.saleClientId)))
      .for('update');
    if (!sale) {
      // ADR-0367: the sale was deleted at the office; a receipt confirmed since is cancelled too.
      const deleted = await this.deletions.deletedInTx(tx, node.id, doc.saleClientId);
      if (!deleted) throw notFound('pos_sale', 0);
      await this.deletions.lateReceiptInTx(tx, actor, deleted, doc.ebarimt);
      return { id: deleted.saleId, number: deleted.number, created: false };
    }
    await tx
      .update(posSales)
      .set({
        ebarimtStatus: doc.ebarimt.status,
        ddtd: doc.ebarimt.ddtd,
        posapiDate: doc.ebarimt.posapiDate,
        billIdSuffix: doc.ebarimt.billIdSuffix,
        inactiveId: doc.ebarimt.inactiveId,
        updatedAt: sql`now()`,
      })
      .where(eq(posSales.id, sale.id));
    const changed = sale.status !== doc.ebarimt.status || sale.ddtd !== doc.ebarimt.ddtd;
    if (changed) {
      await this.audit.record(tx, actor, {
        action: 'RECEIPT_STATUS',
        entity: 'pos_sales',
        entityId: sale.id,
        before: { ebarimtStatus: sale.status, ddtd: sale.ddtd },
        after: {
          ebarimtStatus: doc.ebarimt.status,
          ddtd: doc.ebarimt.ddtd,
          posapiDate: doc.ebarimt.posapiDate,
          inactiveId: doc.ebarimt.inactiveId,
        },
      });
    }
    return { id: sale.id, number: sale.number, created: changed };
  }

  /** A manager bound a browser to a till on the edge; the centre lists it. */
  async recordTillBound(
    tx: Tx,
    actor: Actor,
    node: EdgeNode,
    doc: TillBoundDoc,
  ): Promise<Accepted> {
    const till = await this.tills.activeByCode(node.id, doc.tillCode, tx);
    const [row] = await tx
      .insert(posTillDevices)
      .values({
        tillId: till.id,
        deviceTokenHash: doc.deviceTokenHash,
        userAgent: doc.userAgent?.slice(0, 300) ?? null,
        boundBy: doc.boundByUserId,
        boundAt: doc.boundAt,
      })
      .onConflictDoNothing({ target: posTillDevices.deviceTokenHash })
      .returning({ id: posTillDevices.id });
    if (!row) return { id: till.id, number: till.code, created: false };
    await this.audit.record(tx, actor, {
      action: 'BIND',
      entity: 'pos_tills',
      entityId: till.id,
      after: { tillCode: till.code, boundByUserId: doc.boundByUserId },
    });
    return { id: row.id, number: till.code, created: true };
  }

  /**
   * A credit part's customer (ADR-0109 #7), locked. For a sale, the credit check, never a refusal:
   * the till has sold it (offline perhaps), so a hold, an inactive customer or a passed limit is
   * kept as the excess for the office to check. For a return, the sale's customer, and its debt
   * taken back first, up to what the sale had on credit (owner 2026-10-27).
   */
  private async creditOf(
    tx: Tx,
    doc: SaleDoc,
    credit: Decimal,
    original: SaleRow | null,
  ): Promise<{ customer: LockedCustomer; excess: Decimal | null; reason: string | null } | null> {
    if (original && original.creditTotal.gt(0)) {
      const [taken] = await tx
        .select({ total: sql<string>`coalesce(sum(${posSales.creditTotal}), 0)` })
        .from(posSales)
        .where(eq(posSales.refundsSaleId, original.id));
      const expected = refundSplit({
        saleCredit: original.creditTotal,
        creditRefunded: new Decimal(taken?.total ?? 0),
        total: doc.total,
      }).credit;
      if (!expected.eq(credit)) {
        throw new AppError('POS_TOTALS_MISMATCH', 'a credit sale is refunded off its debt first', {
          lineNo: null,
          field: 'credit',
          expected: expected.toFixed(MONEY_SCALE),
          got: credit.toFixed(MONEY_SCALE),
        });
      }
    } else if (original && credit.gt(0)) {
      throw invalid('tenders', 'credit', 'only a sale with credit is refunded to credit');
    }
    if (doc.customerId === null) return null;
    if (original && original.customerId !== doc.customerId) {
      throw invalid('customerId', 'sale', 'the customer of the refunded sale');
    }
    const customer = await this.customers.lockForUpdate(tx, doc.customerId);
    if (original) return { customer, excess: null, reason: null };
    const decision = await this.credit.decideInTx(tx, customer, credit);
    if (decision.ok) return { customer, excess: null, reason: null };
    return {
      customer,
      excess: decision.reason === 'LIMIT' && decision.excess.gt(0) ? decision.excess : credit,
      reason: decision.reason,
    };
  }

  /**
   * The payment types the tenders name (ADR-0111): each one known and of the tender's kind (an
   * INACTIVE type still counts: the till sold with the list it had). The name kept is the till's,
   * else the type's current one.
   */
  private async checkPaymentTypes(tx: Tx, doc: SaleDoc): Promise<Map<number, string>> {
    const ids = doc.tenders.flatMap((tender) =>
      tender.paymentTypeId === null ? [] : [tender.paymentTypeId],
    );
    const types = await this.paymentTypes.byIds(ids, tx);
    const names = new Map<number, string>();
    doc.tenders.forEach((tender, index) => {
      if (tender.paymentTypeId === null) return;
      const type = types.get(tender.paymentTypeId);
      if (!type) {
        throw invalid(`tenders[${index}].paymentTypeId`, 'exists', 'a payment type of the store');
      }
      if (tenderKindOfPaymentType(type.kind) !== tender.kind) {
        throw invalid(`tenders[${index}].paymentTypeId`, 'kind', `a ${tender.kind} payment type`);
      }
      // ADR-0290: a sale's QPay part is the paid invoice it names; nothing else names one.
      if (type.kind === 'QPAY' && doc.kind === 'SALE' && tender.qpayClientId === null) {
        throw new AppError('POS_QPAY_NOT_PAID', 'a QPay part names its paid invoice', {
          amount: tender.amount.toFixed(2),
        });
      }
      if (type.kind !== 'QPAY' && tender.qpayClientId !== null) {
        throw invalid(
          `tenders[${index}].qpayClientId`,
          'kind',
          'only a QPay part names an invoice',
        );
      }
      const named = tender.paymentTypeName?.trim();
      names.set(type.id, named ? named.slice(0, POS_LIMITS.maxPaymentTypeName) : type.name);
    });
    return names;
  }

  /** The invoice of a credit sale, or the credit note of its return, in this transaction. */
  private async bookCredit(
    tx: Tx,
    actor: Actor,
    warehouseId: number,
    doc: SaleDoc,
    saleId: number,
    lines: readonly LineRow[],
    credit: Decimal,
    original: { sale: SaleRow; lines: Map<number, LineRow> } | null,
  ): Promise<{ number: string }> {
    const paid = (kind: 'CASH' | 'CARD' | 'TRANSFER') =>
      doc.tenders
        .filter((tender) => tender.kind === kind)
        .reduce((sum, tender) => sum.plus(tender.amount), new Decimal(0));
    // ADR-0300: the party the till's cash and card stand on when they are on party accounts.
    const tillPartyCustomerId = (await this.settings.get(tx)).tillPartyCustomerId;
    if (doc.kind === 'RETURN') {
      if (!original?.sale.invoiceId) throw invalid('refundsSaleClientId', 'credit', 'no invoice');
      const note = await this.books.creditReturnInTx(tx, actor, {
        number: doc.number,
        invoiceId: original.sale.invoiceId,
        lines: doc.lines.map((line) => ({
          soldLineNo: line.refundsLineNo ?? 0,
          cityTaxAmount: line.cityTaxAmount,
          qty: line.qty,
          total: line.total,
          vatAmount: line.vatAmount,
        })),
        credit,
        cash: paid('CASH'),
        tillPartyCustomerId,
      });
      await tx
        .update(posSales)
        .set({ creditNoteId: note.creditNoteId, creditDocNumber: note.number })
        .where(eq(posSales.id, saleId));
      return note;
    }
    if (doc.customerId === null) throw new Error('a credit sale names its customer');
    const inputs = new Map(doc.lines.map((item) => [item.lineNo, item]));
    const invoice = await this.books.invoiceSaleInTx(tx, actor, {
      number: doc.number,
      customerId: doc.customerId,
      branchId: await this.org.branchOfWarehouses([warehouseId], tx),
      warehouseId,
      lines: lines.map((line) => ({
        lineNo: line.lineNo,
        productId: line.productId,
        productSku: line.productSku,
        productName: line.productName,
        productUnitId: line.productUnitId,
        uomName: line.uomName,
        qty: line.qty,
        factorSnapshot: line.factorSnapshot,
        qtyBase: line.qtyBase,
        listPrice: line.listPrice,
        unitPrice: line.unitPrice,
        subtotal: line.subtotal,
        discountAmount: line.discountAmount,
        total: line.total,
        vatType: line.vatType,
        cityTaxRatePct: inputs.get(line.lineNo)?.cityTaxRatePct,
        cityTaxAmount: inputs.get(line.lineNo)?.cityTaxAmount,
        vatRatePct: line.vatRatePct,
        vatAmount: line.vatAmount,
      })),
      subtotal: doc.subtotal,
      discountTotal: doc.discountTotal,
      total: doc.total,
      vatTotal: doc.vatTotal,
      credit,
      cash: paid('CASH'),
      card: paid('CARD'),
      transfer: paid('TRANSFER'),
      tillPartyCustomerId,
    });
    await tx
      .update(posSales)
      .set({ invoiceId: invoice.invoiceId, creditDocNumber: invoice.number })
      .where(eq(posSales.id, saleId));
    return invoice;
  }

  /**
   * A return of a sale partly paid by partner vouchers gives back only what was paid in cash or by
   * card (owner 2026-10-27, ADR-0110 #4): with the earlier returns, at most the sale's total less
   * its vouchers' part.
   */
  private async checkVoucherRefund(tx: Tx, doc: SaleDoc, original: SaleRow): Promise<void> {
    if (!original.voucherTotal.gt(0)) return;
    const [earlier] = await tx
      .select({ total: sql<string>`coalesce(sum(${posSales.total}), 0)` })
      .from(posSales)
      .where(eq(posSales.refundsSaleId, original.id));
    const refundable = voucherSaleRefundable({
      cashAndCardPaid: original.total.minus(original.voucherTotal),
      refunded: new Decimal(earlier?.total ?? 0),
    });
    if (doc.total.gt(refundable)) {
      throw new AppError(
        'POS_RETURN_VOUCHER_PART',
        `sale ${original.number}: its voucher part is not refunded`,
        {
          number: original.number,
          refundable: refundable.toFixed(MONEY_SCALE),
        },
      );
    }
  }

  private async saleByClientId(tx: Tx, nodeId: number, clientId: string): Promise<SaleRow | null> {
    const [row] = await tx
      .select()
      .from(posSales)
      .where(and(eq(posSales.edgeNodeId, nodeId), eq(posSales.clientId, clientId)));
    return row ?? null;
  }

  private checkShape(doc: SaleDoc): void {
    if (doc.lines.length === 0 || doc.lines.length > POS_LIMITS.maxLines) {
      throw invalid('lines', 'count', `1 to ${POS_LIMITS.maxLines} lines`);
    }
    if (doc.tenders.length === 0 || doc.tenders.length > POS_LIMITS.maxTenders) {
      throw invalid('tenders', 'count', `1 to ${POS_LIMITS.maxTenders} tenders`);
    }
    if (doc.number.trim().length === 0 || doc.number.length > 40) {
      throw invalid('number', 'length', '1 to 40 characters');
    }
    if ((doc.kind === 'RETURN') !== (doc.refundsSaleClientId !== null)) {
      throw invalid('refundsSaleClientId', 'kind', 'a return names the sale it refunds');
    }
    if (doc.receiptType === 'B2B' && !/^[0-9]{11,14}$/.test(doc.customerTin ?? '')) {
      throw invalid('customerTin', 'tin', 'a B2B receipt needs the buyer’s TIN');
    }
    if (doc.consumerNo !== null && !CONSUMER_NO_PATTERN.test(doc.consumerNo)) {
      throw invalid('consumerNo', 'pattern', '8 digits or 11******');
    }
    if (doc.note !== null && doc.note.length > POS_LIMITS.maxNote) {
      throw invalid('note', 'length', `at most ${POS_LIMITS.maxNote} characters`);
    }
    const numbers = new Set<number>();
    doc.lines.forEach((line, index) => {
      if (numbers.has(line.lineNo)) throw invalid(`lines[${index}].lineNo`, 'unique', 'repeated');
      numbers.add(line.lineNo);
      if ((doc.kind === 'RETURN') !== (line.refundsLineNo !== null)) {
        throw invalid(`lines[${index}].refundsLineNo`, 'kind', 'return lines name the sold line');
      }
      if (!line.qty.gt(0) || line.qty.decimalPlaces() > QTY_SCALE) {
        throw invalid(`lines[${index}].qty`, 'qty', 'a positive quantity with 3 decimals');
      }
      if (line.qty.times(line.factorSnapshot).decimalPlaces() > QTY_SCALE) {
        throw invalid(`lines[${index}].qty`, 'base', 'base units with 3 decimals');
      }
      for (const [field, value] of [
        ['listPrice', line.listPrice],
        ['unitPrice', line.unitPrice],
        ['discountAmount', line.discountAmount],
        ['subtotal', line.subtotal],
        ['total', line.total],
        ['vatAmount', line.vatAmount],
      ] as const) {
        if (value.isNegative() || value.decimalPlaces() > MONEY_SCALE) {
          throw invalid(`lines[${index}].${field}`, 'money', 'a non-negative amount, 2 decimals');
        }
      }
    });
    this.vouchers.checkShape(doc);
    this.loyalty.checkShape(doc);
    // ADR-0290: a QPay invoice pays one TRANSFER part of a sale.
    const qpays = doc.tenders.filter((tender) => tender.qpayClientId !== null);
    qpays.forEach((tender) => {
      if (doc.kind !== 'SALE' || tender.kind !== 'TRANSFER' || tender.paymentTypeId === null) {
        throw invalid('tenders.qpayClientId', 'kind', 'a QPay invoice pays a sale’s transfer part');
      }
    });
    if (new Set(qpays.map((tender) => tender.qpayClientId)).size !== qpays.length) {
      throw invalid('tenders.qpayClientId', 'unique', 'a QPay invoice pays one part');
    }
    const credits = doc.tenders.filter((tender) => tender.kind === 'CREDIT').length;
    if (credits > 1) throw invalid('tenders', 'credit', 'at most one CREDIT tender');
    if (credits > 0 !== (doc.customerId !== null)) {
      throw invalid('customerId', 'credit', 'a CREDIT tender names its customer, and only it');
    }
    if (credits > 0) {
      // Owner 2026-10-27 (ADR-0109 #4): a sale with credit gets no e-Barimt.
      if (doc.receiptType !== 'B2C' || doc.customerTin !== null || doc.consumerNo !== null) {
        throw invalid('receiptType', 'credit', 'a sale with credit has no e-Barimt');
      }
      if (doc.ebarimt !== null && doc.ebarimt.status !== 'NONE') {
        throw invalid('ebarimt', 'credit', 'a sale with credit has no e-Barimt');
      }
    }
    doc.tenders.forEach((tender, index) => {
      if (!tender.amount.gt(0) || tender.amount.decimalPlaces() > MONEY_SCALE) {
        throw invalid(`tenders[${index}].amount`, 'money', 'a positive amount with 2 decimals');
      }
      if (tender.kind === 'CASH') {
        if (tender.tendered !== null && tender.tendered.lt(tender.amount)) {
          throw invalid(`tenders[${index}].tendered`, 'min', 'at least the amount');
        }
      } else if (tender.tendered !== null) {
        throw invalid(`tenders[${index}].tendered`, 'kind', 'only cash is tendered');
      }
    });
  }

  private async productsOf(
    tx: Tx,
    lines: readonly SaleDocLine[],
  ): Promise<Map<number, ProductSummary & { unitNames: Map<number, string> }>> {
    const ids = [...new Set(lines.map((line) => line.productId))];
    const products = new Map(
      (await this.catalog.getMany(ids, tx)).map((product) => [product.id, product]),
    );
    for (const id of ids) if (!products.has(id)) throw notFound('product', id);
    const units = await this.units.describe(
      [...new Set(lines.map((line) => line.productUnitId))],
      tx,
    );
    const result = new Map<number, ProductSummary & { unitNames: Map<number, string> }>();
    for (const product of products.values()) {
      const unitNames = new Map<number, string>();
      for (const unit of units.values()) {
        if (unit.productId === product.id) unitNames.set(unit.unitId, unit.uomName);
      }
      result.set(product.id, { ...product, unitNames });
    }
    return result;
  }

  /** Every unit belongs to its line's product and the frozen factor is the unit's. */
  private async checkUnits(tx: Tx, lines: readonly SaleDocLine[]): Promise<void> {
    const units = await this.units.describe(
      [...new Set(lines.map((line) => line.productUnitId))],
      tx,
    );
    lines.forEach((line, index) => {
      const unit = units.get(line.productUnitId);
      if (!unit || unit.productId !== line.productId) {
        throw invalid(`lines[${index}].productUnitId`, 'product', 'a unit of the line’s product');
      }
      if (!unit.factorToBase.eq(line.factorSnapshot)) {
        throw new AppError('POS_TOTALS_MISMATCH', `line ${line.lineNo}: factor differs`, {
          lineNo: line.lineNo,
          field: 'factorSnapshot',
          expected: unit.factorToBase.toFixed(),
          got: line.factorSnapshot.toFixed(),
        });
      }
    });
  }

  /** The till's arithmetic and tax rates, checked line by line and on the header. */
  private async checkMoney(
    tx: Tx,
    doc: SaleDoc,
    soldDay: string,
    products: ReadonlyMap<number, ProductSummary>,
    refunds?: Map<number, RefundBasis>,
  ): Promise<void> {
    const company = await this.tax.companyRates(soldDay, tx);
    const mismatch = (lineNo: number | null, field: string, expected: Decimal, got: Decimal) =>
      new AppError('POS_TOTALS_MISMATCH', `${field} differs${lineNo ? ` on line ${lineNo}` : ''}`, {
        lineNo,
        field,
        expected: expected.toFixed(MONEY_SCALE),
        got: got.toFixed(MONEY_SCALE),
      });
    for (const line of doc.lines) {
      const product = products.get(line.productId);
      if (!product) throw notFound('product', line.productId);
      const refund = refunds?.get(line.lineNo);
      const rates = refund ?? this.tax.ratesFor(product, company);
      if (!rates.cityTaxRatePct.eq(line.cityTaxRatePct ?? 0)) {
        throw new AppError('POS_TAX_MISMATCH', 'city tax rate differs', {
          lineNo: line.lineNo,
          field: 'cityTaxRatePct',
          expected: rates.cityTaxRatePct.toFixed(),
          got: line.cityTaxRatePct?.toFixed() ?? '0',
        });
      }
      if (!rates.vatRatePct.eq(line.vatRatePct)) {
        throw new AppError('POS_TAX_MISMATCH', `line ${line.lineNo}: VAT rate differs`, {
          lineNo: line.lineNo,
          expected: rates.vatRatePct.toFixed(),
          got: line.vatRatePct.toFixed(),
        });
      }
      // Whole MNT since 2026-12-08; a till's older document may still carry 2 decimals.
      if (!lineSubtotalMatches(line.qty, line.unitPrice, line.subtotal)) {
        const expected = lineMoney(line.qty, line.unitPrice).subtotal;
        throw mismatch(line.lineNo, 'subtotal', expected, line.subtotal);
      }
      const total = line.subtotal.minus(line.discountAmount);
      if (!total.eq(line.total)) throw mismatch(line.lineNo, 'total', total, line.total);
      const { vat, cityTax } =
        refund && rates.cityTaxRatePct.gt(0)
          ? refundTaxSplit(line.total, refund.refunded, rates.vatRatePct, rates.cityTaxRatePct)
          : taxSplit(line.total, rates.vatRatePct, rates.cityTaxRatePct);
      if (
        (rates.cityTaxRatePct.gt(0) && !line.cityTaxAmount) ||
        !cityTax.eq(line.cityTaxAmount ?? 0)
      )
        throw mismatch(line.lineNo, 'cityTaxAmount', cityTax, line.cityTaxAmount ?? new Decimal(0));
      if (!vat.eq(line.vatAmount)) throw mismatch(line.lineNo, 'vatAmount', vat, line.vatAmount);
    }
    const totals = saleTotals(doc.lines);
    for (const [field, expected, got] of [
      ['subtotal', totals.subtotal, doc.subtotal],
      ['discountTotal', totals.discountTotal, doc.discountTotal],
      ['total', totals.total, doc.total],
      ['vatTotal', totals.vatTotal, doc.vatTotal],
      ['tenders', doc.total, tendersTotal(doc.tenders)],
    ] as const) {
      if (!expected.eq(got)) throw mismatch(null, field, expected, got);
    }
  }

  /** A return takes back what one sale sold, within the window, at the sold prices. */
  private async checkReturn(
    tx: Tx,
    node: EdgeNode,
    doc: SaleDoc,
    soldDay: string,
    settings: { returnWindowDays: number },
  ): Promise<{ sale: SaleRow; lines: Map<number, LineRow>; refunds: Map<number, RefundBasis> }> {
    const [sale] = await tx
      .select()
      .from(posSales)
      .where(
        and(eq(posSales.edgeNodeId, node.id), eq(posSales.clientId, doc.refundsSaleClientId ?? '')),
      )
      .for('update');
    if (!sale || sale.kind !== 'SALE') {
      throw invalid('refundsSaleClientId', 'sale', 'the sale to refund is unknown');
    }
    if (!withinReturnWindow(sale.soldDay, soldDay, settings.returnWindowDays)) {
      throw new AppError('POS_RETURN_WINDOW', `sale ${sale.number} is outside the return window`, {
        number: sale.number,
        soldDay: sale.soldDay,
        windowDays: settings.returnWindowDays,
      });
    }
    const soldLines = await tx
      .select()
      .from(posSaleLines)
      .where(eq(posSaleLines.saleId, sale.id))
      .for('update');
    const cities = await cityRatesForSale(tx, sale.id);
    const refunds = new Map<number, RefundBasis>();
    const byLineNo = new Map(soldLines.map((line) => [line.lineNo, line]));
    const taking = new Map<number, Decimal>();
    const refunded = await tx
      .select({
        lineId: posSaleLines.refundsLineId,
        total: sql<string>`sum(${posSaleLines.total})::text`,
      })
      .from(posSaleLines)
      .innerJoin(posSales, eq(posSales.id, posSaleLines.saleId))
      .where(and(eq(posSales.refundsSaleId, sale.id), eq(posSales.kind, 'RETURN')))
      .groupBy(posSaleLines.refundsLineId);
    const takingMoney = new Map(refunded.map((row) => [row.lineId, new Decimal(row.total)]));
    doc.lines.forEach((line, index) => {
      const sold = line.refundsLineNo === null ? undefined : byLineNo.get(line.refundsLineNo);
      if (!sold) throw invalid(`lines[${index}].refundsLineNo`, 'exists', 'a line of the sale');
      if (sold.productId !== line.productId || sold.productUnitId !== line.productUnitId) {
        throw invalid(`lines[${index}].productUnitId`, 'sold', 'the sold product and unit');
      }
      if (!sold.unitPrice.eq(line.unitPrice)) {
        throw new AppError('POS_TOTALS_MISMATCH', `line ${line.lineNo}: refund price differs`, {
          lineNo: line.lineNo,
          field: 'unitPrice',
          expected: sold.unitPrice.toFixed(MONEY_SCALE),
          got: line.unitPrice.toFixed(MONEY_SCALE),
        });
      }
      const sum = (taking.get(sold.id) ?? new Decimal(0)).plus(line.qty.times(line.factorSnapshot));
      taking.set(sold.id, sum);
      const remaining = sold.qtyBase.minus(sold.returnedBase);
      if (sum.gt(remaining)) {
        throw new AppError('POS_RETURN_EXCEEDS', `line ${line.lineNo}: more than was sold`, {
          lineNo: line.lineNo,
          remaining: remaining.toFixed(QTY_SCALE),
          requested: sum.toFixed(QTY_SCALE),
        });
      }
      const before = takingMoney.get(sold.id) ?? new Decimal(0);
      refunds.set(line.lineNo, {
        vatRatePct: sold.vatRatePct,
        cityTaxRatePct: cities.get(sold.id) ?? new Decimal(0),
        refunded: before,
      });
      const total = before.plus(line.total);
      takingMoney.set(sold.id, total);
      if (total.gt(sold.total)) {
        throw new AppError(
          'POS_TOTALS_MISMATCH',
          `line ${line.lineNo}: refund exceeds paid amount`,
          {
            lineNo: line.lineNo,
            field: 'total',
            expected: sold.total.toFixed(MONEY_SCALE),
            got: total.toFixed(MONEY_SCALE),
          },
        );
      }
    });
    return { sale, lines: byLineNo, refunds };
  }

  private async takeBack(
    tx: Tx,
    soldLines: ReadonlyMap<number, LineRow>,
    lines: readonly SaleDocLine[],
  ): Promise<void> {
    const taken = new Map<number, Decimal>();
    for (const line of lines) {
      const sold = line.refundsLineNo === null ? undefined : soldLines.get(line.refundsLineNo);
      if (!sold) continue;
      taken.set(
        sold.id,
        (taken.get(sold.id) ?? new Decimal(0)).plus(line.qty.times(line.factorSnapshot)),
      );
    }
    for (const [lineId, qtyBase] of taken) {
      await tx
        .update(posSaleLines)
        .set({
          returnedBase: sql`${posSaleLines.returnedBase} + ${qtyBase.toFixed(QTY_SCALE)}::numeric`,
        })
        .where(eq(posSaleLines.id, lineId));
    }
  }

  /**
   * The shortfall list (ADR-0063 #5, ADR-0341): the shelf's balances of the sold products are
   * locked; what the sale needs beyond what the shelf holds (none when it is already below zero) is
   * listed for the storekeeper, one row per product. Nothing is adjusted in: the sale takes the
   * shelf below zero. The store's warehouse balances of those products are locked before the
   * shelf's bin rows, the posting's own order (architecture §5.3).
   */
  private async recordShortfalls(
    tx: Tx,
    warehouseId: number,
    saleId: number,
    lines: readonly LineRow[],
    salesfloorId: number,
  ): Promise<void> {
    const needed = new Map<number, Decimal>();
    const firstLine = new Map<number, number>();
    for (const line of lines) {
      needed.set(line.productId, (needed.get(line.productId) ?? new Decimal(0)).plus(line.qtyBase));
      if (!firstLine.has(line.productId)) firstLine.set(line.productId, line.id);
    }
    const productIds = [...needed.keys()].sort((a, b) => a - b);
    // Missing rows first, then the locks: the posting's own order (insert, warehouse, bin).
    await this.posting.ensureBalanceRows(tx, warehouseId, salesfloorId, productIds);
    await this.stock.lockWarehouseBalances(tx, warehouseId, productIds);
    const onHand = await this.stock.lockOnHandInBin(tx, salesfloorId, productIds);
    const shorts: { productId: number; qtyBase: Decimal }[] = [];
    for (const productId of productIds) {
      const held = Decimal.max(onHand.get(productId) ?? new Decimal(0), new Decimal(0));
      const short = (needed.get(productId) ?? new Decimal(0)).minus(held);
      if (short.gt(0)) shorts.push({ productId, qtyBase: short });
    }
    if (shorts.length === 0) return;
    await tx.insert(posShortfalls).values(
      shorts.map((short) => ({
        saleId,
        saleLineId: firstLine.get(short.productId) ?? 0,
        productId: short.productId,
        warehouseId,
        qtyBase: short.qtyBase,
        adjustmentId: null,
        adjustmentNumber: null,
      })),
    );
  }
}
