import { Decimal, roundHalfUp } from '../money';
import {
  adjustedPrice,
  type AppliedDiscount,
  allocate,
  type DiscountEffect,
  type DiscountScope,
  type DiscountStep,
  type PriceList,
  type QuoteProgram,
  reachedStep,
} from './discounts';
import { type PerBasePrices, perBasePrices, type PriceProfileValues, unitPriceOf } from './profile';
import { type LocationPriceSettings, tryLocationTerms } from './location';
import { bonusSplit } from './bonus-quantity';

/**
 * The quote (ADR-0041 #3, ADR-0048 #3–#4), pure: the api fetches the price terms, the profile
 * versions and the programs in force on a date and passes them in; the web shows the explanation.
 * A line is priced in parts — whole packs at the warehouse price and the loose rest in the
 * WHOLESALE channel, the supermarket price (or its bulk price) in RETAIL — and the discount
 * programs then apply to the parts.
 */

export interface QuoteUnit {
  unitId: number;
  uomId: number;
  factor: Decimal;
  isBase: boolean;
}

/** A product's price terms in force on the quote date. */
export interface QuoteTerms {
  /** Explicit location pricing keeps normal discounts above this canonical base. */
  minimumBasePrice?: Decimal;
  /** Per base unit, whole MNT, VAT included. */
  warehousePrice: Decimal;
  /** The unit of measure counted as a whole pack; null for a product without packs. */
  wholeUomId: number | null;
  profile: PriceProfileValues;
}

export interface QuoteProduct {
  categoryId: number;
  /** The product's current units. */
  units: readonly QuoteUnit[];
  /** Null without price terms or a profile version on the date: its lines are PRICE_MISSING. */
  terms: QuoteTerms | null;
}

export interface QuoteLineInput {
  /** A mixed-source order may name a different configured location on each line. */
  locationPricing?: LocationPriceSettings | null;
  productId: number;
  unitId: number;
  /** As entered, in the line's unit. */
  qty: Decimal;
  /** The same quantity in base units. */
  qtyBase: Decimal;
  /** Trusted, approved source price per base unit; excluded from every discount and threshold. */
  fixedBaseUnitPrice?: Decimal;
  /** Only the approved source's own bonus; ordinary programs never stack on it. */
  fixedBonus?: { n: Decimal; m: Decimal };
}

export interface QuoteContext {
  /** WHOLESALE splits whole packs from loose pieces; RETAIL is the supermarket. */
  list: PriceList;
  products: ReadonlyMap<number, QuoteProduct>;
  /** Programs in force on the quote date in the quoted channel. */
  programs: readonly QuoteProgram[];
  /** The till's discount coupons (ADR-0110), applied last, in the order they were scanned. */
  coupons?: readonly QuoteCoupon[];
}

/**
 * A discount coupon scanned at the till (ADR-0110): a percentage or tugriks off what the cart comes
 * to after every program, each coupon on the amount the earlier ones left.
 */
export interface QuoteCoupon {
  code: string;
  name: string;
  effect: 'PERCENT' | 'AMOUNT';
  value: Decimal;
}

/**
 * What a part is charged on: WAREHOUSE, whole packs (or a product without packs); LOOSE, the
 * pieces that do not fill one; RETAIL and RETAIL_BULK, the supermarket's two prices.
 */
export const PRICE_BASES = ['WAREHOUSE', 'LOOSE', 'RETAIL', 'RETAIL_BULK'] as const;
export type PriceBasis = (typeof PRICE_BASES)[number];

/** A part of a line: a unit, a quantity in it and the basis it is charged on. */
export interface LinePart {
  unitId: number;
  qty: Decimal;
  qtyBase: Decimal;
  basis: PriceBasis;
}

