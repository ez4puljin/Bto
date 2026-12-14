/**
 * The expiry register (ADR-0172, docs/modules/expiry.md): the rules the api, the web and the staff
 * app share. A record observes what is on a shelf and moves nothing, so none of this touches stock.
 * "Today" always comes from the server (`daysLeft` on a row, `today` on the summary), never from a
 * phone's or a browser's clock.
 */
import { addMonths, isIsoDate } from '../time';
import { Decimal, type DecimalInput, roundHalfUp } from '../money';

/** Internal Code128 labels identify one immutable approval, never a catalogue SKU. */
export const EXPIRY_BARCODE_PREFIX = 'BTOEXP-';
export function formatExpiryBarcode(markdownId: number): string {
  if (!Number.isSafeInteger(markdownId) || markdownId <= 0) throw new RangeError('markdown id');
  return `${EXPIRY_BARCODE_PREFIX}${markdownId}`;
}
export function parseExpiryBarcode(value: string): number | null {
  const match = /^BTOEXP-([1-9]\d{0,14})$/.exec(value);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : null;
}
export const EXPIRY_CHANNELS = ['RETAIL', 'WHOLESALE'] as const;
export type ExpiryChannel = (typeof EXPIRY_CHANNELS)[number];
export interface ExpiryReceiptSource {
  receiptLineId: number;
  receiptId: number;
  receiptNumber: string;
  receiptDate: string;
  warehouseId: number;
  qtyBase: string;
  first: {
    version: number;
    qtyBase: string;
    grossAmount: string | null;
    discountAmount: string | null;
    freeGoods: boolean;
  } | null;
  current: {
    version: number;
    accountingAmount: string;
    unitCost: string;
    grossAmount: string | null;
    discountAmount: string | null;
    supplierNetAmount: string | null;
    freeGoods: boolean;
  } | null;
  /** Receipts do not record the name or paid/free pairing of a supplier campaign. */
  promotionEvidence: 'FREE_GOODS' | 'DISCOUNT' | 'NONE' | 'UNAVAILABLE';
}
export interface ExpiryMarkdownView {
  id: number;
  itemId: number;
  revision: number;
  barcode: string;
  expiryDate: string;
  productId: number;
  productUnitId: number;
  warehouseId: number;
  channel: ExpiryChannel;
  contextId: number;
  unitPrice: string;
  priceMode?: 'FIXED' | 'ORDINARY';
  buyQty?: string | null;
  freeQty?: string | null;
  qtyBudget: string;
  qtySold: string;
  qtyAvailable: string;
  startsAt: string;
  stoppedAt: string | null;
  /** Private fields are only returned by the cost-protected commerce detail. */
  /** Null when the approval froze the product's system cost (ADR-0345), not a receipt line. */
  receiptLineId: number | null;
  costingVersion: number;
  accountingUnitCost: string;
  /** ADR-0356: PRICE = the loss is the system price less the price sold at (accountingUnitCost is
   * then the system price per base unit at publication); null = an older cost-based approval.
   * ADR-0358 #4: UNIT_PRICE = per sold unit from the catalogue's base price (lossUnitPrice). */
  lossBasis: ExpiryLossBasis | null;
  /** The catalogue's base price per base unit frozen at publication; UNIT_PRICE only. */
  lossUnitPrice?: string | null;
  /** The percent off the ordinary price that set a fixed price (ADR-0358 #5). */
  discountPercent?: number | null;
  /** Null on legacy approvals or without liability access. */
  chargeEmployees: boolean | null;
  payrollMonth: string | null;
  liableUserIds: number[];
}
/** ADR-0358 #1: the state of one approval in the «Хугацаанаас үүссэн» list. STOPPED covers a
 * stopped approval and one whose record was archived; SOLD_OUT is one with nothing left to sell. */
export const EXPIRY_LOSS_BASES = ['PRICE', 'UNIT_PRICE'] as const;
export type ExpiryLossBasis = (typeof EXPIRY_LOSS_BASES)[number];

/** The percents the form compares side by side (ADR-0358 #7). */
export const EXPIRY_PERCENT_STEPS = [10, 20, 30, 40, 50] as const;

/** ADR-0358 #5: the fixed price a percent off the ordinary price sets, in whole tögrög. */
export function expiryPercentPrice(ordinary: DecimalInput, percent: number): Decimal {
  return roundHalfUp(new Decimal(ordinary).mul(100 - percent).div(100), 0);
}

export interface ExpiryUnitPriceLoss {
  paid: Decimal;
  free: Decimal;
  /** The loss of one paid unit: max(0, unit price − the price charged). */
  perPaidUnit: Decimal;
  /** Rounded to the cent, as the sale allocation stores it. */
  total: Decimal;
}

