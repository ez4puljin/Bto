import { addMonths, businessDate, businessMonthStart } from '../time';
import { Decimal, type DecimalInput, isDecimal, toMoney } from '../money';

/** The e-Barimt receipt a sale gets: a citizen's with a lottery, or a company's with its TIN. */
export const RECEIPT_TYPES = ['B2C', 'B2B'] as const;
export type ReceiptType = (typeof RECEIPT_TYPES)[number];

/**
 * A receipt's state (architecture §5.9); NONE until a receipt is issued (ADR-0065), which the
 * central modules only record.
 */
export const EBARIMT_STATUSES = [
  'NONE',
  'PENDING',
  'CONFIRMED',
  'INDETERMINATE',
  'ERROR',
  'CANCELLED',
  'UNCONFIRMED_RETURN',
] as const;
export type EbarimtStatus = (typeof EBARIMT_STATUSES)[number];

/**
 * The PosAPI payment codes the systems use (SPEC §6.11 #6); Σ payments = the receipt's total.
 * PosAPI's `BANK_TRANSFER_QPAY` is not used: the till's QPay (ADR-0290) goes as BANK_TRANSFER
 * (TODO-VERIFY with the accountant whether the tax office wants BANK_TRANSFER_QPAY).
 */
export const EBARIMT_PAYMENT_CODES = ['CASH', 'PAYMENT_CARD', 'BANK_TRANSFER'] as const;
export type EbarimtPaymentCode = (typeof EBARIMT_PAYMENT_CODES)[number];

/**
 * The code a partner voucher's part of a till sale is sent under (ADR-0110). TODO-VERIFY with the
 * accountant and ITC: PosAPI has no voucher code we know of, so it goes as cash until then.
 */
export const VOUCHER_PAYMENT_CODE: EbarimtPaymentCode = 'CASH';

/**
 * The code a bonus card's points part was sent under (ADR-0112). Since ADR-0284 (owner 2026-12-04)
 * the points are taken off the receipt instead and this code is no longer used by the till.
 */
export const LOYALTY_PAYMENT_CODE: EbarimtPaymentCode = 'CASH';

/**
 * PosAPI 3.0's tax types, one sub-receipt each; the catalog's `vat_type` values are the same
 * words. VAT_FREE and VAT_ZERO items name their `taxProductCode`.
 */
export const EBARIMT_TAX_TYPES = ['VAT_ABLE', 'VAT_FREE', 'VAT_ZERO', 'NO_VAT'] as const;
export type EbarimtTaxType = (typeof EBARIMT_TAX_TYPES)[number];

export const POSAPI_RECEIPT_TYPES = { B2C: 'B2C_RECEIPT', B2B: 'B2B_RECEIPT' } as const;
export type PosapiReceiptType =
  (typeof POSAPI_RECEIPT_TYPES)[ReceiptType] | 'B2C_INVOICE' | 'B2B_INVOICE';

/** What PosAPI answers to `POST /rest/receipt`: `SUCCESS` with the ДДТД, or `ERROR` / `PAYMENT`. */
export const POSAPI_RESULT_STATUSES = ['SUCCESS', 'ERROR', 'PAYMENT'] as const;
export type PosapiResultStatus = (typeof POSAPI_RESULT_STATUSES)[number];

/** A ДДТД: PosAPI's receipt id (33 digits in 3.0), kept as text; a typed one is checked by shape. */
export const DDTD_PATTERN = /^[0-9]{20,40}$/;
/** PosAPI's `date`, kept verbatim (`yyyy-MM-dd HH:mm:ss`, Ulaanbaatar time; architecture M12). */
export const POSAPI_DATE_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
/** A district (сум, дүүрэг) code and a product classification code as PosAPI takes them. */
export const DISTRICT_CODE_PATTERN = /^[0-9]{4}$/;
export const CLASSIFICATION_CODE_PATTERN = /^[0-9]{7}$/;
export const TAX_PRODUCT_CODE_PATTERN = /^[0-9]{3}$/;

