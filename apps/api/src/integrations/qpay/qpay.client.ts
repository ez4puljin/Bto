import { Decimal } from '@tugeel/shared/money';
import { z } from 'zod';
import {
  type QpayConfig,
  type QpayDeepLink,
  QpayError,
  type QpayFetch,
  type QpayInvoiceCreated,
  type QpayInvoiceRequest,
  type QpayPaymentCheck,
} from './qpay.types';

/** How long each kind of call may take. */
export const QPAY_TIMEOUTS = { token: 10_000, invoice: 15_000, cancel: 10_000, check: 10_000 };
/** A token is used until this long before QPay says it expires. */
export const QPAY_TOKEN_MARGIN_MS = 60_000;
/** QPay's simple invoice names whom it is for; a till's invoice is for whoever scans it. */
const RECEIVER_CODE = 'terminal';
const AMOUNT = /^[0-9]{1,12}(\.[0-9]{1,2})?$/;

const Amount = z.union([z.number(), z.string()]).transform((value, ctx) => {
  const text = String(value).trim();
  if (!/^-?[0-9]+(\.[0-9]+)?$/.test(text)) {
    ctx.addIssue({ code: 'custom', message: 'not an amount' });
    return z.NEVER;
  }
  return new Decimal(text).toFixed(2);
});

const TokenAnswer = z.object({
  access_token: z.string().min(1),
  expires_in: z.number(),
  refresh_token: z.string().min(1).nullish(),
  refresh_expires_in: z.number().nullish(),
});

const InvoiceAnswer = z.object({
  invoice_id: z.string().min(1),
  qr_text: z.string().min(1),
  qPay_shortUrl: z.string().nullish(),
  urls: z
    .array(
      z.object({
        name: z.string().nullish(),
        description: z.string().nullish(),
        logo: z.string().nullish(),
        link: z.string().nullish(),
      }),
    )
    .nullish(),
});

const CheckAnswer = z.object({
  count: z.number().nullish(),
  paid_amount: Amount.nullish(),
  rows: z
    .array(
      z.object({
        payment_id: z.union([z.string(), z.number()]).transform(String),
        payment_status: z.string(),
        payment_amount: Amount,
        payment_currency: z.string().nullish(),
        payment_wallet: z.string().nullish(),
        payment_type: z.string().nullish(),
      }),
    )
    .nullish(),
});

interface Token {
  access: string;
  accessExpiresAt: number;
  refresh: string | null;
  refreshExpiresAt: number;
}

/** By name: the abort reason is a DOMException, which may come from another realm than `Error`. */
function isAbort(error: unknown): boolean {
  const name =
    typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : '';
  return name === 'TimeoutError' || name === 'AbortError';
}

/**
 * QPay Merchant v2 over plain `fetch` (ADR-0290): invoices for the supermarket till, their
 * payment check and their cancelling. QPay asks that tokens are not requested often: the access
 * token is kept in memory until a minute before it expires, then renewed with the refresh token
 * (or a new one asked with the merchant's id and secret); concurrent callers share one request. A
 * 401 on a call drops the token and tries once more. No other retry: the caller decides.
 */
export class QpayClient {
  private token: Token | null = null;
  private pending: Promise<string> | null = null;

  constructor(
    private readonly config: QpayConfig,
    private readonly fetchFn: QpayFetch,
    private readonly now: () => number = () => Date.now(),
    private readonly timeouts: typeof QPAY_TIMEOUTS = QPAY_TIMEOUTS,
  ) {}

  /** `POST /v2/invoice`, the simple invoice. */
  async createInvoice(request: QpayInvoiceRequest): Promise<QpayInvoiceCreated> {
    if (!AMOUNT.test(request.amount)) throw new QpayError('REJECTED', 'not an invoice amount');
    // The amount goes as a JSON number written from its decimal text: never through a float.
    const body = JSON.stringify({
      invoice_code: this.config.invoiceCode,
      sender_invoice_no: request.senderInvoiceNo,
      invoice_receiver_code: RECEIVER_CODE,
      invoice_description: request.description,
      sender_branch_code: request.branchCode,
      amount: '__AMOUNT__',
      callback_url: request.callbackUrl,
    }).replace('"__AMOUNT__"', new Decimal(request.amount).toFixed(2));
    const answer = await this.api(
      'POST',
      '/v2/invoice',
      body,
      this.timeouts.invoice,
      InvoiceAnswer,
    );
    return {
      invoiceId: answer.invoice_id,
      qrText: answer.qr_text,
      shortUrl: answer.qPay_shortUrl ?? null,
      urls: (answer.urls ?? []).flatMap((url): QpayDeepLink[] =>
        url.link ? [{ name: url.name ?? '', link: url.link, logo: url.logo ?? null }] : [],
      ),
    };
  }

  /** `DELETE /v2/invoice/:id`: an unpaid invoice can no longer be paid. */
  async cancelInvoice(invoiceId: string): Promise<void> {
    await this.api(
      'DELETE',
      `/v2/invoice/${encodeURIComponent(invoiceId)}`,
      undefined,
      this.timeouts.cancel,
      z.unknown(),
    );
  }

