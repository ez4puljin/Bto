import { Decimal } from '@tugeel/shared/money';
import { type Fulfilment, ORDER_LIMITS, type PaymentMethod } from '@tugeel/shared/sales';

/** At most this many lines in one order (ORDER_LIMITS.maxLines on the server). */
export const MAX_LINES = ORDER_LIMITS.maxLines;

/** A line of the cart: one product in the unit the rep chose, and how many of it. */
export interface CartLine {
  productId: number;
  productUnitId: number;
  sku: string;
  name: string;
  uomName: string;
  /** PCS, BOX …; null for a custom unit (and in a cart stored before ADR-0068). */
  uomCode: string | null;
  /** Base units in one of this unit. */
  factorToBase: string;
  isBase: boolean;
  /** In the unit, a whole number: pieces and boxes are counted, never weighed, in the rep app. */
  qty: string;
  /** One unit at the WHOLESALE list when it was added; the server prices the order. */
  wholesale: string | null;
  thumbUrl: string | null;
}

export interface CartCustomer {
  id: number;
  code: string;
  name: string;
}

export interface Cart {
  lines: CartLine[];
  customer: CartCustomer | null;
  fulfilment: Fulfilment;
  addressId: number | null;
  /** YYYY-MM-DD; null until chosen (the screen proposes today; a sent order clears it). */
  deliveryDate: string | null;
  paymentMethod: PaymentMethod | null;
  note: string;
  /**
   * Prepared before the others (ADR-0409); of a hall movement true is «Яаралтай», false «Үндсэн
   * ачилт». Null: not chosen, and a hall movement does not go without a choice (ADR-0418).
   */
  urgent: boolean | null;
  /** When the goods were promised, ISO; null: no hour given. */
  promisedAt: string | null;
}

export const EMPTY_CART: Cart = {
  lines: [],
  customer: null,
  fulfilment: 'DELIVERY',
  addressId: null,
  deliveryDate: null,
  paymentMethod: null,
  note: '',
  urgent: null,
  promisedAt: null,
};

export type CartAction =
  | { type: 'add'; line: Omit<CartLine, 'qty'>; qty: number }
  /** The product page's «Сагсанд нэмэх»: the product's one line, in this unit; 0 removes it. */
  | { type: 'setLine'; line: Omit<CartLine, 'qty'>; qty: number }
  | { type: 'setQty'; productUnitId: number; qty: number }
  | { type: 'remove'; productUnitId: number }
  | {
      type: 'customer';
      customer: CartCustomer;
      /** The address to deliver to (the default one, or the store the map's card was opened from); none means PICKUP. */
      defaultAddressId: number | null;
    }
  | { type: 'address'; addressId: number }
  | { type: 'pickup' }
  | { type: 'delivery' }
  | { type: 'deliveryDate'; date: string }
  | { type: 'payment'; method: PaymentMethod }
  | { type: 'note'; note: string }
  | { type: 'urgent'; urgent: boolean | null }
  /** A promised hour, with the day it is on: the goods go that day. Null takes it off. */
  | { type: 'promise'; promise: { at: string; date: string } | null }
  | { type: 'sent' }
  | { type: 'load'; cart: Cart };

const whole = (qty: number) => (Number.isFinite(qty) ? Math.max(0, Math.floor(qty)) : 0);

/**
 * The cart's rules (ADR-0061 #8, ADR-0068 #5): one line per product, in the unit the rep chose (a
 * product page replaces the product's line; a second «+» raises it), a quantity of 0 removes the
 * line, at most MAX_LINES lines, delivery to the chosen customer's address or pickup when they have
 * none. The rep app asks for no contact person (the owner, 2026-10-18): the order is the customer's.
 * A sent order empties the lines, the customer and the date (the next order starts on today
 * again), and keeps the payment for the next shop.
 */
