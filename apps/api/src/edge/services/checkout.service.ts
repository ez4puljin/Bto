import { Inject, Injectable } from '@nestjs/common';
import { classifyBarcode, cleanBarcode } from '@tugeel/shared/gtin';
import { offReceipt } from '@tugeel/shared/mn';
import { Decimal, roundHalfUp } from '@tugeel/shared/money';
import {
  type EdgeBarcodeHit,
  type EdgeBulkOffer,
  type EdgeCartLine,
  type EdgeCashier,
  type EdgeLineBonus,
  type EdgeProductHit,
  type EdgeQuickGroup,
  type EdgeQuotedVoucher,
  type EdgeQuotedLine,
  type EdgeQuoteResponse,
  type EdgeReceipt,
  type EdgeReceiptLine,
  type EdgeSaleRequest,
  isOversizedQty,
  lineVat,
  loyaltyEarnBase,
  maskPhone,
  pointsEarned,
  POS_LIMITS,
  type PosVoucherFacts,
  posSaleNumber,
  type SaleDocWire,
  type SaleLoyaltyWire,
  saleDocLinesOf,
  saleTotals,
  type SnapshotProduct,
  type SaleVoucherWire,
  type TenderWire,
  voucherPayments,
} from '@tugeel/shared/pos';
import {
  type LineBonus,
  lineBonuses,
  shelfDeal,
  type PricedPart,
  type QuoteCoupon,
  type QuoteLineInput,
  type QuoteProgram,
  type QuoteResult,
  type QuoteProduct,
  applyLocationPricing,
  ordinaryBaseUnitPrice,
  perBasePrices,
  programServes,
  resolveQuote,
  retailBulkOffer,
  unitPriceOf,
} from '@tugeel/shared/pricing';
import { matchesQuery, matchesStrictly, queryTerms } from '@tugeel/shared/text';
import { businessDate } from '@tugeel/shared/time';
import { and, desc, eq, gte, ne, or, sql } from 'drizzle-orm';
import { AppError, invalid, notFound } from '../../common/errors/app-error';
import { EDGE_DB, type EdgeDb, type EdgeTx, inEdgeTransaction } from '../db/edge-db';
import { edgeOutbox, edgeSales, edgeVoucherUses } from '../db/schema';
import { EbarimtService } from '../ebarimt/ebarimt.service';
import { TaxpayerClient } from '../ebarimt/taxpayer.client';
import { approvedCardData, taxSplit, type PosapiCardData } from '@tugeel/shared/mn';
import { CardAttemptsService } from './card-attempts.service';
import { QpayRelayService } from './qpay-relay.service';
import {
  activeAtTill,
  cartDisplay,
  cartOffers,
  priceCart,
  quoteKey,
  type PricedCart,
} from './expiry-cart';
import { CreditGate } from './credit-gate.service';
import { CustomerStore } from './customer.store';
import { KioskAuthService } from './kiosk-auth.service';
import { LoyaltyStore } from './loyalty.store';
import { OutboxService } from './outbox.service';
import { nextSequence, peekSequence } from './sequences';
import { EdgeShiftsService } from './shifts.service';
import {
  type LoadedSnapshot,
  SnapshotStore,
  storePaymentTypesOf,
  tillPaymentTypesOf,
  tillSettingsOf,
} from './snapshot.store';
import { refused, VoucherStore, viewOf } from './voucher.store';

const SEARCH_LIMIT = 30;

/** A sale or a parked basket holds no quantity past `POS_LIMITS.maxQty` (a scanned barcode). */
export function assertCartQuantities(lines: readonly EdgeCartLine[]): void {
  lines.forEach((line, index) => {
    if (isOversizedQty(line.qty)) {
      throw invalid(`lines[${index}].qty`, 'max', `at most ${POS_LIMITS.maxQty} of a unit`);
    }
  });
}

/**
 * Selling at a till (ADR-0063 #3–#5, ADR-0067): products found by name, SKU or barcode in the
 * snapshot, priced at RETAIL by the same pure resolver as the centre, a sale written with its
 * document and its outbox entry in one edge transaction under the till's own number. Payments are
 * taken as given (cash with change, card by hand). The e-Barimt (ADR-0065) is queued in the same
 * transaction and issued right after it (`EbarimtService.afterCommit`); a company's receipt needs
 * its TIN found by the online lookup first. ADR-0109: the cashier chooses the receipt
 * («Хувь хүн» or «Байгууллага») and the payment, a CREDIT part needing a registered customer and
 * the credit check (`CreditGate`); a sale with credit gets no e-Barimt (owner 2026-10-27).
 */
@Injectable()
export class CheckoutService {
  private readonly locationQuoteProducts = new WeakMap<
    LoadedSnapshot,
    Map<number, ReadonlyMap<number, QuoteProduct>>
  >();
  constructor(
    @Inject(EDGE_DB) private readonly db: EdgeDb,
    private readonly store: SnapshotStore,
    private readonly shifts: EdgeShiftsService,
    private readonly outbox: OutboxService,
    private readonly ebarimt: EbarimtService,
    private readonly taxpayers: TaxpayerClient,
    private readonly customers: CustomerStore,
    private readonly credit: CreditGate,
    private readonly vouchers: VoucherStore,
    private readonly auth: KioskAuthService,
    private readonly loyalty: LoyaltyStore,
    private readonly cards: CardAttemptsService,
    private readonly qpay: QpayRelayService,
  ) {}

  /**
   * Products by name, SKU or barcode (ADR-0104): a typed barcode first, then an exact SKU, then
   * the names and SKUs that match strictly, then those that match by sound (Latin or Cyrillic).
   */
  /** The categories a till sells (ADR-0124), subtrees expanded by the centre; null = everything. */
  private soldAt(tillCode: string | undefined): ReadonlySet<number> | null {
    if (tillCode === undefined) return null;
    const list = this.store.get().tills.get(tillCode)?.categoryIds;
    return list && list.length > 0 ? new Set(list) : null;
  }

  private sells(sold: ReadonlySet<number> | null, product: SnapshotProduct): boolean {
    return sold === null || sold.has(product.categoryId);
  }

