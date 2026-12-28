import type { Decimal } from '@tugeel/shared/money';
import type { ExpirySaleInput, ExpiryReturnInput } from '@tugeel/shared/expiry';
import type { PriceBasis } from '@tugeel/shared/pricing';
import type { Fulfilment, OrderChannel, PaymentMethod } from '@tugeel/shared/sales';
import type { Db, Tx } from '../../common/db/db.types';
import type { VatType } from '../catalog';
import type { Actor } from '../identity';
import type { LockedCustomer } from '../partners';

/**
 * What sales asks of finance (ADR-0060 #1) and tells notifications (ADR-0062 #4). The modules bind
 * these tokens with `useExisting`; `SalesOrdersService` resolves them through `ModuleRef`
 * (`strict: false`) and does without them when nothing is bound (the worker, tests that load sales
 * alone).
 */

export interface CreditCheckInput {
  customer: LockedCustomer;
  /**
   * The order being confirmed or re-priced; its own total is never in `openOrders`. Null for a
   * till's credit sale (ADR-0109), which is no order.
   */
  orderId: number | null;
  /** The order's total, whole MNT (a till's credit part). */
  amount: Decimal;
  /** The customer's other confirmed orders not yet invoiced, summed by sales. */
  openOrders: Decimal;
}

export type CreditDecision =
  | {
      ok: true;
      /** Balance + open orders + this order. */
      exposure: Decimal;
    }
  | {
      ok: false;
      /** The customer is on hold or would pass the limit; an overdue debt never refuses (ADR-0101). */
      reason: 'HOLD' | 'LIMIT';
      /** Balance + open orders + this order. */
      exposure: Decimal;
      limit: Decimal | null;
      /** How far the exposure passes the limit (0 unless LIMIT). */
      excess: Decimal;
      /** The overdue receivable, for the message only. */
      overdueAmount: Decimal;
      oldestDueDate: string | null;
    };

export interface CreditChecker {
  check(tx: Tx, input: CreditCheckInput): Promise<CreditDecision>;
}

export const CREDIT_CHECKER = Symbol('CREDIT_CHECKER');

/** A part of a line as frozen at the submit (ADR-0048 #4); the invoice fills them in order. */
export interface SoldPart {
  productUnitId: number;
  uomName: string;
  basis: PriceBasis;
  qty: Decimal;
  factorSnapshot: Decimal;
  qtyBase: Decimal;
  listPrice: Decimal;
  unitPrice: Decimal;
  discountAmount: Decimal;
}

export interface SoldLine {
  orderLineId: number;
  lineNo: number;
  productId: number;
  sku: string;
  name: string;
  baseUnit: { productUnitId: number; uomName: string };
  vatType: VatType;
  cityTax: boolean | null;
  warehouseId: number;
  /** Ordered, in base units. */
  qtyBase: Decimal;
  /** Issued by the sale, in base units; 0 when nothing was picked. */
  qtyDelivered: Decimal;
  parts: SoldPart[];
}

/** ADR-0302: the buyer of a sale's VAT receipt chosen by its stage, by value. */
export type SaleEbarimtBuyer =
  { kind: 'CITIZEN' } | { kind: 'ORGANIZATION'; tin: string; name: string };

/** The sold order as finance needs it, by value: finance never reads a sales table. */
export interface SaleSnapshot {
  orderId: number;
  orderNumber: string;
  customerId: number;
  /** The board's branch, else the first line's warehouse branch; null when neither is known. */
  branchId: number | null;
  channel: OrderChannel;
  fulfilment: Fulfilment;
  deliveryDate: string;
  paymentMethod: PaymentMethod;
  note: string | null;
  /** ADR-0185: the SALE stage asks for the invoice’s e-Barimt receipt («e-Barimt гаргах»). */
  ebarimt: boolean;
  /**
   * ADR-0302: whose receipt the stage chose — null: the customer as registered; CITIZEN: a
   * citizen's (B2C); ORGANIZATION: the organisation the register number typed at the move names.
   */
  ebarimtBuyer: SaleEbarimtBuyer | null;
  lines: SoldLine[];
}

export interface SaleInvoiceFacts {
  invoiceId: number;
  number: string;
  total: Decimal;
  /** Canonical persisted invoice parts; optional only for legacy/test sinks without expiry sales. */
  sourceLines?: readonly {
    orderLineId: number;
    qtyBase: Decimal;
    grossAmount: Decimal;
    revenueAmount: Decimal;
  }[];
}

export interface SaleSink {
  /** Invoices the sale; null when nothing was delivered (no invoice). */
  onSold(tx: Tx, actor: Actor, snapshot: SaleSnapshot): Promise<SaleInvoiceFacts | null>;
}

export const SALE_SINK = Symbol('SALE_SINK');

/**
 * A sale told to whoever listens (ADR-0062 #4), by value, inside the sale's transaction after the
 * invoice. Notifications binds it to tell the rep their order was sold; only one listener binds.
 */