  /**
   * `POST /v2/payment/check` of one invoice. QPay forbids polling it: only after its callback or
   * on the cashier's button.
   */
  async checkPayment(invoiceId: string): Promise<QpayPaymentCheck> {
    const body = JSON.stringify({
      object_type: 'INVOICE',
      object_id: invoiceId,
      offset: { page_number: 1, page_limit: 100 },
    });
    const answer = await this.api(
      'POST',
      '/v2/payment/check',
      body,
      this.timeouts.check,
      CheckAnswer,
    );
    const rows = (answer.rows ?? []).map((row) => ({
      paymentId: row.payment_id,
      status: row.payment_status,
      amount: row.payment_amount,
      currency: row.payment_currency ?? null,
      wallet: row.payment_wallet ?? null,
      type: row.payment_type ?? null,
    }));
    return { count: answer.count ?? rows.length, paidAmount: answer.paid_amount ?? '0.00', rows };
  }

  private async api<T>(
    method: 'POST' | 'DELETE',
    path: string,
    body: string | undefined,
    timeoutMs: number,
    shape: z.ZodType<T>,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const access = await this.bearer();
      const answer = await this.send(method, path, `Bearer ${access}`, body, timeoutMs);
      if (answer.status === 401 && attempt === 0) {
        if (this.token?.access === access) this.token = null;
        continue;
      }
      return this.read(answer, shape);
    }
  }

  /** The access token in force, renewed or asked anew when it is (nearly) expired. */
  private bearer(): Promise<string> {
    const token = this.token;
    if (token && token.accessExpiresAt - QPAY_TOKEN_MARGIN_MS > this.now()) {
      return Promise.resolve(token.access);
    }
    this.pending ??= this.renew(token).finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async renew(old: Token | null): Promise<string> {
    if (old?.refresh && old.refreshExpiresAt - QPAY_TOKEN_MARGIN_MS > this.now()) {
      try {
        return this.keep(
          await this.tokenCall('/v2/auth/refresh', `Bearer ${old.refresh}`),
          old.refresh,
        );
      } catch (error) {
        if (error instanceof QpayError && error.code === 'UNAVAILABLE') throw error;
        // A refused refresh: ask a new token with the merchant's id and secret.
      }
    }
    const basic = Buffer.from(`${this.config.clientId}:${this.config.clientSecret}`).toString(
      'base64',
    );
    return this.keep(await this.tokenCall('/v2/auth/token', `Basic ${basic}`), null);
  }

  private keep(answer: z.infer<typeof TokenAnswer>, refreshBefore: string | null): string {
    const at = (value: number | null | undefined, fallbackMs: number): number => {
      if (value === null || value === undefined) return this.now() + fallbackMs;
      // QPay answers the moment of expiry in epoch seconds; a small value is seconds from now.
      return value > 1e9 ? value * 1000 : this.now() + value * 1000;
    };
    const refresh = answer.refresh_token ?? refreshBefore;
    this.token = {
      access: answer.access_token,
      accessExpiresAt: at(answer.expires_in, 0),
      refresh,
      refreshExpiresAt: refresh ? at(answer.refresh_expires_in, 0) : 0,
    };
    return answer.access_token;
  }

  private async tokenCall(
    path: string,
    authorization: string,
  ): Promise<z.infer<typeof TokenAnswer>> {
    const answer = await this.send('POST', path, authorization, undefined, this.timeouts.token);
    if (answer.status === 401 || answer.status === 403) {
      throw new QpayError(
        'AUTH_FAILED',
        `QPay refused the credentials (HTTP ${answer.status})`,
        answer.status,
      );
    }
    return this.read(answer, TokenAnswer);
  }

  private async send(
    method: 'POST' | 'DELETE',
    path: string,
    authorization: string,
    body: string | undefined,
    timeoutMs: number,
  ): Promise<{ status: number; ok: boolean; payload: unknown }> {
    try {
      const response = await this.fetchFn(`${this.config.baseUrl}${path}`, {
        method,
        headers: {
          authorization,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const payload: unknown = await response.json().catch((error: unknown) => {
        if (isAbort(error)) throw error;
        return undefined; // not JSON
      });
      return { status: response.status, ok: response.ok, payload };
    } catch (error: unknown) {
      if (isAbort(error)) {
        throw new QpayError('UNAVAILABLE', `no answer from QPay within ${timeoutMs} ms`);
      }
      throw new QpayError('UNAVAILABLE', 'QPay could not be reached');
    }
  }

  private read<T>(
    answer: { status: number; ok: boolean; payload: unknown },
    shape: z.ZodType<T>,
  ): T {
    if (answer.status >= 500) {
      throw new QpayError('UNAVAILABLE', `QPay answered HTTP ${answer.status}`, answer.status);
    }
    if (answer.status === 401) {
      throw new QpayError('AUTH_FAILED', 'QPay refused the token', answer.status);
    }
    if (!answer.ok) {
      throw new QpayError('REJECTED', `QPay answered HTTP ${answer.status}`, answer.status);
    }
    const parsed = shape.safeParse(answer.payload);
    if (!parsed.success) {
      throw new QpayError('BAD_ANSWER', 'QPay answered in an unexpected shape', answer.status);
    }
    return parsed.data;
  }
}
