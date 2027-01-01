import { daysBetween } from '../finance';
import { taxSplit } from '../mn';
import { Decimal, type DecimalInput, roundHalfUp, toMoney } from '../money';

/**
 * The supermarket POS (ADR-0063, ADR-0064): the rules the central `pos` module, the store edge and
 * the kiosk share. Messages live in mn.json under `pos`.
 */

/**
 * How a sale is paid at the till (SPEC §6.6 #4); QPay is paid as a TRANSFER (ADR-0290). CREDIT (ADR-0109) is the part a
 * registered customer owes: the centre invoices it, and the sale carries no e-Barimt. TRANSFER
 * (ADR-0111) is a bank transfer the cashier saw arrive in the store's account. VOUCHER (ADR-0110)
 * is a partner voucher's part: the centre bills the partner its face value. POINTS (ADR-0112) is
 * the part a bonus card member pays with points; on a return it is the points given back.
 */
export const TENDER_KINDS = ['CASH', 'CARD', 'TRANSFER', 'CREDIT', 'VOUCHER', 'POINTS'] as const;
export type TenderKind = (typeof TENDER_KINDS)[number];

/**
 * The kinds an admin's payment type may have (ADR-0111); VOUCHER comes only from a scanned code and
 * POINTS only from a member's card (ADR-0112). QPAY (ADR-0290) is QPay at the supermarket till
 * only: the till shows its QR, and its tender is a TRANSFER confirmed by QPay's payment check.
 */
export const PAYMENT_TYPE_KINDS = ['CASH', 'CARD', 'TRANSFER', 'CREDIT', 'QPAY'] as const;
export type PaymentTypeKind = (typeof PAYMENT_TYPE_KINDS)[number];

/** The tender kind a payment type's tenders carry (ADR-0290: a QPay tender is a TRANSFER). */
export function tenderKindOfPaymentType(kind: PaymentTypeKind): TenderKind {
  return kind === 'QPAY' ? 'TRANSFER' : kind;
}

/**
 * A QPay invoice the centre made for a till (ADR-0290): PENDING until QPay's payment check shows it
 * paid (PAID), cancelled by the cashier (CANCELLED), or never made at QPay (FAILED).
 */
export const QPAY_INVOICE_STATUSES = ['PENDING', 'PAID', 'CANCELLED', 'FAILED'] as const;
export type QpayInvoiceStatus = (typeof QPAY_INVOICE_STATUSES)[number];

/**
 * The bank card terminal a CARD payment type drives from the till (ADR-0208): KHAN is Khan Bank's
 * terminal behind Databank's GoConnection service on the till PC. A type without one is paid on a
 * terminal the cashier keys by hand.
 */
export const CARD_TERMINALS = ['KHAN'] as const;
export type CardTerminal = (typeof CARD_TERMINALS)[number];

/**
 * Where the cashier hands on the money a TRANSFER payment type took (owner 2026-12-04): the bank,
 * the account and its holder the till's money goes to, and the transaction's description. The
 * shift close shows it beside the type's total and prints it on the closing slip.
 */
export interface PaymentHandover {
  bank: string;
  account: string;
  holder: string | null;
  /** The description's pattern; `{касс}`, `{огноо}`, `{кассчин}`, `{ээлж}` are filled in. */
  reference: string | null;
}

/** The description written when the admin left the pattern empty. */
export const DEFAULT_HANDOVER_REFERENCE = '{касс} {огноо} {кассчин}';

