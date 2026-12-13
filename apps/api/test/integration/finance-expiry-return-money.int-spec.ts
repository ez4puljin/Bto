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
import { orderBody } from '../harness/sales';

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

  it('splits an ordinary product in the preview, draft, edit and sale, then falls back to ordinary pricing', async () => {
    const other = await flow.product('998703', 'Synthetic split quantity', '100', '30');
    const productUnitId = flow.pcs(other);
    const quote = async (qty: string) =>
      (
        await request(app.getHttpServer())
          .post('/api/v1/pricing/quote')
          .set(bearer(admin))
          .send({
            list: 'WHOLESALE',
            pipelineId: flow.pipeline.id,
            lines: [{ productUnitId, qty }],
          })
          .expect(200)
      ).body as {
        total: string;
        lines: { qty: string; parts: { qty: string; unitPrice: string }[] }[];
      };
    const ordinaryEight = await quote('8');
    const ordinaryThree = await quote('3');
    const approval = await approveExpiry(app, admin, {
      productId: other.id,
      productUnitId,
      receiptWarehouseId: flow.wh.id,
      warehouseId: flow.wh.id,
      channel: 'WHOLESALE',
      contextId: flow.pipeline.id,
      liableUserIds: [],
      chargeEmployees: false,
      qty: '5',
      costAmount: '500',
      unitPrice: '55',
    });
    await request(app.getHttpServer())
      .post('/api/v1/pricing/quote')
      .set(bearer(admin))
      .send({
        list: 'WHOLESALE',
        pipelineId: flow.pipeline.id,
        lines: [{ productUnitId, qty: '8' }],
        autoExpiry: false,
      })
      .expect(200, ordinaryEight);
    const mixed = await quote('8');
    expect(mixed.lines).toMatchObject([
      { qty: '8', parts: [{ qty: '5', unitPrice: '55.00' }, { qty: '3' }] },
    ]);
    expect(mixed.total).toBe(new Decimal(ordinaryThree.total).plus(275).toFixed(0));
    const draft = await flow.draft(shop.id, [{ productUnitId, qty: '8' }]);
    expect(draft.lines).toMatchObject([{ qty: '5' }, { qty: '3' }]);
    const existing = {
      productUnitId,
      qty: '1',
      expiryBarcode: approval.commerce.markdowns[0]?.barcode,
    };
    const editLines = [existing, { productUnitId, qty: '7' }];
    const preview = await request(app.getHttpServer())
      .post('/api/v1/pricing/quote')
      .set(bearer(admin))
      .send({ list: 'WHOLESALE', pipelineId: flow.pipeline.id, lines: editLines })
      .expect(200);
    expect(preview.body).toMatchObject({
      total: mixed.total,
      lines: [{ qty: '1' }, { qty: '7', parts: [{ qty: '4' }, { qty: '3' }] }],
    });
    await flow.orders.update(draft.id, orderBody(shop.id, editLines)).expect(200);
    expect((await flow.orders.get(draft.id)).lines).toMatchObject([
      { qty: '1' },
      { qty: '4' },
      { qty: '3' },
    ]);
    await flow.orders
      .update(draft.id, orderBody(shop.id, [{ productUnitId, qty: '8' }]))
      .expect(200);
    await flow.sell(draft.id);
    const invoice = await financeApi(app, admin).invoiceOfOrder(draft.id);
    expect(invoice?.total).toBe(new Decimal(mixed.total).toFixed(2));
    const allocation = await sql.query<{ qty: string }>(
      'SELECT qty_base::text AS qty FROM expiry_sale_allocations WHERE markdown_id=$1',
      [approval.commerce.markdowns[0]?.id],
    );
    expect(allocation.rows).toEqual([{ qty: '5.000' }]);
    expect(await quote('8')).toEqual(ordinaryEight);
  });

  const sell = async (expiryBarcode = barcode): Promise<InvoiceJson> => {
    const draft = await flow.draft(shop.id, [], {
      lines: [{ productUnitId: flow.pcs(product), qty: '3', expiryBarcode }],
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

  it('keeps wholesale bonus losses and reversals off payroll when the approval opts out', async () => {
    const approval = await approveExpiry(app, admin, {
      productId: product.id,
      productUnitId: flow.pcs(product),
      receiptWarehouseId: flow.wh.id,
      warehouseId: flow.wh.id,
      channel: 'WHOLESALE',
      contextId: flow.pipeline.id,
      liableUserIds: [],
      qty: '3',
      costAmount: '300',
      unitPrice: '100',
      buyQty: '2',
      freeQty: '1',
      chargeEmployees: false,
    });
    const offer = approval.commerce.markdowns[0];
    if (!offer) throw new Error('missing uncharged offer');
    const invoice = await sell(offer.barcode);
    await post(invoice).expect(201);
    await post(invoice, '2').expect(201);
    await assertReturned(invoice);
    const result = await sql.query<{ loss: string; shares: number; deductions: string }>(
      `SELECT a.loss_amount::text AS loss, jsonb_array_length(a.shares) AS shares,
        (SELECT count(*) FROM payroll_source_deductions d WHERE d.source_key=a.source_key OR d.source_key IN (
          SELECT r.source_key FROM expiry_return_allocations r WHERE r.sale_allocation_id=a.id
        )) AS deductions
      FROM expiry_sale_allocations a WHERE a.markdown_id=$1`,
      [offer.id],
    );
    expect(result.rows).toHaveLength(1);
    expect(Number(result.rows[0]?.loss)).toBeGreaterThan(0);
    expect(result.rows[0]?.shares).toBe(0);
    expect(Number(result.rows[0]?.deductions)).toBe(0);
  });
});