/**
 * ADR-0358 #4: the loss of `qty` sold units counted from the catalogue's unit price. A paid unit
 * loses max(0, unit price − charged); a free N+M unit loses the whole unit price, and the markup of
 * a paid unit never offsets it. The database guard `expiry_sale_allocation_guard` repeats this.
 */
export function expiryUnitPriceLoss(input: {
  qty: DecimalInput;
  unitPrice: DecimalInput;
  charged: DecimalInput;
  buyQty?: DecimalInput | null;
  freeQty?: DecimalInput | null;
}): ExpiryUnitPriceLoss {
  const qty = new Decimal(input.qty);
  const unitPrice = new Decimal(input.unitPrice);
  const free =
    input.buyQty && input.freeQty
      ? qty.dividedToIntegerBy(new Decimal(input.buyQty).plus(input.freeQty)).mul(input.freeQty)
      : new Decimal(0);
  const paid = qty.minus(free);
  const perPaidUnit = Decimal.max(0, unitPrice.minus(input.charged));
  return {
    paid,
    free,
    perPaidUnit,
    total: roundHalfUp(paid.mul(perPaidUnit).plus(free.mul(unitPrice)), 2),
  };
}

export const EXPIRY_MARKDOWN_STATES = ['ACTIVE', 'SOLD_OUT', 'STOPPED'] as const;
export type ExpiryMarkdownState = (typeof EXPIRY_MARKDOWN_STATES)[number];
/** One row of the «Хугацаанаас үүссэн» list (ADR-0358 #1). The money and people fields are null
 * without inventory.costs.manage and expiry.liability.manage respectively. */
export interface ExpiryMarkdownListRow {
  id: number;
  itemId: number;
  revision: number;
  barcode: string;
  expiryDate: string;
  product: { id: number; sku: string; name: string };
  warehouseId: number;
  warehouseName: string | null;
  channel: ExpiryChannel;
  contextId: number;
  contextName: string | null;
  priceMode: 'FIXED' | 'ORDINARY';
  unitPrice: string;
  buyQty: string | null;
  freeQty: string | null;
  qtyBudget: string;
  qtySold: string;
  qtyAvailable: string;
  state: ExpiryMarkdownState;
  startsAt: string;
  stoppedAt: string | null;
  /** Sale losses less what returns gave back; null without inventory.costs.manage. */
  lossAmount: string | null;
  lossBasis: ExpiryLossBasis | null;
  /** The frozen unit price behind a UNIT_PRICE loss; null without inventory.costs.manage. */
  lossUnitPrice: string | null;
  discountPercent: number | null;
  /** Null on legacy approvals or without expiry.liability.manage. */
  chargeEmployees: boolean | null;
  liableUsers: { id: number; fullName: string }[];
}
export interface ExpiryCommerceView {
  itemVersion: number;
  liabilityFingerprint: string | null;
  liableUsers: { id: number; fullName: string }[];
  source: ExpiryReceiptSource | null;
  sourceQtyBase: string | null;
  sourceVersion: number;
  markdowns: ExpiryMarkdownView[];
  exceptions: {
    id: number;
    markdownId: number;
    sourceKind: 'POS' | 'WHOLESALE';
    saleId: string;
    lineId: string;
    reason: string;
    qtyBase: string;
    soldAt: string;
    resolvedAt: string | null;
    resolutionNote: string | null;
  }[];
}

/** What happens to the goods. An archived record is read-only until it is restored to REVIEW. */
export const EXPIRY_STATUSES = ['REVIEW', 'CITY_RETURN', 'INTERNAL_SALE', 'ARCHIVED'] as const;
export type ExpiryStatus = (typeof EXPIRY_STATUSES)[number];

export const EXPIRY_LIABILITY_TYPES = ['NONE', 'SPECIFIC', 'ALL_STAFF'] as const;
export type ExpiryLiabilityType = (typeof EXPIRY_LIABILITY_TYPES)[number];

/**
 * The list's views: the summary's cards and the status filter. ACTIVE is every open record.
 * SOLD_OUT_CHECK: open records whose markdown sales reached the entered quantity, so someone
 * should check the shelf and the warehouse are really empty (ADR-0358 #2).
 */
export const EXPIRY_VIEWS = [
  'ACTIVE',
  'EXPIRED',
  'URGENT',
  'SOON',
  'SOLD_OUT_CHECK',
  'REVIEW',
  'CITY_RETURN',
  'INTERNAL_SALE',
  'ARCHIVED',
] as const;
export type ExpiryView = (typeof EXPIRY_VIEWS)[number];

export const EXPIRY_URGENCIES = ['EXPIRED', 'URGENT', 'SOON', 'OK'] as const;
export type ExpiryUrgency = (typeof EXPIRY_URGENCIES)[number];

/** A history row: the record's creation, or a later change of a quantity. */
export const EXPIRY_CHANGE_KINDS = ['CREATE', 'UPDATE'] as const;
export type ExpiryChangeKind = (typeof EXPIRY_CHANGE_KINDS)[number];