/** One sold line as the receipt shows it: tax-inclusive money after the line's discount. */
export interface EbarimtLineInput {
  name: string;
  barCode: string | null;
  barCodeType: 'GS1' | 'ISBN' | 'UNDEFINED';
  classificationCode: string;
  taxType: EbarimtTaxType;
  taxProductCode: string | null;
  measureUnit: string;
  qty: DecimalInput;
  /** What the line comes to, VAT and city tax included, after its discount. */
  total: DecimalInput;
  vat: DecimalInput;
  cityTax: DecimalInput;
}

export interface PosapiCardData {
  terminalID: string;
  rrn: string;
  maskedCardNumber: string;
  easy: true;
}

/** Whitelist the three fields from a claimed approval. A raw PAN must never leave the terminal. */
export function approvedCardData(charge: {
  terminalId: string | null;
  rrn: string | null;
  maskedPan: string | null;
}): PosapiCardData | undefined {
  const { terminalId, rrn, maskedPan } = charge;
  if (
    !terminalId ||
    !rrn ||
    !maskedPan ||
    !/^[a-zA-Z0-9-]{1,16}$/.test(terminalId) ||
    !/^[a-zA-Z0-9]{1,12}$/.test(rrn) ||
    !/^\d{0,8}[Xx*]{4,}\d{4}$/.test(maskedPan)
  )
    return undefined;
  return { terminalID: terminalId, rrn, maskedCardNumber: maskedPan, easy: true };
}

export interface EbarimtReceiptInput {
  type: ReceiptType;
  merchantTin: string;
  districtCode: string;
  /** The merchant's branch number at PosAPI (digits, e.g. "01"); PosAPI refuses a receipt without it. */
  branchNo: string | null;
  /** The PosAPI's own number (`posNo` of `/rest/info`). */
  posNo: string | null;
  /** B2B: the buyer's TIN; B2C: null. */
  customerTin: string | null;
  /** B2C: a citizen's 8-digit e-Barimt number when known. */
  consumerNo: string | null;
  /** The ДДТД this receipt replaces (a correction or a partial return). */
  inactiveId: string | null;
  /** Unpaid invoice, or a paid receipt (optionally settling an earlier invoice). */
  documentKind?: 'INVOICE' | 'RECEIPT';
  invoiceId?: string | null;
  /** Previous reporting month only. Does not change the sale or posting date. */
  reportMonth?: string | null;
  lines: readonly EbarimtLineInput[];
  payments: readonly { code: EbarimtPaymentCode; amount: DecimalInput; data?: PosapiCardData }[];
}

export interface PosapiItem {
  name: string;
  /** Empty when the unit has no barcode (PosAPI refuses null). */
  barCode: string;
  barCodeType: 'GS1' | 'ISBN' | 'UNDEFINED';
  classificationCode: string;
  taxProductCode: string | null;
  measureUnit: string;
  qty: Decimal;
  unitPrice: Decimal;
  totalVAT: Decimal;
  totalCityTax: Decimal;
  totalAmount: Decimal;
}

export interface PosapiSubReceipt {
  totalAmount: Decimal;
  taxType: EbarimtTaxType;
  merchantTin: string;
  customerTin: string | null;
  totalVAT: Decimal;
  totalCityTax: Decimal;
  items: PosapiItem[];
}

/** The body of `POST /rest/receipt` (PosAPI 3.0); money as `Decimal`, written by `posapiJson`. */
export interface PosapiReceiptRequest {
  totalAmount: Decimal;
  totalVAT: Decimal;
  totalCityTax: Decimal;
  districtCode: string;
  merchantTin: string;
  branchNo?: string;
  posNo?: string;
  customerTin: string | null;
  consumerNo: string | null;
  type: PosapiReceiptType;
  inactiveId: string | null;
  reportMonth: string | null;
  invoiceId: string | null;
  receipts: PosapiSubReceipt[];
  payments: {
    code: EbarimtPaymentCode;
    status: 'PAID';
    paidAmount: Decimal;
    data?: PosapiCardData;
  }[];
}

