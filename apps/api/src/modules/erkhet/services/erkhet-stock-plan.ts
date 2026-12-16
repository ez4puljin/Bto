import { ERKHET_STOCK_LIMITS, type ErkhetStockDiffState } from '@tugeel/shared/erkhet';
import { COST_SCALE } from '@tugeel/shared/inventory';
import { Decimal } from '@tugeel/shared/money';
import type { ErkhetStockBalance } from '../../../integrations/erkhet';
import type { ErkhetStockRow } from '../schema';

/** A Bto product as the tie-out shows and posts it. */
export interface StockProduct {
  id: number;
  sku: string;
  name: string;
  /** Its base unit counts fractions (kg). */
  fractional: boolean;
}

/** Bto's opening of a product in a warehouse, with the shelf its newest opening line used. */
export interface StockOpening {
  warehouseId: number;
  productId: number;
  qtyBase: Decimal;
  binId: number;
}

/** One correction: bring a product's opening in a warehouse by `delta` base units. */
export interface StockCorrection {
  warehouseId: number;
  productId: number;
  /** Positive: an OPENING line; negative: an OPENING_REVERSAL line. Never zero. */
  delta: Decimal;
  /** Erkhet's cost per base unit for an inbound line; null: the average. */
  unitCost: Decimal | null;
  /** The shelf of the product's opening there; null: the caller chooses. */
  binId: number | null;
}

export interface StockPlan {
  rows: ErkhetStockRow[];
  corrections: StockCorrection[];
}

interface Group {
  location: string;
  warehouseId: number | null;
  itemCodes: string[];
  itemName: string;
  productId: number | null;
  qty: Decimal;
  amount: Decimal;
}

const ZERO = new Decimal(0);

/**
 * Holds Erkhet's closing stock of the opening day against Bto's opening stock (ADR-0370), per
 * warehouse and product: Erkhet's items of one location that are one Bto product are summed; a Bto
 * opening Erkhet does not list at that location stands as BTO_ONLY. Only a FOUND row is corrected,
 * and only to Erkhet's count: a repeat after a correction finds nothing.
 */
export function planStockTieOut(input: {
  balances: readonly ErkhetStockBalance[];
  /** Erkhet location code → Bto warehouse, null where Bto has none. */
  warehouseOf: ReadonlyMap<string, number | null>;
  /** Erkhet item code (or name, by the caller's pairing) → Bto product. */
  productOf: (balance: ErkhetStockBalance) => number | null;
  products: ReadonlyMap<number, StockProduct>;
  openings: readonly StockOpening[];
}): StockPlan {
  const groups = new Map<string, Group>();
  for (const balance of input.balances) {
    const warehouseId = input.warehouseOf.get(balance.location) ?? null;
    const productId = warehouseId === null ? null : input.productOf(balance);
    const key =
      warehouseId !== null && productId !== null
        ? `${warehouseId}:${productId}`
        : `${balance.location}:code:${balance.itemCode}`;
    const known = groups.get(key);
    if (known) {
      known.itemCodes.push(balance.itemCode);
      known.qty = known.qty.plus(balance.qty);
      known.amount = known.amount.plus(balance.amount);
    } else {
      groups.set(key, {
        location: balance.location,
        warehouseId,
        itemCodes: [balance.itemCode],
        itemName: balance.itemName,
        productId,
        qty: new Decimal(balance.qty),
        amount: new Decimal(balance.amount),
      });
    }
  }
  const locationOf = new Map<number, string>();
  for (const [location, warehouseId] of input.warehouseOf) {
    if (warehouseId !== null) locationOf.set(warehouseId, location);
  }
  const openingOf = new Map(
    input.openings.map((row) => [`${row.warehouseId}:${row.productId}`, row]),
  );

  const rows: ErkhetStockRow[] = [];
  const corrections: StockCorrection[] = [];
  for (const [key, group] of groups) {
    const opening = openingOf.get(key);
    const bto = opening?.qtyBase ?? ZERO;
    const diff = group.qty.minus(bto);
    const product = group.productId === null ? undefined : input.products.get(group.productId);
    let state: ErkhetStockDiffState;
    if (group.warehouseId === null) state = group.qty.isZero() ? 'AGREED' : 'NO_WAREHOUSE';
    else if (!product) state = group.qty.isZero() ? 'AGREED' : 'NO_PRODUCT';
    else if (diff.isZero()) state = 'AGREED';
    else if (!product.fractional && !diff.isInteger()) state = 'INEXACT';
    else state = 'FOUND';
    if (state === 'FOUND' && group.warehouseId !== null && product) {
      corrections.push({
        warehouseId: group.warehouseId,
        productId: product.id,
        delta: diff,
        unitCost:
          diff.gt(0) && group.qty.gt(0) && group.amount.gt(0)
            ? group.amount.dividedBy(group.qty).toDecimalPlaces(COST_SCALE)
            : null,
        binId: opening?.binId ?? null,
      });
    }
    rows.push({
      location: group.location,
      warehouseId: group.warehouseId,
      itemCodes: group.itemCodes,
      itemName: group.itemName,
      productId: product?.id ?? null,
      sku: product?.sku ?? null,
      productName: product?.name ?? null,
      erkhet: group.qty.toFixed(2),
      erkhetAmount: group.amount.toFixed(2),
      bto: bto.toFixed(3),
      diff: diff.toFixed(3),
      state,
    });
  }
  for (const opening of input.openings) {
    const key = `${opening.warehouseId}:${opening.productId}`;
    if (groups.has(key) || opening.qtyBase.isZero()) continue;
    const product = input.products.get(opening.productId);
    rows.push({
      location: locationOf.get(opening.warehouseId) ?? '',
      warehouseId: opening.warehouseId,
      itemCodes: [],
      itemName: product?.name ?? '',
      productId: opening.productId,
      sku: product?.sku ?? null,
      productName: product?.name ?? null,
      erkhet: '0.00',
      erkhetAmount: '0.00',
      bto: opening.qtyBase.toFixed(3),
      diff: opening.qtyBase.negated().toFixed(3),
      state: 'BTO_ONLY',
    });
  }
  return { rows, corrections };
}

/** The rows a run keeps: the differences first, largest first, then the agreed ones. */
export function listedRows(rows: readonly ErkhetStockRow[]): {
  rows: ErkhetStockRow[];
  truncated: boolean;
} {
  const sorted = [...rows].sort((a, b) => {
    const agreedA = a.state === 'AGREED' ? 1 : 0;
    const agreedB = b.state === 'AGREED' ? 1 : 0;
    if (agreedA !== agreedB) return agreedA - agreedB;
    return new Decimal(b.diff).abs().comparedTo(new Decimal(a.diff).abs());
  });
  return {
    rows: sorted.slice(0, ERKHET_STOCK_LIMITS.maxListed),
    truncated: sorted.length > ERKHET_STOCK_LIMITS.maxListed,
  };
}