/** What a carry did with one old record (ADR-0172 #12). */
export const EXPIRY_CARRY_OUTCOMES = ['CREATED', 'UPDATED', 'UNCHANGED', 'KEPT'] as const;
export type ExpiryCarryOutcome = (typeof EXPIRY_CARRY_OUTCOMES)[number];

/** The «soon» card and view: today … today + 30, as the old page's card. */
export const EXPIRY_SOON_DAYS = 30;
/** The «urgent» card and view and the home tile: today … today + 7, as the old digest. */
export const EXPIRY_URGENT_DAYS = 7;
/** How far a typed date may lie from today: it stops a typing slip, not an expired product. */
export const EXPIRY_MAX_PAST_YEARS = 5;
export const EXPIRY_MAX_FUTURE_YEARS = 15;

export const EXPIRY_NOTE_MAX = 1000;
export const EXPIRY_LIABILITY_NOTE_MAX = 500;
/** An old username or a staff member's full name kept as text on a row. */
export const EXPIRY_NAME_MAX = 200;

/** A counted quantity as a client sends it: not negative, at most three decimals. */
export const EXPIRY_QTY_PATTERN = /^\d{1,11}(\.\d{1,3})?$/;

/** How close a date is, by the days left: EXPIRED < 0, URGENT 0–7, SOON 8–30, else OK. */
export function expiryUrgency(daysLeft: number): ExpiryUrgency {
  if (daysLeft < 0) return 'EXPIRED';
  if (daysLeft <= EXPIRY_URGENT_DAYS) return 'URGENT';
  if (daysLeft <= EXPIRY_SOON_DAYS) return 'SOON';
  return 'OK';
}

/**
 * True for a real calendar date no more than 5 years before `today` and no more than 15 years after
 * it, both ends included. Past dates are the point: finding expired goods is what the register is for.
 */
export function isExpiryDateInRange(date: string, today: string): boolean {
  if (!isIsoDate(date)) return false;
  const { min, max } = expiryDateBounds(today);
  return date >= min && date <= max;
}

/** The first and last date a record may hold, for a date field's calendar and for the rule above. */
export function expiryDateBounds(today: string): { min: string; max: string } {
  return {
    min: addMonths(today, -12 * EXPIRY_MAX_PAST_YEARS),
    max: addMonths(today, 12 * EXPIRY_MAX_FUTURE_YEARS),
  };
}

/** Public cashier snapshot. Costs, staff attribution and payroll month stay in trusted DB. */
export interface ExpirySaleOffer {
  id: number;
  itemId: number;
  barcode: string;
  expiryDate: string;
  productId: number;
  productUnitId: number;
  warehouseId: number;
  channel: ExpiryChannel;
  contextId: number;
  unitPrice: string;
  priceMode?: 'FIXED' | 'ORDINARY';
  buyQty?: string | null;
  freeQty?: string | null;
  qtyAvailable: string;
  startsAt: string;
  stoppedAt: string | null;
}
export interface ExpirySaleInput {
  barcode: string;
  sourceKind: 'POS' | 'WHOLESALE';
  saleId: string;
  lineId: string;
  productId: number;
  productUnitId: number;
  warehouseId: number;
  channel: ExpiryChannel;
  contextId: number;
  qtyBase: Decimal;
  /** Actual sale amount, inclusive of tax, and actual VAT-exclusive revenue. */
  grossAmount: Decimal;
  revenueAmount: Decimal;
  /** Trusted unit price frozen by the source sale, never today's price at delayed sync. */
  baseUnitPrice?: Decimal;
  edgeNodeId?: number;
  snapshotVersion?: string | null;
  soldAt: Date;
}
export interface ExpiryReturnInput {
  /** Trusted original POS line context; absent for ordinary/wholesale returns. */
  expiryContext?: {
    barcode: string;
    productId: number;
    productUnitId: number;
    warehouseId: number;
    contextId: number;
  };
  sourceKind: 'POS' | 'WHOLESALE';
  saleId: string;
  lineId: string;
  returnId: string;
  returnLineId: string;
  qtyBase: Decimal;
  returnedAt: Date;
}

export interface ExpiryExceptionView {
  origin: 'SALE_EXCEPTION' | 'POS_EXCEPTION';
  id: number;
  operation: 'SALE' | 'RETURN';
  documentId: string;
  lineId: string;
  originalSaleId: string | null;
  originalLineId: string | null;
  barcode: string;
  productId: number;
  warehouseId: number;
  reason: string;
  qtyBase: string;
  occurredAt: string;
  createdAt: string;
  acknowledgedAt: string | null;
  acknowledgementNote: string | null;
  /** A return failure did not reverse the original charge; acknowledgement never repairs it. */
  financialEffect: 'SALE_UNALLOCATED' | 'RETURN_REVERSAL_UNRESOLVED';
}