export interface PricedPart extends LinePart {
  /** A full N+M could not fit above the base floor; do not claim free quantities. */
  bonusSuppressed?: boolean;
  /** The basis' price of one unit, whole MNT. */
  listPrice: Decimal;
  /** After the product's own discounts, whole MNT. */
  unitPrice: Decimal;
  /** unitPrice × qty, whole MNT. */
  subtotal: Decimal;
  /** Taken off by category and order programs, whole MNT. */
  discountAmount: Decimal;
  total: Decimal;
  applied: AppliedDiscount[];
}

export interface PricedLine {
  priced: true;
  parts: PricedPart[];
  /** Sums of the parts. */
  subtotal: Decimal;
  discountAmount: Decimal;
  total: Decimal;
}

export interface UnpricedLine {
  priced: false;
  problem: 'PRICE_MISSING';
}

export type QuoteLineResult = PricedLine | UnpricedLine;

export interface QuoteResult {
  lines: QuoteLineResult[];
  /** Over priced lines only. */
  subtotal: Decimal;
  discountTotal: Decimal;
  total: Decimal;
  /** The cart's amount after the category programs: what ORDER thresholds are checked on. */
  orderAmount: Decimal;
}

const ZERO = new Decimal(0);
const HUNDRED = new Decimal(100);

/**
 * WHOLESALE: a line's base quantity in whole packs of the whole unit and the loose rest.
 * - Without a whole unit: one WAREHOUSE part, as entered.
 * - Whole packs only: one WAREHOUSE part, as entered when the line's unit is the whole unit or a
 *   multiple of it, else in whole units (40 pieces with a box of 20 are 2 boxes).
 * - Otherwise the whole packs, if any, in the whole unit, and the rest LOOSE: in the line's unit
 *   when it divides evenly, else in base units. 25 pieces: 1 box + 5 pieces; 3 blocks of 10 with
 *   a box of 20: 1 box + 1 block; a box of 24 with a block of 10 as the whole unit: 2 blocks + 4
 *   pieces.
 */
export function splitWholesale(
  line: { unit: QuoteUnit; qty: Decimal; qtyBase: Decimal },
  whole: QuoteUnit | null,
  base: QuoteUnit,
): LinePart[] {
  const asEntered = (basis: PriceBasis): LinePart => ({
    unitId: line.unit.unitId,
    qty: line.qty,
    qtyBase: line.qtyBase,
    basis,
  });
  if (!whole) return [asEntered('WAREHOUSE')];
  const packs = line.qtyBase.dividedToIntegerBy(whole.factor);
  const rest = line.qtyBase.minus(packs.times(whole.factor));
  if (rest.isZero()) {
    return line.unit.factor.mod(whole.factor).isZero()
      ? [asEntered('WAREHOUSE')]
      : [{ unitId: whole.unitId, qty: packs, qtyBase: line.qtyBase, basis: 'WAREHOUSE' }];
  }
  if (packs.isZero()) return [asEntered('LOOSE')];
  const restInLineUnit = rest.dividedBy(line.unit.factor);
  return [
    { unitId: whole.unitId, qty: packs, qtyBase: packs.times(whole.factor), basis: 'WAREHOUSE' },
    restInLineUnit.isInteger()
      ? { unitId: line.unit.unitId, qty: restInLineUnit, qtyBase: rest, basis: 'LOOSE' }
      : { unitId: base.unitId, qty: rest, qtyBase: rest, basis: 'LOOSE' },
  ];
}

/** The product's current unit of its whole pack, or null (no packs, or the pack is gone). */
export function wholeUnitOf(
  units: readonly QuoteUnit[],
  wholeUomId: number | null,
): QuoteUnit | null {
  if (wholeUomId === null) return null;
  return units.find((unit) => !unit.isBase && unit.uomId === wholeUomId) ?? null;
}

/** One unit of every current unit on each channel: the price card and the dialog's preview. */
export interface UnitPrices {
  unitId: number;
  /** WHOLESALE, one unit split as a quote would split it. */
  wholesale: Decimal;
  /** WAREHOUSE: a whole pack (or a multiple, or no packs); LOOSE: less than one; MIXED: both. */
  wholesaleBasis: 'WAREHOUSE' | 'LOOSE' | 'MIXED';
  retail: Decimal;
  retailBulk: Decimal | null;
}