  search(query: string, tillCode?: string): EdgeProductHit[] {
    const loaded = this.store.get();
    const sold = this.soldAt(tillCode);
    const terms = queryTerms(query);
    if (terms.length === 0) return [];
    const first: SnapshotProduct[] = [];
    const code = cleanBarcode(query);
    if (code) {
      const classified = classifyBarcode(code);
      const unitId = classified.ok ? loaded.barcodes.get(classified.value.lookupKey) : undefined;
      const found = unitId === undefined ? undefined : loaded.units.get(unitId);
      if (found) first.push(found.product);
    }
    const sku = query.trim().toUpperCase();
    const strict: SnapshotProduct[] = [];
    const loose: SnapshotProduct[] = [];
    for (const { product, keys } of loaded.search) {
      if (product.sku.toUpperCase() === sku) first.push(product);
      else if (matchesStrictly(keys, terms)) strict.push(product);
      else if (matchesQuery(keys, terms)) loose.push(product);
      if (strict.length >= SEARCH_LIMIT) break;
    }
    const seen = new Set<number>();
    return [...first, ...strict, ...loose]
      .filter((product) => this.sells(sold, product))
      .filter((product) => !seen.has(product.id) && seen.add(product.id))
      .slice(0, SEARCH_LIMIT)
      .map((product) => this.hit(loaded, product, tillCode));
  }

  /** The F7 panel (ADR-0104): the admin's groups with today's prices. */
  quickGroups(tillCode?: string): EdgeQuickGroup[] {
    const loaded = this.store.get();
    const sold = this.soldAt(tillCode);
    return (loaded.snapshot.quickGroups ?? []).flatMap((group) => {
      const buttons = group.buttons.flatMap((button) => {
        const found = loaded.units.get(button.unitId);
        return found && this.sells(sold, found.product)
          ? [
              {
                label: button.label,
                unitId: button.unitId,
                product: this.hit(loaded, found.product, tillCode),
              },
            ]
          : [];
      });
      return buttons.length ? [{ id: group.id, name: group.name, buttons }] : [];
    });
  }

  barcode(code: string, tillCode?: string): EdgeBarcodeHit {
    const loaded = this.store.get();
    if (code.trim().startsWith('BTOEXP-')) {
      const offer = this.expiryOffer(loaded, code.trim(), tillCode);
      const product = loaded.products.get(offer.productId);
      if (!product || !this.sells(this.soldAt(tillCode), product))
        throw invalid('expiryBarcode', 'product', 'source product is not sold at this till');
      return {
        product: this.hit(loaded, product, tillCode),
        unitId: offer.productUnitId,
        expiryBarcode: offer.barcode,
      };
    }
    const classified = classifyBarcode(code);
    const unitId = classified.ok ? loaded.barcodes.get(classified.value.lookupKey) : undefined;
    const found = unitId === undefined ? undefined : loaded.units.get(unitId);
    if (!found || unitId === undefined) {
      throw new AppError('NOT_FOUND', `barcode ${code} not found`, { code });
    }
    if (!this.sells(this.soldAt(tillCode), found.product)) {
      throw new AppError(
        'POS_PRODUCT_NOT_ON_TILL',
        `product ${found.product.id} is not sold at ${tillCode ?? ''}`,
        {
          productId: found.product.id,
          tillCode: tillCode ?? null,
        },
      );
    }
    return { product: this.hit(loaded, found.product, tillCode), unitId };
  }

  quote(lines: readonly EdgeCartLine[], tillCode?: string): EdgeQuoteResponse {
    const loaded = this.store.get();
    const split = priceCart(loaded, lines, cartOffers(loaded, lines, tillCode), new Map());
    return this.quoteOf(loaded, lines, split, [], tillCode);
  }

  /** ADR-0110: the quote with the coupons and partner vouchers scanned, each checked first. */
  async quoteWithCodes(
    lines: readonly EdgeCartLine[],
    codes: readonly string[],
    tillCode?: string,
  ): Promise<EdgeQuoteResponse> {
    const facts = await this.vouchers.resolve(codes);
    const loaded = this.store.get();
    const split = await this.splitCart(loaded, lines, tillCode);
    return this.quoteOf(loaded, lines, split, facts, tillCode);
  }

  private async splitCart(
    loaded: LoadedSnapshot,
    lines: readonly EdgeCartLine[],
    tillCode?: string,
  ) {
    const offers = cartOffers(loaded, lines, tillCode);
    const consumed = offers.length
      ? await this.consumedSince(this.db, loaded)
      : new Map<string, Decimal>();
    return priceCart(loaded, lines, offers, consumed);
  }

  private quoteOf(
    loaded: LoadedSnapshot,
    cart: readonly EdgeCartLine[],
    { lines, source }: PricedCart,
    facts: readonly PosVoucherFacts[],
    tillCode?: string,
  ): EdgeQuoteResponse {
    const { inputs, result, programs, products } = this.price(
      loaded,
      lines,
      couponsOf(facts),
      tillCode,
    );
    const vouchers = codesTaken(facts, result);
    const bonuses = lineBonuses(inputs, result, programs, products);
    const vat = inputs.map((input, index) => {
      const line = result.lines[index];
      return line?.priced
        ? taxSplit(
            line.total,
            this.vatRate(loaded, input.productId),
            loaded.products.get(input.productId)?.cityTaxRatePct ?? 0,
          ).vat
        : new Decimal(0);
    });
    const pricedLines = inputs.map((input, index) => {
      const line = result.lines[index];
      const found = loaded.units.get(input.unitId);
      const priced = line?.priced === true;
      return {
        productId: input.productId,
        productUnitId: input.unitId,
        ...(lines[index]?.expiryBarcode ? { expiryBarcode: lines[index]?.expiryBarcode } : {}),
        sku: found?.product.sku ?? '',
        name: found?.product.name ?? '',
        uomName: found?.unit.uomName ?? '',
        qty: input.qty.toString(),
        priced,
        unitPrice:
          priced && input.qty.gt(0)
            ? line.total.dividedBy(input.qty).toDecimalPlaces(2).toFixed(2)
            : null,
        total: priced ? line.total.toFixed(2) : null,
        discount: priced ? line.discountAmount.toFixed(2) : null,
        bulk:
          priced && input.fixedBaseUnitPrice === undefined
            ? this.bulkPrices(loaded, input, line.parts, tillCode)
            : null,
        bulkOffer:
          priced && input.fixedBaseUnitPrice === undefined
            ? this.bulkOffer(loaded, input.unitId, line.parts, tillCode)
            : null,
        bonus: bonusWire(bonuses[index] ?? null),
      };
    });
    return {
      lines: cartDisplay(loaded, cart, source, pricedLines),
      quoteKey: quoteKey(lines, result),
      subtotal: result.subtotal.toFixed(2),
      discountTotal: result.discountTotal.toFixed(2),
      total: result.total.toFixed(2),
      vatTotal: vat.reduce((sum, value) => sum.plus(value), new Decimal(0)).toFixed(2),
      vouchers: vouchers.quoted,
      voucherTotal: vouchers.paid.toFixed(2),
      due: result.total.minus(vouchers.paid).toFixed(2),
    };
  }

