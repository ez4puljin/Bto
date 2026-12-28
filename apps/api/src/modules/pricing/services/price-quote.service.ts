import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Decimal, roundHalfUp } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import {
  type LineBonus,
  lineBonuses,
  MAX_QUOTE_LINES,
  type PricedPart,
  type PriceList,
  type QuoteLineInput,
  type QuoteProduct,
  programServes,
  type QuoteProgram,
  resolveQuote,
  wholeUnitOf,
  applyLocationPricing,
  ordinaryBaseUnitPrice,
} from '@tugeel/shared/pricing';
import { DB } from '../../../common/db/db.tokens';
import type { Db, Tx } from '../../../common/db/db.types';
import { invalid } from '../../../common/errors/app-error';
import {
  CatalogService,
  CategoriesService,
  type ConvertedQty,
  UnitConversionService,
} from '../../catalog';
import { DiscountProgramsService } from './discount-programs.service';
import { PriceProfilesService } from './price-profiles.service';
import { ProductPricesService, quoteUnitsOf } from './product-prices.service';
import { ProgramTargetsService } from './program-targets.service';
import { SupplierPricingService } from './supplier-pricing.service';
import { PRICE_CONTEXT_WAREHOUSE, type PriceContextWarehouse } from './base-price-ports';

export interface QuoteRequest {
  /** Internal approved-source preview: configured prices only, never other programs. */
  ordinaryOnly?: boolean;
  list: PriceList;
  /** The Ulaanbaatar business date whose prices, profiles and programs apply. */
  date: string;
  /** Where the order is (ADR-0159 #5); unknown: only programs that name no pipeline or till. */
  pipelineId?: number | null;
  tillId?: number | null;
  warehouseId?: number | null;
  lines: {
    productUnitId: number;
    qty: Decimal;
    expiryBarcode?: string | null;
    warehouseId?: number | null;
  }[];
}

/** The application binds this without adding a pricing -> expiry module dependency. */
export const FIXED_SOURCE_PRICES = Symbol('FIXED_SOURCE_PRICES');
export interface FixedSourcePrices {
  available(
    executor: Db | Tx,
    list: PriceList,
    contextId: number,
    productIds: number[],
  ): Promise<
    readonly {
      productId: number;
      productUnitId: number;
      warehouseId: number;
      barcode: string;
      qtyAvailable: string;
    }[]
  >;
  resolve(
    executor: Db | Tx,
    input: {
      barcode: string;
      productId: number;
      productUnitId: number;
      qtyBase: Decimal;
      list: PriceList;
      pipelineId: number | null;
      tillId: number | null;
    },
  ): Promise<{ unitPrice: Decimal | null; bonus?: { n: Decimal; m: Decimal } }>;
}

type SourceLine = QuoteRequest['lines'][number];
type PlannedLine = SourceLine & { index: number };

/** A priced part with its unit's name and factor, as an order line would freeze it. */
export interface QuotedPart extends PricedPart {
  uomName: string;
  factorSnapshot: Decimal;
}

export type QuotedResult =
  | { priced: false; problem: 'PRICE_MISSING' }
  | {
      priced: true;
      parts: QuotedPart[];
      subtotal: Decimal;
      discountAmount: Decimal;
      total: Decimal;
    };

export interface QuotedLine {
  expiryBarcode?: string | null;
  productId: number;
  productUnitId: number;
  qty: Decimal;
  qtyBase: Decimal;
  factorSnapshot: Decimal;
  result: QuotedResult;
  /**
   * The line's N+M as the engine counted it (`lineBonuses`, ADR-0217): the free and paid
   * quantities for display and for the order line's `free_qty_base`; null without one.
   */
  bonus: LineBonus | null;
}

export interface Quote {
  list: PriceList;
  date: string;
  lines: QuotedLine[];
  subtotal: Decimal;
  discountTotal: Decimal;
  total: Decimal;
  /** The amount ORDER thresholds were checked on: the cart after its category programs. */
  orderAmount: Decimal;
}