export const EBARIMT_BUILD_ERRORS = [
  'REPORT_MONTH_INVALID',
  'INVOICE_INVALID',
  'NO_LINES',
  'TAX_PRODUCT_CODE_MISSING',
  'CLASSIFICATION_CODE_INVALID',
  'DISTRICT_CODE_INVALID',
  'CUSTOMER_TIN_INVALID',
  'PAYMENTS_MISMATCH',
] as const;
export type EbarimtBuildErrorCode = (typeof EBARIMT_BUILD_ERRORS)[number];

/** Why a receipt cannot be built; the caller records it and never sends the receipt. */
export class EbarimtBuildError extends Error {
  readonly code: EbarimtBuildErrorCode;

  constructor(code: EbarimtBuildErrorCode, message: string) {
    super(message);
    this.name = 'EbarimtBuildError';
    this.code = code;
  }
}

// ADR-0017: the first seven business dates of the month, in Ulaanbaatar.
export function previousReportMonth(at = new Date()): string | null {
  return businessDate(at).slice(-2) <= '07' ? addMonths(businessMonthStart(at), -1) : null;
}

const B2B_TIN = /^[0-9]{11,14}$/;

/**
 * The PosAPI 3.0 receipt of a sale (architecture §5.9, ADR-0065): one sub-receipt per tax type in
 * the order of `EBARIMT_TAX_TYPES`, items tax-inclusive, the header the sum of the sub-receipts and
 * the payments the same sum. No `billIdSuffix`: PosAPI numbers the receipt itself.
 */
export function buildPosapiReceipt(
  input: EbarimtReceiptInput,
  issuedAt = new Date(),
): PosapiReceiptRequest {
  const invoice = input.documentKind === 'INVOICE';
  const invoiceId = input.invoiceId ?? null;
  const reportMonth = input.reportMonth ?? null;
  if (
    (invoice && (invoiceId !== null || input.payments.length > 0)) ||
    (invoiceId !== null && (!DDTD_PATTERN.test(invoiceId) || invoiceId === input.inactiveId))
  ) {
    throw new EbarimtBuildError(
      'INVOICE_INVALID',
      'an unpaid invoice and its settlement must be separate',
    );
  }
  if (reportMonth !== null) {
    const previous = previousReportMonth(issuedAt);
    if (invoice || input.type !== 'B2B' || reportMonth !== previous) {
      throw new EbarimtBuildError(
        'REPORT_MONTH_INVALID',
        'only B2B receipts can report the preceding month',
      );
    }
  }
  if (input.lines.length === 0) throw new EbarimtBuildError('NO_LINES', 'a receipt needs lines');
  if (!DISTRICT_CODE_PATTERN.test(input.districtCode)) {
    throw new EbarimtBuildError('DISTRICT_CODE_INVALID', 'the district code is 4 digits');
  }
  const customerTin = input.type === 'B2B' ? input.customerTin : null;
  if (input.type === 'B2B' && !B2B_TIN.test(customerTin ?? '')) {
    throw new EbarimtBuildError('CUSTOMER_TIN_INVALID', 'a B2B receipt needs the buyer’s TIN');
  }
  const receipts: PosapiSubReceipt[] = [];
  for (const taxType of EBARIMT_TAX_TYPES) {
    const lines = input.lines.filter((line) => line.taxType === taxType);
    if (lines.length === 0) continue;
    const items = lines.map((line): PosapiItem => {
      if (!CLASSIFICATION_CODE_PATTERN.test(line.classificationCode)) {
        throw new EbarimtBuildError(
          'CLASSIFICATION_CODE_INVALID',
          `«${line.name}» has no 7-digit classification code`,
        );
      }
      const exempt = taxType === 'VAT_FREE' || taxType === 'VAT_ZERO';
      if (exempt && !TAX_PRODUCT_CODE_PATTERN.test(line.taxProductCode ?? '')) {
        throw new EbarimtBuildError(
          'TAX_PRODUCT_CODE_MISSING',
          `«${line.name}» is ${taxType} without a tax product code`,
        );
      }
      const qty = new Decimal(line.qty);
      const total = toMoney(line.total);
      return {
        name: line.name,
        barCode: line.barCode ?? '',
        barCodeType: line.barCode ? line.barCodeType : 'UNDEFINED',
        classificationCode: line.classificationCode,
        taxProductCode: exempt ? line.taxProductCode : null,
        measureUnit: line.measureUnit || 'ш',
        qty,
        unitPrice: toMoney(total.div(qty)),
        totalVAT: toMoney(line.vat),
        totalCityTax: toMoney(line.cityTax),
        totalAmount: total,
      };
    });
    const itemsVat = sum(items.map((item) => item.totalVAT));
    receipts.push({
      totalAmount: sum(items.map((item) => item.totalAmount)),
      taxType,
      merchantTin: input.merchantTin,
      customerTin,
      totalVAT: taxType === 'VAT_ABLE' ? subReceiptVat(items, itemsVat) : itemsVat,
      totalCityTax: sum(items.map((item) => item.totalCityTax)),
      items,
    });
  }
  const totalAmount = sum(receipts.map((receipt) => receipt.totalAmount));
  const payments = input.payments
    .map((payment) => ({
      code: payment.code,
      status: 'PAID' as const,
      paidAmount: toMoney(payment.amount),
      ...(payment.code === 'PAYMENT_CARD' &&
      payment.data?.easy &&
      input.type === 'B2C' &&
      !input.inactiveId &&
      !input.consumerNo
        ? {
            data: approvedCardData({
              terminalId: payment.data.terminalID,
              rrn: payment.data.rrn,
              maskedPan: payment.data.maskedCardNumber,
            }),
          }
        : {}),
    }))
    .filter((payment) => payment.paidAmount.gt(0));
  if (!invoice && !sum(payments.map((payment) => payment.paidAmount)).eq(totalAmount)) {
    throw new EbarimtBuildError('PAYMENTS_MISMATCH', 'the payments must make the receipt’s total');
  }
  return {
    totalAmount,
    totalVAT: sum(receipts.map((receipt) => receipt.totalVAT)),
    totalCityTax: sum(receipts.map((receipt) => receipt.totalCityTax)),
    districtCode: input.districtCode,
    merchantTin: input.merchantTin,
    ...(input.branchNo ? { branchNo: input.branchNo } : {}),
    ...(input.posNo ? { posNo: input.posNo } : {}),
    customerTin,
    consumerNo: input.type === 'B2C' ? input.consumerNo : null,
    type: invoice
      ? input.type === 'B2B'
        ? 'B2B_INVOICE'
        : 'B2C_INVOICE'
      : POSAPI_RECEIPT_TYPES[input.type],
    inactiveId: input.inactiveId,
    reportMonth,
    invoiceId,
    receipts,
    payments,
  };
}

