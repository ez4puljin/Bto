import { Injectable, Module } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import type { ExpirySaleInput, ExpiryReturnInput, ExpirySaleOffer } from '@tugeel/shared/expiry';
import { taxSplit } from '@tugeel/shared/finance';
import { businessDate } from '@tugeel/shared/time';
import type { Db, Tx } from './common/db/db.types';
import { AppError, invalid } from './common/errors/app-error';
import { CatalogModule, CatalogService, TaxService } from './modules/catalog';
import {
  ExpiryModule,
  ExpiryCommerceService,
  ExpiryPosExceptionsService,
  EXPIRY_HALL_MOVES,
  type ExpiryHallMoves,
  type ExpiryHallOrderState,
  EXPIRY_PAYROLL_SOURCE,
  type ExpiryPayrollSource,
  type ExpiryPayrollSourceInput,
  EXPIRY_SALE_CONTEXTS,
  type ExpirySaleContext,
  type ExpirySaleContexts,
} from './modules/expiry';
import { type Actor, IdentityModule, OrgService } from './modules/identity';
import { InventoryModule, ProductLocationsService, TransfersService } from './modules/inventory';
import {
  POS_EXPIRY_OFFERS,
  type PosExpiryOffers,
  PosHallOrdersService,
  PosModule,
  PosTillsService,
} from './modules/pos';
import { PayrollModule, PayrollSourceDeductionsService } from './modules/payroll';
import {
  FIXED_SOURCE_PRICES,
  type FixedSourcePrices,
  PricingModule,
  PriceQuoteService,
} from './modules/pricing';
import {
  EXPIRY_SALE_POSTING,
  type ExpirySalePosting,
  SalesModule,
  SalesOrdersService,
  SalesPipelinesService,
} from './modules/sales';

/** Joins public module ports at the application boundary, avoiding dependency cycles. */
@Injectable()
export class ExpiryCommerceContexts implements ExpirySaleContexts, FixedSourcePrices {
  constructor(
    private readonly tills: PosTillsService,
    private readonly pipelines: SalesPipelinesService,
    private readonly org: OrgService,
    private readonly catalog: CatalogService,
    private readonly locations: ProductLocationsService,
    private readonly prices: PriceQuoteService,
    private readonly tax: TaxService,
    private readonly expiry: ExpiryCommerceService,
  ) {}

  async list(executor: Db | Tx, productId?: number): Promise<ExpirySaleContext[]> {
    const tills = await this.tills.saleContexts(executor);
    const tillWarehouses = await this.org.warehouseNames(
      tills.map((till) => till.warehouseId),
      executor,
    );
    const pipelines = await this.pipelines.saleContexts(executor);
    const homeWarehouseId =
      productId === undefined
        ? undefined
        : (await this.locations.homeOf([productId], executor)).get(productId);
    const warehouses = (await this.org.listWarehouses({ kind: 'WHOLESALE' }, executor)).filter(
      (row) => row.status === 'ACTIVE' && (productId === undefined || row.id === homeWarehouseId),
    );
    return [
      ...tills.map((till): ExpirySaleContext => ({
        warehouseId: till.warehouseId,
        channel: 'RETAIL',
        contextId: till.id,
        name: `${till.name} / ${tillWarehouses.get(till.warehouseId) ?? till.warehouseId}`,
      })),
      ...pipelines.flatMap((pipeline) =>
        warehouses.map((warehouse): ExpirySaleContext => ({
          warehouseId: warehouse.id,
          channel: 'WHOLESALE',
          contextId: pipeline.id,
          name: `${pipeline.name} / ${warehouse.name}`,
        })),
      ),
    ];
  }

  async quote(
    executor: Db | Tx,
    productId: number,
    context: ExpirySaleContext,
    override?: Decimal,
  ): Promise<{ unitPrice: string | null; netUnitPrice: string | null }> {
    const [product] = await this.catalog.getMany([productId], executor);
    if (!product) return { unitPrice: null, netUnitPrice: null };
    if (
      context.channel === 'WHOLESALE' &&
      (await this.locations.homeOf([productId], executor)).get(productId) !== context.warehouseId
    ) {
      return { unitPrice: null, netUnitPrice: null };
    }
    const today = businessDate();
    const price =
      override ??
      (
        await this.prices.quote(
          {
            list: context.channel,
            ordinaryOnly: true,
            warehouseId: context.warehouseId,
            date: today,
            pipelineId: context.channel === 'WHOLESALE' ? context.contextId : null,
            tillId: context.channel === 'RETAIL' ? context.contextId : null,
            lines: [{ productUnitId: product.baseUnit.id, qty: new Decimal(1) }],
          },
          executor,
        )
      ).lines[0]?.result;
    const gross = price instanceof Decimal ? price : price?.priced ? price.total : null;
    if (gross === null) return { unitPrice: null, netUnitPrice: null };
    const rates = this.tax.ratesFor(product, await this.tax.companyRates(today, executor));
    // POS currently includes VAT only; wholesale invoices include VAT and city tax.
    const split = taxSplit(
      gross,
      rates.vatRatePct,
      context.channel === 'RETAIL' ? new Decimal(0) : rates.cityTaxRatePct,
    );
    return { unitPrice: gross.toFixed(2), netUnitPrice: split.net.toFixed(2) };
  }

