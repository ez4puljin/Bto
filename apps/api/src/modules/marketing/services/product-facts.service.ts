import { Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { CatalogService } from '../../catalog';
import { PriceQuoteService } from '../../pricing';
import { PriceLabelsService } from '../../printing';

export interface ProductFacts {
  name: string;
  /** Today's price of one base unit before the discount programs, «15 900₮»; null unpriced. */
  regularPrice: string | null;
  /** With the discount programs in force today, «12 900₮». */
  price: string | null;
  /** How much the programs take off, «-20%»; null without a discount. */
  discount: string | null;
  /** The list the prices are from: the supermarket's, or the wholesale one when only it has a discount. */
  list: 'RETAIL' | 'WHOLESALE' | null;
  /** One base unit on the wholesale list today (owner 2026-12-21); null unpriced. */
  wholesale: ListPrice | null;
  /** One base unit at the supermarket's till today, with its bulk price; null when not sold there. */
  retail: ListPrice | null;
}

/** A price as a picture writes it, «12 900₮». */
export interface ListPrice {
  /** With the discount programs. */
  price: string;
  /** Before them; null without a discount. */
  regularPrice: string | null;
  /** «-20%»; null without a discount. */
  discount: string | null;
  /** The supermarket's bulk quantity in base units, «12»; null without one (and on wholesale). */
  bulkQty: string | null;
  /** One base unit's price from that quantity, «8 500₮». */
  bulkPrice: string | null;
  /** The whole price line for the picture, «8 900₮ · 12+ ш: 8 500₮». */
  text: string;
}

const HUNDRED = new Decimal(100);

/**
 * What a skill's fields take from a chosen product (ADR-0265): its name and today's price of one
 * base unit without and with the discount programs, by the same quote the orders and the till
 * use. The supermarket's list is read first; the wholesale one is used when only it discounts.
 */
@Injectable()
export class ProductFactsService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly quotes: PriceQuoteService,
    private readonly labels: PriceLabelsService,
  ) {}

  async facts(productId: number): Promise<ProductFacts> {
    const product = await this.catalog.get(productId);
    const base = product.units.find((unit) => unit.isBase);
    const [till] = await this.labels.storeItems([productId]);
    const retail: ListPrice | null = till
      ? {
          ...listPrice(till.price, till.regularPrice),
          bulkQty: till.bulkQty && till.bulkPrice ? till.bulkQty.toFixed() : null,
          bulkPrice: till.bulkQty && till.bulkPrice ? tugriks(till.bulkPrice) : null,
          text:
            till.bulkQty && till.bulkPrice
              ? `${tugriks(till.price)} · ${till.bulkQty.toFixed()}+ ${till.unit}: ${tugriks(till.bulkPrice)}`
              : tugriks(till.price),
        }
      : null;
    if (!base) {
      return {
        name: product.name,
        regularPrice: null,
        price: null,
        discount: null,
        list: null,
        wholesale: null,
        retail,
      };
    }
    const date = businessDate();
    const priced = async (list: 'RETAIL' | 'WHOLESALE') => {
      const quote = await this.quotes.quote({
        list,
        date,
        lines: [{ productUnitId: base.id, qty: new Decimal(1) }],
      });
      const result = quote.lines[0]?.result;
      return result?.priced ? { list, regular: result.subtotal, price: result.total } : null;
    };
    const onRetail = await priced('RETAIL');
    const onWholesale = await priced('WHOLESALE');
    const wholesale: ListPrice | null = onWholesale
      ? {
          ...listPrice(onWholesale.price, onWholesale.regular),
          bulkQty: null,
          bulkPrice: null,
          text: tugriks(onWholesale.price),
        }
      : null;
    // ADR-0265: the supermarket's list first; the wholesale one when only it discounts
    const chosen =
      onRetail && onRetail.price.lt(onRetail.regular)
        ? onRetail
        : onWholesale && onWholesale.price.lt(onWholesale.regular)
          ? onWholesale
          : (onRetail ?? onWholesale);
    if (!chosen) {
      return {
        name: product.name,
        regularPrice: null,
        price: null,
        discount: null,
        list: null,
        wholesale,
        retail,
      };
    }
    const own = listPrice(chosen.price, chosen.regular);
    return {
      name: product.name,
      regularPrice: tugriks(chosen.regular),
      price: own.price,
      discount: own.discount,
      list: chosen.list,
      wholesale,
      retail,
    };
  }
}

/** A price with its struck regular price and percent when the programs take something off. */
function listPrice(
  price: Decimal,
  regular: Decimal | null,
): Pick<ListPrice, 'price' | 'regularPrice' | 'discount'> {
  if (!regular?.gt(price) || !regular.gt(0)) {
    return { price: tugriks(price), regularPrice: null, discount: null };
  }
  const off = regular.minus(price).div(regular).times(HUNDRED).toDecimalPlaces(0);
  return {
    price: tugriks(price),
    regularPrice: tugriks(regular),
    discount: off.gt(0) ? `-${off.toFixed(0)}%` : null,
  };
}

/** «12 900₮»: whole tugriks with a space between the thousands, as the posters write them. */
export function tugriks(amount: Decimal): string {
  return `${amount
    .toDecimalPlaces(0)
    .toFixed(0)
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}₮`;
}
