import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { QpayConfig } from '../../src/integrations/qpay';

export interface FakeQpayCall {
  method: string;
  path: string;
  authorization: string;
  body: unknown;
}

interface FakeInvoice {
  id: string;
  amount: string;
  callbackUrl: string;
  cancelled: boolean;
  payments: { id: string; status: string; amount: string }[];
}

/**
 * A stand-in for QPay Merchant v2 (ADR-0290): tests never reach QPay. It hands out short-lived
 * tokens, makes invoices (made-up ids and QR text marked TEST-QR-), records every call, and pays
 * an invoice only when the test says so (`pay`). `mode = 'down'` answers 503 to everything.
 */
export class FakeQpay {
  readonly calls: FakeQpayCall[] = [];
  readonly invoices = new Map<string, FakeInvoice>();
  mode: 'ok' | 'down' = 'ok';
  /** How long QPay takes to make an invoice (a slow QPay, for two requests at once). */
  invoiceDelayMs = 0;
  /** Runs when a cancel arrives, before it is answered (a customer paying at that moment). */
  beforeCancel: ((invoice: FakeInvoice) => void) | null = null;
  private issued = 0;
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  private port = 0;

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** The configuration an api under test uses: this fake, and made-up merchant values. */
  config(callbackBaseUrl: string): QpayConfig {
    return {
      baseUrl: this.url,
      clientId: 'TEST_MERCHANT_FAKE',
      clientSecret: 'fake-secret-not-real',
      invoiceCode: 'TEST_INVOICE',
      callbackBaseUrl,
    };
  }

  count(method: string, path: string | RegExp): number {
    return this.calls.filter(
      (call) =>
        call.method === method &&
        (typeof path === 'string' ? call.path === path : path.test(call.path)),
    ).length;
  }

  /** The invoice QPay made with this sender number's amount, the latest first. */
  latest(): FakeInvoice {
    const all = [...this.invoices.values()];
    const last = all.at(-1);
    if (!last) throw new Error('the fake QPay made no invoice');
    return last;
  }

  /** A customer pays (or tries to): a row of `status` for `amount` on the invoice. */
  pay(invoiceId: string, amount: string, status = 'PAID'): void {
    const invoice = this.invoices.get(invoiceId);
    if (!invoice) throw new Error(`no fake QPay invoice ${invoiceId}`);
    invoice.payments.push({
      id: `PAY-${invoice.payments.length + 1}-${invoiceId}`,
      status,
      amount,
    });
  }

  async start(): Promise<void> {
    const server = createServer((req, res) => void this.handle(req, res));
    server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(this.port, '127.0.0.1', () => resolve()));
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const method = req.method ?? 'GET';
    const authorization = req.headers.authorization ?? '';
    const body: unknown = text ? (JSON.parse(text) as unknown) : undefined;
    this.calls.push({ method, path, authorization, body });
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (this.mode === 'down') return send(503, { error: 'SERVICE_UNAVAILABLE' });
    if (method === 'POST' && (path === '/v2/auth/token' || path === '/v2/auth/refresh')) {
      if (path === '/v2/auth/token' && !authorization.startsWith('Basic ')) {
        return send(401, { error: 'NO_CREDENTIALS' });
      }
      this.issued++;
      const now = Math.floor(Date.now() / 1000);
      return send(200, {
        token_type: 'bearer',
        access_token: `fake-access-${this.issued}`,
        expires_in: now + 3600,
        refresh_token: `fake-refresh-${this.issued}`,
        refresh_expires_in: now + 86_400,
      });
    }
    if (!authorization.startsWith('Bearer fake-access-')) return send(401, { error: 'TOKEN' });
    if (method === 'POST' && path === '/v2/invoice') {
      if (this.invoiceDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.invoiceDelayMs));
      }
      const request = body as { amount: number; callback_url: string; sender_invoice_no: string };
      if (!/^[A-Za-z0-9]+$/.test(request.sender_invoice_no)) {
        return send(400, { error: 'INVALID_SENDER_INVOICE_NO' });
      }
      const id = `fake-invoice-${this.invoices.size + 1}`;
      this.invoices.set(id, {
        id,
        amount: String(request.amount),
        callbackUrl: request.callback_url,
        cancelled: false,
        payments: [],
      });
      return send(200, {
        invoice_id: id,
        qr_text: `TEST-QR-${id}`,
        qr_image: 'iVBORw0KGgo=',
        qPay_shortUrl: `https://qpay.test/s/${id}`,
        urls: [
          {
            name: 'Test bank',
            description: 'Туршилтын банк',
            logo: null,
            link: `testbank://${id}`,
          },
        ],
      });
    }
    const cancel = /^\/v2\/invoice\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && cancel) {
      const invoice = this.invoices.get(decodeURIComponent(cancel[1] ?? ''));
      if (!invoice) return send(404, { error: 'INVOICE_NOTFOUND' });
      this.beforeCancel?.(invoice);
      // QPay does not cancel an invoice that has been paid.
      if (invoice.payments.some((payment) => payment.status === 'PAID')) {
        return send(400, { error: 'INVOICE_PAID' });
      }
      invoice.cancelled = true;
      return send(200, {});
    }
    if (method === 'POST' && path === '/v2/payment/check') {
      const invoice = this.invoices.get((body as { object_id: string }).object_id);
      if (!invoice) return send(404, { error: 'INVOICE_NOTFOUND' });
      const paid = invoice.payments
        .filter((payment) => payment.status === 'PAID')
        .reduce((sum, payment) => sum + Number.parseFloat(payment.amount), 0);
      return send(200, {
        count: invoice.payments.length,
        paid_amount: paid,
        rows: invoice.payments.map((payment) => ({
          payment_id: payment.id,
          payment_status: payment.status,
          payment_amount: payment.amount,
          payment_currency: 'MNT',
          payment_wallet: 'TEST',
          payment_type: 'P2P',
        })),
      });
    }
    return send(404, { error: 'NOT_FOUND' });
  }
}