  /** The sale of a cart; a repeated client id returns the receipt it already made. */
  async sell(
    tillCode: string,
    cashier: EdgeCashier,
    request: EdgeSaleRequest,
  ): Promise<EdgeReceipt> {
    const [existing] = await this.db
      .select({ receipt: edgeSales.receipt })
      .from(edgeSales)
      .where(eq(edgeSales.clientId, request.clientId));
    if (existing) return existing.receipt;
    assertCartQuantities(request.lines);
    const loaded = this.store.get();
    // ADR-0124: nothing outside the till's categories is sold here.
    const sold = this.soldAt(tillCode);
    for (const line of request.lines) {
      const found = loaded.units.get(line.productUnitId);
      if (found && !this.sells(sold, found.product)) {
        throw new AppError(
          'POS_PRODUCT_NOT_ON_TILL',
          `product ${found.product.id} is not sold at ${tillCode}`,
          {
            productId: found.product.id,
            tillCode,
          },
        );
      }
    }
    const codes = request.codes ?? [];
    // ADR-0110: a supervisor's PIN once for the sale's codes (owner 2026-10-27), always.
    const approver = codes.length > 0 ? await this.voucherApprover(request, tillCode) : null;
    const facts = await this.vouchers.resolve(codes);
    const { lines: pricedCart } = await this.splitCart(loaded, request.lines, tillCode);
    const { inputs, result, programs, products } = this.price(
      loaded,
      pricedCart,
      couponsOf(facts),
      tillCode,
    );
    if (request.quoteKey && request.quoteKey !== quoteKey(pricedCart, result)) {
      throw this.changedQuote();
    }
    const taken = codesTaken(facts, result);
    result.lines.forEach((line, index) => {
      if (!line.priced) {
        const productId = inputs[index]?.productId ?? null;
        throw new AppError('PRICE_MISSING', `product ${productId} has no price`, { productId });
      }
    });
    const lines = saleDocLinesOf(
      inputs,
      result,
      new Map([...loaded.units].map(([unitId, found]) => [unitId, { factor: found.unit.factor }])),
      (productId) => this.vatRate(loaded, productId),
      lineVat,
      pricedCart.map((line) => line.expiryBarcode),
    );
    // Older centres do not yet send city tax rates. Keep their original wire format.
    for (const line of lines) {
      const cityRate = loaded.products.get(line.productId)?.cityTaxRatePct;
      if (!cityRate || !new Decimal(cityRate).gt(0)) continue;
      const split = taxSplit(line.total, line.vatRatePct, cityRate);
      line.cityTaxRatePct = cityRate;
      line.cityTaxAmount = split.cityTax.toFixed(2);
      line.vatAmount = split.vat.toFixed(2);
    }
    // The quote's bulk offer of each document line (one per priced part, as `saleDocLinesOf`
    // makes them), printed on the receipt only (owner 2026-11-17).
    const offers = result.lines.flatMap((line) =>
      line.priced
        ? line.parts.map((part) => this.bulkOffer(loaded, part.unitId, line.parts, tillCode))
        : [],
    );
    // The N+M of each document line (owner 2026-11-17), printed only: a supermarket line is one
    // part, so a line's bonus is its one document line's.
    const quotedBonuses = lineBonuses(inputs, result, programs, products);
    const bonuses = result.lines.flatMap((line, index) =>
      line.priced
        ? line.parts.map((part) => {
            const bonus = line.parts.length === 1 ? (quotedBonuses[index] ?? null) : null;
            if (!bonus || !inputs[index]?.fixedBonus) return receiptBonus(bonus);
            return receiptBonus({
              ...bonus,
              freeQty: bonus.freeQtyBase,
              paidQty: part.qtyBase.minus(bonus.freeQtyBase),
            });
          })
        : [],
    );
    const promotionTotal = bonuses.reduce(
      (sum, bonus) => (bonus ? sum.plus(bonus.freeAmount) : sum),
      new Decimal(0),
    );
    const totals = saleTotals(lines);
    if (pricedCart.some((line) => line.expiryBarcode) && totals.total.lte(0)) {
      throw invalid('lines', 'amount', 'clearance quantity must produce a positive payable total');
    }
    const tenders = this.tenders(
      loaded,
      tillCode,
      request,
      totals.total.minus(taken.paid),
      taken.wire,
    );
    if (tenders.credit.gt(0) && taken.paid.gt(0)) {
      throw new AppError('POS_VOUCHER_WITH_CREDIT', 'a partner voucher and credit together', {});
    }
    // ADR-0112: the bonus card member; spending points needs the member's own PIN, and a card
    // never goes with credit (owner 2026-10-28).
    const member = request.member ? this.loyalty.active(request.member.id) : null;
    if (tenders.points.gt(0) && !member) {
      throw new AppError('VALIDATION_FAILED', 'points are spent from a member’s card');
    }
    if (member && tenders.credit.gt(0)) {
      throw new AppError('POS_POINTS_WITH_CREDIT', 'a bonus card and credit together', {});
    }
    if (member && tenders.points.gt(0)) {
      await this.loyalty.checkPin(member.id, request.member?.pin);
    }
    const customer = tenders.credit.gt(0)
      ? await this.creditCustomer(request, tenders.credit)
      : null;
    // A sale with credit has no e-Barimt; otherwise the cashier's choice, B2B with a found buyer.
    const wanted = request.receiptType ?? (request.buyer ? 'B2B' : 'B2C');
    if (!customer && wanted === 'B2B' && !request.buyer) {
      throw new AppError('POS_BUYER_REQUIRED', 'a company receipt needs the buyer', {});
    }
    // Offline there are no company receipts (owner 2026-10-26): the lookup refuses first.
    const buyer =
      !customer && wanted === 'B2B' && request.buyer
        ? await this.taxpayers.lookup(request.buyer.tin)
        : null;
    const receiptType = buyer ? 'B2B' : 'B2C';
    // ADR-0284: the receipt is for what the customer pays after points and vouchers (owner 2026-12-04);
    // nothing left to pay, no receipt.
    const issues =
      this.ebarimt.enabled && !customer && totals.total.gt(offReceipt(taken.paid, tenders.points));
    // ADR-0290: each QPay part is an invoice the centre says is paid, of its amount, unused —
    // asked before the transaction (online only).
    for (const [tender, qpayClientId] of tenders.qpays) {
      await this.qpay.assertUsable(
        tillCode,
        request.clientId,
        qpayClientId,
        new Decimal(tender.amount),
      );
    }
    // ADR-0289: the till's own receipt title and footer over the store's.
    const settings = tillSettingsOf(loaded, tillCode);
    const offered = tillPaymentTypesOf(loaded, tillCode);
    return inEdgeTransaction(this.db, async (tx) => {
      await this.assertExpiryCapacity(tx, loaded, pricedCart, tillCode, !!request.quoteKey);
      const shift = await this.shifts.current(tillCode, tx);
      if (!shift) {
        throw new AppError('POS_SHIFT_STATE_INVALID', `till ${tillCode} has no open shift`, {
          tillCode,
        });
      }
      const soldAt = new Date();
      const day = businessDate(soldAt);
      const number = posSaleNumber(tillCode, day, await nextSequence(tx, `SALE:${tillCode}`, day));
      const points = member ? await this.memberPart(tx, member.id, tenders) : null;
      let cardData: PosapiCardData | undefined;
      const oneCard = tenders.wire.filter((part) => part.kind === 'CARD').length === 1;
      // ADR-0208: a card type with a terminal is paid only by a charge the terminal approved,
      // of exactly its amount, and a charge pays one sale once.
      for (const tender of tenders.wire) {
        const attemptId = tenders.charges.get(tender);
        const terminal = offered.find((type) => type.id === tender.paymentTypeId)?.terminal;
        if (tender.kind !== 'CARD' || (!attemptId && !terminal)) continue;
        if (!attemptId) {
          throw new AppError('POS_CARD_NOT_CHARGED', 'the card part was not charged', {
            amount: tender.amount,
          });
        }
        const charge = await this.cards.claim(
          tx,
          tillCode,
          request.clientId,
          attemptId,
          new Decimal(tender.amount),
        );
        if (oneCard && tenders.card.eq(tender.amount)) cardData = approvedCardData(charge);
        tender.terminalId = charge.terminalId ?? tender.terminalId;
        tender.rrn = charge.rrn ?? tender.rrn;
        tender.maskedPan = charge.maskedPan;
      }
      // ADR-0290: a QPay invoice pays one sale of this edge once.
      for (const [tender, qpayClientId] of tenders.qpays) {
        await this.qpay.claimInTx(
          tx,
          tillCode,
          request.clientId,
          qpayClientId,
          new Decimal(tender.amount),
        );
      }
      const doc: SaleDocWire = {
        clientId: request.clientId,
        kind: 'SALE',
        tillCode,
        shiftClientId: shift.clientId,
        cashierUserId: cashier.userId,
        approvedByUserId: approver?.userId ?? null,
        number,
        soldAt: soldAt.toISOString(),
        receiptType,
        customerTin: buyer?.tin ?? null,
        customerName: buyer?.name ?? null,
        consumerNo: null,
        refundsSaleClientId: null,
        customerId: customer?.id ?? null,
        vouchers: taken.doc,
        loyalty: points?.wire ?? null,
        lines,
        tenders: tenders.wire,
        subtotal: totals.subtotal.toFixed(2),
        discountTotal: totals.discountTotal.toFixed(2),
        total: totals.total.toFixed(2),
        vatTotal: totals.vatTotal.toFixed(2),
        note: null,
        snapshotVersion: loaded.snapshot.version,
        ebarimt: issues
          ? {
              status: 'PENDING',
              ddtd: null,
              posapiDate: null,
              billIdSuffix: null,
              inactiveId: null,
            }
          : null,
      };
      const receipt: EdgeReceipt = {
        clientId: request.clientId,
        kind: 'SALE',
        refundsNumber: null,
        number,
        soldAt: doc.soldAt,
        tillCode,
        cashierName: cashier.fullName,
        companyName: loaded.snapshot.company.name,
        lines: lines.map((line, index) => {
          const found = loaded.units.get(line.productUnitId);
          const offer = offers[index] ?? null;
          return {
            name: found?.product.name ?? '',
            ...(line.expiryBarcode ? { expiryBarcode: line.expiryBarcode } : {}),
            uomName: found?.unit.uomName ?? '',
            qty: new Decimal(line.qty).toString(),
            unitPrice: line.unitPrice,
            total: line.total,
            bulkOffer:
              offer && !line.expiryBarcode
                ? { ...offer, atBulk: line.basis === 'RETAIL_BULK' }
                : null,
            bonus: bonuses[index] ?? null,
          };
        }),
        subtotal: doc.subtotal,
        discountTotal: doc.discountTotal,
        total: doc.total,
        vatTotal: doc.vatTotal,
        ...(doc.lines.some((line) => line.cityTaxAmount)
          ? {
              cityTaxTotal: doc.lines
                .reduce((sum, line) => sum.plus(line.cityTaxAmount ?? 0), new Decimal(0))
                .toFixed(2),
            }
          : {}),
        promotionTotal: promotionTotal.toFixed(2),
        tenders: tenders.wire.map((tender) => ({
          kind: tender.kind,
          amount: tender.amount,
          tendered: tender.tendered,
          name: tender.paymentTypeName ?? null,
        })),
        change: tenders.change.toFixed(2),
        vouchers: taken.quoted.map((voucher) => ({
          code: voucher.code,
          kind: voucher.kind,
          name: voucher.name,
          amount: voucher.amount,
        })),
        credit: customer
          ? {
              customerId: customer.id,
              customerCode: customer.code,
              customerName: customer.name,
              amount: tenders.credit.toFixed(2),
            }
          : null,
        loyalty: points?.receipt ?? null,
        title: settings.receiptTitle ?? null,
        footer: settings.receiptFooter ?? null,
        ebarimt: issues
          ? this.ebarimt.pendingFacts(receiptType, buyer?.tin ?? null, buyer?.name ?? null)
          : { mode: this.ebarimt.enabled ? 'REAL' : 'TEST', ddtd: null, status: 'NONE' },
      };
      await tx.insert(edgeSales).values({
        clientId: request.clientId,
        shiftClientId: shift.clientId,
        tillCode,
        cashierUserId: cashier.userId,
        number,
        soldAt,
        total: totals.total,
        cashAmount: tenders.cash,
        cardAmount: tenders.card,
        creditAmount: tenders.credit,
        transferAmount: tenders.transfer,
        customerId: customer?.id ?? null,
        voucherAmount: taken.paid,
        memberId: member?.id ?? null,
        pointsAmount: tenders.points,
        pointsDelta: points?.delta ?? new Decimal(0),
        spendDelta: points?.spend ?? new Decimal(0),
        vatTotal: totals.vatTotal,
        doc,
        receipt,
      });
      if (codes.length > 0) await this.takeCodes(tx, request.clientId, codes, taken.doc);
      await this.outbox.enqueue(tx, { kind: 'SALE', clientId: request.clientId, sale: doc });
      if (issues) {
        await this.ebarimt.enqueueSale(tx, {
          ownerClientId: request.clientId,
          tillCode,
          receiptType,
          customerTin: buyer?.tin ?? null,
          customerName: buyer?.name ?? null,
          lines: this.ebarimt.linesOf(doc, loaded, tillCode),
          cash: tenders.cash,
          card: tenders.card,
          cardData,
          voucher: taken.paid,
          points: tenders.points,
          transfer: tenders.transfer,
          total: totals.total,
          vatTotal: totals.vatTotal,
        });
      }
      return receipt;
    });
  }