/** One pack's price per base unit, without and with the programs asked for (ADR-0093). */
export interface PackPrice {
  regular: Decimal;
  price: Decimal;
}

/**
 * Prices a cart (ADR-0041 #3, ADR-0048 #4): fetches the price terms, profile versions and programs
 * in force on the date and runs the pure resolver of @tugeel/shared/pricing, which splits wholesale
 * lines into whole packs and loose pieces. Orders call it with their transaction at SUBMIT; the
 * quote endpoint and the calculator call it without one.
 */
@Injectable()
export class PriceQuoteService implements OnModuleInit {
  private fixedSources: FixedSourcePrices | null = null;
  private priceContext: PriceContextWarehouse | null = null;
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly categories: CategoriesService,
    private readonly units: UnitConversionService,
    private readonly prices: ProductPricesService,
    private readonly profiles: PriceProfilesService,
    private readonly programs: DiscountProgramsService,
    private readonly targets: ProgramTargetsService,
    private readonly moduleRef: ModuleRef,
    private readonly supplierPricing: SupplierPricingService,
  ) {}

  onModuleInit(): void {
    try {
      this.priceContext = this.moduleRef.get<PriceContextWarehouse>(PRICE_CONTEXT_WAREHOUSE, {
        strict: false,
      });
    } catch {
      this.priceContext = null;
    }
    try {
      this.fixedSources = this.moduleRef.get<FixedSourcePrices>(FIXED_SOURCE_PRICES, {
        strict: false,
      });
    } catch {
      this.fixedSources = null;
    }
  }

  /**
   * Plan once on input, before pricing. The ordinary balance remains an ordinary line: the
   * regular quote engine prices it with all applicable programs and quantity breaks.
   * Previously split or explicitly marked products keep their exact allocation on replay.
   */
  async planSources(
    lines: readonly SourceLine[],
    list: PriceList,
    contextId: number | null,
    executor: Db | Tx = this.db,
    warehouseId?: number | null,
    reserveExisting = false,
  ): Promise<PlannedLine[]> {
    const original = lines.map((line, index) => ({ ...line, index }));
    if (!contextId || !this.fixedSources || !lines.length) return original;
    // One lookup for the entire cart. Unit/quantity validation still runs in the normal
    // write or quote path, and before changing the unit of any split line.
    const units = await this.units.describe(
      lines.map((line) => line.productUnitId),
      executor,
    );
    const explicit = new Set(
      lines
        .filter((line) => line.expiryBarcode)
        .map((line) => units.get(line.productUnitId)?.productId),
    );
    const products = [
      ...new Set(
        lines.flatMap((line) => {
          const id = units.get(line.productUnitId)?.productId;
          return !line.expiryBarcode && id && (reserveExisting || !explicit.has(id)) ? [id] : [];
        }),
      ),
    ];
    if (!products.length) return original;
    const offers = await this.fixedSources.available(executor, list, contextId, products);
    if (!offers.length) return original;
    const budgets = Map.groupBy(
      offers.map((offer) => ({ ...offer, left: new Decimal(offer.qtyAvailable) })),
      (offer) => offer.productId,
    );
    // Edits keep existing price sources. Only their remaining capacity is available
    // to additions, regardless of where the stored lines appear in the request.
    if (reserveExisting) {
      for (const line of lines) {
        if (!line.expiryBarcode) continue;
        const registration = units.get(line.productUnitId);
        const offer =
          registration &&
          budgets
            .get(registration.productId)
            ?.find((entry) => entry.barcode === line.expiryBarcode);
        if (offer) {
          const unit = await this.units.toBase(line.productUnitId, line.qty, executor);
          offer.left = offer.left.minus(unit.qtyBase);
        }
      }
    }
    const planned: PlannedLine[] = [];
    for (const line of original) {
      const registration = units.get(line.productUnitId);
      const candidates = registration && budgets.get(registration.productId);
      const target = line.warehouseId ?? warehouseId;
      const first = candidates?.[0];
      if (
        line.expiryBarcode ||
        !candidates ||
        !first ||
        (target != null && target !== first.warehouseId) ||
        !line.qty.gt(0)
      ) {
        planned.push(line);
        continue;
      }
      // All candidates have already been restricted to the product's unique home / till.
      line.warehouseId = first.warehouseId;
      const unit = await this.units.toBase(line.productUnitId, line.qty, executor);
      let remaining = unit.qtyBase;
      let baseId: number | undefined;
      for (const offer of candidates) {
        if (offer.left.lte(0)) continue;
        const qty = Decimal.min(remaining, offer.left);
        offer.left = offer.left.minus(qty);
        remaining = remaining.minus(qty);
        baseId = offer.productUnitId;
        // A partial pack may not be expressible in the entered unit. Both pieces must
        // retain exact quantities, so split in the approved product's base unit.
        planned.push(
          qty.eq(unit.qtyBase)
            ? { ...line, expiryBarcode: offer.barcode }
            : { ...line, productUnitId: baseId, qty, expiryBarcode: offer.barcode },
        );
        if (remaining.isZero()) break;
      }
      if (remaining.gt(0))
        planned.push(
          baseId === undefined ? line : { ...line, productUnitId: baseId, qty: remaining },
        );
    }
    return planned;
  }

  /** A preview keeps one response per input; each price part still shows its own quantity. */
  async preview(request: QuoteRequest, autoExpiry = true): Promise<Quote> {
    if (!autoExpiry || request.date !== businessDate() || request.ordinaryOnly)
      return this.quote(request);
    const context = request.list === 'RETAIL' ? request.tillId : request.pipelineId;
    const lines = await this.planSources(
      request.lines,
      request.list,
      context ?? null,
      this.db,
      request.warehouseId,
      request.list === 'WHOLESALE',
    );
    const quote = await this.quote({ ...request, lines });
    if (quote.lines.length === request.lines.length) return quote;
    const groups = request.lines.map((): QuotedLine[] => []);
    lines.forEach(({ index }, i) => {
      const line = quote.lines[i];
      if (line) groups[index]?.push(line);
    });
    quote.lines = groups.map((group, index) => {
      const first = group[0];
      const entered = request.lines[index];
      if (!first || !entered) throw new Error('missing quoted input');
      if (group.length === 1) return first;
      const qtyBase = group.reduce((sum, line) => sum.plus(line.qtyBase), new Decimal(0));
      const parts: QuotedPart[] = [];
      let priced = true;
      for (const row of group) {
        if (!row.result.priced) priced = false;
        else parts.push(...row.result.parts);
      }
      const sumOf = (key: 'subtotal' | 'discountAmount' | 'total') =>
        parts.reduce((sum, part) => sum.plus(part[key]), new Decimal(0));
      return {
        ...first,
        productUnitId: entered.productUnitId,
        qty: entered.qty,
        qtyBase,
        factorSnapshot: qtyBase.div(entered.qty),
        bonus: null,
        result: priced
          ? {
              priced: true,
              parts,
              subtotal: sumOf('subtotal'),
              discountAmount: sumOf('discountAmount'),
              total: sumOf('total'),
            }
          : { priced: false, problem: 'PRICE_MISSING' },
      };
    });
    return quote;
  }

  /**
   * Refuses unknown units (NOT_FOUND), superseded ones (UNIT_SUPERSEDED) and inexact quantities
   * (UNIT_FACTOR_INEXACT); a line of a product without price terms comes back with PRICE_MISSING.
   */
  async quote(request: QuoteRequest, executor: Db | Tx = this.db): Promise<Quote> {
    if (request.lines.length === 0 || request.lines.length > MAX_QUOTE_LINES) {
      throw invalid('lines', 'count', `1 to ${MAX_QUOTE_LINES} lines`);
    }
    const bases = await this.units.toBaseMany(
      request.lines.map((line) => ({ unitId: line.productUnitId, qty: line.qty })),
      executor,
    );
    const converted = bases.map((base, index): ConvertedQty & { qty: Decimal } => ({
      ...base,
      qty: request.lines[index]?.qty ?? base.qtyBase,
    }));
    const productIds = [...new Set(converted.map((line) => line.productId))];
    const { products, unitsByProduct } = await this.quoteProducts(
      productIds,
      request.date,
      executor,
    );
    const programs = (
      request.ordinaryOnly ? [] : await this.programs.inForce(request.list, request.date, executor)
    ).filter((program) =>
      programServes(program, request.list, {
        pipelineId: request.pipelineId ?? null,
        tillId: request.tillId ?? null,
      }),
    );
    const sets = await this.targets.productSets(programs, executor);
    const subtrees = new Map<number, ReadonlySet<number>>();
    const quotePrograms: QuoteProgram[] = [];
    for (const program of programs) {
      let categoryIds: ReadonlySet<number> | null = null;
      if (program.categoryId !== null) {
        categoryIds = subtrees.get(program.categoryId) ?? null;
        if (!categoryIds) {
          categoryIds = new Set(await this.categories.subtreeIds(program.categoryId, executor));
          subtrees.set(program.categoryId, categoryIds);
        }
      }
      quotePrograms.push({
        ...program,
        categoryIds,
        productIds: sets.get(program.id) ?? null,
        adjust:
          program.adjustKind === 'NONE'
            ? null
            : { kind: program.adjustKind, factor: new Decimal(program.adjustFactor) },
      });
    }
    const inputs: QuoteLineInput[] = converted.map((line) => ({
      productId: line.productId,
      unitId: line.unitId,
      qty: line.qty,
      qtyBase: line.qtyBase,
    }));
    const defaultWarehouseId =
      request.warehouseId ??
      (await this.priceContext?.resolve(executor, {
        list: request.list,
        pipelineId: request.pipelineId ?? null,
        tillId: request.tillId ?? null,
      })) ??
      null;
    const settings = new Map<
      number,
      Awaited<ReturnType<SupplierPricingService['locationSettings']>>
    >();
    for (const [index, input] of inputs.entries()) {
      const warehouseId = request.lines[index]?.warehouseId ?? defaultWarehouseId;
      if (warehouseId === null) continue;
      if (!settings.has(warehouseId))
        settings.set(
          warehouseId,
          await this.supplierPricing.locationSettings(warehouseId, executor, request.date),
        );
      input.locationPricing = settings.get(warehouseId) ?? null;
    }
    const sourceQty = new Map<string, Decimal>();
    request.lines.forEach((line, index) => {
      if (line.expiryBarcode)
        sourceQty.set(
          line.expiryBarcode,
          (sourceQty.get(line.expiryBarcode) ?? new Decimal(0)).plus(
            converted[index]?.qtyBase ?? 0,
          ),
        );
    });
    for (const [index, line] of inputs.entries()) {
      const barcode = request.lines[index]?.expiryBarcode;
      if (!barcode) continue;
      if (!this.fixedSources)
        throw invalid(
          `lines.${index}.expiryBarcode`,
          'unavailable',
          'approved source pricing is unavailable',
        );
      const source = await this.fixedSources.resolve(executor, {
        barcode,
        productId: line.productId,
        productUnitId: line.unitId,
        qtyBase: sourceQty.get(barcode) ?? line.qtyBase,
        list: request.list,
        pipelineId: request.pipelineId ?? null,
        tillId: request.tillId ?? null,
      });
      line.fixedBaseUnitPrice =
        source.unitPrice ??
        ordinaryBaseUnitPrice(line, { list: request.list, products, programs: [] }) ??
        new Decimal(NaN);
      if (source.bonus) line.fixedBonus = source.bonus;
    }
    const result = resolveQuote(inputs, {
      list: request.list,
      products,
      programs: quotePrograms,
    });
    const bonuses = lineBonuses(inputs, result, quotePrograms, products);
    const unitInfo = new Map(
      [...unitsByProduct.values()].flat().map((unit) => [unit.unitId, unit] as const),
    );
    return {
      list: request.list,
      date: request.date,
      lines: converted.map((line, index): QuotedLine => {
        const priced = result.lines[index];
        return {
          ...(request.lines[index]?.expiryBarcode
            ? { expiryBarcode: request.lines[index]?.expiryBarcode }
            : {}),
          productId: line.productId,
          productUnitId: line.unitId,
          qty: line.qty,
          qtyBase: line.qtyBase,
          factorSnapshot: line.factorSnapshot,
          result: priced?.priced
            ? {
                priced: true,
                parts: priced.parts.map((part) => {
                  const unit = unitInfo.get(part.unitId);
                  return {
                    ...part,
                    uomName: unit?.uomName ?? '',
                    factorSnapshot: unit?.factorToBase ?? line.factorSnapshot,
                  };
                }),
                subtotal: priced.subtotal,
                discountAmount: priced.discountAmount,
                total: priced.total,
              }
            : { priced: false, problem: 'PRICE_MISSING' },
          bonus: priced?.priced ? (bonuses[index] ?? null) : null,
        };
      }),
      subtotal: result.subtotal,
      discountTotal: result.discountTotal,
      total: result.total,
      orderAmount: result.orderAmount,
    };
  }

  /**
   * One whole pack of each product (one base unit without packs) priced WHOLESALE on `date`,
   * alone in its own cart, without programs and with the programs given for it, per base unit in
   * whole MNT half up: the struck-through price of «Bto300»'s cards (ADR-0093). Products without
   * terms that day are left out.
   */
  async packPrices(
    date: string,
    items: readonly { productId: number; programs: readonly QuoteProgram[] }[],
    warehouseId?: number,
  ): Promise<Map<number, PackPrice>> {
    const result = new Map<number, PackPrice>();
    if (items.length === 0) return result;
    const fetched = await this.quoteProducts(
      [...new Set(items.map((item) => item.productId))],
      date,
      this.db,
    );
    const location =
      warehouseId === undefined
        ? null
        : await this.supplierPricing.locationSettings(warehouseId, this.db, date);
    const products = applyLocationPricing(fetched.products, location);
    for (const item of items) {
      const product = products.get(item.productId);
      const base = product?.units.find((unit) => unit.isBase);
      if (!product?.terms || !base) continue;
      const unit =
        wholeUnitOf(
          product.units,
          fetched.products.get(item.productId)?.terms?.wholeUomId ?? null,
        ) ?? base;
      const line: QuoteLineInput = {
        productId: item.productId,
        unitId: unit.unitId,
        qty: new Decimal(1),
        qtyBase: unit.factor,
      };
      const perBase = (programs: readonly QuoteProgram[]) => {
        const priced = resolveQuote([line], { list: 'WHOLESALE', products, programs });
        return roundHalfUp(priced.total.div(unit.factor), 0);
      };
      result.set(item.productId, { regular: perBase([]), price: perBase(item.programs) });
    }
    return result;
  }

  /** The products a quote prices: their category, current units and the terms on `date`. */
  private async quoteProducts(productIds: readonly number[], date: string, executor: Db | Tx) {
    const summaries = await this.catalog.getMany(productIds, executor);
    const unitsByProduct = await this.units.currentUnits(productIds, executor);
    const terms = await this.prices.inForce(productIds, date, executor);
    const versions = await this.profiles.versionsInForce(
      [...terms.values()].map((own) => own.profileId),
      date,
      executor,
    );
    const products = new Map<number, QuoteProduct>();
    for (const summary of summaries) {
      const own = terms.get(summary.id);
      const values = own ? versions.get(own.profileId) : undefined;
      products.set(summary.id, {
        categoryId: summary.categoryId,
        units: quoteUnitsOf(unitsByProduct.get(summary.id) ?? []),
        terms:
          own && values
            ? { warehousePrice: own.warehousePrice, wholeUomId: own.wholeUomId, profile: values }
            : null,
      });
    }
    return { products, unitsByProduct };
  }
}