export function unitPriceTable(terms: QuoteTerms, units: readonly QuoteUnit[]): UnitPrices[] {
  const base = units.find((unit) => unit.isBase);
  if (!base) return [];
  const prices = perBasePrices(terms.warehousePrice, terms.profile);
  const whole = wholeUnitOf(units, terms.wholeUomId);
  const priceFor = (price: Decimal, factor: Decimal) =>
    Decimal.max(unitPriceOf(price, factor), terms.minimumBasePrice?.times(factor).ceil() ?? ZERO);
  return units.map((unit) => {
    const parts = splitWholesale({ unit, qty: new Decimal(1), qtyBase: unit.factor }, whole, base);
    const wholesale = parts.reduce((sum, part) => {
      const partUnit = units.find((candidate) => candidate.unitId === part.unitId) ?? base;
      return sum.plus(
        roundHalfUp(priceFor(basisPrice(prices, part.basis), partUnit.factor).times(part.qty), 0),
      );
    }, ZERO);
    const bases = new Set(parts.map((part) => part.basis));
    return {
      unitId: unit.unitId,
      wholesale,
      wholesaleBasis: bases.size > 1 ? 'MIXED' : bases.has('LOOSE') ? 'LOOSE' : 'WAREHOUSE',
      retail: priceFor(prices.retail, unit.factor),
      retailBulk: prices.retailBulk === null ? null : priceFor(prices.retailBulk, unit.factor),
    };
  });
}

/**
 * What a supermarket line of a unit is charged from the profile's quantity on (ADR-0207): the
 * threshold in base units (the product's whole quantity in the cart counts, as in `resolveQuote`)
 * and one unit at the supermarket price and at the bulk price, before any discount program, as the
 * quote lists them. Null without a bulk tier or when the bulk price is not below the supermarket
 * price. The till shows it to the cashier and the customer (owner 2026-11-17); it prices nothing.
 */
export interface RetailBulkOffer {
  fromQtyBase: Decimal;
  retailPrice: Decimal;
  bulkPrice: Decimal;
}

export function retailBulkOffer(terms: QuoteTerms, factor: Decimal): RetailBulkOffer | null {
  const fromQtyBase = terms.profile.retailBulkMinQty;
  const prices = perBasePrices(terms.warehousePrice, terms.profile);
  if (fromQtyBase === null || prices.retailBulk === null) return null;
  const retailPrice = unitPriceOf(basisPrice(prices, 'RETAIL'), factor);
  const bulkPrice = unitPriceOf(basisPrice(prices, 'RETAIL_BULK'), factor);
  return bulkPrice.lt(retailPrice) ? { fromQtyBase, retailPrice, bulkPrice } : null;
}

function basisPrice(prices: PerBasePrices, basis: PriceBasis): Decimal {
  switch (basis) {
    case 'WAREHOUSE':
      return prices.warehouse;
    case 'LOOSE':
      return prices.loose;
    case 'RETAIL':
      return prices.retail;
    case 'RETAIL_BULK':
      return prices.retailBulk ?? prices.retail;
  }
}

interface PartState {
  minimumAmount: Decimal;
  bonusSuppressed?: boolean;
  part: LinePart;
  productId: number;
  listPrice: Decimal;
  unitPrice: Decimal;
  subtotal: Decimal;
  /** The part's amount so far, whole MNT. */
  amount: Decimal;
  applied: AppliedDiscount[];
  /** A priority program took it (ADR-0159 #4): no other program touches it. */
  alone: boolean;
  /** N+M programs on it, cut from the product's parts together after the unit prices. */
  bonuses: { program: QuoteProgram; step: DiscountStep }[];
}

