import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson } from '../harness/catalog';
import { approveExpiry } from '../harness/expiry-commerce';
import { financeApi, type InvoiceJson, salesFlow } from '../harness/finance';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled } from '../harness/inventory';
import { type CustomerJson, partnersApi } from '../harness/partners';

describe('expiry bonus credit note money', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let flow: Awaited<ReturnType<typeof salesFlow>>;
  let product: ProductJson;
  let shop: CustomerJson;
  let barcode: string;

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    const user = await seedUser(app, { roles: ['ADMIN'] });
    admin = (await login(app, user)).accessToken;
    flow = await salesFlow(app, admin, 'EFR');
    product = await flow.product('998702', 'Synthetic bonus credit note', '100', '30');
    shop = await partnersApi(app, admin).customer({ name: 'Synthetic bonus return customer' });
    const approval = await approveExpiry(app, admin, {
      productId: product.id,
      productUnitId: flow.pcs(product),
      receiptWarehouseId: flow.wh.id,
      warehouseId: flow.wh.id,
      channel: 'WHOLESALE',
      contextId: flow.pipeline.id,
      liableUserIds: [user.id],
      qty: '12',
      costAmount: '1200',
      unitPrice: '100',
      buyQty: '2',
      freeQty: '1',
    });
    barcode = approval.commerce.markdowns[0]?.barcode ?? '';
    expect(barcode).not.toBe('');
  });

  afterAll(async () => {
    await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  const sell = async (): Promise<InvoiceJson> => {
    const draft = await flow.draft(shop.id, [], {
      lines: [{ productUnitId: flow.pcs(product), qty: '3', expiryBarcode: barcode }],
    });
    await flow.sell(draft.id);
    const invoice = await financeApi(app, admin).invoiceOfOrder(draft.id);
    if (!invoice) throw new Error('missing bonus invoice');
    expect(invoice.total).toBe('200.00');
    return invoice;
  };
  const body = (invoice: InvoiceJson, qty = '1') => ({
    invoiceId: invoice.id,
    reason: 'Synthetic bonus goods return',
    warehouseId: flow.wh.id,
    lines: [{ invoiceLineId: invoice.lines?.[0]?.id, qty }],
  });
  const post = (invoice: InvoiceJson, qty = '1', key = idempotency()) =>
    request(app.getHttpServer())
      .post('/api/v1/credit-notes')
      .set(bearer(admin))
      .set(key)
      .send(body(invoice, qty));

  const assertReturned = async (invoice: InvoiceJson) => {
    const current = await financeApi(app, admin).invoice(invoice.id);
    expect(current.lines?.[0]?.returnedBase).toBe('3');
    expect(
      current.creditNotes?.reduce((sum, row) => sum.plus(row.total), new Decimal(0)).toFixed(2),
    ).toBe('200.00');
    const result = await sql.query<{ qty: string; loss: string; reversal: string; stock: string }>(
      `SELECT a.qty_base::text AS qty, a.loss_amount::text AS loss,
       (SELECT sum(r.loss_amount)::text FROM expiry_return_allocations r WHERE r.sale_allocation_id=a.id) AS reversal,
       (SELECT sum(s.qty_base)::text FROM stock_ledger s JOIN credit_notes n ON s.doc_type='CN' AND s.doc_id=n.id WHERE n.invoice_id=$1) AS stock
       FROM expiry_sale_allocations a WHERE a.source_kind='WHOLESALE' AND a.sale_id=$2`,
      [invoice.id, String(invoice.orderId)],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ qty: '3.000', stock: '3.000' });
    expect(result.rows[0]?.reversal).toBe(result.rows[0]?.loss);
  };

  it('credits the exact remaining paid amount on the third physical return and replays once', async () => {
    const invoice = await sell();
    const totals: string[] = [];
    for (let part = 0; part < 3; part++) {
      const key = idempotency();
      const note = (await post(invoice, '1', key).expect(201)).body as {
        id: number;
        total: string;
      };
      totals.push(note.total);
      expect((await post(invoice, '1', key).expect(201)).body.id).toBe(note.id);
    }
    expect(totals).toEqual(['67.00', '67.00', '66.00']);
    await post(invoice).expect(422);
    await assertReturned(invoice);
  });

  it('keeps simultaneous partial returns within original quantity, money and employee loss', async () => {
    const invoice = await sell();
    const outcomes = await Promise.all([post(invoice), post(invoice), post(invoice)]);
    expect(outcomes.some((outcome) => outcome.status === 201)).toBe(true);
    for (const outcome of outcomes) expect([201, 409, 422]).toContain(outcome.status);
    const current = await financeApi(app, admin).invoice(invoice.id);
    const remaining = new Decimal(3).minus(current.lines?.[0]?.returnedBase ?? 0);
    const credited = current.creditNotes?.reduce((sum, row) => sum.plus(row.total), new Decimal(0));
    expect(credited?.lte(200)).toBe(true);
    if (remaining.gt(0)) await post(invoice, remaining.toFixed()).expect(201);
    await assertReturned(invoice);
  });
});
