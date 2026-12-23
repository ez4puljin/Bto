import { Decimal } from '@tugeel/shared/money';

// «Үлдэгдэл» over every location (owner 2026-12-23): pure, so it is tested without a phone.

/** «Бүгд»: every warehouse and hall at once (no warehouse has the id 0). */
export const ALL_LOCATIONS = 0;

export interface StockLocation {
  id: number;
  name: string;
}

/** The working warehouses, then the halls, each in the server's order. */
export function stockLocations(
  warehouses: readonly (StockLocation & { kind: string; status: string })[],
): StockLocation[] {
  const active = warehouses.filter((one) => one.status === 'ACTIVE');
  return ['WHOLESALE', 'STORE'].flatMap((kind) =>
    active.filter((one) => one.kind === kind).map(({ id, name }) => ({ id, name })),
  );
}

/** Where a product stands: the locations holding any of it, the fullest first. */
export function holdersOf(
  balances: readonly { warehouseId: number; onHand: string }[],
  names: ReadonlyMap<number, string>,
): { name: string; onHand: string }[] {
  return balances
    .map((one) => ({
      name: names.get(one.warehouseId) ?? '',
      onHand: one.onHand,
      qty: new Decimal(one.onHand),
    }))
    .filter((one) => !one.qty.isZero() && one.name !== '')
    .sort((a, b) => b.qty.comparedTo(a.qty))
    .map(({ name, onHand }) => ({ name, onHand }));
}