/**
 * Prices a cart. In order:
 * 1. each line's parts and their list prices (above);
 * 2. the product's programs on each part, reached by the product's quantity in the whole cart (base
 *    units) or its amount at list prices: a program for a pack reaches only the parts in that pack,
 *    one without a unit or for the base unit every part (ADR-0322; a set's and a base unit's PRICE
 *    and AMOUNT are per base unit); the newest priority
 *    program reached takes the part alone (ADR-0159 #4); PRICE (never above the price so far), then
 *    PERCENT, then AMOUNT per unit, each rounded as its program says but never above the price it
 *    started from, then the unit price rounded to whole MNT and the part's subtotal = unit price ×
 *    quantity (whole MNT);
 * 3. N+M programs (ADR-0159 #3): of the product's quantity every N+M has M free, taken off its parts
 *    at what they cost so far, in proportion to their amounts; the quantity written stays;
 * 4. category programs, reached by the boxes counted or the amount of their parts after step 3; a
 *    percentage comes off each part (whole MNT), an amount is split over the parts in proportion to
 *    their amounts;
 * 5. order programs, reached by the cart's amount after step 4, applied the same way;
 * 6. the till's coupons (ADR-0110), each on the amounts the earlier steps and coupons left.
 * Within a stage every program is measured on the stage's starting amounts, then PERCENT programs
 * and AMOUNT programs apply in that order, each by id. A part a priority program took counts towards
 * the thresholds of steps 4–5 but takes no discount from them. A line without price terms is left
 * out of the amounts but its quantity still counts.
 */