export function cartReducer(cart: Cart, action: CartAction): Cart {
  switch (action.type) {
    case 'add': {
      const qty = whole(action.qty);
      if (qty === 0) return cart;
      const existing = cart.lines.find((line) => line.productUnitId === action.line.productUnitId);
      if (existing) {
        return {
          ...cart,
          lines: cart.lines.map((line) =>
            line === existing ? { ...line, qty: new Decimal(line.qty).plus(qty).toFixed(0) } : line,
          ),
        };
      }
      if (cart.lines.length >= MAX_LINES) return cart;
      return { ...cart, lines: [...cart.lines, { ...action.line, qty: String(qty) }] };
    }
    case 'setLine': {
      const qty = whole(action.qty);
      const at = cart.lines.findIndex((line) => line.productId === action.line.productId);
      const others = cart.lines.filter((line) => line.productId !== action.line.productId);
      if (qty === 0) return { ...cart, lines: others };
      const line = { ...action.line, qty: String(qty) };
      if (at < 0) {
        return cart.lines.length >= MAX_LINES ? cart : { ...cart, lines: [...cart.lines, line] };
      }
      // The line keeps its place in the cart.
      return { ...cart, lines: [...others.slice(0, at), line, ...others.slice(at)] };
    }
    case 'setQty': {
      const qty = whole(action.qty);
      return {
        ...cart,
        lines:
          qty === 0
            ? cart.lines.filter((line) => line.productUnitId !== action.productUnitId)
            : cart.lines.map((line) =>
                line.productUnitId === action.productUnitId ? { ...line, qty: String(qty) } : line,
              ),
      };
    }
    case 'remove':
      return {
        ...cart,
        lines: cart.lines.filter((line) => line.productUnitId !== action.productUnitId),
      };
    case 'customer':
      return {
        ...cart,
        customer: action.customer,
        addressId: action.defaultAddressId,
        fulfilment: action.defaultAddressId === null ? 'PICKUP' : 'DELIVERY',
      };
    case 'address':
      return { ...cart, addressId: action.addressId, fulfilment: 'DELIVERY' };
    case 'pickup':
      return { ...cart, fulfilment: 'PICKUP' };
    case 'delivery':
      return { ...cart, fulfilment: 'DELIVERY' };
    case 'deliveryDate':
      // An hour promised on another day no longer stands.
      return {
        ...cart,
        deliveryDate: action.date,
        promisedAt: action.date === cart.deliveryDate ? cart.promisedAt : null,
      };
    case 'payment':
      return { ...cart, paymentMethod: action.method };
    case 'note':
      return { ...cart, note: action.note.slice(0, ORDER_LIMITS.maxNote) };
    case 'urgent':
      return { ...cart, urgent: action.urgent };
    case 'promise':
      return action.promise
        ? { ...cart, promisedAt: action.promise.at, deliveryDate: action.promise.date }
        : { ...cart, promisedAt: null };
    case 'sent':
      return { ...EMPTY_CART, paymentMethod: cart.paymentMethod };
    case 'load':
      return action.cart;
  }
}

/** How many of a product unit the cart holds (0 when none). */
export function qtyOf(cart: Cart, productUnitId: number): number {
  const line = cart.lines.find((entry) => entry.productUnitId === productUnitId);
  return line ? Number.parseInt(line.qty, 10) : 0;
}

/** The product's line in the cart, if it has one. */
export function lineOf(cart: Cart, productId: number): CartLine | undefined {
  return cart.lines.find((line) => line.productId === productId);
}

/** The lines as a quote and an order take them. */
export function linesOf(cart: Cart): { productUnitId: number; qty: string }[] {
  return cart.lines.map((line) => ({ productUnitId: line.productUnitId, qty: line.qty }));
}

/** What still keeps the cart from being sent, in the order the screen shows them. */
export type CartIssue =
  'lines' | 'customer' | 'sendAs' | 'address' | 'deliveryDate' | 'payment' | 'stage';

/** `movement`: the stage chosen sends the goods to a hall, as the main load or urgent. */
export function cartIssues(
  cart: Cart,
  today: string,
  stageId: number | null,
  movement = false,
): CartIssue[] {
  const issues: CartIssue[] = [];
  if (cart.lines.length === 0) issues.push('lines');
  if (!cart.customer) issues.push('customer');
  if (movement && cart.urgent === null) issues.push('sendAs');
  if (cart.fulfilment === 'DELIVERY' && cart.addressId === null) issues.push('address');
  if (!cart.deliveryDate || cart.deliveryDate < today) issues.push('deliveryDate');
  if (!cart.paymentMethod) issues.push('payment');
  if (stageId === null) issues.push('stage');
  return issues;
}