  /** The number the till's next sale is expected to take today (owner 2026-11-04). */
  async nextNumber(tillCode: string): Promise<{ number: string }> {
    const day = businessDate();
    return {
      number: posSaleNumber(tillCode, day, await peekSequence(this.db, `SALE:${tillCode}`, day)),
    };
  }

  async recent(tillCode: string): Promise<EdgeReceipt[]> {
    const shift = await this.shifts.current(tillCode);
    if (!shift) return [];
    const rows = await this.db
      .select({ receipt: edgeSales.receipt })
      .from(edgeSales)
      .where(and(eq(edgeSales.tillCode, tillCode), eq(edgeSales.shiftClientId, shift.clientId)))
      .orderBy(desc(edgeSales.soldAt))
      .limit(20);
    return rows.map((row) => row.receipt);
  }

  private price(
    loaded: LoadedSnapshot,
    lines: readonly EdgeCartLine[],
    coupons: readonly QuoteCoupon[] = [],
    tillCode?: string,
  ): {
    inputs: QuoteLineInput[];
    result: QuoteResult;
    programs: QuoteProgram[];
    products: ReadonlyMap<number, QuoteProduct>;
  } {
    if (lines.length === 0 || lines.length > POS_LIMITS.maxLines) {
      throw new AppError('VALIDATION_FAILED', `a cart has 1 to ${POS_LIMITS.maxLines} lines`);
    }
    const sourceQty = new Map<string, Decimal>();
    const products = this.locationProducts(loaded, tillCode);
    const inputs = lines.map((line): QuoteLineInput => {
      const found = loaded.units.get(line.productUnitId);
      if (!found) throw notFound('product_unit', line.productUnitId);
      const qty = new Decimal(line.qty);
      if (!qty.isFinite() || qty.lte(0) || qty.decimalPlaces() > 3) {
        throw new AppError('VALIDATION_FAILED', `bad quantity ${line.qty}`);
      }
      const qtyBase = qty.times(found.unit.factor).toDecimalPlaces(3);
      const offer = line.expiryBarcode
        ? this.expiryOffer(loaded, line.expiryBarcode, tillCode)
        : null;
      if (offer && offer.productId !== found.product.id)
        throw invalid('expiryBarcode', 'product', 'source belongs to another product');
      if (offer)
        sourceQty.set(
          offer.barcode,
          (sourceQty.get(offer.barcode) ?? new Decimal(0)).plus(qtyBase),
        );
      const input: QuoteLineInput = {
        productId: found.product.id,
        unitId: line.productUnitId,
        qty,
        qtyBase,
      };
      if (offer) {
        input.fixedBaseUnitPrice =
          offer.priceMode === 'ORDINARY'
            ? (ordinaryBaseUnitPrice(input, { list: 'RETAIL', products, programs: [] }) ??
              new Decimal(NaN))
            : new Decimal(offer.unitPrice);
        if (offer.buyQty && offer.freeQty)
          input.fixedBonus = { n: new Decimal(offer.buyQty), m: new Decimal(offer.freeQty) };
      }
      return input;
    });
    for (const [barcode, qty] of sourceQty) {
      if (qty.gt(this.expiryOffer(loaded, barcode, tillCode).qtyAvailable))
        throw invalid('expiryBarcode', 'quantity', 'approved source quantity exceeded');
    }
    // ADR-0159 #5: a plan naming tills serves only those.
    const programs = loaded.quote.programs.filter((program) =>
      programServes(program, 'RETAIL', {
        tillId: tillCode === undefined ? null : (loaded.tills.get(tillCode)?.id ?? null),
      }),
    );
    const result = resolveQuote(inputs, {
      list: 'RETAIL',
      products,
      programs,
      coupons,
    });
    return { inputs, result, programs, products };
  }