export function resolveQuote(lines: readonly QuoteLineInput[], context: QuoteContext): QuoteResult {
  if (lines.some((line) => line.fixedBaseUnitPrice !== undefined)) {
    const ordinary = resolveQuote(
      lines.filter((line) => line.fixedBaseUnitPrice === undefined),
      context,
    );
    let next = 0;
    const results = lines.map((line): QuoteLineResult => {
      if (line.fixedBaseUnitPrice === undefined) {
        return ordinary.lines[next++] ?? { priced: false, problem: 'PRICE_MISSING' };
      }
      const price = line.fixedBaseUnitPrice;
      const product = context.products.get(line.productId);
      const unit = product?.units.find((one) => one.unitId === line.unitId);
      const base = product?.units.find((one) => one.isBase);
      if (!unit || !base || !price.isFinite() || price.lt(0))
        return { priced: false, problem: 'PRICE_MISSING' };
      const subtotal = price
        .times(line.qtyBase)
        .toDecimalPlaces(context.list === 'RETAIL' ? 2 : 0, Decimal.ROUND_HALF_UP);
      const paid = line.fixedBonus
        ? bonusSplit(line.qtyBase, line.fixedBonus.n, line.fixedBonus.m).paid
        : line.qtyBase;
      const total = price
        .times(paid)
        .toDecimalPlaces(context.list === 'RETAIL' ? 2 : 0, Decimal.ROUND_HALF_UP);
      const discountAmount = subtotal.minus(total);
      return {
        priced: true,
        parts: [
          {
            // Base-unit parts keep exact source prices when a pack's factor has fractional digits.
            unitId: base.unitId,
            qty: line.qtyBase,
            qtyBase: line.qtyBase,
            basis: context.list === 'RETAIL' ? 'RETAIL' : 'WAREHOUSE',
            listPrice: price,
            unitPrice: price,
            subtotal,
            discountAmount,
            total,
            applied: [],
          },
        ],
        subtotal,
        discountAmount,
        total,
      };
    });
    const subtotal = results.reduce((sum, line) => sum.plus(line.priced ? line.subtotal : 0), ZERO);
    const total = results.reduce((sum, line) => sum.plus(line.priced ? line.total : 0), ZERO);
    return {
      lines: results,
      subtotal,
      total,
      discountTotal: subtotal.minus(total),
      orderAmount: ordinary.orderAmount,
    };
  }
  const productQty = new Map<number, Decimal>();
  for (const line of lines) {
    productQty.set(line.productId, (productQty.get(line.productId) ?? ZERO).plus(line.qtyBase));
  }
  const listed = lines.map((line) =>
    listParts(line, context, productQty.get(line.productId) ?? ZERO),
  );
  const productAmount = new Map<number, Decimal>();
  lines.forEach((line, index) => {
    for (const { part, listPrice } of listed[index] ?? []) {
      productAmount.set(
        line.productId,
        (productAmount.get(line.productId) ?? ZERO).plus(listPrice.times(part.qty)),
      );
    }
  });
  const states = lines.map((line, index) => {
    const own = listed[index];
    return own
      ? priceParts(
          line,
          own,
          context,
          productQty.get(line.productId) ?? ZERO,
          productAmount.get(line.productId) ?? ZERO,
        )
      : null;
  });
  const partsOf = (indexes: readonly number[]) => indexes.flatMap((index) => states[index] ?? []);

  applyBonuses(lines, states, productQty);

  const reachedInCategories = stageOrder(context.programs, 'CATEGORY').map((program) => {
    const members = lines.flatMap((line, index) =>
      inGroup(program, line.productId, context) ? [index] : [],
    );
    const measured =
      program.measure === 'QTY'
        ? countedQty(program.countUomId, members, lines, context)
        : amountOf(partsOf(members));
    return { program, parts: partsOf(members), step: reachedStep(program.steps, measured) };
  });
  for (const { program, parts, step } of reachedInCategories) {
    if (step) applyToAmounts(program, step, parts.filter(notAlone));
  }

  const everyPart = states.flatMap((parts) => parts ?? []);
  const orderAmount = amountOf(everyPart);
  for (const program of stageOrder(context.programs, 'ORDER')) {
    const step = reachedStep(program.steps, orderAmount);
    if (step) applyToAmounts(program, step, everyPart.filter(notAlone));
  }
  for (const coupon of context.coupons ?? []) {
    applyToAmounts(
      couponProgram(coupon),
      { threshold: ZERO, value: coupon.value },
      everyPart,
      coupon.code,
    );
  }

  let subtotal = ZERO;
  let total = ZERO;
  const results = states.map((parts): QuoteLineResult => {
    if (!parts) return { priced: false, problem: 'PRICE_MISSING' };
    const priced = parts.map((state): PricedPart => ({
      ...state.part,
      ...(state.bonusSuppressed ? { bonusSuppressed: true } : {}),
      listPrice: state.listPrice,
      unitPrice: state.unitPrice,
      subtotal: state.subtotal,
      discountAmount: state.subtotal.minus(state.amount),
      total: state.amount,
      applied: state.applied,
    }));
    const lineSubtotal = priced.reduce((sum, part) => sum.plus(part.subtotal), ZERO);
    const lineTotal = priced.reduce((sum, part) => sum.plus(part.total), ZERO);
    subtotal = subtotal.plus(lineSubtotal);
    total = total.plus(lineTotal);
    return {
      priced: true,
      parts: priced,
      subtotal: lineSubtotal,
      discountAmount: lineSubtotal.minus(lineTotal),
      total: lineTotal,
    };
  });
  return { lines: results, subtotal, discountTotal: subtotal.minus(total), total, orderAmount };
}

/** One base unit at the configured location/channel price, before unrelated discount programs. */
export function ordinaryBaseUnitPrice(line: QuoteLineInput, context: QuoteContext): Decimal | null {
  const base = context.products.get(line.productId)?.units.find((unit) => unit.isBase);
  if (!base) return null;
  const result = resolveQuote(
    [
      {
        productId: line.productId,
        unitId: base.unitId,
        qty: new Decimal(1),
        qtyBase: new Decimal(1),
        ...(line.locationPricing ? { locationPricing: line.locationPricing } : {}),
      },
    ],
    { ...context, programs: [], coupons: [] },
  );
  return result.lines[0]?.priced ? result.lines[0].total : null;
}

