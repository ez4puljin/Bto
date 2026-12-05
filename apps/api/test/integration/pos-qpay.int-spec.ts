import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  EdgeLoginResponse,
  EdgePairResponse,
  EdgeQpayInvoice,
  EdgeQuoteResponse,
  EdgeSession,
  SnapshotPaymentType,
} from '@tugeel/shared/pos';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { DB } from '../../src/common/db/db.tokens';
import type { Db } from '../../src/common/db/db.types';
import { EDGE_DB, type EdgeDb } from '../../src/edge/db/edge-db';
import { edgeQpayUses, edgeSales, edgeShifts } from '../../src/edge/db/schema';
import { SyncRunner } from '../../src/edge/services/sync.runner';
import { QPAY_CONFIG, type QpayConfig } from '../../src/integrations/qpay';
import { posQpayInvoices, posSales, posTenders } from '../../src/modules/pos/schema';
import { createHttpApp, waitFor } from '../harness/apps';
import { type ProductJson, unitOf } from '../harness/catalog';
import { createEdgeApp, edgeDatabase, kioskApi } from '../harness/edge';
import { FakeQpay } from '../harness/fake-qpay';
import { bearer } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { posActors, posStore, saleDoc, saleEvent } from '../harness/pos';

interface PaymentTypeJson {
  id: number;
  name: string;
  kind: string;
  status: string;
}

/**
 * QPay at the supermarket till (ADR-0290), the edge against a listening centre and a fake QPay:
 * the admin's QPay type reaches the till as a TRANSFER type; the centre makes the invoice once per
 * client id; QPay's callback only starts a payment check, and the invoice is PAID only when the
 * check shows it; the cashier's check is throttled; an unpaid invoice is cancelled, a paid one is
 * not; a sale is paid only by a paid invoice of its amount, once — at the edge and at the centre;
 * without its configuration QPay is off. No test reaches QPay.
 */