/**
 * PosAPI checks a VAT_ABLE sub-receipt's VAT against its own figure from the sub-receipt's total
 * (2026-12-07 on the real PosAPI 3.2: «дэд баримтын НӨАТ-г 10%-р тооцоолоогүй байна. Шалгуур дүн:
 * 18314.55» for lines whose rounded VATs summed to 18314.54) and refuses a cent apart; it checks
 * each item's VAT against the item's own total as well, so the items keep theirs. The sub-receipt
 * says the VAT of its total, at the rate its own lines carry (never a rate written here); a
 * difference larger than rounding (a cent a line) leaves the lines' sum as it was.
 */
function subReceiptVat(items: readonly PosapiItem[], vat: Decimal): Decimal {
  const total = sum(items.map((item) => item.totalAmount));
  const cityTax = sum(items.map((item) => item.totalCityTax));
  const net = total.minus(vat).minus(cityTax);
  if (!vat.gt(0) || !net.gt(0)) return vat;
  const vatRate = vat.times(100).div(net).toDecimalPlaces(0);
  const cityRate = cityTax.times(100).div(net).toDecimalPlaces(0);
  const expected = toMoney(total.times(vatRate).div(new Decimal(100).plus(vatRate).plus(cityRate)));
  const difference = expected.minus(vat).abs();
  return difference.gt(new Decimal('0.01').times(items.length)) ? vat : expected;
}

function sum(values: readonly Decimal[]): Decimal {
  return values.reduce((total, value) => total.plus(value), new Decimal(0));
}