const notAlone = (state: PartState) => !state.alone;

/** Whether a line's product is in a product program's set: its one product, or its targets. */
export function targetsProduct(program: QuoteProgram, productId: number): boolean {
  return program.productIds ? program.productIds.has(productId) : program.productId === productId;
}

/** Whether a line's product is in a group program: its set, or its category subtree. */
function inGroup(program: QuoteProgram, productId: number, context: QuoteContext): boolean {
  if (program.productIds) return program.productIds.has(productId);
  return program.categoryIds?.has(context.products.get(productId)?.categoryId ?? -1) === true;
}

interface ListedPart {
  minimumUnitPrice: Decimal;
  minimumAmount: Decimal;
  part: LinePart;
  listPrice: Decimal;
  /** The part's unit in base units. */
  factor: Decimal;
}

/** Step 1 for one line: its parts and their list prices; null without price terms. */
function listParts(
  line: QuoteLineInput,
  context: QuoteContext,
  productQty: Decimal,
): ListedPart[] | null {
  const product = context.products.get(line.productId);
  const unit = product?.units.find((candidate) => candidate.unitId === line.unitId);
  const base = product?.units.find((candidate) => candidate.isBase);
  if (!product?.terms || !unit || !base) return null;
  const terms = line.locationPricing
    ? tryLocationTerms(product.terms, line.locationPricing)
    : product.terms;
  if (!terms) return null;
  const prices = perBasePrices(terms.warehousePrice, terms.profile);
  const bulkFrom = terms.profile.retailBulkMinQty;
  const parts =
    context.list === 'WHOLESALE'
      ? splitWholesale(
          { unit, qty: line.qty, qtyBase: line.qtyBase },
          wholeUnitOf(product.units, terms.wholeUomId),
          base,
        )
      : [
          {
            unitId: unit.unitId,
            qty: line.qty,
            qtyBase: line.qtyBase,
            basis:
              prices.retailBulk !== null && bulkFrom !== null && productQty.gte(bulkFrom)
                ? ('RETAIL_BULK' as const)
                : ('RETAIL' as const),
          },
        ];
  return parts.map((part) => {
    const partUnit = product.units.find((candidate) => candidate.unitId === part.unitId) ?? base;
    return {
      part,
      listPrice: Decimal.max(
        unitPriceOf(basisPrice(prices, part.basis), partUnit.factor),
        terms.minimumBasePrice?.times(partUnit.factor).ceil() ?? ZERO,
      ),
      minimumUnitPrice: terms.minimumBasePrice?.times(partUnit.factor).ceil() ?? ZERO,
      minimumAmount: roundHalfUp((terms.minimumBasePrice ?? ZERO).times(part.qtyBase), 0),
      factor: partUnit.factor,
    };
  });
}

/** The step a product program reaches on this product: N+M from one whole N+M on. */
function productStep(
  program: QuoteProgram,
  productQty: Decimal,
  productAmount: Decimal,
): DiscountStep | null {
  if (program.effect === 'BONUS') {
    const [step] = program.steps;
    return step && productQty.gte(step.threshold.plus(step.value)) ? step : null;
  }
  return reachedStep(program.steps, program.measure === 'AMOUNT' ? productAmount : productQty);
}