  async available(
    executor: Db | Tx,
    list: 'RETAIL' | 'WHOLESALE',
    contextId: number,
    productIds: number[],
  ) {
    const offers = await this.expiry.automaticOffers(executor, list, contextId, productIds);
    if (!offers.length) return [];
    if (list === 'RETAIL') {
      const till = await this.tills.get(contextId, executor);
      return offers.filter((offer) => offer.warehouseId === till.warehouseId);
    }
    const pipelines = await this.pipelines.saleContexts(executor);
    if (!pipelines.some((row) => row.id === contextId)) return [];
    const homes = await this.locations.homeOf(productIds, executor);
    return offers.filter((offer) => homes.get(offer.productId) === offer.warehouseId);
  }

  async resolve(
    executor: Db | Tx,
    input: Parameters<FixedSourcePrices['resolve']>[1],
  ): ReturnType<FixedSourcePrices['resolve']> {
    const contextId = input.list === 'RETAIL' ? input.tillId : input.pipelineId;
    if (contextId === null)
      throw invalid(
        'expiryBarcode',
        'context',
        'an approved source needs its till or sales pipeline',
      );
    const warehouseId =
      input.list === 'RETAIL'
        ? (await this.tills.get(contextId, executor)).warehouseId
        : (await this.locations.homeOf([input.productId], executor)).get(input.productId);
    if (!warehouseId)
      throw invalid('expiryBarcode', 'warehouse', 'the product needs its sale warehouse');
    // Resolve is read-only and accepts the quote executor; a mutation always revalidates in its transaction.
    const offer = await this.expiry.resolveInTx(executor, {
      barcode: input.barcode,
      productId: input.productId,
      productUnitId: input.productUnitId,
      qtyBase: input.qtyBase,
      warehouseId,
      channel: input.list,
      contextId,
      at: new Date(),
    });
    return {
      unitPrice: offer.priceMode === 'ORDINARY' ? null : new Decimal(offer.unitPrice),
      ...(offer.buyQty && offer.freeQty
        ? { bonus: { n: new Decimal(offer.buyQty), m: new Decimal(offer.freeQty) } }
        : {}),
    };
  }
}

/** POS domain failures roll back only the expiry savepoint; technical failures abort the caller. */
@Injectable()
export class ExpirySalePostingAdapter implements ExpirySalePosting, PosExpiryOffers {
  constructor(
    private readonly expiry: ExpiryCommerceService,
    private readonly exceptions: ExpiryPosExceptionsService,
  ) {}
  lockInTx(tx: Tx): Promise<void> {
    return this.expiry.lockInTx(tx);
  }
  rememberPrices(
    executor: Db | Tx,
    evidence: Parameters<PosExpiryOffers['rememberPrices']>[1],
  ): Promise<void> {
    return this.expiry.rememberPosPrices(executor, evidence);
  }
  async recordSaleInTx(tx: Tx, actor: Actor, input: ExpirySaleInput) {
    if (input.sourceKind !== 'POS') return this.expiry.recordSaleInTx(tx, actor, input);
    const previous = await this.exceptions.previous(tx, 'SALE', input.saleId, input.lineId);
    if (previous) return { allocationId: null, allocated: false, reason: previous };
    try {
      return await tx.transaction((nested) => this.expiry.recordSaleInTx(nested, actor, input));
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      const reason = await this.exceptions.recordSaleInTx(tx, input, error);
      return { allocationId: null, allocated: false, reason };
    }
  }
  async recordReturnInTx(tx: Tx, actor: Actor, input: ExpiryReturnInput): Promise<void> {
    if (input.sourceKind !== 'POS' || !input.expiryContext) {
      return this.expiry.recordReturnInTx(tx, actor, input);
    }
    if (await this.exceptions.previous(tx, 'RETURN', input.returnId, input.returnLineId)) return;
    try {
      await tx.transaction((nested) => this.expiry.recordReturnInTx(nested, actor, input));
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      await this.exceptions.recordReturnInTx(tx, input, error);
    }
  }
  snapshots(
    executor: Db | Tx,
    filter?: Parameters<PosExpiryOffers['snapshots']>[1],
  ): Promise<ExpirySaleOffer[]> {
    return this.expiry.snapshots(executor, filter);
  }
}