/** The transaction description of a shift's handover, from the type's pattern. */
export function handoverReference(
  pattern: string | null | undefined,
  values: { till: string; day: string; cashier: string; shift: string },
): string {
  const text = pattern?.trim() || DEFAULT_HANDOVER_REFERENCE;
  return text
    .replaceAll('{касс}', values.till)
    .replaceAll('{огноо}', values.day)
    .replaceAll('{кассчин}', values.cashier)
    .replaceAll('{ээлж}', values.shift)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A card charge the till asked its terminal for (ADR-0208). PENDING: written before the terminal
 * was asked, no answer kept — the charge may have happened. APPROVED: the terminal took the money
 * (or the cashier read it off the terminal's slip). DECLINED: the terminal answered no. FAILED:
 * the terminal was never reached, or the cashier found no charge. VOIDED: approved, then given
 * back on the terminal by hand and never used in a sale.
 */
export const CARD_ATTEMPT_STATUSES = [
  'PENDING',
  'APPROVED',
  'DECLINED',
  'FAILED',
  'VOIDED',
] as const;
export type CardAttemptStatus = (typeof CARD_ATTEMPT_STATUSES)[number];

/** A charge for a sale, or the terminal's end-of-day settlement with the bank. */
export const CARD_ATTEMPT_KINDS = ['SALE', 'SETTLEMENT'] as const;
export type CardAttemptKind = (typeof CARD_ATTEMPT_KINDS)[number];

/** Who said how a charge ended: the terminal's own answer, or the cashier from its paper slip. */
export const CARD_ATTEMPT_SOURCES = ['TERMINAL', 'CASHIER'] as const;
export type CardAttemptSource = (typeof CARD_ATTEMPT_SOURCES)[number];

/**
 * The till's banknotes for the day summary's count (owner 2026-10-27, ADR-0111), largest first;
 * the counts are only kept, they post nothing.
 */
export const DENOMINATIONS = [20_000, 10_000, 5_000, 1_000, 500, 100, 50] as const;
export type Denomination = (typeof DENOMINATIONS)[number];

export function isDenomination(value: unknown): value is Denomination {
  return typeof value === 'number' && (DENOMINATIONS as readonly number[]).includes(value);
}

/** What the counted notes come to: Σ note × count. */
export function denominationTotal(counts: readonly { note: number; count: number }[]): Decimal {
  return counts.reduce(
    (sum, row) => sum.plus(new Decimal(row.note).times(row.count)),
    new Decimal(0),
  );
}

/** A sale, or a return that names the sale it takes goods back from. */
export const SALE_KINDS = ['SALE', 'RETURN'] as const;
export type SaleKind = (typeof SALE_KINDS)[number];

/** Open at the till; closed with a count; the cash handed to the accountant (ADR-0064 #3). */
export const SHIFT_STATUSES = ['OPEN', 'CLOSED', 'HANDED_OVER'] as const;
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

/** The e-Barimt receipt types and states live in the Mongolian layer (ADR-0074 #2). */
export { EBARIMT_STATUSES, type EbarimtStatus, RECEIPT_TYPES, type ReceiptType } from '../mn';

/** The documents an edge replays to the centre, in the order they happened (ADR-0063 #4). */
export const POS_EVENT_KINDS = [
  'TILL_BOUND',
  'SHIFT_OPENED',
  'SALE',
  'RETURN',
  'SHIFT_CLOSED',
  'RECEIPT_STATUS',
  'VOID',
  'DAY_COUNT',
] as const;
export type PosEventKind = (typeof POS_EVENT_KINDS)[number];

export function isPosEventKind(value: unknown): value is PosEventKind {
  return typeof value === 'string' && (POS_EVENT_KINDS as readonly string[]).includes(value);
}

/**
 * Why goods left a till's cart before payment (ADR-0104): a line removed, a quantity lowered, the
 * whole cart (or a parked one) cancelled. Each is approved by a supervisor's PIN and logged.
 */
export const VOID_REASONS = ['LINE_REMOVED', 'QTY_REDUCED', 'CART_CANCELLED'] as const;
export type VoidReason = (typeof VOID_REASONS)[number];

/**
 * ADR-0304 (owner 2026-12-08): what a camera operator found when checking a void against the
 * cameras — an issue, or none — always with a few words on what happened.
 */
export const VOID_REVIEW_OUTCOMES = ['ISSUE', 'OK'] as const;
export type VoidReviewOutcome = (typeof VOID_REVIEW_OUTCOMES)[number];
/** The camera operator's note: a few words, never empty. */
export const VOID_REVIEW_NOTE_MAX = 500;

/**
 * ADR-0343 (owner 2026-12-12): «Касс камер хяналт» — the camera operator also checks the tills'
 * sales against the cameras: «Асуудалгүй» or «Асуудал илэрсэн», always with a few words (the same
 * outcomes and note as a void). A sale of at least `SALE_REVIEW_HIGH_FROM` tugriks is a
 * high-amount receipt; each Ulaanbaatar day at least `SALE_REVIEW_DAILY.HIGH` high-amount and
 * `SALE_REVIEW_DAILY.LOW` low-amount receipts are to be checked.
 */
export const SALE_REVIEW_HIGH_FROM = '100000';
export const SALE_REVIEW_DAILY = { HIGH: 10, LOW: 30 } as const;
/**
 * Owner 2026-12-14: the admin sets the quota and the boundary on «Посын тохиргоо»; the constants
 * above are only the defaults. A day's target is 0 (none) to `SALE_REVIEW_MAX_DAILY`.
 */
export const SALE_REVIEW_MAX_DAILY = 500;
export const SALE_REVIEW_BANDS = ['HIGH', 'LOW'] as const;
export type SaleReviewBand = (typeof SALE_REVIEW_BANDS)[number];
/** The two days the camera operator works on: today and yesterday, in Ulaanbaatar. */
export const SALE_REVIEW_DAYS = ['TODAY', 'YESTERDAY'] as const;
export type SaleReviewDay = (typeof SALE_REVIEW_DAYS)[number];
export const SALE_REVIEW_SORTS = ['AMOUNT', 'TIME'] as const;
export type SaleReviewSort = (typeof SALE_REVIEW_SORTS)[number];

/** What the centre answers for each replayed document. */
export const SYNC_RESULTS = ['APPLIED', 'DUPLICATE', 'REJECTED'] as const;
export type SyncResult = (typeof SYNC_RESULTS)[number];

export const POS_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type PosStatus = (typeof POS_STATUSES)[number];

export const POS_LIMITS = {
  maxLines: 200,
  /**
   * The most of one unit a cart line sells (owner 2026-12-31): a barcode scanned into the quantity
   * box once made a line of billions, whose amount no till document could hold.
   */
  maxQty: 9_999,
  /** Cash, card and credit, plus a sale's partner vouchers (ADR-0110: up to 20). */
  maxTenders: 24,
  maxEventsPerBatch: 50,
  maxNote: 300,
  maxName: 120,
  maxCode: 16,
  maxTillCode: 8,
  maxTin: 14,
  maxConsumerNo: 8,
  maxCardField: 40,
  pinLength: 6,
  /** ADR-0270: the approval code's digits and how long one stays in force. */
  approvalCodeLength: 6,
  approvalCodeSeconds: 60,
  maxParked: 20,
  maxQuickGroups: 12,
  maxQuickButtons: 60,
  maxQuickLabel: 40,
  /** ADR-0111: the till's payment types and a note's count on the day summary. */
  maxPaymentTypes: 12,
  maxPaymentTypeName: 40,
  maxNoteCount: 100_000,
  /** A TRANSFER type's handover: the bank, the account, the holder and the description pattern. */
  maxHandoverField: 80,
  /** A printed receipt's heading or closing line (ADR-0065). */
  maxReceiptText: 200,
  pairingCodeMinutes: 15,
  defaultReturnWindowDays: 14,
  maxReturnWindowDays: 365,
  defaultSnapshotIntervalSec: 60,
  minSnapshotIntervalSec: 10,
  maxSnapshotIntervalSec: 3_600,
  /** ADR-0290: one QPay payment check per invoice at most this often (the cashier's button). */
  qpayCheckThrottleMs: 5_000,
} as const;

/** A cart line's quantity no till sells: more than `POS_LIMITS.maxQty` of its unit. */
export function isOversizedQty(qty: Decimal | string): boolean {
  return new Decimal(qty).gt(POS_LIMITS.maxQty);
}

/**
 * The quantity a void logs: an oversized one was never goods on the counter but a barcode read as a
 * number, so one unit is logged and the line can always be taken off or corrected.
 */
export function voidLogQty(qty: string): string {
  return isOversizedQty(qty) ? '1' : qty;
}

/** A till's code as it is printed: capitals (Latin or Cyrillic), digits and dashes, 1–8 long. */
export const TILL_CODE_PATTERN = /^[A-Z0-9А-ЯҮӨ][A-Z0-9А-ЯҮӨ-]{0,7}$/u;
/** An edge node's code: Latin capitals, digits, `_` and `-`, 1–16 long. */
export const EDGE_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,15}$/;
/** A cashier's PIN: six digits (owner 2026-10-16). */
export const PIN_PATTERN = /^[0-9]{6}$/;
/** An e-Barimt consumer number: 8 digits, or `11******` for the easy registration (SPEC §4). */
export const CONSUMER_NO_PATTERN = /^([0-9]{8}|11\*{6})$/;

export function normalizeTillCode(value: string): string {
  return value.trim().toUpperCase();
}

/** Latin capitals that look like Cyrillic ones on a till's label, and their Cyrillic letters. */
const TILL_CODE_LOOKALIKES: Record<string, string> = {
  A: 'А',
  B: 'В',
  C: 'С',
  E: 'Е',
  H: 'Н',
  K: 'К',
  M: 'М',
  O: 'О',
  P: 'Р',
  T: 'Т',
  X: 'Х',
  Y: 'У',
};

/**
 * The code a cashier typed, matched by its look: «K1» typed on a Latin keyboard finds till «К1».
 * An exact match always wins; this key only breaks the tie between look-alike letters.
 */
export function tillCodeLookKey(value: string): string {
  return [...normalizeTillCode(value)].map((char) => TILL_CODE_LOOKALIKES[char] ?? char).join('');
}

/**
 * ADR-0138: a POS opened by its address, `http://<edge>:7400/K1`: the code with its Cyrillic
 * letters in their Latin look-alikes (`К1` → `K1`), anything else URL-encoded.
 */
export function tillCodeUrlSegment(code: string): string {
  const latin = Object.fromEntries(
    Object.entries(TILL_CODE_LOOKALIKES).map(([latinChar, cyrillic]) => [cyrillic, latinChar]),
  );
  return encodeURIComponent(
    [...normalizeTillCode(code)].map((char) => latin[char] ?? char).join(''),
  );
}

export function isTillCode(value: string): boolean {
  return TILL_CODE_PATTERN.test(value);
}

export function isPin(value: string): boolean {
  return PIN_PATTERN.test(value);
}

/**
 * Why a cashier may not take this PIN as their own at the till (ADR-0360), or null when it is
 * fine: not six digits, the PIN they have now, one digit six times (111111), or six digits that
 * step by one up or down (123456, 654321, also 890123 / 210987 around the ten).
 */
export type PinWeakness = 'FORMAT' | 'SAME_AS_OLD' | 'REPEATED' | 'SEQUENCE';

export function pinWeakness(pin: string, oldPin?: string): PinWeakness | null {
  if (!isPin(pin)) return 'FORMAT';
  if (oldPin !== undefined && pin === oldPin) return 'SAME_AS_OLD';
  const digits = [...pin].map(Number);
  if (digits.every((digit) => digit === digits[0])) return 'REPEATED';
  for (const step of [1, 9]) {
    if (digits.every((digit, i) => i === 0 || digit === ((digits[i - 1] ?? 0) + step) % 10)) {
      return 'SEQUENCE';
    }
  }
  return null;
}

/** `2026-10-16` → `261016`, the day as the receipt prints it. */
export function compactDay(day: string): string {
  return day.replace(/-/g, '').slice(2);
}

/**
 * A sale's visible number, allocated by the edge per till and Ulaanbaatar day (ADR-0063 #3):
 * `К3-261016-0045`. The centre stores it verbatim.
 */
export function posSaleNumber(tillCode: string, day: string, seq: number): string {
  return `${tillCode}-${compactDay(day)}-${String(seq).padStart(4, '0')}`;
}

/** A shift's number: `К3-261016-Э1`, the first shift of that till on that day. */
export function posShiftNumber(tillCode: string, day: string, seq: number): string {
  return `${tillCode}-${compactDay(day)}-Э${seq}`;
}

/**
 * The money of a line: `subtotal = qty × unit price` rounded to whole MNT (owner 2026-12-08: a
 * weighed 0.123 kg line is never 676.50₮ but 677₮, as the till's quote prices it, so the receipt,
 * the card terminal and e-Barimt carry whole tugriks), `total = subtotal − discount`.
 */
export function lineMoney(
  qty: DecimalInput,
  unitPrice: DecimalInput,
  discountAmount: DecimalInput = 0,
): { subtotal: Decimal; total: Decimal } {
  const subtotal = roundHalfUp(new Decimal(qty).times(unitPrice), 0);
  return { subtotal, total: subtotal.minus(discountAmount) };
}

/**
 * Whether a till's line subtotal is its `qty × unit price`: whole MNT, or — for a document a till
 * made before 2026-12-08 — the same to 2 decimals.
 */
export function lineSubtotalMatches(
  qty: DecimalInput,
  unitPrice: DecimalInput,
  subtotal: DecimalInput,
): boolean {
  const exact = new Decimal(qty).times(unitPrice);
  return roundHalfUp(exact, 0).eq(subtotal) || toMoney(exact).eq(subtotal);
}

/** The VAT inside a tax-inclusive line total (ADR-0010 #4); the supermarket pays no city tax. */
export function lineVat(total: DecimalInput, vatRatePct: DecimalInput): Decimal {
  return taxSplit(total, vatRatePct, 0).vat;
}

export interface LineTotals {
  subtotal: DecimalInput;
  discountAmount: DecimalInput;
  total: DecimalInput;
  vatAmount: DecimalInput;
}

export interface SaleTotals {
  subtotal: Decimal;
  discountTotal: Decimal;
  total: Decimal;
  vatTotal: Decimal;
}

/** The header of a sale is the sum of its lines, never recomputed from rates. */
export function saleTotals(lines: readonly LineTotals[]): SaleTotals {
  const zero = new Decimal(0);
  return lines.reduce<SaleTotals>(
    (sum, line) => ({
      subtotal: sum.subtotal.plus(line.subtotal),
      discountTotal: sum.discountTotal.plus(line.discountAmount),
      total: sum.total.plus(line.total),
      vatTotal: sum.vatTotal.plus(line.vatAmount),
    }),
    { subtotal: zero, discountTotal: zero, total: zero, vatTotal: zero },
  );
}

export function tendersTotal(tenders: readonly { amount: DecimalInput }[]): Decimal {
  return tenders.reduce((sum, tender) => sum.plus(tender.amount), new Decimal(0));
}

/** The part of a sale on credit (ADR-0109): the sum of its CREDIT tenders, at most one. */
export function creditPart(
  tenders: readonly { kind: TenderKind; amount: DecimalInput }[],
): Decimal {
  return tenders
    .filter((tender) => tender.kind === 'CREDIT')
    .reduce((sum, tender) => sum.plus(tender.amount), new Decimal(0));
}

/**
 * How a return of a sale with credit is paid back (owner 2026-10-27, ADR-0109 #6): off the
 * customer's debt first, up to the sale's credit not yet taken back, the rest in cash.
 */
export function refundSplit(input: {
  saleCredit: DecimalInput;
  creditRefunded: DecimalInput;
  total: DecimalInput;
}): { credit: Decimal; cash: Decimal } {
  const left = Decimal.max(new Decimal(input.saleCredit).minus(input.creditRefunded), 0);
  const credit = Decimal.min(left, input.total);
  return { credit, cash: new Decimal(input.total).minus(credit) };
}

export interface ShiftCash {
  openingFloat: DecimalInput;
  cashSales: DecimalInput;
  cashRefunds: DecimalInput;
}

/** What the drawer should hold at the close: the float plus cash sales minus cash refunds. */
export function expectedCash(cash: ShiftCash): Decimal {
  return new Decimal(cash.openingFloat).plus(cash.cashSales).minus(cash.cashRefunds);
}

/** Counted − expected: positive = over, negative = short (ADR-0064 #2). */
export function cashVariance(countedCash: DecimalInput, expected: DecimalInput): Decimal {
  return new Decimal(countedCash).minus(expected);
}

/** The cash handed to the accountant by default: what was counted less the float kept. */
export function handoverAmount(countedCash: DecimalInput, floatKept: DecimalInput): Decimal {
  const amount = new Decimal(countedCash).minus(floatKept);
  return amount.isNegative() ? new Decimal(0) : amount;
}

/** A return is accepted within the window counted from the sale's business day (owner: 14 days). */
export function withinReturnWindow(soldDay: string, today: string, windowDays: number): boolean {
  const late = daysBetween(soldDay, today);
  return late >= 0 && late <= windowDays;
}

/** The first 8 characters of a sha-256 of the raw token, enough to tell nodes apart on a screen. */
export const TOKEN_PREFIX_LENGTH = 8;
/** `tgs_<node id>_<secret>`: the edge's credential (ADR-0063 #6), shown once when issued. */
export const EDGE_TOKEN_PATTERN = /^tgs_([1-9][0-9]{0,14})_([A-Za-z0-9_-]{32,64})$/;

export function parseEdgeToken(value: string): { nodeId: number; secret: string } | null {
  const match = EDGE_TOKEN_PATTERN.exec(value.trim());
  if (!match?.[1] || !match[2]) return null;
  return { nodeId: Number.parseInt(match[1], 10), secret: match[2] };
}

/**
 * ADR-0136: the one-time code an admin takes from «Супермаркет → Касс» to link a new edge to the
 * centre, eight letters and digits without the look-alikes (0/O, 1/I/L), shown as `ABCD-EF23`.
 */
export const EDGE_LINK_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const EDGE_LINK_CODE_LENGTH = 8;
/** Wrong codes a node takes before its link code is voided (a new one is issued). */
export const EDGE_LINK_MAX_ATTEMPTS = 5;

/** The code as typed (any case, with dashes or spaces) in its stored form, or null. */
export function normalizeEdgeLinkCode(value: string): string | null {
  const code = value.replace(/[\s-]/g, '').toUpperCase();
  if (code.length !== EDGE_LINK_CODE_LENGTH) return null;
  for (const char of code) if (!EDGE_LINK_ALPHABET.includes(char)) return null;
  return code;
}

/** `ABCDEFGH` → `ABCD-EFGH`, as the admin reads it out. */
export function formatEdgeLinkCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** What a new edge sends the centre with the code (`POST /pos/edge-link`, ADR-0136). */
export interface EdgeLinkRequestWire {
  nodeCode: string;
  linkCode: string;
}

/** The centre's answer: a fresh node token and the PIN key the tills' hashes were made with. */
export interface EdgeLinkResponseWire {
  nodeId: number;
  nodeCode: string;
  nodeName: string;
  token: string;
  pinPepper: string;
}

// The till's coupons and partner vouchers (ADR-0110).
export * from './vouchers';

// The bonus card: members, tiers and points (ADR-0112).
export * from './loyalty';

// The store edge: sync, snapshot and kiosk shapes (ADR-0067).
export * from './edge';

// The receipt templates: blocks, layouts and their check (ADR-0141).
export * from './receipt-template';

// A till's own settings over the store's (ADR-0289).
export * from './till-settings';

// The supermarket's conversions (ADR-0309).
export * from './conversions';

// «Супермаркетын буцаалт»: a sale taken back at the office (ADR-0350).
export * from './office-returns';

// The till's transfer code of the day, read back from bank statements (ADR-0331).
export * from './transfer-code';

// «Борлуулалтын төлөвлөгөө» (ADR-0386).
export * from './sales-plans';

// ── Who answers for outages and overstock (ADR-0395) ─────────────────────────

export * from './stock-ordering';
