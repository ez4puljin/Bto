import { Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import { businessDate } from '@tugeel/shared/time';
import { CatalogService } from '../../catalog';
import { PriceQuoteService } from '../../pricing';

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
  ) {}

  async facts(productId: number): Promise<ProductFacts> {
    const product = await this.catalog.get(productId);
    const base = product.units.find((unit) => unit.isBase);
    if (!base) {
      return { name: product.name, regularPrice: null, price: null, discount: null, list: null };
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
    const retail = await priced('RETAIL');
    const wholesale = retail && retail.price.lt(retail.regular) ? null : await priced('WHOLESALE');
    const chosen =
      wholesale && wholesale.price.lt(wholesale.regular) ? wholesale : (retail ?? wholesale);
    if (!chosen) {
      return { name: product.name, regularPrice: null, price: null, discount: null, list: null };
    }
    const off = chosen.regular.gt(0)
      ? chosen.regular.minus(chosen.price).div(chosen.regular).times(HUNDRED).toDecimalPlaces(0)
      : new Decimal(0);
    return {
      name: product.name,
      regularPrice: tugriks(chosen.regular),
      price: tugriks(chosen.price),
      discount: off.gt(0) ? `-${off.toFixed(0)}%` : null,
      list: chosen.list,
    };
  }
}

/** «12 900₮»: whole tugriks with a space between the thousands, as the posters write them. */
export function tugriks(amount: Decimal): string {
  return `${amount
    .toDecimalPlaces(0)
    .toFixed(0)
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ')}₮`;
}