/** Payroll remains the only owner of deduction rows and its shared transaction gate. */
@Injectable()
export class ExpiryPayrollSourceAdapter implements ExpiryPayrollSource {
  constructor(private readonly payroll: PayrollSourceDeductionsService) {}
  lockInTx(tx: Tx): Promise<void> {
    return this.payroll.lockInTx(tx);
  }
  async recordInTx(tx: Tx, actor: Actor, input: ExpiryPayrollSourceInput): Promise<void> {
    await this.payroll.recordInTx(tx, actor, input);
  }
}

/**
 * ADR-0358 #3: an expiry record's warehouse-to-hall move is one order on the hall's transfer
 * pipeline (POS's hall settings, sales' create path); it is done when that order's transfer is
 * made, at what it delivered of the product, and gone with the order's cancel.
 */
@Injectable()
export class ExpiryHallMovesAdapter implements ExpiryHallMoves {
  constructor(
    private readonly hallOrders: PosHallOrdersService,
    private readonly orders: SalesOrdersService,
    private readonly transfers: TransfersService,
    private readonly org: OrgService,
  ) {}

  async halls(executor: Db | Tx): Promise<{ warehouseId: number; name: string }[]> {
    const ids = await this.hallOrders.hallIds(executor);
    const names = await this.org.warehouseNames(ids, executor);
    return ids.map((warehouseId) => ({ warehouseId, name: names.get(warehouseId) ?? '' }));
  }

  async orderInTx(
    tx: Tx,
    actor: Actor,
    input: { hallWarehouseId: number; productId: number; qtyBase: Decimal; note: string },
  ): Promise<{ orderId: number; number: string | null }> {
    const order = await this.hallOrders.orderExpiryMoveInTx(
      tx,
      actor,
      input.hallWarehouseId,
      input.productId,
      input.qtyBase,
      input.note,
    );
    return { orderId: order.id, number: order.number };
  }

  async states(
    executor: Db | Tx,
    orders: readonly { orderId: number; productId: number }[],
  ): Promise<Map<number, ExpiryHallOrderState>> {
    const found = await this.orders.deliveryStates(
      executor,
      orders.map((order) => order.orderId),
    );
    const result = new Map<number, ExpiryHallOrderState>();
    for (const { orderId, productId } of orders) {
      const order = found.get(orderId);
      if (!order) continue;
      if (order.status === 'CANCELLED') {
        result.set(orderId, {
          number: order.number,
          state: 'CANCELLED',
          movedQty: null,
          transfers: [],
        });
      } else if (order.status === 'DELIVERED') {
        const pushed = order.number ? await this.transfers.pushesNoted(order.number, executor) : [];
        result.set(orderId, {
          number: order.number,
          state: 'MOVED',
          movedQty: order.delivered.get(productId) ?? new Decimal(0),
          transfers: pushed.flatMap((transfer) =>
            transfer.number ? [{ id: transfer.id, number: transfer.number }] : [],
          ),
        });
      } else {
        result.set(orderId, {
          number: order.number,
          state: 'WAITING',
          movedQty: null,
          transfers: [],
        });
      }
    }
    return result;
  }
}

@Module({
  imports: [
    ExpiryModule,
    PayrollModule,
    PosModule,
    SalesModule,
    CatalogModule,
    IdentityModule,
    InventoryModule,
    PricingModule,
  ],
  providers: [
    ExpiryCommerceContexts,
    ExpirySalePostingAdapter,
    ExpiryPayrollSourceAdapter,
    ExpiryHallMovesAdapter,
    { provide: EXPIRY_HALL_MOVES, useExisting: ExpiryHallMovesAdapter },
    { provide: EXPIRY_SALE_POSTING, useExisting: ExpirySalePostingAdapter },
    { provide: POS_EXPIRY_OFFERS, useExisting: ExpirySalePostingAdapter },
    { provide: EXPIRY_PAYROLL_SOURCE, useExisting: ExpiryPayrollSourceAdapter },
    { provide: EXPIRY_SALE_CONTEXTS, useExisting: ExpiryCommerceContexts },
    { provide: FIXED_SOURCE_PRICES, useExisting: ExpiryCommerceContexts },
  ],
})
export class ExpiryCommerceModule {}