  private locationProducts(
    loaded: LoadedSnapshot,
    tillCode?: string,
  ): ReadonlyMap<number, QuoteProduct> {
    const settings =
      tillCode === undefined ? null : (loaded.tills.get(tillCode)?.locationPricing ?? null);
    if (!settings) return loaded.quote.products;
    let warehouseMaps = this.locationQuoteProducts.get(loaded);
    if (!warehouseMaps) {
      warehouseMaps = new Map();
      this.locationQuoteProducts.set(loaded, warehouseMaps);
    }
    let products = warehouseMaps.get(settings.warehouseId);
    if (!products) {
      products = applyLocationPricing(loaded.quote.products, settings);
      warehouseMaps.set(settings.warehouseId, products);
    }
    return products;
  }

  private expiryOffer(loaded: LoadedSnapshot, barcode: string, tillCode?: string) {
    const offer = loaded.snapshot.expiryOffers?.find((row) => row.barcode === barcode);
    if (!offer || !activeAtTill(offer, loaded, tillCode, Date.now())) {
      throw invalid('expiryBarcode', 'approved', 'expiry source is unavailable at this till');
    }
    return offer;
  }

  /** Subtract completed local documents absent from this snapshot; serialize across tills. */
  private async assertExpiryCapacity(
    tx: EdgeTx,
    loaded: LoadedSnapshot,
    lines: readonly EdgeCartLine[],
    tillCode: string,
    pinned: boolean,
  ): Promise<void> {
    const wanted = new Map<string, Decimal>();
    for (const line of lines) {
      if (!line.expiryBarcode) continue;
      const factor = loaded.units.get(line.productUnitId)?.unit.factor ?? '0';
      wanted.set(
        line.expiryBarcode,
        (wanted.get(line.expiryBarcode) ?? new Decimal(0)).plus(
          new Decimal(line.qty).times(factor).toDecimalPlaces(3),
        ),
      );
    }
    if (wanted.size === 0) return;
    for (const barcode of [...wanted.keys()].sort())
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`expiry:${barcode}`}, 0))`,
      );
    const current = this.store.get();
    const consumed = await this.consumedSince(tx, current);
    for (const [barcode, qty] of wanted) {
      const offer = current.snapshot.expiryOffers?.find((o) => o.barcode === barcode);
      if (
        !offer ||
        !activeAtTill(offer, current, tillCode, Date.now()) ||
        qty.gt(new Decimal(offer.qtyAvailable).minus(Decimal.max(0, consumed.get(barcode) ?? 0)))
      ) {
        if (pinned) throw this.changedQuote();
        throw invalid('expiryBarcode', 'quantity', 'approved source quantity exceeded');
      }
    }
  }

  private changedQuote() {
    return new AppError('POS_TOTALS_MISMATCH', 'cart pricing has changed, refresh before paying', {
      reason: 'QUOTE_CHANGED',
    });
  }

  /** Sales consume the snapshot budget; unsynced returns release it, never above the published balance. */
  private async consumedSince(tx: EdgeTx | EdgeDb, loaded: LoadedSnapshot) {
    const events = await tx
      .select({ payload: edgeOutbox.payload })
      .from(edgeOutbox)
      .where(
        and(
          or(
            eq(edgeOutbox.kind, 'SALE'),
            and(eq(edgeOutbox.kind, 'RETURN'), ne(edgeOutbox.status, 'REJECTED')),
          ),
          or(
            ne(edgeOutbox.status, 'SENT'),
            gte(edgeOutbox.sentAt, new Date(loaded.snapshot.generatedAt)),
          ),
        ),
      );
    const consumed = new Map<string, Decimal>();
    for (const { payload } of events) {
      if (payload.kind !== 'SALE' && payload.kind !== 'RETURN') continue;
      for (const line of payload.sale.lines) {
        const barcode = line.expiryBarcode;
        if (!barcode) continue;
        const qty = new Decimal(line.qty).times(line.factorSnapshot).toDecimalPlaces(3);
        const before = consumed.get(barcode) ?? new Decimal(0);
        consumed.set(barcode, payload.kind === 'RETURN' ? before.minus(qty) : before.plus(qty));
      }
    }
    return consumed;
  }

  /**
   * A member's part of a sale (ADR-0112), under the member's lock: the points spent must be on the
   * card as this edge counts it (two tills at once included); the tier comes from the lifetime
   * spend before the sale, and the sale earns floor(base × percent) on its cash, card and transfer.
   */
  private async memberPart(
    tx: EdgeTx,
    memberId: number,
    tenders: { wire: readonly TenderWire[]; points: Decimal },
  ): Promise<{
    wire: SaleLoyaltyWire;
    receipt: NonNullable<EdgeReceipt['loyalty']>;
    delta: Decimal;
    spend: Decimal;
  }> {
    await this.loyalty.lock(tx, memberId);
    const standing = await this.loyalty.standing(memberId, tx);
    if (tenders.points.gt(standing.balance)) {
      throw new AppError('POS_POINTS_INSUFFICIENT', `member ${memberId} has fewer points`, {
        available: Decimal.max(standing.balance, 0).toFixed(0),
      });
    }
    const base = loyaltyEarnBase(tenders.wire);
    const percent = new Decimal(standing.tier?.percent ?? 0);
    const earned = pointsEarned(base, percent);
    const spent = tenders.points;
    return {
      wire: {
        memberId,
        earnBase: base.toFixed(2),
        percent: percent.toFixed(2),
        earned: earned.toFixed(2),
        spent: spent.toFixed(2),
        givenBack: '0.00',
        clawback: '0.00',
        spendDelta: base.toFixed(2),
      },
      receipt: {
        memberName: standing.member.name,
        phone: maskPhone(standing.member.phone),
        tierName: standing.tier?.name ?? null,
        percent: percent.toFixed(2),
        earned: earned.toFixed(2),
        spent: spent.toFixed(2),
        givenBack: '0.00',
        clawback: '0.00',
        balance: standing.balance.minus(spent).plus(earned).toFixed(2),
      },
      delta: earned.minus(spent),
      spend: base,
    };
  }

  /** The supervisor who approved the sale's codes: required for every sale with one. */
  private async voucherApprover(request: EdgeSaleRequest, tillCode: string) {
    if (!request.voucherApproval) {
      throw new AppError('POS_SUPERVISOR_REQUIRED', 'a supervisor approves the codes', {});
    }
    return this.auth.approve(request.voucherApproval, tillCode);
  }

  /**
   * The sale's codes, taken inside its transaction: read again (a code another till took meanwhile
   * is refused) and one use row each, whose key holds the code against a second sale.
   */
  private async takeCodes(
    tx: EdgeTx,
    clientId: string,
    codes: readonly string[],
    taken: readonly SaleVoucherWire[],
  ): Promise<void> {
    await this.vouchers.resolve(codes, tx);
    const uses = await tx
      .insert(edgeVoucherUses)
      .values(
        taken.map((voucher) => ({
          code: voucher.code,
          voucherId: voucher.voucherId,
          kind: voucher.kind,
          saleClientId: clientId,
          amount: new Decimal(voucher.amount),
        })),
      )
      .onConflictDoNothing()
      .returning({ code: edgeVoucherUses.code });
    const missing = taken.find((voucher) => !uses.some((use) => use.code === voucher.code));
    if (missing) {
      throw new AppError('POS_VOUCHER_USED', `code ${missing.code} was used meanwhile`, {
        code: missing.code,
      });
    }
  }

  /**
   * The customer a credit part charges (ADR-0109): named by the cashier, known to the feed, and
   * let through by the credit check.
   */
  private async creditCustomer(request: EdgeSaleRequest, credit: Decimal) {
    if (!request.customerId) {
      throw new AppError('POS_CUSTOMER_REQUIRED', 'a sale on credit names its customer', {});
    }
    const customer = this.customers.get(request.customerId);
    await this.credit.assert(customer.id, credit);
    return customer;
  }

  /**
   * The payment rows as entered (ADR-0111): each names the admin's payment type, whose kind it
   * takes (an older kiosk sends the kind alone: the first active type of it, if any); their
   * amounts must make the total; cash may exceed it (the change); at most one CREDIT part. Only
   * the types the till offers are taken (ADR-0289): another of the store's types is refused, and so
   * is a bare kind the store has types of but the till does not.
   */
  private tenders(
    loaded: LoadedSnapshot,
    tillCode: string,
    request: EdgeSaleRequest,
    total: Decimal,
    vouchers: readonly TenderWire[] = [],
  ): {
    wire: TenderWire[];
    cash: Decimal;
    card: Decimal;
    transfer: Decimal;
    credit: Decimal;
    points: Decimal;
    change: Decimal;
    /** ADR-0208: the card charge a tender names. */
    charges: Map<TenderWire, string>;
    /** ADR-0290: the QPay invoice (its client id) a QPay type's tender names. */
    qpays: Map<TenderWire, string>;
  } {
    // ADR-0110: nothing to tender when partner vouchers pay the whole sale.
    const none = request.tenders.length === 0 && total.isZero() && vouchers.length > 0;
    if (!none && (request.tenders.length === 0 || request.tenders.length > POS_LIMITS.maxTenders)) {
      throw new AppError('VALIDATION_FAILED', 'a sale is paid by one to a few tenders');
    }
    if (request.tenders.some((tender) => tender.kind === 'VOUCHER')) {
      throw new AppError('VALIDATION_FAILED', 'the edge makes the voucher tenders from the codes');
    }
    const storeTypes = storePaymentTypesOf(loaded);
    const types = tillPaymentTypesOf(loaded, tillCode);
    const sums = {
      CASH: new Decimal(0),
      CARD: new Decimal(0),
      TRANSFER: new Decimal(0),
      CREDIT: new Decimal(0),
      VOUCHER: new Decimal(0),
      POINTS: new Decimal(0),
    };
    let tendered = new Decimal(0);
    const charges = new Map<TenderWire, string>();
    const qpays = new Map<TenderWire, string>();
    const wire = request.tenders.map((tender, index): TenderWire => {
      const type =
        tender.paymentTypeId !== undefined && tender.paymentTypeId !== null
          ? types.find((entry) => entry.id === tender.paymentTypeId)
          : types.find((entry) => entry.kind === tender.kind && !entry.qpay);
      if (tender.paymentTypeId && !type) {
        if (storeTypes.some((entry) => entry.id === tender.paymentTypeId)) {
          throw invalid(
            `tenders[${index}].paymentTypeId`,
            'offered',
            'a payment type this till does not offer',
          );
        }
        throw invalid(`tenders[${index}].paymentTypeId`, 'exists', 'a payment type of the till');
      }
      if (
        !type &&
        (tender.paymentTypeId === undefined || tender.paymentTypeId === null) &&
        storeTypes.some((entry) => entry.kind === tender.kind)
      ) {
        throw invalid(
          `tenders[${index}].kind`,
          'offered',
          'a payment kind this till does not offer',
        );
      }
      const kind = type?.kind ?? tender.kind;
      const amount = new Decimal(tender.amount);
      if (!amount.isFinite() || amount.isNegative() || amount.decimalPlaces() > 2) {
        throw new AppError('VALIDATION_FAILED', `bad tender amount ${tender.amount}`);
      }
      if (kind === 'POINTS' && !amount.isInteger()) {
        throw new AppError('VALIDATION_FAILED', 'points are spent whole');
      }
      sums[kind] = sums[kind].plus(amount);
      const named = { paymentTypeId: type?.id ?? null, paymentTypeName: type?.name ?? null };
      if (kind === 'CASH') {
        const given = tender.tendered ? new Decimal(tender.tendered) : amount;
        if (!given.isFinite() || given.lt(amount)) {
          throw new AppError('VALIDATION_FAILED', 'the cash handed over is less than its amount');
        }
        tendered = tendered.plus(given);
        return {
          kind,
          ...named,
          amount: amount.toFixed(2),
          tendered: given.toFixed(2),
          terminalId: null,
          rrn: null,
          maskedPan: null,
        };
      }
      const made: TenderWire = {
        kind,
        ...named,
        amount: amount.toFixed(2),
        tendered: null,
        terminalId: kind === 'CARD' ? tender.terminalId?.trim() || null : null,
        rrn: kind === 'CARD' ? tender.rrn?.trim() || null : null,
        maskedPan: null,
      };
      if (kind === 'CARD' && tender.cardAttemptId) charges.set(made, tender.cardAttemptId);
      // ADR-0290: a QPay type is paid only by a paid invoice; nothing else names one.
      if (type?.qpay) {
        if (tender.qpayClientId) {
          made.qpayClientId = tender.qpayClientId;
          if (amount.gt(0)) qpays.set(made, tender.qpayClientId);
        } else if (amount.gt(0)) {
          throw new AppError('POS_QPAY_NOT_PAID', 'the QPay part has no paid invoice', {
            amount: amount.toFixed(2),
          });
        }
      } else if (tender.qpayClientId) {
        throw invalid(
          `tenders[${index}].qpayClientId`,
          'kind',
          'only a QPay part names an invoice',
        );
      }
      return made;
    });
    if (new Set(charges.values()).size !== charges.size) {
      throw new AppError('VALIDATION_FAILED', 'a card charge pays one tender');
    }
    if (qpays.size > 1) {
      throw new AppError('VALIDATION_FAILED', 'a sale has at most one QPay part');
    }
    if (wire.filter((tender) => tender.kind === 'CREDIT').length > 1) {
      throw new AppError('VALIDATION_FAILED', 'a sale has at most one credit part');
    }
    if (wire.filter((tender) => tender.kind === 'POINTS').length > 1) {
      throw new AppError('VALIDATION_FAILED', 'a sale has at most one points part');
    }
    const paid = sums.CASH.plus(sums.CARD).plus(sums.TRANSFER).plus(sums.CREDIT).plus(sums.POINTS);
    if (!paid.eq(total)) {
      throw new AppError('POS_TOTALS_MISMATCH', 'the tenders do not make the total', {
        total: total.toFixed(2),
        paid: paid.toFixed(2),
      });
    }
    // A zero part is no tender (the centre wants every amount positive).
    return {
      wire: [...wire.filter((tender) => new Decimal(tender.amount).gt(0)), ...vouchers],
      cash: sums.CASH,
      card: sums.CARD,
      transfer: sums.TRANSFER,
      credit: sums.CREDIT,
      points: sums.POINTS,
      change: tendered.minus(sums.CASH),
      charges,
      qpays,
    };
  }

  /** A line on the bulk price: one unit at the supermarket price and at the bulk price. */
  private bulkPrices(
    loaded: LoadedSnapshot,
    input: QuoteLineInput,
    parts: readonly PricedPart[],
    tillCode?: string,
  ): EdgeQuotedLine['bulk'] {
    const part = parts.find((candidate) => candidate.basis === 'RETAIL_BULK');
    const terms = this.locationProducts(loaded, tillCode).get(input.productId)?.terms;
    const factor = loaded.units.get(input.unitId)?.unit.factor;
    if (!part || !terms || factor === undefined) return null;
    const retail = perBasePrices(terms.warehousePrice, terms.profile).retail;
    const retailPrice = unitPriceOf(retail, new Decimal(factor));
    if (!retailPrice.gt(part.listPrice)) return null;
    // A product program that prices one piece as low (a PRICE «Үргэлж», owner 2026-12-17) leaves
    // the bulk tier nothing to give: the line is not shown as on the bulk price.
    const one = this.baseUnitPriceAt(loaded, input.unitId, new Decimal(1), tillCode);
    if (one === null || !part.unitPrice.lt(roundHalfUp(one.times(factor), 0))) return null;
    return { retailPrice: retailPrice.toFixed(2), bulkPrice: part.listPrice.toFixed(2) };
  }

  /**
   * What the till charges one base unit of a unit's product bought alone in this quantity (base
   * units), after the product's own programs and before N+M and coupons; null when unpriced.
   */
  private baseUnitPriceAt(
    loaded: LoadedSnapshot,
    unitId: number,
    qtyBase: Decimal,
    tillCode?: string,
  ): Decimal | null {
    const base = loaded.units.get(unitId)?.product.units.find((unit) => unit.isBase);
    if (!base || !qtyBase.gt(0) || qtyBase.decimalPlaces() > 3) return null;
    const { result } = this.price(
      loaded,
      [{ productUnitId: base.unitId, qty: qtyBase.toString() }],
      [],
      tillCode,
    );
    const line = result.lines[0];
    const part = line?.priced ? line.parts[0] : undefined;
    return part ? part.unitPrice : null;
  }

  /**
   * From how many base units the bulk price applies and one unit of it (owner 2026-11-17), for a
   * line on the supermarket price; display only, it prices nothing.
   */
  private bulkOffer(
    loaded: LoadedSnapshot,
    unitId: number,
    parts: readonly PricedPart[],
    tillCode?: string,
  ): EdgeBulkOffer | null {
    if (!parts.every((part) => part.basis === 'RETAIL' || part.basis === 'RETAIL_BULK')) {
      return null;
    }
    const found = loaded.units.get(unitId);
    const terms = found
      ? this.locationProducts(loaded, tillCode).get(found.product.id)?.terms
      : undefined;
    const base = found?.product.units.find((unit) => unit.isBase);
    if (!found || !terms || !base) return null;
    const offer = retailBulkOffer(terms, new Decimal(found.unit.factor));
    if (!offer) return null;
    // The offer is what the till really charges from that quantity on (owner 2026-12-17): none
    // when the product's own programs already price one piece as low (a PRICE «Үргэлж»), and
    // the price after those programs otherwise, as the office's labels count it.
    const one = this.baseUnitPriceAt(loaded, unitId, new Decimal(1), tillCode);
    const atBulk = this.baseUnitPriceAt(loaded, unitId, offer.fromQtyBase, tillCode);
    if (one === null || atBulk === null || !atBulk.lt(one)) return null;
    const bulkPrice = roundHalfUp(atBulk.times(found.unit.factor), 0);
    return {
      fromQtyBase: offer.fromQtyBase.toString(),
      baseUom: base.uomName,
      bulkPrice: bulkPrice.toFixed(2),
    };
  }

  private hit(loaded: LoadedSnapshot, product: SnapshotProduct, tillCode?: string): EdgeProductHit {
    return {
      productId: product.id,
      sku: product.sku,
      name: product.name,
      units: product.units.map((unit) => {
        const { inputs, result, programs, products } = this.price(
          loaded,
          [{ productUnitId: unit.unitId, qty: '1' }],
          [],
          tillCode,
        );
        const line = result.lines[0];
        const input = inputs[0];
        // The shelf label's offer, of the base unit only (owner 2026-12-16).
        const deal =
          unit.isBase && input && line?.priced
            ? shelfDeal(input, result, { list: 'RETAIL', products, programs })
            : null;
        return {
          unitId: unit.unitId,
          uomName: unit.uomName,
          factor: unit.factor,
          isBase: unit.isBase,
          price: line?.priced ? line.total.toFixed(2) : null,
          barcodes: unit.codes ?? [],
          bulkOffer: line?.priced
            ? this.bulkOffer(loaded, unit.unitId, line.parts, tillCode)
            : null,
          regularPrice: deal?.regularPrice ? deal.regularPrice.toFixed(2) : null,
          discountPercent: deal?.percent ? deal.percent.toFixed(0) : null,
          bonus: deal?.bonus ? { n: deal.bonus.n.toString(), m: deal.bonus.m.toString() } : null,
        };
      }),
    };
  }

  private vatRate(loaded: LoadedSnapshot, productId: number): Decimal {
    return loaded.vatRates.get(productId) ?? new Decimal(0);
  }
}

/** A line's N+M as the till reads it (owner 2026-11-17). */
function bonusWire(bonus: LineBonus | null): EdgeLineBonus | null {
  return bonus
    ? {
        n: bonus.n.toString(),
        m: bonus.m.toString(),
        freeQty: bonus.freeQty.toString(),
        paidQty: bonus.paidQty.toString(),
        freeAmount: bonus.freeAmount.toFixed(2),
        paidEntry: bonus.paidEntry,
      }
    : null;
}

/** A receipt line's N+M: printed only when something was free. */
function receiptBonus(bonus: LineBonus | null): EdgeReceiptLine['bonus'] {
  if (!bonus || !bonus.freeQty.gt(0)) return null;
  return {
    n: bonus.n.toString(),
    m: bonus.m.toString(),
    freeQty: bonus.freeQty.toString(),
    paidQty: bonus.paidQty.toString(),
    freeAmount: bonus.freeAmount.toFixed(2),
  };
}

/** The coupons among a sale's codes, as the resolver takes them (ADR-0110). */
function couponsOf(facts: readonly PosVoucherFacts[]): QuoteCoupon[] {
  return facts
    .filter((facts) => facts.kind === 'COUPON')
    .map((coupon) => ({
      code: coupon.code,
      name: coupon.name,
      effect: coupon.effect,
      value: new Decimal(coupon.value),
    }));
}

/**
 * What each code of a priced cart does, in the order scanned: a coupon what it took off the lines,
 * a partner voucher what it pays of the total (its face value or what is left); a partner voucher
 * with nothing left to pay is refused.
 */
function codesTaken(
  facts: readonly PosVoucherFacts[],
  result: QuoteResult,
): {
  quoted: EdgeQuotedVoucher[];
  doc: SaleVoucherWire[];
  wire: TenderWire[];
  paid: Decimal;
} {
  const partners = facts.filter((one) => one.kind === 'PARTNER');
  const payments = voucherPayments(
    result.total,
    partners.map((partner) => partner.value),
  );
  const paidBy = new Map(partners.map((partner, index) => [partner.code, payments.amounts[index]]));
  const quoted: EdgeQuotedVoucher[] = [];
  const doc: SaleVoucherWire[] = [];
  const wire: TenderWire[] = [];
  for (const one of facts) {
    let amount: Decimal;
    if (one.kind === 'COUPON') {
      amount = result.lines.reduce(
        (sum, line) =>
          line.priced
            ? line.parts.reduce(
                (partSum, part) =>
                  part.applied
                    .filter((applied) => applied.code === one.code)
                    .reduce((appliedSum, applied) => appliedSum.plus(applied.amount ?? 0), partSum),
                sum,
              )
            : sum,
        new Decimal(0),
      );
    } else {
      amount = paidBy.get(one.code) ?? new Decimal(0);
      if (!amount.gt(0)) throw refused(one.code, 'NOTHING_DUE');
      wire.push({
        kind: 'VOUCHER',
        amount: amount.toFixed(2),
        tendered: null,
        terminalId: null,
        rrn: null,
        maskedPan: null,
        voucherCode: one.code,
      });
    }
    quoted.push({ ...viewOf(one), amount: amount.toFixed(2) });
    doc.push({
      voucherId: one.id,
      code: one.code,
      kind: one.kind,
      face: one.value,
      amount: amount.toFixed(2),
    });
  }
  return { quoted, doc, wire, paid: payments.paid };
}
