import { Decimal, type DecimalInput } from '../money';

/**
 * Inventory rules shared by the API, the web and the importer (docs/modules/inventory.md,
 * ADR-0007, ADR-0033, ADR-0034): bin types and codes, movement and document types, adjustment
 * reasons, document numbers and the cost arithmetic of the moving average.
 */

// ---------------------------------------------------------------------------------------------
// Bins (architecture §5.1)

export const BIN_TYPES = [
  'RECEIVING',
  'STORAGE',
  'PICKING',
  'STAGING',
  'SHIP',
  'DAMAGED',
  'RETURNS',
  'SALESFLOOR',
  'CARGO',
  'TRANSIT',
] as const;
export type BinType = (typeof BIN_TYPES)[number];

/** Stock on these bins can be sold: it counts in `sellable_on_hand` (SPEC §6.4 #2). */
export const SELLABLE_BIN_TYPES: readonly BinType[] = ['STORAGE', 'PICKING', 'SALESFLOOR'];

/** Bins people create (shelves); every other type exists once per warehouse, made by the system. */
export const USER_BIN_TYPES = ['STORAGE', 'PICKING'] as const;
export type UserBinType = (typeof USER_BIN_TYPES)[number];

export function isSellableBinType(type: BinType): boolean {
  return SELLABLE_BIN_TYPES.includes(type);
}

export type StockWarehouseKind = 'WHOLESALE' | 'STORE' | 'VEHICLE' | 'TRANSIT';

const COMMON_SYSTEM_BINS: readonly BinType[] = [
  'RECEIVING',
  'STAGING',
  'SHIP',
  'DAMAGED',
  'RETURNS',
];

/** The system bins of a warehouse kind (§5.1); the TRANSIT warehouse holds only its TRANSIT bin. */
/**
 * ADR-0137: the kinds a till may sell from. A store's SALESFLOOR is there from the start; a
 * wholesale warehouse gets one when a till is first set to sell from it.
 */
export const TILL_WAREHOUSE_KINDS: readonly StockWarehouseKind[] = ['STORE', 'WHOLESALE'];

export function systemBinTypes(kind: StockWarehouseKind): readonly BinType[] {
  switch (kind) {
    case 'WHOLESALE':
      return COMMON_SYSTEM_BINS;
    case 'STORE':
      return [...COMMON_SYSTEM_BINS, 'SALESFLOOR'];
    case 'VEHICLE':
      return [...COMMON_SYSTEM_BINS, 'CARGO'];
    case 'TRANSIT':
      return ['TRANSIT'];
  }
}

export const BIN_CODE_MAX_LENGTH = 32;
const BIN_CODE_PATTERN = /^[A-Z0-9][A-Z0-9._/-]*$/;

/** Cyrillic capitals that look like Latin ones, for codes typed on the Mongolian layout. */
const LOOK_ALIKES: Readonly<Record<string, string>> = {
  А: 'A',
  В: 'B',
  Е: 'E',
  К: 'K',
  М: 'M',
  Н: 'H',
  О: 'O',
  Р: 'P',
  С: 'C',
  Т: 'T',
  У: 'Y',
  Х: 'X',
};
const DASHES = /[‐‑‒–—―−﹣]/g;

/**
 * A bin code as stored and scanned: the text of its shelf label (owner, 2026-10-11: the barcode
 * holds the code itself, e.g. "A-01-03"). Spaces are dropped, letters upper-cased, Cyrillic
 * look-alikes and dash variants folded to their ASCII form.
 */
export function normalizeBinCode(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toUpperCase()
    .replace(DASHES, '-')
    .replace(/[А-ЯЁӨҮ]/g, (char) => LOOK_ALIKES[char] ?? char);
}

/** A normalised code the database accepts: Latin capitals, digits and `. _ / -`, at most 32. */
export function isBinCode(code: string): boolean {
  return code.length <= BIN_CODE_MAX_LENGTH && BIN_CODE_PATTERN.test(code);
}

/** Code of a warehouse's «Тавиургүй»: where goods without a shelf of their own lie (ADR-0036 #5). */
export const NO_SHELF_CODE = 'NOSHELF';

/**
 * Named, not the reader's own: Chrome has no Mongolian collation and falls back on its own
 * language, so a sheet printed on one PC ran in another order than the window on the next.
 */
const SHEET_COLLATOR = new Intl.Collator('en');

/**
 * A warehouse's products as its picking sheet lists them: shelf by shelf, then those without one,
 * by name — on the browser's paper, on the warehouse's own printer (ADR-0410) and in «Бараа засах»
 * alike, where the counts are typed down the sheet (owner 2026-12-26). The common «Тавиургүй» is
 * no place to walk to: goods there stand with those that have no shelf, so stock running out
 * between the print and the typing moves nothing.
 */
export function inSheetOrder<T extends { productId: number; productName: string }>(
  products: readonly T[],
  shelfOf: (productId: number) => string,
): T[] {
  const placed = products.map((product) => {
    const shelf = shelfOf(product.productId);
    return { product, shelf: shelf === NO_SHELF_CODE ? '' : shelf };
  });
  return placed
    .sort(
      (a, b) =>
        (a.shelf === '' ? 1 : 0) - (b.shelf === '' ? 1 : 0) ||
        SHEET_COLLATOR.compare(a.shelf, b.shelf) ||
        SHEET_COLLATOR.compare(a.product.productName, b.product.productName) ||
        a.product.productId - b.product.productId,
    )
    .map(({ product }) => product);
}

