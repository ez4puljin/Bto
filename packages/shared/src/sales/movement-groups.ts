import { Decimal, type DecimalInput } from '../money';

/** A batch's order as its movement document names it. */
export interface MovementOrder {
  id: number;
  number: string | null;
  createdById: number | null;
  createdByName: string | null;
}

/** A product of a warehouse's part of a batch with every order's share. */
export interface MovementProduct {
  productId: number;
  productName: string;
  baseUnitName: string;
  shares: readonly {
    orderId: number;
    qtyBase: DecimalInput;
    qtyPicked: DecimalInput | null;
    qtyDelivered?: DecimalInput | null;
  }[];
}

/**
 * What a movement document says of a line: what went into the hall, as edited since (ADR-0432); until
 * the goods moved, what the warehouse prepared.
 */
export function movedQty(line: {
  qtyPicked: DecimalInput | null;
  qtyDelivered?: DecimalInput | null;
}): Decimal {
  return new Decimal(line.qtyDelivered ?? line.qtyPicked ?? 0);
}

/** What one person ordered and the warehouse sent for them. */
export interface MovementGroup {
  /** The person; null when nobody is named on the order (the system made it). */
  name: string | null;
  orderNumbers: string[];
  products: {
    productId: number;
    productName: string;
    baseUnitName: string;
    ordered: Decimal;
    picked: Decimal;
  }[];
}

/**
 * The goods of a batch's movement document by the person who ordered them (ADR-0413): the people in
 * the batch's order, each with all of their orders, the products in the order given. What was not
 * prepared, and a person nothing was prepared for, is left out. The warehouse's printer (the api) and
 * the browser draw the same document from it.
 */
export function movementByOrderer(
  orders: readonly MovementOrder[],
  products: readonly MovementProduct[],
): MovementGroup[] {
  const people = new Map<number | null, { group: MovementGroup; orderIds: Set<number> }>();
  for (const order of orders) {
    const person = people.get(order.createdById) ?? {
      group: { name: order.createdByName, orderNumbers: [], products: [] },
      orderIds: new Set<number>(),
    };
    person.orderIds.add(order.id);
    people.set(order.createdById, person);
  }
  for (const { group, orderIds } of people.values()) {
    const sent = new Set<number>();
    for (const product of products) {
      const shares = product.shares.filter((share) => orderIds.has(share.orderId));
      const picked = shares.reduce((sum, share) => sum.plus(movedQty(share)), new Decimal(0));
      if (!picked.gt(0)) continue;
      for (const share of shares) {
        if (movedQty(share).gt(0)) sent.add(share.orderId);
      }
      group.products.push({
        productId: product.productId,
        productName: product.productName,
        baseUnitName: product.baseUnitName,
        ordered: shares.reduce((sum, share) => sum.plus(share.qtyBase), new Decimal(0)),
        picked,
      });
    }
    group.orderNumbers = orders.flatMap((order) =>
      sent.has(order.id) && order.number !== null ? [order.number] : [],
    );
  }
  return [...people.values()].flatMap(({ group }) => (group.products.length > 0 ? [group] : []));
}