describe('pos QPay', () => {
  const fake = new FakeQpay();
  let config: QpayConfig;
  let central: NestExpressApplication;
  let edge: NestExpressApplication;
  let edgeDb: EdgeDb;
  let db: Db;
  let store: Awaited<ReturnType<typeof posStore>>;
  let actors: Awaited<ReturnType<typeof posActors>>;
  let cola: ProductJson;
  let kiosk: ReturnType<typeof kioskApi>;
  let sync: SyncRunner;
  let qpayType: SnapshotPaymentType;
  let unit: string;
  /** The paid invoice the first QPay sale uses. */
  let paid: EdgeQpayInvoice;

  const centre = () => request(central.getHttpServer());
  const lines = (qty: string) => [{ productUnitId: unitOf(cola, 'PCS').id, qty }];
  const totalOf = (qty: string) => (Number.parseInt(qty, 10) * Number.parseFloat(unit)).toFixed(2);
  const create = (amount: string, clientId = randomUUID()) =>
    kiosk.post('/qpay/invoices', { clientId, paymentTypeId: qpayType.id, amount });
  const statusOf = async (clientId: string) =>
    (await kiosk.get(`/qpay/invoices/${clientId}`).expect(200)).body as EdgeQpayInvoice;
  const rowOf = async (clientId: string) => {
    const [row] = await db
      .select()
      .from(posQpayInvoices)
      .where(eq(posQpayInvoices.clientId, clientId));
    if (!row) throw new Error(`no QPay invoice ${clientId}`);
    return row;
  };
  /** QPay's id of the invoice and the path it calls back on. */
  const qpayOf = async (clientId: string) => {
    const row = await rowOf(clientId);
    const invoice = fake.invoices.get(row.qpayInvoiceId ?? '');
    if (!invoice) throw new Error(`the fake QPay has no invoice for ${clientId}`);
    return { id: invoice.id, callback: new URL(invoice.callbackUrl).pathname };
  };
  const sellOn = (clientId: string, qty: string, qpayClientId?: string) =>
    kiosk.post('/sales', {
      clientId,
      lines: lines(qty),
      receiptType: 'B2C',
      tenders: [
        {
          kind: 'TRANSFER',
          paymentTypeId: qpayType.id,
          amount: totalOf(qty),
          ...(qpayClientId ? { qpayClientId } : {}),
        },
      ],
    });

  beforeAll(async () => {
    await fake.start();
    // The callback base is the centre's own address, known once it listens.
    config = fake.config('http://127.0.0.1:1');
    central = await createHttpApp({
      override: (builder) => builder.overrideProvider(QPAY_CONFIG).useValue(config),
    });
    await central.listen(0, '127.0.0.1');
    const port = (central.getHttpServer().address() as AddressInfo).port;
    config.callbackBaseUrl = `http://127.0.0.1:${port}`;
    db = central.get<Db>(DB);
    actors = await posActors(central);
    store = await posStore(central, actors.admin, 'QP');
    cola = await store.product('9392', 'Кола QPay', '1000', '100');
    edge = await createEdgeApp({
      databaseUrl: await edgeDatabase(),
      centralUrl: `http://127.0.0.1:${port}`,
      nodeToken: store.edgeToken,
    });
    edgeDb = edge.get<EdgeDb>(EDGE_DB);
    kiosk = kioskApi(edge);
    sync = edge.get(SyncRunner);
  });
  afterAll(async () => {
    await edge?.close();
    if (central) {
      await expectReconciled(central);
      await central.close();
    }
    await fake.stop();
  });

  it('keeps one active QPay type and gives it to the till as a TRANSFER type', async () => {
    const seeded = (await centre().get('/api/v1/pos/payment-types').set(bearer(actors.admin)))
      .body as PaymentTypeJson[];
    const rows = seeded.map(({ id, name, kind, status }) => ({ id, name, kind, status }));
    const put = (body: object[]) =>
      centre().put('/api/v1/pos/payment-types').set(bearer(actors.admin)).send({ types: body });
    await put([
      ...rows,
      { id: null, name: 'QPay', kind: 'QPAY', status: 'ACTIVE' },
      { id: null, name: 'QPay 2', kind: 'QPAY', status: 'ACTIVE' },
    ]).expect(422);
    const saved = (
      await put([...rows, { id: null, name: 'QPay', kind: 'QPAY', status: 'ACTIVE' }]).expect(200)
    ).body as PaymentTypeJson[];
    expect(saved.find((type) => type.name === 'QPay')).toMatchObject({ kind: 'QPAY' });

    expect(await sync.pullOnce()).toBe('changed');
    const code = (await store.pos.pairingCode(store.till.id).expect(200)).body as { code: string };
    const paired = (
      await kiosk.post('/pair', { tillCode: 'К1', pairingCode: code.code }).expect(200)
    ).body as EdgePairResponse;
    kiosk.setDevice(paired.deviceToken);
    const login = (
      await kiosk.post('/auth/pin', { userId: store.cashierId, pin: '123456' }).expect(200)
    ).body as EdgeLoginResponse;
    kiosk.setSession(login.token);
    const types = ((await kiosk.get('/session').expect(200)).body as EdgeSession).paymentTypes;
    const found = types?.find((type) => type.qpay);
    if (!found) throw new Error('the QPay type did not reach the till');
    qpayType = found;
    expect(found).toEqual({ id: found.id, name: 'QPay', kind: 'TRANSFER', qpay: true });
    // No invoice without an open shift.
    expect((await create('1000').expect(409)).body).toMatchObject({
      code: 'POS_SHIFT_STATE_INVALID',
    });
    await kiosk.post('/shifts/open', { openingFloat: '10000' }).expect(200);
    const quote = (await kiosk.post('/quote', { lines: lines('1') }).expect(200))
      .body as EdgeQuoteResponse;
    unit = quote.total;
  });

  it('makes one invoice per client id and keeps QPay’s QR', async () => {
    const clientId = randomUUID();
    const first = (await create(totalOf('1'), clientId).expect(200)).body as EdgeQpayInvoice;
    const again = (await create(totalOf('1'), clientId).expect(200)).body as EdgeQpayInvoice;
    expect(fake.count('POST', '/v2/invoice')).toBe(1);
    expect(fake.count('POST', '/v2/auth/token')).toBe(1);
    expect(again).toEqual(first);
    expect(first).toMatchObject({
      clientId,
      tillCode: 'К1',
      paymentTypeId: qpayType.id,
      amount: totalOf('1'),
      status: 'PENDING',
      qrText: expect.stringMatching(/^TEST-QR-/),
      shortUrl: expect.stringMatching(/^https:\/\/qpay\.test\/s\//),
      urls: [expect.objectContaining({ name: 'Test bank' })],
      paidAmount: null,
      usedBySaleClientId: null,
    });
    const sent = fake.calls.find((call) => call.path === '/v2/invoice')?.body as Record<
      string,
      unknown
    >;
    expect(sent).toMatchObject({
      invoice_code: 'TEST_INVOICE',
      amount: Number.parseFloat(totalOf('1')),
      sender_invoice_no: expect.stringMatching(/^BTO[0-9]+T[0-9]+$/),
      invoice_description: expect.stringMatching(/^[A-Za-z0-9 .]+$/),
      callback_url: expect.stringMatching(/\/api\/v1\/pos\/qpay\/callback\/[A-Za-z0-9_-]{32}$/),
    });
    // The poll reads the centre only.
    const checks = fake.count('POST', '/v2/payment/check');
    expect(await statusOf(clientId)).toMatchObject({ status: 'PENDING' });
    expect(fake.count('POST', '/v2/payment/check')).toBe(checks);
  });

  it('starts a check on QPay’s callback, and stays unpaid while QPay shows no paid row', async () => {
    const clientId = randomUUID();
    await create(totalOf('1'), clientId).expect(200);
    const qpay = await qpayOf(clientId);
    fake.pay(qpay.id, totalOf('1'), 'NEW');
    const before = fake.count('POST', '/v2/payment/check');
    const answer = await centre().get(qpay.callback).expect(200);
    expect(answer.text).toBe('SUCCESS');
    await waitFor(async () =>
      fake.count('POST', '/v2/payment/check') > before && (await rowOf(clientId)).checkedAt
        ? true
        : undefined,
    );
    expect(await statusOf(clientId)).toMatchObject({ status: 'PENDING', paidAmount: null });
    // The cashier's check within 5 s of the last one asks QPay nothing.
    const checks = fake.count('POST', '/v2/payment/check');
    const now = (await kiosk.post(`/qpay/invoices/${clientId}/check`).expect(200))
      .body as EdgeQpayInvoice;
    expect(now.status).toBe('PENDING');
    expect(fake.count('POST', '/v2/payment/check')).toBe(checks);
    await kiosk.post(`/qpay/invoices/${clientId}/cancel`).expect(200);
  });

  it('marks an invoice paid only from QPay’s payment check, after its callback', async () => {
    const clientId = randomUUID();
    await create(totalOf('1'), clientId).expect(200);
    const qpay = await qpayOf(clientId);
    // Half paid is not paid.
    fake.pay(qpay.id, '1.00', 'PAID');
    await centre().post(qpay.callback).send({ payment_status: 'PAID' }).expect(200);
    await waitFor(async () => ((await rowOf(clientId)).checkedAt ? true : undefined));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await statusOf(clientId)).status).toBe('PENDING');
    fake.pay(qpay.id, (Number.parseFloat(totalOf('1')) - 1).toFixed(2), 'PAID');
    // The cashier's button, once the 5 s since the last check are over.
    await db
      .update(posQpayInvoices)
      .set({ checkedAt: new Date(Date.now() - 10_000) })
      .where(eq(posQpayInvoices.clientId, clientId));
    const checked = (await kiosk.post(`/qpay/invoices/${clientId}/check`).expect(200))
      .body as EdgeQpayInvoice;
    expect(checked).toMatchObject({ status: 'PAID', paidAmount: totalOf('1') });
    expect((await rowOf(clientId)).qpayPaymentIds).toHaveLength(2);
    paid = checked;

    // Another invoice paid in full: the callback alone brings it to PAID.
    const other = randomUUID();
    await create(totalOf('2'), other).expect(200);
    const second = await qpayOf(other);
    fake.pay(second.id, totalOf('2'));
    await centre().get(second.callback).expect(200);
    const done = await waitFor(async () => {
      const now = await statusOf(other);
      return now.status === 'PAID' ? now : undefined;
    });
    expect(done.paidAmount).toBe(totalOf('2'));
  });

  it('answers 404 to a callback no invoice has, and says nothing more', async () => {
    const unknown = randomBytes(24).toString('base64url');
    const answer = await centre().get(`/api/v1/pos/qpay/callback/${unknown}`).expect(404);
    expect(answer.text).toBe('not found');
    await centre().post('/api/v1/pos/qpay/callback/short').expect(404);
  });

  it('cancels an unpaid invoice at QPay and refuses to cancel a paid one', async () => {
    const clientId = randomUUID();
    await create(totalOf('1'), clientId).expect(200);
    const qpay = await qpayOf(clientId);
    const cancelled = (await kiosk.post(`/qpay/invoices/${clientId}/cancel`).expect(200))
      .body as EdgeQpayInvoice;
    expect(cancelled.status).toBe('CANCELLED');
    expect(fake.invoices.get(qpay.id)?.cancelled).toBe(true);
    expect(fake.count('DELETE', `/v2/invoice/${qpay.id}`)).toBe(1);
    const refused = await kiosk.post(`/qpay/invoices/${paid.clientId}/cancel`).expect(409);
    expect(refused.body).toMatchObject({ code: 'POS_QPAY_ALREADY_PAID' });
    // Another till's (or a made-up) invoice is not found.
    await kiosk.get(`/qpay/invoices/${randomUUID()}`).expect(404);
  });

  it('asks QPay once when the same client id is created twice at once', async () => {
    const clientId = randomUUID();
    const made = fake.count('POST', '/v2/invoice');
    fake.invoiceDelayMs = 400;
    try {
      const [first, second] = await Promise.all([
        create(totalOf('1'), clientId),
        new Promise((resolve) => setTimeout(resolve, 100)).then(() =>
          create(totalOf('1'), clientId),
        ),
      ]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      // The repeat answered the row as it stood: PENDING, its QR not there yet.
      const answers = [first.body as EdgeQpayInvoice, second.body as EdgeQpayInvoice];
      expect(answers.filter((answer) => answer.qrText === null)).toHaveLength(1);
    } finally {
      fake.invoiceDelayMs = 0;
    }
    expect(fake.count('POST', '/v2/invoice')).toBe(made + 1);
    const row = await rowOf(clientId);
    expect(row.qpayInvoiceId).toBe(fake.latest().id);
    expect(row.makingAt).toBeNull();
    expect(await statusOf(clientId)).toMatchObject({
      status: 'PENDING',
      qrText: `TEST-QR-${fake.latest().id}`,
    });
    await kiosk.post(`/qpay/invoices/${clientId}/cancel`).expect(200);
  });

  it('checks again when QPay refuses to cancel an invoice paid meanwhile', async () => {
    const clientId = randomUUID();
    await create(totalOf('1'), clientId).expect(200);
    fake.beforeCancel = (invoice) => fake.pay(invoice.id, totalOf('1'));
    try {
      const refused = await kiosk.post(`/qpay/invoices/${clientId}/cancel`).expect(409);
      expect(refused.body).toMatchObject({ code: 'POS_QPAY_ALREADY_PAID' });
    } finally {
      fake.beforeCancel = null;
    }
    expect(await statusOf(clientId)).toMatchObject({ status: 'PAID', paidAmount: totalOf('1') });

    // The till lists its paid invoices no sale has used, so a closed payment's money is not lost.
    const unused = (await kiosk.get('/qpay/unused').expect(200)).body as EdgeQpayInvoice[];
    const ids = unused.map((invoice) => invoice.clientId);
    expect(ids).toEqual(expect.arrayContaining([clientId, paid.clientId]));
    expect(unused.every((invoice) => invoice.status === 'PAID')).toBe(true);
    expect(unused.every((invoice) => invoice.usedBySaleClientId === null)).toBe(true);
  });

  it('refuses a QPay sale without a paid invoice of its amount', async () => {
    expect((await sellOn(randomUUID(), '1').expect(409)).body).toMatchObject({
      code: 'POS_QPAY_NOT_PAID',
    });
    const unpaid = randomUUID();
    await create(totalOf('1'), unpaid).expect(200);
    expect((await sellOn(randomUUID(), '1', unpaid).expect(409)).body).toMatchObject({
      code: 'POS_QPAY_NOT_PAID',
    });
    expect((await sellOn(randomUUID(), '2', paid.clientId).expect(409)).body).toMatchObject({
      code: 'POS_QPAY_AMOUNT_MISMATCH',
    });
    expect(await edgeDb.select().from(edgeSales)).toHaveLength(0);
    await kiosk.post(`/qpay/invoices/${unpaid}/cancel`).expect(200);
  });

  it('takes a paid invoice for one sale, as a transfer, and refuses it to a second', async () => {
    const saleClientId = randomUUID();
    await sellOn(saleClientId, '1', paid.clientId).expect(200);
    const [use] = await edgeDb
      .select()
      .from(edgeQpayUses)
      .where(eq(edgeQpayUses.qpayClientId, paid.clientId));
    expect(use?.saleClientId).toBe(saleClientId);
    // A second sale is refused at the edge, before the centre has heard of the first.
    expect((await sellOn(randomUUID(), '1', paid.clientId).expect(409)).body).toMatchObject({
      code: 'POS_QPAY_INVOICE_USED',
    });
    await sync.pushOnce();
    const row = await rowOf(paid.clientId);
    expect(row.usedBySaleClientId).toBe(saleClientId);
    const [sale] = await db.select().from(posSales).where(eq(posSales.clientId, saleClientId));
    if (!sale) throw new Error('the QPay sale did not reach the centre');
    expect(row.usedBySaleId).toBe(sale.id);
    const tenders = await db.select().from(posTenders).where(eq(posTenders.saleId, sale.id));
    expect(
      tenders.map((tender) => [tender.kind, tender.paymentTypeName, tender.amount.toFixed(2)]),
    ).toEqual([['TRANSFER', 'QPay', totalOf('1')]]);
    // The centre now says so too.
    expect((await statusOf(paid.clientId)).usedBySaleClientId).toBe(saleClientId);
    const unused = (await kiosk.get('/qpay/unused').expect(200)).body as EdgeQpayInvoice[];
    expect(unused.map((invoice) => invoice.clientId)).not.toContain(paid.clientId);
  });

  it('rejects at the centre a second sale that names a used invoice', async () => {
    const [shift] = await edgeDb.select().from(edgeShifts).where(eq(edgeShifts.status, 'OPEN'));
    if (!shift) throw new Error('no open shift');
    const doc = saleDoc(
      [{ product: cola, qty: '1', unitPrice: unit }],
      {
        tillCode: 'К1',
        shiftClientId: shift.clientId,
        cashierUserId: store.cashierId,
        number: `К1-QPAY-${Date.now()}`,
      },
      () => unit,
    );
    doc.tenders = [
      {
        kind: 'TRANSFER',
        paymentTypeId: qpayType.id,
        paymentTypeName: 'QPay',
        amount: doc.total,
        tendered: null,
        terminalId: null,
        rrn: null,
        maskedPan: null,
        qpayClientId: paid.clientId,
      },
    ];
    const answer = await store.pos.sync(store.edgeToken, [saleEvent(doc)]).expect(200);
    expect((answer.body as { results: unknown[] }).results).toEqual([
      expect.objectContaining({ status: 'REJECTED', code: 'POS_QPAY_INVOICE_USED' }),
    ]);
  });

  it('refuses QPay when the centre has no QPay configuration', async () => {
    const off = await createHttpApp({
      override: (builder) => builder.overrideProvider(QPAY_CONFIG).useValue(null),
    });
    try {
      const refused = await request(off.getHttpServer())
        .post('/api/v1/pos/sync/qpay/invoices')
        .set('Authorization', `Bearer ${store.edgeToken}`)
        .send({
          clientId: randomUUID(),
          tillCode: 'К1',
          paymentTypeId: qpayType.id,
          cashierUserId: store.cashierId,
          amount: '1000.00',
        })
        .expect(409);
      expect(refused.body).toMatchObject({ code: 'QPAY_DISABLED' });
    } finally {
      await off.close();
    }
    expect(fake.calls.every((call) => call.path.startsWith('/v2/'))).toBe(true);
  });
});