export interface BinCodeRange {
  /** Row letters, inclusive ("A" to "C"). */
  rows: { from: string; to: string };
  /** Rack numbers, inclusive. */
  racks: { from: number; to: number };
  /** Level numbers, inclusive. */
  levels: { from: number; to: number };
  /** Digits of rack and level numbers (owner's labels: 2, "A-01-03"). */
  pad?: number;
}

export const BIN_RANGE_MAX = 500;

export class BinRangeError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'BinRangeError';
  }
}

const ROW = /^[A-Z]$/;
const isPart = (value: number) => Number.isInteger(value) && value >= 0 && value <= 999;

/**
 * Codes for a block of shelves: every row × rack × level as "A-01-03", rows outermost. At most
 * BIN_RANGE_MAX codes per call; BinRangeError for an inverted or invalid range.
 */
export function binCodeRange(range: BinCodeRange): string[] {
  const pad = range.pad ?? 2;
  const { rows, racks, levels } = range;
  if (!ROW.test(rows.from) || !ROW.test(rows.to) || rows.from > rows.to) {
    throw new BinRangeError('rows must be capital letters, from ≤ to');
  }
  if (![racks.from, racks.to, levels.from, levels.to].every(isPart)) {
    throw new BinRangeError('racks and levels must be whole numbers 0–999');
  }
  if (racks.from > racks.to || levels.from > levels.to || pad < 1 || pad > 3) {
    throw new BinRangeError('racks and levels must run from ≤ to, padding 1–3');
  }
  const rowCount = rows.to.charCodeAt(0) - rows.from.charCodeAt(0) + 1;
  const count = rowCount * (racks.to - racks.from + 1) * (levels.to - levels.from + 1);
  if (count > BIN_RANGE_MAX) throw new BinRangeError(`at most ${BIN_RANGE_MAX} bins at once`);
  const digits = (value: number) => String(value).padStart(pad, '0');
  const codes: string[] = [];
  for (let row = rows.from.charCodeAt(0); row <= rows.to.charCodeAt(0); row += 1) {
    for (let rack = racks.from; rack <= racks.to; rack += 1) {
      for (let level = levels.from; level <= levels.to; level += 1) {
        codes.push(`${String.fromCharCode(row)}-${digits(rack)}-${digits(level)}`);
      }
    }
  }
  return codes;
}

// ---------------------------------------------------------------------------------------------
// Movements and documents (architecture §5.3, ADR-0034)

/**
 * The legs an edit of a received transfer posts under its own line (ADR-0432): pairs from 7 on, the
 * goods out on the odd one and in on the even one; every edit of a line takes the next pair.
 */
export const TRANSFER_EDIT_LEGS = { first: 7, last: 206 } as const;
const editLegs = (first: number): readonly number[] =>
  Array.from(
    { length: (TRANSFER_EDIT_LEGS.last + 1 - TRANSFER_EDIT_LEGS.first) / 2 },
    (_, index) => first + index * 2,
  );

/**
 * Every movement type of the ledger with its sign (1 inbound, -1 outbound, 0 either) and allowed
 * legs. A pair posts leg 1 (out) and leg 2 (in) under one document line; a transfer's receive
 * posts legs 3 and 4, and its corrections legs 5 and 6 (ADR-0035), so that ship and receive never
 * share an idempotency key; an edit of a received one posts `TRANSFER_EDIT_LEGS` (ADR-0432).
 */
