import { QpayClient } from './qpay.client';
import { qpayConfigFromEnv } from './qpay.config';
import { QpayGateway } from './qpay.gateway';
import { QpayError, type QpayFetch } from './qpay.types';

/** Made-up values: the «QPay» here is scripted. */
const CONFIG = {
  baseUrl: 'https://qpay.test',
  clientId: 'MERCHANT',
  clientSecret: 'not-a-real-secret',
  invoiceCode: 'TEST_INVOICE',
  callbackBaseUrl: 'https://bto.test',
};

const json = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );

interface Call {
  url: string;
  method: string;
  authorization: string;
  body: unknown;
}

/** A scripted QPay: tokens numbered as handed out, each valid `ttl` seconds from the clock. */
function scripted(options: {
  clock: { now: number };
  ttl?: number;
  refreshFails?: boolean;
  answer?: (call: Call, token: string) => Promise<Response> | undefined;
}) {
  const calls: Call[] = [];
  let issued = 0;
  const fetchFn: QpayFetch = (url, init) => {
    const headers = init.headers as Record<string, string>;
    const call: Call = {
      url,
      method: init.method ?? 'GET',
      authorization: headers.authorization ?? '',
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    const path = url.replace(CONFIG.baseUrl, '');
    if (path === '/v2/auth/token' || path === '/v2/auth/refresh') {
      if (path === '/v2/auth/refresh' && options.refreshFails) return json(401, { error: 'x' });
      issued++;
      const seconds = Math.floor(options.clock.now / 1000);
      return json(200, {
        token_type: 'bearer',
        access_token: `access-${issued}`,
        expires_in: seconds + (options.ttl ?? 3600),
        refresh_token: `refresh-${issued}`,
        refresh_expires_in: seconds + 86_400,
      });
    }
    const token = call.authorization.replace('Bearer ', '');
    return options.answer?.(call, token) ?? json(200, { count: 0, paid_amount: 0, rows: [] });
  };
  return { calls, fetchFn, tokenCalls: () => calls.filter((call) => call.url.includes('/auth/')) };
}

const codeOf = async (work: Promise<unknown>) => {
  try {
    await work;
    return 'no error';
  } catch (error) {
    if (!(error instanceof QpayError)) return 'other';
    expect(error.message).not.toContain(CONFIG.clientSecret);
    expect(error.message).not.toContain('access-');
    return `${error.code}:${error.status}`;
  }
};

describe('QpayClient', () => {
  it('keeps its token, renews it with the refresh token near expiry, and asks anew when that fails', async () => {
    const clock = { now: Date.UTC(2026, 11, 5, 3) };
    const qpay = scripted({ clock, ttl: 600 });
    const client = new QpayClient(CONFIG, qpay.fetchFn, () => clock.now);
    await client.checkPayment('inv-1');
    await client.checkPayment('inv-1');
    expect(qpay.tokenCalls()).toHaveLength(1);
    const first = qpay.tokenCalls()[0];
    expect(first?.url).toBe('https://qpay.test/v2/auth/token');
    expect(first?.authorization).toBe(
      `Basic ${Buffer.from('MERCHANT:not-a-real-secret').toString('base64')}`,
    );
    expect(qpay.calls.at(-1)?.authorization).toBe('Bearer access-1');

    clock.now += 570_000; // within a minute of expiry
    await client.checkPayment('inv-1');
    expect(qpay.tokenCalls().map((call) => [call.url, call.authorization])).toEqual([
      ['https://qpay.test/v2/auth/token', expect.stringMatching(/^Basic /)],
      ['https://qpay.test/v2/auth/refresh', 'Bearer refresh-1'],
    ]);
    expect(qpay.calls.at(-1)?.authorization).toBe('Bearer access-2');

    const refused = scripted({ clock, ttl: 600, refreshFails: true });
    const other = new QpayClient(CONFIG, refused.fetchFn, () => clock.now);
    await other.checkPayment('inv-1');
    clock.now += 590_000;
    await other.checkPayment('inv-1');
    expect(refused.tokenCalls().map((call) => call.url.replace(CONFIG.baseUrl, ''))).toEqual([
      '/v2/auth/token',
      '/v2/auth/refresh',
      '/v2/auth/token',
    ]);
    expect(refused.calls.at(-1)?.authorization).toBe('Bearer access-2');
  });

  it('asks one token for callers at the same moment, and once more after a 401', async () => {
    const clock = { now: Date.UTC(2026, 11, 5, 3) };
    let refuse = 'access-1';
    const qpay = scripted({
      clock,
      answer: (_call, token) => (token === refuse ? json(401, {}) : undefined),
    });
    const client = new QpayClient(CONFIG, qpay.fetchFn, () => clock.now);
    refuse = 'none';
    await Promise.all([client.checkPayment('a'), client.checkPayment('b')]);
    expect(qpay.tokenCalls()).toHaveLength(1);
    refuse = 'access-1';
    await client.checkPayment('c');
    expect(qpay.tokenCalls()).toHaveLength(2);
    expect(qpay.calls.at(-1)?.authorization).toBe('Bearer access-2');
  });

  it('makes an invoice and reads its answer, the amount as a number from its decimal text', async () => {
    const clock = { now: Date.UTC(2026, 11, 5, 3) };
    const qpay = scripted({
      clock,
      answer: (call) =>
        call.url.endsWith('/v2/invoice')
          ? json(200, {
              invoice_id: 'inv-9',
              qr_text: 'qr-text',
              qr_image: 'iVBORw0KGgo=',
              qPay_shortUrl: 'https://s.qpay.test/x',
              urls: [
                {
                  name: 'Khan bank',
                  description: 'Хаан банк',
                  logo: 'https://l/k.png',
                  link: 'khan://x',
                },
                { name: 'broken', description: null, logo: null, link: null },
              ],
            })
          : undefined,
    });
    const client = new QpayClient(CONFIG, qpay.fetchFn, () => clock.now);
    const made = await client.createInvoice({
      senderInvoiceNo: 'BTO1T2612051200123456',
      amount: '12500.50',
      description: 'Bto till 1 12500.50',
      branchCode: 'BTO1',
      callbackUrl: 'https://bto.test/api/v1/pos/qpay/callback/tok',
    });
    expect(made).toEqual({
      invoiceId: 'inv-9',
      qrText: 'qr-text',
      shortUrl: 'https://s.qpay.test/x',
      urls: [{ name: 'Khan bank', link: 'khan://x', logo: 'https://l/k.png' }],
    });
    expect(qpay.calls.at(-1)?.body).toEqual({
      invoice_code: 'TEST_INVOICE',
      sender_invoice_no: 'BTO1T2612051200123456',
      invoice_receiver_code: 'terminal',
      invoice_description: 'Bto till 1 12500.50',
      sender_branch_code: 'BTO1',
      amount: 12500.5,
      callback_url: 'https://bto.test/api/v1/pos/qpay/callback/tok',
    });
    expect(
      await codeOf(
        client.createInvoice({
          ...made,
          senderInvoiceNo: 'x',
          amount: '1e5',
          description: 'x',
          branchCode: 'x',
          callbackUrl: 'x',
        }),
      ),
    ).toBe('REJECTED:null');
  });

  it('reads a payment check, its amounts as text', async () => {
    const clock = { now: Date.UTC(2026, 11, 5, 3) };
    const qpay = scripted({
      clock,
      answer: (call) =>
        call.url.endsWith('/v2/payment/check')
          ? json(200, {
              count: 2,
              paid_amount: 1000,
              rows: [
                {
                  payment_id: 77,
                  payment_status: 'PAID',
                  payment_amount: '1000.00',
                  payment_currency: 'MNT',
                  payment_wallet: 'Khan',
                  payment_type: 'P2P',
                },
                { payment_id: '78', payment_status: 'NEW', payment_amount: 0.5 },
              ],
            })
          : undefined,
    });
    const check = await new QpayClient(CONFIG, qpay.fetchFn, () => clock.now).checkPayment('inv-1');
    expect(check).toEqual({
      count: 2,
      paidAmount: '1000.00',
      rows: [
        {
          paymentId: '77',
          status: 'PAID',
          amount: '1000.00',
          currency: 'MNT',
          wallet: 'Khan',
          type: 'P2P',
        },
        {
          paymentId: '78',
          status: 'NEW',
          amount: '0.50',
          currency: null,
          wallet: null,
          type: null,
        },
      ],
    });
    expect(qpay.calls.at(-1)?.body).toEqual({
      object_type: 'INVOICE',
      object_id: 'inv-1',
      offset: { page_number: 1, page_limit: 100 },
    });
  });

  it('names a failure by a code, never by QPay’s words or the secret', async () => {
    const clock = { now: Date.UTC(2026, 11, 5, 3) };
    const answering = (status: number) =>
      new QpayClient(
        CONFIG,
        scripted({ clock, answer: () => json(status, { message: CONFIG.clientSecret }) }).fetchFn,
        () => clock.now,
      );
    expect(await codeOf(answering(500).checkPayment('x'))).toBe('UNAVAILABLE:500');
    expect(await codeOf(answering(400).checkPayment('x'))).toBe('REJECTED:400');
    expect(
      await codeOf(
        answering(200).createInvoice({
          senderInvoiceNo: 'a',
          amount: '1',
          description: 'a',
          branchCode: 'a',
          callbackUrl: 'a',
        }),
      ),
    ).toBe('BAD_ANSWER:200');
    const down = new QpayClient(CONFIG, () => Promise.reject(new TypeError('fetch failed')));
    expect(await codeOf(down.checkPayment('x'))).toBe('UNAVAILABLE:null');
    const badLogin = new QpayClient(CONFIG, () => json(401, { error: 'bad' }));
    expect(await codeOf(badLogin.checkPayment('x'))).toBe('AUTH_FAILED:401');
  });

  it('gives up on a call QPay does not answer in time', async () => {
    const hangs: QpayFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
      });
    const client = new QpayClient(CONFIG, hangs, () => Date.now(), {
      token: 20,
      invoice: 20,
      cancel: 20,
      check: 20,
    });
    expect(await codeOf(client.checkPayment('x'))).toBe('UNAVAILABLE:null');
  });

  it('is off without all five values', () => {
    const env = {
      QPAY_BASE_URL: 'https://qpay.test/',
      QPAY_CLIENT_ID: ' MERCHANT ',
      QPAY_CLIENT_SECRET: 's',
      QPAY_INVOICE_CODE: 'C',
      QPAY_CALLBACK_BASE_URL: 'https://bto.test/',
    };
    expect(qpayConfigFromEnv(env)).toEqual({
      baseUrl: 'https://qpay.test',
      clientId: 'MERCHANT',
      clientSecret: 's',
      invoiceCode: 'C',
      callbackBaseUrl: 'https://bto.test',
    });
    for (const key of Object.keys(env)) {
      expect(qpayConfigFromEnv({ ...env, [key]: ' ' })).toBeNull();
    }
    const off = new QpayGateway(null, () => json(200, {}));
    expect(off.enabled).toBe(false);
    expect(() => off.client()).toThrow(QpayError);
  });
});
