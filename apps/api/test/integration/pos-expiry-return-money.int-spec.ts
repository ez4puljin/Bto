import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Decimal } from '@tugeel/shared/money';
import type { EdgeReceipt, EdgeShiftSummary } from '@tugeel/shared/pos';
import { posSaleNumber } from '@tugeel/shared/pos';
import { businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import { SyncRunner } from '../../src/edge/services/sync.runner';
import { connectAs, createHttpApp } from '../harness/apps';
import { type ProductJson, unitOf } from '../harness/catalog';
import { createEdgeApp, edgeDatabase, kioskApi } from '../harness/edge';
import { approveExpiry } from '../harness/expiry-commerce';
import { expectReconciled, inventoryApi } from '../harness/inventory';
import { posActors, posStore, saleDoc, saleEvent } from '../harness/pos';

describe('expiry bonus POS return money', () => {
  let app: NestExpressApplication;
  let edge: NestExpressApplication;
  let sql: Client;
  let store: Awaited<ReturnType<typeof posStore>>;
  let product: ProductJson;
  let kiosk: ReturnType<typeof kioskApi>;
  let sync: SyncRunner;
  let shift: EdgeShiftSummary;
  let regular: ProductJson;
  let sequence = 900;

  beforeAll(async () => {
    app = await createHttpApp();
    await app.listen(0, '127.0.0.1');
    sql = await connectAs('app');
    const { admin } = await posActors(app);
    store = await posStore(app, admin, 'EPR');
    product = await store.product('998701', 'Synthetic bonus return', '100', '30');
    const warehouse = await inventoryApi(app, admin).warehouse('EPRW');
    const approval = await approveExpiry(app, admin, {
      productId: product.id,
      productUnitId: unitOf(product, 'PCS').id,
      receiptWarehouseId: warehouse.id,
      warehouseId: store.store.id,
      channel: 'RETAIL',
      contextId: store.till.id,
      liableUserIds: [store.cashierId, store.supervisorId],
      qty: '12',
      costAmount: '1200',
      unitPrice: '100',
      buyQty: '2',
      freeQty: '1',
    });
    expect(approval.commerce.markdowns[0]?.barcode).toBeTruthy();
    regular = await store.product('998702', 'Synthetic automatic clearance', '100', '30');
    await approveExpiry(app, admin, {
      productId: regular.id,
      productUnitId: unitOf(regular, 'PCS').id,
      receiptWarehouseId: warehouse.id,
      warehouseId: store.store.id,
      channel: 'RETAIL',
      contextId: store.till.id,
      liableUserIds: [],
      chargeEmployees: false,
      qty: '5',
      costAmount: '500',
      unitPrice: '50',
    });
    edge = await createEdgeApp({
      databaseUrl: await edgeDatabase(),
      centralUrl: `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`,
      nodeToken: store.edgeToken,
    });
    kiosk = kioskApi(edge);
    sync = edge.get(SyncRunner);
    const pair = (await store.pos.pairingCode(store.till.id).expect(200)).body as { code: string };
    await sync.pullOnce();
    const paired = await kiosk
      .post('/pair', { tillCode: store.till.code, pairingCode: pair.code })
      .expect(200);
    kiosk.setDevice((paired.body as { deviceToken: string }).deviceToken);
    const login = await kiosk
      .post('/auth/pin', { userId: store.cashierId, pin: '123456' })
      .expect(200);
    kiosk.setSession((login.body as { token: string }).token);
    shift = (await kiosk.post('/shifts/open', { openingFloat: '10000' }).expect(200))
      .body as EdgeShiftSummary;
    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
  });

  afterAll(async () => {
    await edge?.close();
    await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('splits a single SKU across prices, protects stale checkout and credits local returns', async () => {
    const lines = (qty: string) => [{ productUnitId: unitOf(regular, 'PCS').id, qty }];
    const cash = (amount: string) => [{ kind: 'CASH', amount, tendered: amount }];
    const quote = (await kiosk.post('/quote', { lines: lines('8') }).expect(200)).body;
    expect(quote).toMatchObject({
      total: '640.00',
      lines: [
        {
          qty: '8',
          expiryParts: [
            { clearance: true, qty: '5', total: '250.00' },
            { clearance: false, qty: '3', total: '390.00' },
          ],
        },
      ],
    });
    expect(quote.quoteKey).toMatch(/^[a-f0-9]{64}$/);
    const request = {
      clientId: randomUUID(),
      lines: lines('8'),
      quoteKey: quote.quoteKey,
      tenders: cash('640'),
    };
    const sale = (await kiosk.post('/sales', request).expect(200)).body.receipt as EdgeReceipt;
    expect(sale.lines).toMatchObject([
      { qty: '5', expiryBarcode: expect.any(String) },
      { qty: '3' },
    ]);
    expect(sale.lines[1]?.expiryBarcode).toBeFalsy();
    expect((await kiosk.post('/sales', request).expect(200)).body.receipt).toEqual(sale);
    await kiosk.post('/sales', { ...request, clientId: randomUUID() }).expect(422);
    const normal = (await kiosk.post('/quote', { lines: lines('1') }).expect(200)).body;
    expect(normal.total).toBe('130.00');
    expect(normal.lines[0].expiryParts).toBeUndefined();
    await kiosk
      .post('/sales', {
        clientId: randomUUID(),
        lines: lines('1'),
        quoteKey: normal.quoteKey,
        tenders: cash('130'),
      })
      .expect(200);
    await kiosk
      .post('/returns', {
        clientId: randomUUID(),
        refundsSaleClientId: sale.clientId,
        lines: [{ refundsLineNo: 1, qty: '1', damaged: false }],
        approval: { supervisorUserId: store.supervisorId, pin: '654321' },
      })
      .expect(200);
    expect((await kiosk.post('/quote', { lines: lines('2') }).expect(200)).body).toMatchObject({
      total: '180.00',
      lines: [
        {
          expiryParts: [
            { clearance: true, qty: '1' },
            { clearance: false, qty: '1' },
          ],
        },
      ],
    });
    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    const facts = await sql.query(
      `SELECT a.qty_base::int AS sold, r.qty_base::int AS returned
       FROM pos_sales s JOIN expiry_sale_allocations a ON a.source_kind='POS' AND a.sale_id=s.id::text
       JOIN expiry_return_allocations r ON r.sale_allocation_id=a.id
       WHERE s.client_id=$1`,
      [sale.clientId],
    );
    expect(facts.rows).toEqual([{ sold: 5, returned: 1 }]);
  });

  it('refunds 67 + 67 + 66 for physical 2+1 units, with one reversal per accepted return', async () => {
    const sale = (
      await kiosk
        .post('/sales', {
          clientId: randomUUID(),
          lines: [{ productUnitId: unitOf(product, 'PCS').id, qty: '3' }],
          tenders: [{ kind: 'CASH', amount: '200', tendered: '200' }],
        })
        .expect(200)
    ).body.receipt as EdgeReceipt;
    expect(sale.total).toBe('200.00');
    const totals: string[] = [];
    for (let part = 0; part < 3; part++) {
      const body = {
        clientId: randomUUID(),
        refundsSaleClientId: sale.clientId,
        lines: [{ refundsLineNo: 1, qty: '1', damaged: false }],
        approval: { supervisorUserId: store.supervisorId, pin: '654321' },
      };
      const receipt = (await kiosk.post('/returns', body).expect(200)).body.receipt as EdgeReceipt;
      totals.push(receipt.total);
      expect((await kiosk.post('/returns', body).expect(200)).body.receipt).toEqual(receipt);
    }
    expect(totals).toEqual(['67.00', '67.00', '66.00']);
    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    const facts = await sql.query<{
      returned: string;
      loss: string;
      reversed: string;
      returns: number;
    }>(
      `SELECT a.loss_amount::text AS loss,
       (SELECT sum(r.total)::text FROM pos_sales r WHERE r.refunds_sale_id=s.id) AS returned,
       (SELECT sum(r.loss_amount)::text FROM expiry_return_allocations r WHERE r.sale_allocation_id=a.id) AS reversed,
       (SELECT count(*)::int FROM expiry_return_allocations r WHERE r.sale_allocation_id=a.id) AS returns
       FROM pos_sales s JOIN expiry_sale_allocations a ON a.source_kind='POS' AND a.sale_id=s.id::text
       WHERE s.client_id=$1`,
      [sale.clientId],
    );
    expect(facts.rows[0]).toMatchObject({ returned: '200.00', returns: 3 });
    expect(facts.rows[0]?.reversed).toBe(facts.rows[0]?.loss);
  });

  it('rejects cumulative and duplicate-line over-refunds while preserving earlier accepted returns', async () => {
    const options = () => ({
      tillCode: store.till.code,
      shiftClientId: shift.clientId,
      cashierUserId: store.cashierId,
      number: posSaleNumber(store.till.code, businessDate(), ++sequence),
    });
    const sold = saleDoc(
      [{ product, qty: '3', unitPrice: '100', discountAmount: '100' }],
      options(),
      store.retailPrice,
    );
    const [accepted] = await store.replay([saleEvent(sold)]);
    expect(accepted?.status).toBe('APPLIED');
    const refund = (discount: string, count = 1) =>
      saleDoc(
        Array.from({ length: count }, () => ({
          product,
          qty: '1',
          unitPrice: '100',
          discountAmount: discount,
          refundsLineNo: 1,
        })),
        {
          ...options(),
          kind: 'RETURN',
          approvedByUserId: store.supervisorId,
          refundsSaleClientId: sold.clientId as string,
        },
        store.retailPrice,
      );
    expect((await store.replay([saleEvent(refund('33'))]))[0]?.status).toBe('APPLIED');
    expect((await store.replay([saleEvent(refund('33', 2))]))[0]).toMatchObject({
      status: 'REJECTED',
      code: 'POS_TOTALS_MISMATCH',
    });
    expect((await store.replay([saleEvent(refund('33'))]))[0]?.status).toBe('APPLIED');
    expect((await store.replay([saleEvent(refund('33'))]))[0]).toMatchObject({
      status: 'REJECTED',
      code: 'POS_TOTALS_MISMATCH',
    });
    const final = refund('34');
    const [last] = await store.replay([saleEvent(final)]);
    expect(last?.status).toBe('APPLIED');
    expect((await store.replay([saleEvent(final)]))[0]?.status).toBe('DUPLICATE');
    const returns = await store.pos.sales({ kind: 'RETURN' });
    const total = returns.data
      .filter((row) => row.refundsSaleId === accepted?.id)
      .reduce((sum, row) => sum.plus(row.total), new Decimal(0));
    expect(total.toFixed(2)).toBe('200.00');
  });
});
