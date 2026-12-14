import type { Decimal } from '@tugeel/shared/money';
import type { Db, Tx } from '../../common/db/db.types';
import type { Actor } from '../identity';
import type { ExpiryChannel } from '@tugeel/shared/expiry';
export type { ExpirySaleOffer, ExpirySaleInput, ExpiryReturnInput } from '@tugeel/shared/expiry';

/** Implemented by POS/sales adapters. Expiry never imports their tables or Nest modules. */
export const EXPIRY_SALE_CONTEXTS = Symbol('EXPIRY_SALE_CONTEXTS');
export interface ExpirySaleContext {
  warehouseId: number;
  channel: ExpiryChannel;
  contextId: number;
  name: string;
}
export interface ExpirySaleContexts {
  list(executor: Db | Tx, productId?: number): Promise<ExpirySaleContext[]>;
  quote(
    executor: Db | Tx,
    productId: number,
    context: ExpirySaleContext,
    unitPriceOverride?: Decimal,
  ): Promise<{ unitPrice: string | null; netUnitPrice: string | null }>;
}
/** Synchronous liability sink, bound by the application composition root. */
export const EXPIRY_PAYROLL_SOURCE = Symbol('EXPIRY_PAYROLL_SOURCE');
export interface ExpiryPayrollSourceInput {
  sourceKind: 'EXPIRY_SALE' | 'EXPIRY_RETURN';
  sourceKey: string;
  sourceReference: string;
  requestedMonth: string | null;
  reversesSourceKey?: string;
  allocations: readonly { userId: number; amount: string }[];
}
export interface ExpiryPayrollSource {
  lockInTx(tx: Tx): Promise<void>;
  recordInTx(tx: Tx, actor: Actor, input: ExpiryPayrollSourceInput): Promise<void>;
}

/**
 * ADR-0358 #3: the hall's transfer orders, implemented at the application boundary over POS and
 * sales. Expiry places one order per move and reads where each stands; it never names their tables.
 */
export const EXPIRY_HALL_MOVES = Symbol('EXPIRY_HALL_MOVES');
export interface ExpiryHallOrderState {
  number: string | null;
  /** WAITING until the transfer, MOVED once the order delivered, CANCELLED with its order. */
  state: 'WAITING' | 'MOVED' | 'CANCELLED';
  /** Base units of the product the transfer moved (with its corrections); null until MOVED. */
  movedQty: Decimal | null;
  /** The order's TR- transfers. */
  transfers: { id: number; number: string }[];
}
export interface ExpiryHallMoves {
  /** The halls an order can go to (each with its transfer pipeline set up). */
  halls(executor: Db | Tx): Promise<{ warehouseId: number; name: string }[]>;
  orderInTx(
    tx: Tx,
    actor: Actor,
    input: { hallWarehouseId: number; productId: number; qtyBase: Decimal; note: string },
  ): Promise<{ orderId: number; number: string | null }>;
  states(
    executor: Db | Tx,
    orders: readonly { orderId: number; productId: number }[],
  ): Promise<Map<number, ExpiryHallOrderState>>;
}