/** POST /sales-rep/orders' body (ADR-0061 #5). */
export interface OrderRequest {
  stageId: number;
  customerId: number;
  fulfilment: Fulfilment;
  deliveryDate: string;
  addressId: number | null;
  /** Null: the rep app asks for no contact person (the owner, 2026-10-18). */
  contactName: string | null;
  contactPhone: string | null;
  paymentMethod: PaymentMethod;
  note: string | null;
  /** Left out when not chosen: an order kept before ADR-0409 stays the very same body. */
  urgent?: boolean;
  promisedAt?: string;
  lines: { productUnitId: number; qty: string }[];
}

const textOrNull = (text: string) => (text.trim() === '' ? null : text.trim());

/** The order the cart makes; a pending send compares it in canonical form (send.ts). */
export function orderRequestOf(cart: Cart, stageId: number): OrderRequest {
  return {
    stageId,
    customerId: cart.customer?.id ?? 0,
    fulfilment: cart.fulfilment,
    deliveryDate: cart.deliveryDate ?? '',
    addressId: cart.fulfilment === 'DELIVERY' ? cart.addressId : null,
    contactName: null,
    contactPhone: null,
    paymentMethod: cart.paymentMethod ?? 'CASH',
    note: textOrNull(cart.note),
    ...(cart.urgent === null ? {} : { urgent: cart.urgent }),
    ...(cart.promisedAt ? { promisedAt: cart.promisedAt } : {}),
    lines: linesOf(cart),
  };
}

/**
 * What keeps «Bto300»'s cart from being sent (ADR-0079 #5): no customer and no stage to choose (the
 * store is the token's own, the stage the CUSTOMER_APP channel's), a day from today to `lastDay`.
 */
export type CustomerCartIssue = 'lines' | 'address' | 'deliveryDate' | 'payment';

export function customerCartIssues(
  cart: Cart,
  today: string,
  lastDay: string,
): CustomerCartIssue[] {
  const issues: CustomerCartIssue[] = [];
  if (cart.lines.length === 0) issues.push('lines');
  if (cart.fulfilment === 'DELIVERY' && cart.addressId === null) issues.push('address');
  if (!cart.deliveryDate || cart.deliveryDate < today || cart.deliveryDate > lastDay) {
    issues.push('deliveryDate');
  }
  if (!cart.paymentMethod) issues.push('payment');
  return issues;
}

/** POST /customer-app/orders' body (ADR-0082): the store and its contact come from the token. */
export interface CustomerOrderRequest {
  fulfilment: Fulfilment;
  deliveryDate: string;
  addressId: number | null;
  paymentMethod: PaymentMethod;
  note: string | null;
  lines: { productUnitId: number; qty: string }[];
}

export function customerOrderRequestOf(cart: Cart): CustomerOrderRequest {
  return {
    fulfilment: cart.fulfilment,
    deliveryDate: cart.deliveryDate ?? '',
    addressId: cart.fulfilment === 'DELIVERY' ? cart.addressId : null,
    paymentMethod: cart.paymentMethod ?? 'CASH',
    note: textOrNull(cart.note),
    lines: linesOf(cart),
  };
}

/**
 * A stored cart read back: anything that is not a cart is an empty one; the contact an older cart
 * kept is dropped.
 */
export function cartFrom(value: unknown): Cart {
  if (typeof value !== 'object' || value === null || !Array.isArray((value as Cart).lines)) {
    return EMPTY_CART;
  }
  const {
    contactName: _name,
    contactPhone: _phone,
    ...cart
  } = value as Partial<Cart> & { lines: CartLine[]; contactName?: unknown; contactPhone?: unknown };
  return {
    ...EMPTY_CART,
    ...cart,
    lines: cart.lines
      .slice(0, MAX_LINES)
      .map((line) => ({ ...line, uomCode: line.uomCode ?? null })),
  };
}
