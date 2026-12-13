import {
  ACCOUNT_KINDS,
  type AccountKind,
  CHART_ROLES,
  CHART_TEMPLATE,
  type ChartRole,
  NUMBER_DEFAULTS,
  type NumberFormat,
} from '../mn';
import { Decimal, type DecimalInput, toMoney, toWholeMnt } from '../money';
import {
  formatOrderNumber,
  type OrderNumberIssue,
  orderNumberPatternIssues,
  orderNumberPrefix,
  renderOrderNumber,
} from '../sales';

/**
 * Finance (ADR-0060): the rules invoices, payments, credit notes and the journal share between the
 * api and the web. Messages live in mn.json under `finance`. The tax split, the chart template and
 * the number defaults live in the Mongolian layer `@tugeel/shared/mn` (ADR-0074 #2) and are
 * re-exported here under their old names.
 */

export { type TaxSplit, taxSplit } from '../mn';
export type { NumberFormat };

/** The documents finance numbers (ADR-0060 #8); each has its own pattern and counter. */
export const FINANCE_DOC_KINDS = ['INVOICE', 'PAYMENT', 'CREDIT_NOTE', 'JOURNAL'] as const;
export type FinanceDocKind = (typeof FINANCE_DOC_KINDS)[number];

/** The owner's defaults (2026-10-16): a letter, the day and a counter starting again each day. */
export const FINANCE_NUMBER_DEFAULTS: Readonly<Record<FinanceDocKind, NumberFormat>> =
  NUMBER_DEFAULTS;

/** `number_sequences.scope_key` per document; the rendered prefix is the period. */
export const FINANCE_NUMBER_SCOPES: Readonly<Record<FinanceDocKind, string>> = {
  INVOICE: 'INV_NO',
  PAYMENT: 'PAY_NO',
  CREDIT_NOTE: 'CN_NO',
  JOURNAL: 'JE_NO',
};

/** The order-number rules apply to every finance pattern (ADR-0057 #3). */
export const financeNumberIssues = (pattern: string, digits: number): OrderNumberIssue[] =>
  orderNumberPatternIssues(pattern, digits);
export { formatOrderNumber as formatFinanceNumber, orderNumberPrefix as financeNumberPrefix };
export const renderFinanceNumber = renderOrderNumber;