export const MOVEMENT_TYPES = {
  RECEIPT: { sign: 1, legs: [1] },
  /**
   * An edit of a posted receipt (ADR-0336): the replaced line's goods go out again, its own cost
   * layer first, after the line that replaces it came in; a leg per shelf they are on now.
   */
  RECEIPT_REVERSAL: { sign: -1, legs: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
  PUTAWAY_OUT: { sign: -1, legs: [1] },
  PUTAWAY_IN: { sign: 1, legs: [2] },
  BIN_MOVE_OUT: { sign: -1, legs: [1] },
  BIN_MOVE_IN: { sign: 1, legs: [2] },
  PICK_OUT: { sign: -1, legs: [1] },
  PICK_IN: { sign: 1, legs: [2] },
  DISPATCH_OUT: { sign: -1, legs: [1] },
  DISPATCH_IN: { sign: 1, legs: [2] },
  DELIVERY_ISSUE: { sign: -1, legs: [1] },
  POS_SALE: { sign: -1, legs: [1] },
  /** A goods issue (GI, ADR-0081): internal use, write-off, return to a supplier, at the average. */
  GOODS_ISSUE: { sign: -1, legs: [1] },
  /**
   * A correction of a posted goods issue (ADR-0117): the goods of the corrected part come back at
   * the cost they left at, in the same posting as the new content.
   */
  GOODS_ISSUE_REVERSAL: { sign: 1, legs: [1] },
  TRANSFER_OUT: { sign: -1, legs: [1, 3, 5, ...editLegs(TRANSFER_EDIT_LEGS.first)] },
  TRANSFER_IN: { sign: 1, legs: [2, 4, 6, ...editLegs(TRANSFER_EDIT_LEGS.first + 1)] },
  RETURN_IN: { sign: 1, legs: [1] },
  ADJUSTMENT: { sign: 0, legs: [1] },
  COUNT_CORRECTION: { sign: 0, legs: [1] },
  /**
   * A supermarket conversion (CV, ADR-0309): the ordered goods leave the hall's floor and what they
   * were made into arrives there, at the cost the goods left at.
   */
  CONVERSION_OUT: { sign: -1, legs: [1] },
  CONVERSION_IN: { sign: 1, legs: [1] },
} as const satisfies Record<string, { sign: -1 | 0 | 1; legs: readonly number[] }>;
export type MovementType = keyof typeof MOVEMENT_TYPES;

/** Document codes of the ledger's `doc_type`, also the scope of their numbers. */
export const STOCK_DOC_TYPES = [
  'GR',
  'BM',
  'TR',
  'ADJ',
  'ST',
  'PK',
  'TRIP',
  'SO',
  'POS',
  'CN',
  'GI',
  'CV',
  // ADR-0350: a supermarket sale taken back at the office (RETURN_IN) and the goods given in an
  // exchange (POS_SALE), `pos_office_returns`.
  'PR',
] as const;
export type StockDocType = (typeof STOCK_DOC_TYPES)[number];

/** "GR-2026-000001": scope, Ulaanbaatar year and a gapless number (SPEC §6.13). */
export function formatDocNumber(scope: string, period: string, value: number): string {
  return `${scope}-${period}-${String(value).padStart(6, '0')}`;
}

/**
 * "R-20261202-0001": a goods receipt's number, by its Ulaanbaatar day of creation and a gapless
 * counter that starts again each day (owner 2026-12-02; R for «орлого»). `day` is `YYYY-MM-DD`.
 */
export const RECEIPT_NUMBER_SCOPE = 'R';
export function receiptNumberPeriod(day: string): string {
  return day.replace(/-/g, '');
}
export function formatReceiptNumber(day: string, value: number): string {
  return `${RECEIPT_NUMBER_SCOPE}-${receiptNumberPeriod(day)}-${String(value).padStart(4, '0')}`;
}

/** Adjustment reasons and the direction they move stock (owner, 2026-10-11). */
export const ADJUSTMENT_REASONS = {
  DAMAGED: -1,
  EXPIRED: -1,
  SHORTAGE: -1,
  SURPLUS: 1,
  /** Opening stock: only the importer and approvers use it. */
  OPENING: 1,
  /** Takes back an opening-stock adjustment when its import is reverted (system only, ADR-0036). */
  OPENING_REVERSAL: -1,
  /** What the shelf lacked when a till sold it anyway (system only, ADR-0063 #5). */
  POS_SHORTFALL: 1,
} as const satisfies Record<string, -1 | 1>;
export type AdjustmentReason = keyof typeof ADJUSTMENT_REASONS;
export const ADJUSTMENT_REASON_CODES = [
  'DAMAGED',
  'EXPIRED',
  'SHORTAGE',
  'SURPLUS',
  'OPENING',
  'OPENING_REVERSAL',
  'POS_SHORTFALL',
] as const satisfies readonly AdjustmentReason[];
export const USER_ADJUSTMENT_REASONS = ['DAMAGED', 'EXPIRED', 'SHORTAGE', 'SURPLUS'] as const;

// ---------------------------------------------------------------------------------------------
// Transfers (ADR-0035)

export const TRANSFER_STATUSES = [
  'DRAFT',
  'REQUESTED',
  'SHIPPED',
  'COUNTED',
  'RECEIVED',
  'CANCELLED',
] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

/** How far a transfer has come: the index in `TRANSFER_STATUSES` (ADR-0116). */
export function transferStatusRank(status: TransferStatus): number {
  return TRANSFER_STATUSES.indexOf(status);
}

/**
 * A request's status is the lowest of its groups (ADR-0116 #3): a cancelled group is ignored unless
 * every group is cancelled; with no group at all the request counts as cancelled.
 */
export function lowestTransferStatus(statuses: readonly TransferStatus[]): TransferStatus {
  const live = statuses.filter((status) => status !== 'CANCELLED');
  if (live.length === 0) return 'CANCELLED';
  return live.reduce((lowest, status) =>
    transferStatusRank(status) < transferStatusRank(lowest) ? status : lowest,
  );
}
/** REQUEST: the receiver asked for the goods; PUSH: the sender sends on its own (returns). */
export const TRANSFER_ORIGINS = ['REQUEST', 'PUSH'] as const;
export type TransferOrigin = (typeof TRANSFER_ORIGINS)[number];

/** Where a receive leg posts: the TRANSIT bin, the destination bin or the sender's bin. */
export type TransferPlace = 'TRANSIT' | 'DESTINATION' | 'SOURCE';

export interface TransferReceiveLeg {
  movementType: 'TRANSFER_OUT' | 'TRANSFER_IN';
  leg: 3 | 4 | 5 | 6;
  place: TransferPlace;
  /** Signed base quantity. */
  qty: Decimal;
}

/**
 * The ledger legs of receiving one transfer line (owner, 2026-10-11): TRANSIT gives up everything
 * shipped (leg 3) and the destination takes what arrived up to that (leg 4). A shortfall goes back
 * to the sender's bin (leg 6); a surplus leaves the sender's bin (leg 5) for the destination
 * (leg 6). Every inbound leg follows the outbound leg before it, so it carries that leg's cost.
 */
export function transferReceiveLegs(
  shipped: DecimalInput,
  received: DecimalInput,
): TransferReceiveLeg[] {
  const s = new Decimal(shipped);
  const r = new Decimal(received);
  if (s.isNegative() || r.isNegative()) throw new RangeError('quantities are never negative');
  const legs: TransferReceiveLeg[] = [];
  if (s.gt(0)) {
    legs.push({ movementType: 'TRANSFER_OUT', leg: 3, place: 'TRANSIT', qty: s.negated() });
    const arrived = Decimal.min(r, s);
    if (arrived.gt(0)) {
      legs.push({ movementType: 'TRANSFER_IN', leg: 4, place: 'DESTINATION', qty: arrived });
    }
  }
  if (r.lessThan(s)) {
    legs.push({ movementType: 'TRANSFER_IN', leg: 6, place: 'SOURCE', qty: s.minus(r) });
  } else if (r.greaterThan(s)) {
    const extra = r.minus(s);
    legs.push({ movementType: 'TRANSFER_OUT', leg: 5, place: 'SOURCE', qty: extra.negated() });
    legs.push({ movementType: 'TRANSFER_IN', leg: 6, place: 'DESTINATION', qty: extra });
  }
  return legs;
}

// ---------------------------------------------------------------------------------------------
// Stocktakes (ADR-0038)

/** One approval posts every difference: a stocktake counts at most this many bins and lines. */
export const MAX_STOCKTAKE_BINS = 2_000;
export const MAX_STOCKTAKE_LINES = 10_000;

// ---------------------------------------------------------------------------------------------
// Cost arithmetic (ADR-0007 cost rules, ADR-0033 costing after posting)

export const COST_SCALE = 4;
export const MONEY_SCALE = 2;

/** Moving average after `qty` arrives at `unitCost` on top of `onHand` at `avg` (qty > 0). */
export function reaverage(
  onHand: DecimalInput,
  avg: DecimalInput,
  qty: DecimalInput,
  unitCost: DecimalInput,
): Decimal {
  const before = new Decimal(onHand);
  const added = new Decimal(qty);
  const cost = new Decimal(unitCost);
  if (before.lte(0)) return cost.toDecimalPlaces(COST_SCALE);
  const total = before.plus(added);
  return before.times(avg).plus(added.times(cost)).dividedBy(total).toDecimalPlaces(COST_SCALE);
}

/**
 * Moving average after `qty` leaves at its own `unitCost` instead of the average (TRANSIT, ADR-0035
 * #4): what stays keeps its value. Unchanged when nothing stays; never below zero (rounding).
 */
export function averageAfterWithdrawal(
  onHand: DecimalInput,
  avg: DecimalInput,
  qty: DecimalInput,
  unitCost: DecimalInput,
): Decimal {
  const before = new Decimal(onHand);
  const taken = new Decimal(qty);
  const left = before.minus(taken);
  if (left.lte(0)) return new Decimal(avg);
  const value = before.times(avg).minus(taken.times(unitCost));
  return Decimal.max(0, value.dividedBy(left)).toDecimalPlaces(COST_SCALE);
}

/** The value of a quantity at a unit cost, MNT with two decimals. */
export function valueOf(qty: DecimalInput, unitCost: DecimalInput): Decimal {
  return new Decimal(qty).times(unitCost).toDecimalPlaces(MONEY_SCALE);
}

/** A receipt line's amount from a price per entered unit (the accountant's form). */
export function lineAmountOf(unitPrice: DecimalInput, enteredQty: DecimalInput): Decimal {
  return valueOf(enteredQty, unitPrice);
}

/** Cost per base unit of a line amount, four decimals (shown, and recorded on valuation rows). */
export function unitCostOf(amount: DecimalInput, qtyBase: DecimalInput): Decimal {
  return new Decimal(amount).dividedBy(qtyBase).toDecimalPlaces(COST_SCALE);
}

export interface Revaluation {
  avgAfter: Decimal;
  /** Value change actually taken into the stock on hand (MNT, 2 decimals). */
  absorbed: Decimal;
  /** The rest of the price difference: it belongs to goods already gone (cost of goods). */
  variance: Decimal;
}

/**
 * ADR-0033 coverage rule. A costed receipt changes value by `valueDelta` for `receivedQty` base
 * units; only the part still on hand moves the average: absorbed = Δ × min(Q, onHand) / Q, the
 * rest is a variance. With nothing issued since the receipt this is the exact moving average.
 * The average never goes below zero; whatever cannot be absorbed is variance too.
 */
export function revalue(input: {
  onHand: DecimalInput;
  avg: DecimalInput;
  receivedQty: DecimalInput;
  valueDelta: DecimalInput;
}): Revaluation {
  const onHand = new Decimal(input.onHand);
  const avg = new Decimal(input.avg);
  const received = new Decimal(input.receivedQty);
  const delta = new Decimal(input.valueDelta);
  if (delta.isZero() || onHand.lte(0) || received.lte(0)) {
    return { avgAfter: avg, absorbed: new Decimal(0), variance: delta };
  }
  const target = delta.times(Decimal.min(received, onHand)).dividedBy(received);
  const raw = avg.plus(target.dividedBy(onHand)).toDecimalPlaces(COST_SCALE);
  const avgAfter = raw.isNegative() ? new Decimal(0) : raw;
  const absorbed = avgAfter.minus(avg).times(onHand).toDecimalPlaces(MONEY_SCALE);
  return { avgAfter, absorbed, variance: delta.minus(absorbed) };
}

/**
 * A FIFO cost layer (ADR-0268): what is left of one inbound movement in a warehouse, at its own
 * unit cost. `source` names the document line it came from, so a transfer's way out of TRANSIT and
 * a receipt's costing find their own layers.
 */
export interface CostLayer {
  /** Order of consumption: oldest first. */
  receivedAt: Date;
  /** Tie-break within one instant (the layer's id, or its place among new layers). */
  seq: number;
  unitCost: Decimal;
  qtyLeft: Decimal;
  sourceDocType: string;
  sourceDocLineId: number;
}

export interface FifoTake {
  /** Index into the layers given. */
  index: number;
  qty: Decimal;
}

export interface FifoOutcome {
  takes: FifoTake[];
  /** Exact value taken: Σ qty × layer cost (not rounded). */
  value: Decimal;
  /** The quantity no layer covered (0 when the layers held enough). */
  uncovered: Decimal;
}

/** Layers in the order FIFO consumes them: the oldest first. */
export function fifoOrder<T extends Pick<CostLayer, 'receivedAt' | 'seq'>>(
  layers: readonly T[],
): T[] {
  return [...layers].sort(
    (a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || a.seq - b.seq,
  );
}

/**
 * Takes `qty` (positive) out of the layers, oldest first (ADR-0268); the layers of `prefer` (a
 * document line: a transfer leaving TRANSIT) go first. The layers are not changed: the caller
 * applies `takes`. What the layers cannot cover is `uncovered`.
 */
export function takeFifo(
  layers: readonly CostLayer[],
  qty: DecimalInput,
  prefer?: { docType: string; docLineId: number },
): FifoOutcome {
  let need = new Decimal(qty);
  const indexed = layers.map((layer, index) => ({ layer, index }));
  const ordered = fifoOrder(
    indexed.map(({ layer, index }) => ({ receivedAt: layer.receivedAt, seq: layer.seq, index })),
  ).map(({ index }) => index);
  const preferred = prefer
    ? ordered.filter((index) => {
        const layer = layers[index];
        return (
          layer !== undefined &&
          layer.sourceDocType === prefer.docType &&
          layer.sourceDocLineId === prefer.docLineId
        );
      })
    : [];
  const rest = ordered.filter((index) => !preferred.includes(index));
  const takes: FifoTake[] = [];
  let value = new Decimal(0);
  for (const index of [...preferred, ...rest]) {
    if (need.lte(0)) break;
    const layer = layers[index];
    if (!layer || layer.qtyLeft.lte(0)) continue;
    const taken = Decimal.min(need, layer.qtyLeft);
    takes.push({ index, qty: taken });
    value = value.plus(taken.times(layer.unitCost));
    need = need.minus(taken);
  }
  return { takes, value, uncovered: Decimal.max(0, need) };
}

/** The unit cost of a value over a quantity, four decimals (0 for no quantity). */
export function unitCostOfValue(value: DecimalInput, qty: DecimalInput): Decimal {
  const q = new Decimal(qty);
  return q.isZero() ? new Decimal(0) : new Decimal(value).dividedBy(q).toDecimalPlaces(COST_SCALE);
}

/** Σ qty left × unit cost of the layers, exact. */
export function layersValue(layers: readonly Pick<CostLayer, 'qtyLeft' | 'unitCost'>[]): Decimal {
  return layers.reduce(
    (sum, layer) => sum.plus(layer.qtyLeft.times(layer.unitCost)),
    new Decimal(0),
  );
}

/**
 * The last business date on which a posted receipt may be costed again: the end of the month after
 * the month it was posted in (owner, 2026-10-11). The first costing is never refused.
 */
export function costingDeadline(postedOn: string): string {
  const [year, month] = postedOn.split('-').map((part) => Number.parseInt(part, 10));
  if (year === undefined || month === undefined || !(month >= 1 && month <= 12)) {
    throw new RangeError(`not a date: ${postedOn}`);
  }
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const leap = (nextYear % 4 === 0 && nextYear % 100 !== 0) || nextYear % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][nextMonth - 1] ?? 31;
  const two = (value: number) => String(value).padStart(2, '0');
  return `${nextYear}-${two(nextMonth)}-${two(days)}`;
}

export function canRecost(postedOn: string, today: string): boolean {
  return today <= costingDeadline(postedOn);
}

// ---------------------------------------------------------------------------------------------
// Receipt prices and payment (ADR-0078)

/** How a delivery is paid: on credit (a payable), from a cash box or from a bank account. */
export const RECEIPT_PAYMENT_METHODS = ['CREDIT', 'CASH', 'BANK'] as const;
export type ReceiptPaymentMethod = (typeof RECEIPT_PAYMENT_METHODS)[number];

/** Where a receipt came from (ADR-0115): typed in the window, a sheet import, a purchase order. */
export const RECEIPT_ORIGINS = ['MANUAL', 'IMPORT', 'ORDER', 'STORE'] as const;
export type ReceiptOrigin = (typeof RECEIPT_ORIGINS)[number];

/** Where a store receiving stands (ADR-0272): entered, waiting for review, approved, cancelled. */
export const STORE_RECEIVING_STATUSES = ['OPEN', 'SUBMITTED', 'APPROVED', 'CANCELLED'] as const;
export type StoreReceivingStatus = (typeof STORE_RECEIVING_STATUSES)[number];

/**
 * Where a store receiving batch stands (ADR-0307): the floor organizer opens one for a day and a
 * supermarket place, the sellers enter its suppliers' goods while it is OPEN, and the organizer
 * closes it once every supplier is matched (CLOSED) or drops it (CANCELLED).
 */
export const STORE_RECEIVING_BATCH_STATUSES = ['OPEN', 'CLOSED', 'CANCELLED'] as const;
export type StoreReceivingBatchStatus = (typeof STORE_RECEIVING_BATCH_STATUSES)[number];

/** How the floor organizer corrected a seller's line (ADR-0307): changed it or deleted it. */
export const STORE_RECEIVING_CORRECTION_KINDS = ['CHANGE', 'DELETE'] as const;
export type StoreReceivingCorrectionKind = (typeof STORE_RECEIVING_CORRECTION_KINDS)[number];
export {
  STORE_RECEIVING_DELETE_REASONS,
  type StoreReceivingDeleteReason,
} from '../store-receiving';

/**
 * How far the payable may lie from the delivery note's total at the accountant's price check
 * (ADR-0115, owner 2026-10-29): one tugrik, either way.
 */
export const RECEIPT_NOTE_AMOUNT_TOLERANCE = 1;

/** The payable matches the delivery note's total within `RECEIPT_NOTE_AMOUNT_TOLERANCE`. */
export function noteAmountMatches(payable: DecimalInput, noteTotal: DecimalInput): boolean {
  return new Decimal(payable).minus(noteTotal).abs().lte(RECEIPT_NOTE_AMOUNT_TOLERANCE);
}

/**
 * The VAT inside a delivery-note amount at the receipt's rate (0 when the company or the supplier
 * is not a VAT payer), two decimals half up, the way invoices split their lines (ADR-0010 #4).
 */
export function receiptLineVat(docAmount: DecimalInput, vatRatePct: DecimalInput): Decimal {
  const rate = new Decimal(vatRatePct);
  if (rate.isZero()) return new Decimal(0);
  return new Decimal(docAmount)
    .times(rate)
    .dividedBy(new Decimal(100).plus(rate))
    .toDecimalPlaces(MONEY_SCALE);
}

/** A line's cost: its delivery-note amount without the VAT the company takes back. */
export function receiptLineCost(docAmount: DecimalInput, vatRatePct: DecimalInput): Decimal {
  return new Decimal(docAmount).minus(receiptLineVat(docAmount, vatRatePct));
}

/**
 * Whether a costed receipt line keeps its discount out of its cost (ADR-0236): since that decision a
 * line's cost is its delivery-note amount before the discount, without the VAT, and the discount is
 * the books' income; before it the cost was taken from the amount after the discount (ADR-0099 #4).
 * Read from the costing row itself, with the receipt's frozen VAT rate (a line of a product without
 * VAT has rate 0, so both are tried): null for a line whose discount is inside its cost or that has
 * none; else the VAT rate the line was costed at.
 */
export function receiptDiscountOutsideCost(
  line: {
    docAmount: DecimalInput | null;
    discountAmount: DecimalInput | null;
    amount: DecimalInput;
  },
  receiptVatRatePct: DecimalInput,
): { vatRatePct: Decimal } | null {
  if (line.docAmount === null || line.discountAmount === null) return null;
  if (!new Decimal(line.discountAmount).gt(0)) return null;
  const amount = new Decimal(line.amount);
  const rates = [new Decimal(receiptVatRatePct), new Decimal(0)];
  const vatRatePct = rates.find((rate) => amount.eq(receiptLineCost(line.docAmount ?? 0, rate)));
  return vatRatePct === undefined ? null : { vatRatePct };
}

/** A delivery note's discount (ADR-0099 #4): a percentage of its total or an amount, never both. */
export interface ReceiptDiscount {
  pct: DecimalInput | null;
  amount: DecimalInput | null;
}

/**
 * The discount in tugriks on a delivery note whose priced lines add up to `gross` (VAT included as
 * printed): the amount as typed, or `gross × pct / 100`, two decimals half up; 0 without one.
 */
export function receiptDiscountTotal(gross: DecimalInput, discount: ReceiptDiscount): Decimal {
  if (discount.amount !== null) return new Decimal(discount.amount);
  if (discount.pct !== null) {
    return new Decimal(gross).times(discount.pct).dividedBy(100).toDecimalPlaces(MONEY_SCALE);
  }
  return new Decimal(0);
}

/**
 * Spreads a delivery note's discount over its priced lines in proportion to their amounts (ADR-0099
 * #4): each share two decimals half up, the rounding remainder on the largest line (the first of
 * equal ones). A line without an amount (free goods, not priced yet) takes nothing. The shares add
 * up to `total`; a discount above the lines' sum is a RangeError.
 */
export function allocateReceiptDiscount(
  amounts: readonly (DecimalInput | null)[],
  total: DecimalInput,
): Decimal[] {
  const discount = new Decimal(total);
  const values = amounts.map((amount) => (amount === null ? null : new Decimal(amount)));
  const gross = values.reduce<Decimal>((sum, value) => sum.plus(value ?? 0), new Decimal(0));
  if (discount.isNegative() || discount.gt(gross)) {
    throw new RangeError(`a discount of ${discount.toString()} on ${gross.toString()}`);
  }
  if (discount.isZero()) return values.map(() => new Decimal(0));
  const shares = values.map((value) =>
    value === null ? new Decimal(0) : discount.times(value).dividedBy(gross).toDecimalPlaces(2),
  );
  const rest = discount.minus(shares.reduce((sum, share) => sum.plus(share), new Decimal(0)));
  if (!rest.isZero()) {
    let largest = -1;
    values.forEach((value, index) => {
      const best = largest < 0 ? null : values[largest];
      if (value !== null && (best === null || best === undefined || value.gt(best))) {
        largest = index;
      }
    });
    const share = shares[largest];
    if (share !== undefined) shares[largest] = share.plus(rest);
  }
  return shares;
}

/** The discounts of a receipt (ADR-0103): on chosen lines, or on the whole note (at most one). */
export const RECEIPT_DISCOUNT_KINDS = ['LINES', 'NOTE'] as const;
export type ReceiptDiscountKind = (typeof RECEIPT_DISCOUNT_KINDS)[number];

export interface ReceiptDiscountInput extends ReceiptDiscount {
  kind: ReceiptDiscountKind;
  /** The chosen lines of a LINES discount; ignored for NOTE. */
  lineIds: readonly number[];
  /**
   * A NOTE discount reckoned on the lines' amounts before the chosen products' discounts (owner
   * 2026-12-17, ADR-0374: a supplier's «Нийт урамшуулал 10%» on 5,478,000 while its product
   * discounts are taken off too); false or absent: on what the lines keep after them. Ignored for
   * LINES.
   */
  onGross?: boolean;
}

/** A discount above the lines it applies to: `index` names it in the list given. */
export class ReceiptDiscountError extends RangeError {
  readonly index: number;
  readonly discount: Decimal;
  readonly base: Decimal;

  constructor(index: number, discount: Decimal, base: Decimal) {
    super(`discount ${index} of ${discount.toString()} on ${base.toString()}`);
    this.index = index;
    this.discount = discount;
    this.base = base;
  }
}

/**
 * Each line's share of a receipt's discounts (ADR-0103, owner 2026-10-23): every LINES discount
 * first, on the sum of its chosen priced lines (a percentage of it, or an amount) spread over them
 * by amount; then the NOTE discount on what the priced lines keep after those, spread by that
 * remainder, or, `onGross` (ADR-0374), on the priced lines' own amounts, spread by them; a line
 * may still not fall below zero. Returns each line's share and each discount in tugriks. Shares are two decimals; a line without an amount (free goods, not priced yet) takes
 * nothing. ReceiptDiscountError when a discount exceeds its base.
 */
export function allocateReceiptDiscounts(
  lines: readonly { id: number; amount: DecimalInput | null }[],
  discounts: readonly ReceiptDiscountInput[],
): { shares: Map<number, Decimal>; totals: Decimal[] } {
  const totals = discounts.map(() => new Decimal(0));
  const shares = new Map<number, Decimal>(lines.map((line) => [line.id, new Decimal(0)]));
  const amountOf = new Map(
    lines.map((line) => [line.id, line.amount === null ? null : new Decimal(line.amount)]),
  );
  const spread = (
    index: number,
    ids: readonly number[],
    bases: (Decimal | null)[],
    d: ReceiptDiscount,
  ) => {
    const base = bases.reduce<Decimal>((sum, value) => sum.plus(value ?? 0), new Decimal(0));
    const total = receiptDiscountTotal(base, d);
    if (total.gt(base)) throw new ReceiptDiscountError(index, total, base);
    totals[index] = total;
    allocateReceiptDiscount(bases, total).forEach((share, at) => {
      const id = ids[at];
      if (id === undefined) return;
      const sum = (shares.get(id) ?? new Decimal(0)).plus(share);
      // Two line discounts together may not take a line below zero.
      if (sum.gt(amountOf.get(id) ?? 0)) throw new ReceiptDiscountError(index, total, base);
      shares.set(id, sum);
    });
  };
  discounts.forEach((discount, index) => {
    if (discount.kind !== 'LINES') return;
    const ids = [...new Set(discount.lineIds)].filter((id) => amountOf.has(id));
    spread(
      index,
      ids,
      ids.map((id) => amountOf.get(id) ?? null),
      discount,
    );
  });
  discounts.forEach((discount, index) => {
    if (discount.kind !== 'NOTE') return;
    const ids = lines.map((line) => line.id);
    spread(
      index,
      ids,
      ids.map((id) => {
        const amount = amountOf.get(id) ?? null;
        if (amount === null || discount.onGross === true) return amount;
        return amount.minus(shares.get(id) ?? 0);
      }),
      discount,
    );
  });
  return { shares, totals };
}

/**
 * The markup of a sale price over a delivery-note price, both per base unit (owner, 2026-10-23:
 * (sale − receipt) / receipt × 100), one decimal half up; null without a positive receipt price.
 */
export function markupPct(salePrice: DecimalInput, receiptPrice: DecimalInput): Decimal | null {
  const cost = new Decimal(receiptPrice);
  if (!cost.gt(0)) return null;
  return new Decimal(salePrice).minus(cost).dividedBy(cost).times(100).toDecimalPlaces(1);
}

// ---------------------------------------------------------------------------------------------
// Goods issues (ADR-0081)

/** Who received an issue: a staff user, a customer, a supplier, or a name typed by hand. */
export const ISSUE_RECIPIENT_KINDS = ['USER', 'CUSTOMER', 'SUPPLIER', 'OTHER'] as const;
export type IssueRecipientKind = (typeof ISSUE_RECIPIENT_KINDS)[number];

/** One issue posts at most this many lines (one document per delivery of goods out). */
export const MAX_ISSUE_LINES = 500;

/** The expense types a fresh database starts with (the admin renames, adds and retires them). */
export const DEFAULT_ISSUE_EXPENSE_TYPES = [
  'INTERNAL_USE',
  'BONUS',
  'MARKETING',
  'WRITE_OFF',
  'SUPPLIER_RETURN',
  'TRANSFER_OUT',
  /** Damage charged to a person at the sale price (ADR-0117 #3): a receivable on the party. */
  'DAMAGE_CHARGE',
] as const;

/** The expense type whose lines are priced at the sale price and charged to the party. */
export const DAMAGE_CHARGE_TYPE = 'DAMAGE_CHARGE';

/** The expense type of «Нийлүүлэгчийн буцаалт» (ADR-0328): goods back to a supplier, its credit. */
export const SUPPLIER_RETURN_TYPE = 'SUPPLIER_RETURN';

/** A goods issue's statuses (ADR-0117): the accountant sends, each keeper confirms their part. */
export const ISSUE_STATUSES = ['DRAFT', 'SENT', 'RETURNED', 'POSTED', 'CANCELLED'] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

// ---------------------------------------------------------------------------------------------
// «Төстэй бараа» (ADR-0231): the pre-filter of similar products and its answer without the model

export {
  fallbackSimilar,
  kindWords,
  likenessOf,
  type PackSize,
  packSizeOf,
  prefilterSimilar,
  type RankedCandidate,
  sameSizeOf,
  searchWordsOf,
  SIMILAR_MAX_CANDIDATES,
  type SimilarCandidate,
} from './similar';

// ---------------------------------------------------------------------------------------------
// A count's difference split among employees by percent (ADR-0369)

/** At most this many employees share one count's difference. */
export const MAX_COUNT_SHARES = 50;

/** At most this many uncounted products are counted as none in one request. */
export const MAX_ZERO_LINES = 1000;

/** A share's percent as typed: 0.01 … 100, at most two decimals. */
export const COUNT_SHARE_PERCENT = /^(100(\.0{1,2})?|\d{1,2}(\.\d{1,2})?)$/;

/** True when the typed percents are all valid, positive and add up to exactly 100. */
export function countSharesComplete(percents: readonly string[]): boolean {
  if (percents.length === 0) return false;
  let total = new Decimal(0);
  for (const percent of percents) {
    if (!COUNT_SHARE_PERCENT.test(percent)) return false;
    const value = new Decimal(percent);
    if (value.lte(0)) return false;
    total = total.plus(value);
  }
  return total.eq(100);
}

/**
 * What the employees bear: the shortage less the surplus, both at the selling price, never below
 * zero — a net surplus is paid to nobody (ADR-0369 #2).
 */
export function countShareNet(shortage: DecimalInput, surplus: DecimalInput): Decimal {
  const net = new Decimal(shortage).minus(surplus);
  return net.gt(0) ? net : new Decimal(0);
}

/**
 * Splits a whole-tögrög amount by percents into whole tögrög that add up to it exactly: each takes
 * the floor of its share and the tögrög left go one each to the largest remainders, the earlier
 * person first on a tie (ADR-0369 #3).
 */
export function splitByPercent(total: DecimalInput, percents: readonly DecimalInput[]): Decimal[] {
  const amount = new Decimal(total);
  if (!amount.isInteger() || amount.lt(0)) {
    throw new RangeError('the amount to split is whole tögrög, not below zero');
  }
  const exact = percents.map((percent) => amount.times(percent).div(100));
  const parts = exact.map((value) => value.floor());
  let left = amount.minus(parts.reduce((sum, part) => sum.plus(part), new Decimal(0)));
  const order = exact
    .map((value, index) => ({ index, rest: value.minus(value.floor()) }))
    .sort((a, b) => b.rest.comparedTo(a.rest) || a.index - b.index);
  for (const { index } of order) {
    if (left.lte(0)) break;
    parts[index] = parts[index]!.plus(1);
    left = left.minus(1);
  }
  return parts;
}

/**
 * «Үлдэгдэл шинэчлэх» on a product count (ADR-0372): the documents of the selling flow — wholesale
 * sales and picking, returns, the tills, their returns and the halls' conversions — are what goes
 * on while a count is counted, so a refresh never offers them as already taken.
 */
export const COUNT_REFRESH_FLOW_DOCS: readonly string[] = ['SO', 'PK', 'CN', 'POS', 'PR', 'CV'];

/**
 * Whether a refresh takes a document by default: not the selling flow, and a receipt only when its
 * delivery note is dated on or before the day the count was created (a delivery that came later is
 * not in the count). Business dates `YYYY-MM-DD` compare as text.
 */
export function countRefreshTakesByDefault(
  docType: string,
  docDate: string | null,
  countCreatedOn: string,
): boolean {
  if (COUNT_REFRESH_FLOW_DOCS.includes(docType)) return false;
  if (docType === 'GR') return docDate !== null && docDate <= countCreatedOn;
  return true;
}

/**
 * A counted product's expected quantity once the taken movements are in it (ADR-0372); below zero
 * when the stock was (ADR-0341, ADR-0405).
 */
export function countRefreshExpected(expected: DecimalInput, taken: DecimalInput): Decimal {
  return new Decimal(expected).plus(taken);
}

// ---------------------------------------------------------------------------------------------
// Who was called to a count, and how they took part (ADR-0393)

/** At most this many people are called to one count. */
export const MAX_COUNT_PARTICIPANTS = 200;
/** How someone who came took part: «Сайн», «Дунд», «Муу», worth what a KPI rating is. */
export const COUNT_PARTICIPANT_RATINGS = ['GOOD', 'FAIR', 'POOR'] as const;
export type CountParticipantRating = (typeof COUNT_PARTICIPANT_RATINGS)[number];
/** «Дунд» and «Муу» say why; the person reads it. */
export const countRatingNeedsNote = (rating: CountParticipantRating): boolean => rating !== 'GOOD';
/** A note on a participant's mark. */
export const COUNT_PARTICIPANT_NOTE_MAX = 300;