export interface SaleNotice {
  orderId: number;
  orderNumber: string;
  channel: OrderChannel;
  /** Who created the order; null for orders without an author. */
  createdBy: number | null;
  customerId: number;
  /** The total frozen at the submit, whole MNT; null when the order was never priced. */
  orderTotal: string | null;
  /** The invoice the sale issued; null without finance or when nothing was delivered. */
  invoiceId: number | null;
  invoiceNumber: string | null;
  /** The invoice's total, whole MNT strings as `orderTotal` (ADR-0079 #8: the amount sold). */
  invoiceTotal: string | null;
}

export interface SaleListener {
  /** One statement in the sale's transaction; an error aborts the sale (never caught, 25P02). */
  onSale(tx: Tx, notice: SaleNotice): Promise<void>;
}

export const SALE_LISTENER = Symbol('SALE_LISTENER');

/** A backordered line of a confirmed order, in the line's unit when it divides, else base units. */
export interface BackorderedLine {
  productId: number;
  name: string;
  qty: string;
  unitName: string;
}

/**
 * An order confirmed (the submit, ADR-0055), told by value inside its transaction after the
 * reservations (ADR-0079 #8): the store learns what was confirmed and what waits.
 */
export interface OrderConfirmedNotice {
  orderId: number;
  orderNumber: string;
  channel: OrderChannel;
  createdBy: number | null;
  customerId: number;
  /** The total frozen at the submit, whole MNT. */
  orderTotal: string;
  /** How many lines wait for stock, and the first few of them. */
  backorderedLines: number;
  backordered: BackorderedLine[];
}

/** An order cancelled with its reason, told inside the cancel's transaction (ADR-0079 #8). */
export interface OrderCancelledNotice {
  orderId: number;
  orderNumber: string;
  channel: OrderChannel;
  createdBy: number | null;
  customerId: number;
  reason: string;
}

/**
 * Confirmations and cancellations told to whoever listens (notifications binds it for the
 * customer app); one statement each in the caller's transaction, never caught (25P02).
 */
export interface OrderListener {
  onConfirmed(tx: Tx, notice: OrderConfirmedNotice): Promise<void>;
  onCancelled(tx: Tx, notice: OrderCancelledNotice): Promise<void>;
}

export const ORDER_LISTENER = Symbol('ORDER_LISTENER');

/** Who prints a hall movement's paper: the warehouse's own printer, or the warehouse lead's PC. */
export type TransferPaperTarget = 'WAREHOUSE' | 'LEAD';

/**
 * A paper a hall movement (a TRANSFER pipeline's order) calls for by itself (ADR-0411): a warehouse's
 * PICK_LIST when it is sent to the warehouses, its MOVEMENT document once its part is prepared.
 */
export interface TransferPaperNotice {
  orderId: number;
  /** ADR-0413: the paper is of the whole batch; `orderId` is one of its orders in that warehouse. */
  batchId: number | null;
  warehouseId: number;
  kind: 'PICK_LIST' | 'MOVEMENT';
  /** Null: where that warehouse's pick list was printed, else the lead's PC (ADR-0413). */
  target: TransferPaperTarget | null;
  /** Asked for only when the order has no such paper of that warehouse yet (ADR-0418). */
  once?: boolean;
}

/** Printing binds it; without it (sales alone, the worker) no paper is printed by itself. */
export interface TransferPaperPrinter {
  /** Inside the change's transaction; the printing itself follows the commit. */
  request(tx: Tx, userId: number, papers: readonly TransferPaperNotice[]): Promise<void>;
}

export const TRANSFER_PAPER_PRINTER = Symbol('TRANSFER_PAPER_PRINTER');

/** Optional feature binding, required synchronously whenever a line has an expiry barcode.
 * It shares the caller's transaction and fails closed if application composition omitted it. */
export const EXPIRY_SALE_POSTING = Symbol('EXPIRY_SALE_POSTING');
export interface ExpirySalePosting {
  lockInTx(tx: Tx): Promise<void>;
  recordSaleInTx(
    tx: Tx,
    actor: Actor,
    input: ExpirySaleInput,
  ): Promise<{
    allocationId: number | null;
    allocated: boolean;
    reason?: string;
  }>;
  recordReturnInTx(tx: Tx, actor: Actor, input: ExpiryReturnInput): Promise<void>;
}

/**
 * ADR-0314: who already used a transfer order's delivered goods (pos binds it: a posted conversion
 * turned them into other products). A correction never lowers such a good.
 */
export interface DeliveredGoodsUse {
  /** The products of the order's goods that were used, with the document that used them. */
  usedProducts(executor: Db | Tx, orderId: number): Promise<Map<number, string>>;
}

export const DELIVERED_GOODS_USE = Symbol('DELIVERED_GOODS_USE');