export const INVOICE_STATUSES = ['ISSUED', 'VOID'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** How far an issued invoice is paid, read from its open amount. */
export const SETTLEMENTS = ['OPEN', 'PARTIAL', 'PAID'] as const;
export type Settlement = (typeof SETTLEMENTS)[number];

export function settlementOf(total: DecimalInput, openAmount: DecimalInput): Settlement {
  const open = new Decimal(openAmount);
  if (open.lte(0)) return 'PAID';
  return open.lt(total) ? 'PARTIAL' : 'OPEN';
}

export const PAYMENT_DIRECTIONS = ['IN', 'OUT'] as const;
export type PaymentDirection = (typeof PAYMENT_DIRECTIONS)[number];

/**
 * A voucher of the cash or bank book (ADR-0060 #5): money from a customer or back to one, or any
 * other income or expense against a journal account.
 */
export const PAYMENT_KINDS = [
  'CUSTOMER_PAYMENT',
  'CUSTOMER_REFUND',
  'OTHER_IN',
  'OTHER_OUT',
] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

export const PAYMENT_KIND_DIRECTION: Readonly<Record<PaymentKind, PaymentDirection>> = {
  CUSTOMER_PAYMENT: 'IN',
  CUSTOMER_REFUND: 'OUT',
  OTHER_IN: 'IN',
  OTHER_OUT: 'OUT',
};

export const PAYMENT_STATUSES = ['POSTED', 'VOID'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const MONEY_ACCOUNT_KINDS = ['CASH', 'BANK'] as const;
export type MoneyAccountKind = (typeof MONEY_ACCOUNT_KINDS)[number];

export const GL_ACCOUNT_KINDS = ACCOUNT_KINDS;
export type GlAccountKind = AccountKind;

/** Which account an automatic entry hits (ADR-0060 #7); at most one account holds a role. */
export const GL_ROLES = CHART_ROLES;
export type GlRole = ChartRole;

export const JOURNAL_SOURCES = [
  'AUTO_INVOICE',
  'AUTO_PAYMENT',
  'AUTO_CREDIT_NOTE',
  'AUTO_VOID',
  'MANUAL',
  'OPENING',
  'AUTO_POS_SHIFT',
  // ADR-0350: a supermarket return made at the office.
  'AUTO_POS_RETURN',
] as const;
export type JournalSource = (typeof JOURNAL_SOURCES)[number];

/** The documents a journal entry may come from: the numbered finance documents and a POS shift. */
export const JOURNAL_SOURCE_DOC_TYPES = [...FINANCE_DOC_KINDS, 'POS_SHIFT', 'POS_RETURN'] as const;
export type JournalSourceDocType = (typeof JOURNAL_SOURCE_DOC_TYPES)[number];

export const AR_ENTRY_KINDS = [
  'INVOICE',
  'PAYMENT',
  'CREDIT_NOTE',
  'REFUND',
  'ADJUSTMENT',
  'OPENING',
  'VOID',
  /** Damage charged to the customer at the sale price (ADR-0117 #3). */
  'CHARGE',
] as const;
export type ArEntryKind = (typeof AR_ENTRY_KINDS)[number];

/**
 * A line of a supplier's payables (F3, ADR-0091): a receipt's bill, a re-costing's difference, a
 * supplier return, a manual entry (a payment, a service bill), a reversal.
 */
export const PAYABLE_ENTRY_KINDS = ['BILL', 'RECOST', 'RETURN', 'MANUAL', 'VOID'] as const;
export type PayableEntryKind = (typeof PAYABLE_ENTRY_KINDS)[number];

/** Where a payable line's document opens: the goods receipt, the goods issue, the journal entry. */
export const PAYABLE_DOC_KINDS = ['RECEIPT', 'ISSUE', 'JOURNAL'] as const;
export type PayableDocKind = (typeof PAYABLE_DOC_KINDS)[number];

/**
 * What settled an invoice: a voucher, a credit note, the accountant's allocation (F2, ADR-0090) or
 * the discount of a waived VAT receipt (ADR-0240).
 */
export const ALLOCATION_SOURCES = ['PAYMENT', 'CREDIT_NOTE', 'ALLOCATION', 'VAT_WAIVER'] as const;
export type AllocationSource = (typeof ALLOCATION_SOURCES)[number];

/**
 * «НӨАТ хасуулах» (ADR-0240): a customer who takes no VAT receipt for a sale has the receivable
 * reduced by a percent of that sale instead. A waiver is POSTED until it is taken back (REVERSED);
 * an invoice carries at most one POSTED waiver.
 */
export const VAT_WAIVER_STATUSES = ['POSTED', 'REVERSED'] as const;
export type VatWaiverStatus = (typeof VAT_WAIVER_STATUSES)[number];

/** The longest «Гүйлгээний утга» of a waiver: the entry's description carries its number too. */
export const VAT_WAIVER_DESCRIPTION_MAX = 120;

/** The percent a waiver takes until «Санхүү → Тохиргоо» says otherwise (owner, 2026-11-23). */
export const VAT_WAIVER_DEFAULT_PCT = '2.00';

/**
 * Why an invoice cannot be waived now: it is void, it is waived already, its credit notes took
 * everything back (or the discount rounds to nothing), or the customer already holds a company
 * (B2B) e-Barimt receipt for it.
 */
export const VAT_WAIVER_BLOCKS = ['VOID', 'VAT_WAIVED', 'NOTHING_LEFT', 'B2B_RECEIPT'] as const;
export type VatWaiverBlock = (typeof VAT_WAIVER_BLOCKS)[number];

/** A company receipt in one of these states counts as taken (or possibly taken) by the customer. */
export const VAT_WAIVER_BLOCKING_RECEIPT_STATUSES = [
  'PENDING',
  'SENDING',
  'CONFIRMED',
  'INDETERMINATE',
] as const;

/** A waiver's percent: above 0, at most 100, two decimals. */
export function isVatWaiverPct(value: DecimalInput): boolean {
  let pct: Decimal;
  try {
    pct = new Decimal(value);
  } catch {
    return false;
  }
  return pct.isFinite() && pct.gt(0) && pct.lte(100) && pct.decimalPlaces() <= 2;
}

/**
 * What a waiver is taken from and how much it takes (ADR-0240 #1): the invoice's total, VAT
 * included, less what its credit notes took back, times the percent, two decimals HALF_UP.
 */
export function vatWaiverAmount(
  invoiceTotal: DecimalInput,
  creditedTotal: DecimalInput,
  pct: DecimalInput,
): { base: Decimal; amount: Decimal } {
  const net = new Decimal(invoiceTotal).minus(creditedTotal);
  const base = net.gt(0) ? toMoney(net) : new Decimal(0);
  return { base, amount: toMoney(base.times(pct).div(100)) };
}

export const FINANCE_LIMITS = {
  maxDescription: 300,
  maxReason: 500,
  maxReference: 60,
  maxCode: 16,
  maxName: 120,
  maxJournalLines: 100,
  maxAllocations: 100,
  maxCreditNoteLines: 200,
} as const;

/** How a rep took a store's money (ADR-0183): in hand, or a transfer the store showed. */
export const COLLECTION_METHODS = ['CASH', 'TRANSFER'] as const;
export type CollectionMethod = (typeof COLLECTION_METHODS)[number];

/** A rep's report waits for the accountant, who records it as a voucher or refuses it. */
export const COLLECTION_STATUSES = ['PENDING', 'RECORDED', 'REJECTED'] as const;
export type CollectionStatus = (typeof COLLECTION_STATUSES)[number];

export const COLLECTION_NOTE_MAX = 500;

/**
 * «Банкны хуулга хаах» (ADR-0169): a bank statement's line is an ordinary one, a bank fee or a card
 * settlement; the last two are filled from the settings and stay locked on the line.
 */
export const BANK_LINE_KINDS = ['NORMAL', 'FEE', 'SETTLEMENT'] as const;
export type BankLineKind = (typeof BANK_LINE_KINDS)[number];

/** «Хаах», «Үүсгэх», «Хаах Үүсгэх» of a statement line. */
export const BANK_LINE_ACTIONS = ['CLOSE', 'CREATE', 'CLOSE_CREATE'] as const;
export type BankLineAction = (typeof BANK_LINE_ACTIONS)[number];

/** The Erkhet file a money-out line goes to: «Харилцах» or «Касс». */
export const BANK_EXPORT_TYPES = ['BANK', 'CASH'] as const;
export type BankExportType = (typeof BANK_EXPORT_TYPES)[number];

/** The three Erkhet import files a statement makes (ADR-0169 #6). */
export const BANK_EXPORT_FILES = ['RECEIVABLE', 'CASH', 'BANK'] as const;
export type BankExportFile = (typeof BANK_EXPORT_FILES)[number];

/** What a line still lacks before it can be written to the books. */
export const BANK_LINE_MISSING = ['party', 'account', 'description', 'action', 'export'] as const;
export type BankLineMissing = (typeof BANK_LINE_MISSING)[number];

export const BANK_STATEMENT_LIMITS = {
  /** Lines of one uploaded statement. */
  maxLines: 5000,
  maxDescription: FINANCE_LIMITS.maxDescription,
  /** Lines one bulk edit or one posting names. */
  maxBatch: 1000,
  maxPartyCode: 30,
  /** Accounts offered first in «Харьц. данс». */
  maxCounterAccounts: 50,
} as const;

/**
 * Whether «Гүйлгээ засах» takes an entry (ADR-0323): `YES`, or why not. `SOURCE`: it came from a
 * document (a sale, a voucher, a till shift, a receipt, the opening, Erkhet's copy) and is corrected
 * there; `BANK_STATEMENT`: a bank statement's line wrote it and corrects it; `REVERSED`: it is
 * already taken back; `REVERSAL`: it takes another entry back.
 */
export const JOURNAL_CORRECTABLE = [
  'YES',
  'SOURCE',
  'BANK_STATEMENT',
  'REVERSED',
  'REVERSAL',
] as const;
export type JournalCorrectable = (typeof JOURNAL_CORRECTABLE)[number];

/** Days past due an open invoice is: not due yet, 1–30, 31–60, 61–90, over 90 (ADR-0060 #4). */
export const AGING_BUCKETS = ['NOT_DUE', 'D1_30', 'D31_60', 'D61_90', 'D90_PLUS'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** Whole days from `from` to `to`, both `YYYY-MM-DD`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  const at = (iso: string) =>
    Date.UTC(
      Number.parseInt(iso.slice(0, 4), 10),
      Number.parseInt(iso.slice(5, 7), 10) - 1,
      Number.parseInt(iso.slice(8, 10), 10),
    );
  return Math.round((at(to) - at(from)) / 86_400_000);
}

export function agingBucketOf(dueDate: string, today: string): AgingBucket {
  const late = daysBetween(dueDate, today);
  if (late <= 0) return 'NOT_DUE';
  if (late <= 30) return 'D1_30';
  if (late <= 60) return 'D31_60';
  if (late <= 90) return 'D61_90';
  return 'D90_PLUS';
}

/** A part of an order line as it was frozen at the submit (ADR-0048 #4). */
export interface FrozenPart {
  productUnitId: number;
  uomName: string;
  basis: string;
  /** In the unit. */
  qty: DecimalInput;
  factorSnapshot: DecimalInput;
  qtyBase: DecimalInput;
  listPrice: DecimalInput;
  unitPrice: DecimalInput;
  discountAmount: DecimalInput;
}

/** A line of an invoice: a part of the delivered quantity at the frozen prices. */
export interface InvoicePart {
  productUnitId: number;
  uomName: string;
  basis: string;
  qty: Decimal;
  factorSnapshot: Decimal;
  qtyBase: Decimal;
  listPrice: Decimal;
  unitPrice: Decimal;
  subtotal: Decimal;
  discountAmount: Decimal;
  total: Decimal;
}

/**
 * The invoice lines of a delivered quantity (ADR-0060 #3): the frozen parts are filled in order,
 * packs first; a remainder no loose part covers is priced per base unit from the smallest pack
 * (its unit price over its factor, whole MNT); every part's discount follows its quantity.
 */
export function invoicePartsFor(
  deliveredBase: DecimalInput,
  parts: readonly FrozenPart[],
  base: { productUnitId: number; uomName: string },
): InvoicePart[] {
  const sorted = [...parts]
    .map((part, index) => ({ part, index, factor: new Decimal(part.factorSnapshot) }))
    .filter((entry) => entry.factor.gt(0))
    .sort((a, b) => b.factor.comparedTo(a.factor) || a.index - b.index);
  let remaining = new Decimal(deliveredBase);
  const result: InvoicePart[] = [];
  for (const { part, factor } of sorted) {
    if (remaining.lte(0)) break;
    const capacity = new Decimal(part.qty);
    const fits = factor.eq(1) ? remaining : remaining.div(factor).floor();
    const units = Decimal.min(fits, capacity);
    if (units.lte(0)) continue;
    const unitPrice = new Decimal(part.unitPrice);
    const subtotal = toWholeMnt(unitPrice.times(units));
    const frozenDiscount = new Decimal(part.discountAmount);
    const discountAmount = units.eq(capacity)
      ? frozenDiscount
      : toWholeMnt(frozenDiscount.times(units).div(capacity));
    result.push({
      productUnitId: part.productUnitId,
      uomName: part.uomName,
      basis: part.basis,
      qty: units,
      factorSnapshot: factor,
      qtyBase: units.times(factor),
      listPrice: new Decimal(part.listPrice),
      unitPrice,
      subtotal,
      discountAmount,
      total: subtotal.minus(discountAmount),
    });
    remaining = remaining.minus(units.times(factor));
  }
  const reference = sorted.at(-1);
  if (remaining.gt(0) && reference) {
    const { part, factor } = reference;
    const unitPrice = toWholeMnt(new Decimal(part.unitPrice).div(factor));
    const subtotal = toWholeMnt(unitPrice.times(remaining));
    const qtyBase = new Decimal(part.qtyBase);
    const discountAmount = qtyBase.gt(0)
      ? toWholeMnt(new Decimal(part.discountAmount).times(remaining).div(qtyBase))
      : new Decimal(0);
    result.push({
      productUnitId: base.productUnitId,
      uomName: base.uomName,
      basis: part.basis,
      qty: remaining,
      factorSnapshot: new Decimal(1),
      qtyBase: remaining,
      listPrice: toWholeMnt(new Decimal(part.listPrice).div(factor)),
      unitPrice,
      subtotal,
      discountAmount,
      total: subtotal.minus(discountAmount),
    });
  }
  return result;
}

export interface OpenInvoice {
  id: number;
  dueDate: string;
  openAmount: DecimalInput;
}

export interface Allocation {
  invoiceId: number;
  amount: Decimal;
}

/** Oldest due first (ADR-0060 #5); what is left over is not allocated. */
export function allocateFifo(amount: DecimalInput, invoices: readonly OpenInvoice[]): Allocation[] {
  let remaining = new Decimal(amount);
  const result: Allocation[] = [];
  const sorted = [...invoices].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id);
  for (const invoice of sorted) {
    if (remaining.lte(0)) break;
    const open = new Decimal(invoice.openAmount);
    if (open.lte(0)) continue;
    const taken = Decimal.min(open, remaining);
    result.push({ invoiceId: invoice.id, amount: taken });
    remaining = remaining.minus(taken);
  }
  return result;
}

/** The default chart of accounts the migration seeds (ADR-0060 #7), in Erkhet's numbering style. */
export const DEFAULT_GL_ACCOUNTS: readonly {
  code: string;
  kind: GlAccountKind;
  role: GlRole | null;
}[] = CHART_TEMPLATE;

export {
  isSettlementGroup,
  SETTLEMENT_GROUPS,
  type SettlementGroup,
  type SettlementPeriod,
  settlementDueDate,
  settlementPeriodOf,
  type SettlementSummary,
  settlementSummary,
} from './settlement';

/**
 * What an account is on the screen (ADR-0149): Erkhet's «Журнал». The accounting kind stays beneath
 * it, worked out from the code, because the statements and the year close read it.
 */
export const ACCOUNT_JOURNALS = [
  'GENERAL',
  'CASH',
  'BANK',
  'MONEY',
  'RECEIVABLE_PAYABLE',
  'VAT',
  'INVENTORY',
  'FIXED_ASSET',
] as const;
export type AccountJournal = (typeof ACCOUNT_JOURNALS)[number];

/** Erkhet's currencies, in its order; an account names one, the ledger itself stays in MNT. */
export const ACCOUNT_CURRENCIES = [
  'MNT',
  'USD',
  'EUR',
  'CNY',
  'RUB',
  'JPY',
  'GBP',
  'CHF',
  'KRW',
  'HKD',
  'AUD',
  'CAD',
  'SGD',
  'SEK',
  'BGN',
  'HUF',
  'EGP',
  'INR',
  'KZT',
  'KPW',
  'CZK',
  'TWD',
  'THB',
  'IDR',
  'MYR',
  'AED',
  'KWD',
  'NZD',
  'DKK',
  'PLN',
  'UAH',
  'NOK',
  'NPR',
  'TRY',
  'ZAR',
] as const;
export type AccountCurrency = (typeof ACCOUNT_CURRENCIES)[number];

/** The accounting kind a chart code falls in, by its first digits (ADR-0149); null: not a number. */
export function accountKindOfCode(code: string): GlAccountKind | null {
  if (/^[12]/.test(code)) return 'ASSET';
  if (code.startsWith('3')) return 'LIABILITY';
  if (code.startsWith('4') || code.startsWith('92')) return 'EQUITY';
  if (/^5/.test(code)) return 'INCOME';
  if (/^[6-9]/.test(code)) return 'EXPENSE';
  return null;
}

export {
  BALANCE_ROWS,
  balanceDifference,
  buildStatement,
  defaultRowOf,
  INCOME_ROWS,
  linkableRows,
  STATEMENT_KINDS,
  STATEMENT_ROWS,
  type StatementAccount,
  type StatementAccountKind,
  type StatementKind,
  statementOfKind,
  type StatementRow,
  type StatementRowAccount,
  type StatementRowSpec,
} from './statements';

// «Агуулахын буцаалт»: a wholesale customer's goods back against their sale (ADR-0351).
export * from './customer-returns';