/** Step 2 for one line: the product's own programs on its parts. */
function priceParts(
  line: QuoteLineInput,
  listed: readonly ListedPart[],
  context: QuoteContext,
  productQty: Decimal,
  productAmount: Decimal,
): PartState[] {
  const programs = stageOrder(context.programs, 'PRODUCT').filter((program) =>
    targetsProduct(program, line.productId),
  );
  const baseUnitId =
    context.products.get(line.productId)?.units.find((unit) => unit.isBase)?.unitId ?? null;
  // A program on the base unit is the product's price itself (ADR-0322): every pack is made of it.
  const everyUnit = (program: QuoteProgram) =>
    program.productUnitId === null || program.productUnitId === baseUnitId;
  return listed.map(({ part, listPrice, factor, minimumUnitPrice, minimumAmount }) => {
    let price = listPrice;
    let bonusSuppressed = false;
    const applied: AppliedDiscount[] = [];
    const bonuses: PartState['bonuses'] = [];
    const reached = programs.flatMap((program) => {
      if (!everyUnit(program) && program.productUnitId !== part.unitId) return [];
      const step = productStep(program, productQty, productAmount);
      return step ? [{ program, step }] : [];
    });
    const first = reached
      .filter(({ program }) => program.priority === true)
      .sort((a, b) => b.program.id - a.program.id)[0];
    for (const { program, step } of first ? [first] : reached) {
      if (program.effect === 'BONUS') {
        if (
          minimumUnitPrice.gt(0) &&
          price.times(step.threshold).lt(minimumUnitPrice.times(step.threshold.plus(step.value)))
        ) {
          bonusSuppressed = true;
          continue;
        }
        bonuses.push({ program, step });
        continue;
      }
      const before = price;
      // A set's and a base unit's PRICE and AMOUNT are per base unit, whichever unit the line is in.
      const perUnit = everyUnit(program) ? step.value.times(factor) : step.value;
      if (program.effect === 'PRICE') {
        if (!perUnit.lt(price)) continue;
        price = perUnit;
      } else if (program.effect === 'PERCENT') {
        price = price.times(HUNDRED.minus(step.value)).div(HUNDRED);
      } else {
        price = Decimal.max(ZERO, price.minus(perUnit));
      }
      if (program.adjust) {
        price = Decimal.min(
          before,
          adjustedPrice(price, program.adjust.kind, program.adjust.factor),
        );
      }
      price = Decimal.max(minimumUnitPrice, price);
      if (minimumUnitPrice.isZero() || !price.eq(before))
        applied.push(appliedOf(program, step, null));
    }
    const unitPrice = roundHalfUp(price, 0);
    const subtotal = roundHalfUp(unitPrice.times(part.qty), 0);
    return {
      minimumAmount,
      ...(bonusSuppressed ? { bonusSuppressed: true } : {}),
      part,
      productId: line.productId,
      listPrice,
      unitPrice,
      subtotal,
      amount: subtotal,
      applied,
      alone: first !== undefined && !(first.program.effect === 'BONUS' && bonusSuppressed),
      bonuses,
    };
  });
}

/**
 * Step 3: of each product's quantity every N+M has M free. The cut is what the free units cost at
 * the parts' amounts so far, split over the parts holding the program; the quantity stays.
 */
function applyBonuses(
  lines: readonly QuoteLineInput[],
  states: readonly (PartState[] | null)[],
  productQty: ReadonlyMap<number, Decimal>,
): void {
  const groups = new Map<
    string,
    { program: QuoteProgram; step: DiscountStep; productId: number; parts: PartState[] }
  >();
  lines.forEach((line, index) => {
    for (const state of states[index] ?? []) {
      for (const { program, step } of state.bonuses) {
        const key = `${program.id}:${line.productId}`;
        const group = groups.get(key);
        if (group) group.parts.push(state);
        else groups.set(key, { program, step, productId: line.productId, parts: [state] });
      }
    }
  });
  const ordered = [...groups.values()].sort(
    (a, b) => a.program.id - b.program.id || a.productId - b.productId,
  );
  for (const { program, step, productId, parts } of ordered) {
    const free = (productQty.get(productId) ?? ZERO)
      .dividedToIntegerBy(step.threshold.plus(step.value))
      .times(step.value);
    const counted = parts.reduce((sum, state) => sum.plus(state.part.qtyBase), ZERO);
    const amount = amountOf(parts);
    if (!free.gt(0) || !counted.gt(0) || !amount.gt(0)) continue;
    const cut = Decimal.min(amount, roundHalfUp(amount.times(free).div(counted), 0));
    const cuts = allocate(
      cut,
      parts.map((state) => state.amount),
    );
    if (
      parts.some((state, index) => state.amount.minus(cuts[index] ?? ZERO).lt(state.minimumAmount))
    ) {
      parts.forEach((state) => {
        state.bonusSuppressed = true;
      });
      continue;
    }
    parts.forEach((state, index) => {
      const own = cuts[index] ?? ZERO;
      if (own.isZero()) return;
      state.amount = state.amount.minus(own);
      state.applied.push(appliedOf(program, step, own));
    });
  }
}

