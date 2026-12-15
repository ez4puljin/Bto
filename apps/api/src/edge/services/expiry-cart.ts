import { createHash } from 'node:crypto';
import { Decimal } from '@tugeel/shared/money';
import type { EdgeCartLine, EdgeQuotedLine, SnapshotExpiryOffer } from '@tugeel/shared/pos';
import type { QuoteResult } from '@tugeel/shared/pricing';
import type { LoadedSnapshot } from './snapshot.store';

type CartSnapshot = Pick<LoadedSnapshot, 'units' | 'tills'> & {
  snapshot: Pick<LoadedSnapshot['snapshot'], 'expiryOffers'>;
};

export interface PricedCart {
  lines: EdgeCartLine[];
  /** The physical basket row to which each priced line belongs. */
  source: number[];
}

export function activeAtTill(
  offer: SnapshotExpiryOffer,
  loaded: CartSnapshot,
  tillCode: string | undefined,
  now: number,
): boolean {
  const till = tillCode === undefined ? undefined : loaded.tills.get(tillCode);
  return (
    !!till &&
    offer.channel === 'RETAIL' &&
    offer.contextId === till.id &&
    offer.warehouseId === till.warehouseId &&
    now >= Date.parse(offer.startsAt) &&
    (offer.stoppedAt === null || now < Date.parse(offer.stoppedAt))
  );
}

export function cartOffers(loaded: CartSnapshot, cart: readonly EdgeCartLine[], tillCode?: string) {
  const now = Date.now();
  const products = new Set(cart.map((line) => loaded.units.get(line.productUnitId)?.product.id));
  // Old explicit-label carts already segregate the fresh part of the same product.
  for (const line of cart)
    if (line.expiryBarcode) products.delete(loaded.units.get(line.productUnitId)?.product.id);
  return (loaded.snapshot.expiryOffers ?? [])
    .filter(
      (offer) =>
        products.has(offer.productId) &&
        activeAtTill(offer, loaded, tillCode, now) &&
        new Decimal(offer.qtyAvailable).gt(0),
    )
    .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.id - b.id);
}

/** A single physical scan may cross price boundaries. Split packs in base units only
 * when necessary; never round a fractional pack back into extra stock. */
export function priceCart(
  loaded: CartSnapshot,
  cart: readonly EdgeCartLine[],
  offers: readonly SnapshotExpiryOffer[],
  consumed: ReadonlyMap<string, Decimal>,
): PricedCart {
  const remaining = new Map(
    offers.map((o) => [
      o.barcode,
      new Decimal(o.qtyAvailable).minus(Decimal.max(0, consumed.get(o.barcode) ?? 0)),
    ]),
  );
  const byProduct = new Map<number, SnapshotExpiryOffer[]>();
  for (const offer of offers) {
    const list = byProduct.get(offer.productId) ?? [];
    list.push(offer);
    byProduct.set(offer.productId, list);
  }
  const lines: EdgeCartLine[] = [];
  const source: number[] = [];
  cart.forEach((line, index) => {
    const found = loaded.units.get(line.productUnitId);
    const candidates = found && byProduct.get(found.product.id);
    const qty = new Decimal(line.qty);
    if (
      !found ||
      !candidates ||
      line.expiryBarcode ||
      !qty.isFinite() ||
      qty.lte(0) ||
      qty.decimalPlaces() > 3
    ) {
      lines.push(line);
      source.push(index);
      return;
    }
    const base = qty.times(found.unit.factor).toDecimalPlaces(3);
    const baseId = found.product.units.find((unit) => unit.isBase)?.unitId;
    if (!baseId || !base.gt(0)) {
      lines.push(line);
      source.push(index);
      return;
    }
    const add = (part: Decimal, expiryBarcode?: string) => {
      const whole = part.eq(base);
      lines.push({
        productUnitId: whole ? line.productUnitId : baseId,
        qty: whole ? line.qty : part.toFixed(),
        ...(expiryBarcode ? { expiryBarcode } : {}),
      });
      source.push(index);
    };
    let left = base;
    for (const offer of candidates) {
      const available = remaining.get(offer.barcode);
      if (!available?.gt(0)) continue;
      const take = Decimal.min(left, available);
      add(take, offer.barcode);
      remaining.set(offer.barcode, available.minus(take));
      left = left.minus(take);
      if (left.isZero()) break;
    }
    if (left.gt(0)) add(left);
  });
  return { lines, source };
}

/** Keep paid/free and ordinary quantities explicit, but a single editable physical cart row. */
export function cartDisplay(
  loaded: CartSnapshot,
  cart: readonly EdgeCartLine[],
  source: readonly number[],
  priced: EdgeQuotedLine[],
): EdgeQuotedLine[] {
  const parts = cart.map(() => [] as EdgeQuotedLine[]);
  priced.forEach((line, index) => parts[source[index] ?? -1]?.push(line));
  return cart.map((line, index) => {
    const group = parts[index] ?? [];
    const first = group[0];
    if (!first) throw new Error('missing priced cart line');
    if (line.expiryBarcode || !first.expiryBarcode) return first;
    const valid = group.every((part) => part.priced);
    const sum = (key: 'total' | 'discount') =>
      group.reduce((n, part) => n.plus(part[key] ?? 0), new Decimal(0));
    const total = sum('total');
    // An expiry N+M that takes the whole row is entered by the paid quantity, as an ordinary
    // N+M is (owner 2026-12-15, К1-261215-0430): its bonus lets the till add the free units and
    // the receipt print them under «Урамшуулал».
    const only = group.length === 1 ? group[0] : undefined;
    const bonus =
      only?.bonus && only.productUnitId === line.productUnitId && new Decimal(only.qty).eq(line.qty)
        ? only.bonus
        : null;
    return {
      productId: first.productId,
      productUnitId: line.productUnitId,
      name: first.name,
      sku: first.sku,
      qty: line.qty,
      uomName: loaded.units.get(line.productUnitId)?.unit.uomName ?? first.uomName,
      priced: valid,
      total: valid ? total.toFixed(2) : null,
      discount: valid ? sum('discount').toFixed(2) : null,
      unitPrice: valid ? total.div(line.qty).toFixed(2) : null,
      expiryParts: group.map((part) => ({
        clearance: !!part.expiryBarcode,
        qty: part.qty,
        uomName: part.uomName,
        unitPrice: part.unitPrice,
        total: part.total,
        // The hoisted bonus is shown once, on the row.
        bonus: bonus ? null : (part.bonus ?? null),
      })),
      ...(bonus ? { bonus } : {}),
    };
  });
}

/** A changed allocation must be quoted again even if its total happened to match. */
export function quoteKey(lines: readonly EdgeCartLine[], result: QuoteResult): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        lines.map((line, i) => {
          const priced = result.lines[i];
          return [
            line.productUnitId,
            line.qty,
            line.expiryBarcode ?? null,
            priced?.priced ? priced.total.toFixed(2) : null,
          ];
        }),
      ),
    )
    .digest('hex');
}