const DECIMAL_MARK = '\u0000dec:';
const DECIMAL_LITERAL = /"\\u0000dec:(-?[0-9]+(?:\.[0-9]+)?)"/g;

/**
 * JSON for PosAPI: every `Decimal` as a plain number literal with its own digits, so money never
 * passes through a float on the way out. (`toJSON` runs before a replacer, so the holder is read.)
 */
export function posapiJson(value: unknown): string {
  return JSON.stringify(
    value,
    function (this: Record<string, unknown>, key: string, item: unknown) {
      const raw = this[key];
      return isDecimal(raw) ? `${DECIMAL_MARK}${raw.toFixed()}` : item;
    },
  ).replace(DECIMAL_LITERAL, '$1');
}

/**
 * PosAPI's refusal of an item's barcode (2026-12-08, К1: «'Хөц Будаа 1 кг' бүтээгдэхүүний barCode
 * GS1 нөхцөлийг хангасангүй»): PosAPI checks a GS1 (or ISBN) barcode against its own rules, which
 * a valid GTIN does not always meet. A refusal makes no receipt, so the same receipt goes again.
 */
export function isBarcodeRefusal(message: string): boolean {
  return /bar\s*code/i.test(message);
}

/** The item names PosAPI quotes in a refusal ('…' or «…»). */
function quotedNames(message: string): Set<string> {
  const names = new Set<string>();
  for (const match of message.matchAll(/['‘’"«]([^'‘’"«»]+)['‘’"»]/g)) {
    const name = match[1]?.trim();
    if (name) names.add(name);
  }
  return names;
}

/**
 * The same receipt with the barcodes PosAPI refused relaxed (owner 2026-12-08: the GS1 refusal must
 * never stop a receipt again): first every GS1 or ISBN barcode goes as UNDEFINED (the code is kept);
 * when none is typed any more, the refused items' barcodes go empty, as for a unit without one
 * (all of them when PosAPI named none we can find). Null when nothing is left to relax, or when the
 * refusal is not about a barcode. Amounts never change.
 */
export function relaxRefusedBarcodes(
  request: PosapiReceiptRequest,
  message: string,
): PosapiReceiptRequest | null {
  if (!isBarcodeRefusal(message)) return null;
  const items = request.receipts.flatMap((receipt) => receipt.items);
  const typed = items.some((item) => item.barCodeType !== 'UNDEFINED');
  const names = quotedNames(message);
  const named = items.some((item) => names.has(item.name.trim()));
  const relax = (item: PosapiItem): PosapiItem => {
    if (typed)
      return item.barCodeType === 'UNDEFINED' ? item : { ...item, barCodeType: 'UNDEFINED' };
    if (!item.barCode || (named && !names.has(item.name.trim()))) return item;
    return { ...item, barCode: '', barCodeType: 'UNDEFINED' };
  };
  const changed = items.some((item) => relax(item) !== item);
  if (!changed) return null;
  return {
    ...request,
    receipts: request.receipts.map((receipt) => ({ ...receipt, items: receipt.items.map(relax) })),
  };
}

/** The barcodes of the items a barcode refusal names (all typed ones when it names none we have). */
export function refusedBarcodes(request: PosapiReceiptRequest, message: string): string[] {
  if (!isBarcodeRefusal(message)) return [];
  const items = request.receipts.flatMap((receipt) => receipt.items).filter((item) => item.barCode);
  const names = quotedNames(message);
  const named = items.filter((item) => names.has(item.name.trim()));
  const chosen =
    named.length > 0 ? named : items.filter((item) => item.barCodeType !== 'UNDEFINED');
  return [...new Set(chosen.map((item) => item.barCode))];
}

/**
 * The same receipt without its card details, or null when it carries none. PosAPI makes no receipt
 * when it refuses one, and the details are optional: they must never keep a buyer from a receipt.
 */
export function withoutCardData(request: PosapiReceiptRequest): PosapiReceiptRequest | null {
  if (!request.payments.some((payment) => payment.data)) return null;
  return {
    ...request,
    payments: request.payments.map(({ code, status, paidAmount }) => ({
      code,
      status,
      paidAmount,
    })),
  };
}