/** Steps 4–6: one category or order program on the amounts of its parts. */
function applyToAmounts(
  program: QuoteProgram,
  step: DiscountStep,
  members: readonly PartState[],
  code?: string,
): void {
  const priced = members.filter((state) => state.amount.gt(0));
  if (priced.length === 0) return;
  let cuts: Decimal[];
  if (program.effect === 'PERCENT') {
    cuts = priced.map((state) => roundHalfUp(state.amount.times(step.value).div(HUNDRED), 0));
  } else {
    const headroom = priced.map((state) =>
      Decimal.max(ZERO, state.amount.minus(state.minimumAmount)),
    );
    const available = headroom.reduce((sum, amount) => sum.plus(amount), ZERO);
    cuts = allocate(Decimal.min(step.value, available), headroom);
  }
  for (const [index, state] of priced.entries()) {
    const cut = Decimal.min(
      cuts[index] ?? ZERO,
      Decimal.max(ZERO, state.amount.minus(state.minimumAmount)),
    );
    if (cut.isZero()) continue;
    state.amount = state.amount.minus(cut);
    const applied = appliedOf(program, step, cut);
    state.applied.push(code === undefined ? applied : { ...applied, code });
  }
}

/** A coupon as an order program with one step from zero; its applied entries carry its code. */
function couponProgram(coupon: QuoteCoupon): QuoteProgram {
  return {
    id: 0,
    name: coupon.name,
    scope: 'ORDER',
    measure: 'AMOUNT',
    effect: coupon.effect,
    productId: null,
    productUnitId: null,
    categoryIds: null,
    countUomId: null,
    steps: [{ threshold: ZERO, value: coupon.value }],
  };
}

/** A category's lines counted in the program's unit of measure: each box is 1, pieces in boxes. */
function countedQty(
  countUomId: number | null,
  members: readonly number[],
  lines: readonly QuoteLineInput[],
  context: QuoteContext,
): Decimal {
  let counted = ZERO;
  for (const index of members) {
    const line = lines[index];
    if (!line) continue;
    const unit = context.products
      .get(line.productId)
      ?.units.find((candidate) => candidate.uomId === countUomId);
    // A product without a unit of that measure does not count towards the threshold.
    if (unit) counted = counted.plus(line.qtyBase.div(unit.factor));
  }
  return counted;
}

function amountOf(members: readonly PartState[]): Decimal {
  return members.reduce((sum, state) => sum.plus(state.amount), ZERO);
}

const EFFECT_ORDER: Record<DiscountEffect, number> = { PRICE: 0, PERCENT: 1, AMOUNT: 2, BONUS: 3 };

/** A stage's programs in application order: PRICE, PERCENT, AMOUNT, BONUS, each by id. */
function stageOrder(programs: readonly QuoteProgram[], scope: DiscountScope): QuoteProgram[] {
  return programs
    .filter((program) => program.scope === scope)
    .sort((a, b) => EFFECT_ORDER[a.effect] - EFFECT_ORDER[b.effect] || a.id - b.id);
}

function appliedOf(
  program: QuoteProgram,
  step: DiscountStep,
  amount: Decimal | null,
): AppliedDiscount {
  return {
    programId: program.id,
    name: program.name,
    scope: program.scope,
    effect: program.effect,
    threshold: step.threshold,
    value: step.value,
    amount,
  };
}
