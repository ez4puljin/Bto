/** `fetch` as the QPay client uses it; tests pass a fake server's or a scripted one, never QPay. */
export type QpayFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The merchant's QPay account (ADR-0290); from the environment only. */
export interface QpayConfig {
  /** https://merchant.qpay.mn, or the sandbox https://merchant-sandbox.qpay.mn. */
  baseUrl: string;
  clientId: string;
  /** A secret like JWT_SECRET: only in the Basic header of a token request, never logged. */
  clientSecret: string;
  /** The invoice code QPay gave the merchant. */
  invoiceCode: string;
  /** The public https base QPay calls back on (the api's `/api/v1/...` follows it). */
  callbackBaseUrl: string;
}

export type QpayErrorCode =
  | 'NOT_CONFIGURED'
  /** No answer in time, the network, or QPay's own failure (5xx). */
  | 'UNAVAILABLE'
  /** QPay refused the merchant's id and secret. */
  | 'AUTH_FAILED'
  /** QPay refused the request (4xx). */
  | 'REJECTED'
  /** An answer in a shape Bto does not know. */
  | 'BAD_ANSWER';

/**
 * A refused or failed exchange with QPay. It carries a code and an HTTP status only: never a body,
 * the secret or a token.
 */
export class QpayError extends Error {
  constructor(
    readonly code: QpayErrorCode,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'QpayError';
  }
}

/** One of QPay's links to a bank's app for an invoice. */
export interface QpayDeepLink {
  name: string;
  link: string;
  logo: string | null;
}

/** `POST /v2/invoice`, the part Bto keeps (the QR picture is dropped: the till draws `qrText`). */
export interface QpayInvoiceCreated {
  invoiceId: string;
  qrText: string;
  shortUrl: string | null;
  urls: QpayDeepLink[];
}

export const QPAY_PAYMENT_STATUSES = ['NEW', 'FAILED', 'PAID', 'PARTIAL', 'REFUNDED'] as const;
export type QpayPaymentStatus = (typeof QPAY_PAYMENT_STATUSES)[number];

/** One payment row of `POST /v2/payment/check`; amounts as decimal strings (2 places). */
export interface QpayPaymentRow {
  paymentId: string;
  /** One of `QPAY_PAYMENT_STATUSES` as QPay sends it; only PAID counts as paid. */
  status: string;
  amount: string;
  currency: string | null;
  wallet: string | null;
  type: string | null;
}

export interface QpayPaymentCheck {
  count: number;
  paidAmount: string;
  rows: QpayPaymentRow[];
}

/** What a new invoice says to QPay. */
export interface QpayInvoiceRequest {
  /** Unique per invoice, ASCII letters and digits only. */
  senderInvoiceNo: string;
  /** Decimal string, 2 places. */
  amount: string;
  /** ASCII letters, digits and spaces only. */
  description: string;
  branchCode: string;
  callbackUrl: string;
}
