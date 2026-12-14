import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ExpiryCommerceView } from '@tugeel/shared/expiry';
import {
  posSaleNumber,
  type EdgeLoginResponse,
  type EdgePairResponse,
  type EdgeQuoteResponse,
} from '@tugeel/shared/pos';
import type { Client } from 'pg';
import request from 'supertest';
import { SyncRunner } from '../../src/edge/services/sync.runner';
import { connectAs, createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { createEdgeApp, edgeDatabase, kioskApi } from '../harness/edge';
import { approveExpiry } from '../harness/expiry-commerce';
import { bearer } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { posActors, posStore, saleDoc, saleEvent } from '../harness/pos';
import { pricingApi } from '../harness/pricing';
import { orderBody, type OrderJson, salesApi } from '../harness/sales';

describe('expiry buy/get finalized sales', () => {
  let app: NestExpressApplication;
  let edge: NestExpressApplication | undefined;
  let sql: Client;
  let admin: string;
  let store: Awaited<ReturnType<typeof posStore>>;
  let warehouse: WarehouseJson;
  let serial = 0;
  const http = () => request(app.getHttpServer());
  const base = (p: ProductJson) => unitOf(p, 'PCS').id;
  const product = () =>
    store.product(String(997100 + ++serial), `Synthetic expiry bonus ${serial}`, '1000', '30');
  const approve = (p: ProductJson, extra: Partial<Parameters<typeof approveExpiry>[2]> = {}) =>
    approveExpiry(app, admin, {
      productId: p.id,
      productUnitId: base(p),
      receiptWarehouseId: warehouse.id,
      warehouseId: store.store.id,
      channel: 'RETAIL',
      contextId: store.till.id,
      liableUserIds: [store.cashierId, store.supervisorId],
      qty: '20',
      costAmount: '2000',
      unitPrice: '700',
      buyQty: '2',
      freeQty: '1',
      ...extra,
    });
  const detail = async (id: number): Promise<ExpiryCommerceView> =>
    (await http().get(`/api/v1/expiry/items/${id}/commerce`).set(bearer(admin)).expect(200))
      .body as ExpiryCommerceView;
  const quote = (p: ProductJson, barcode: string, qty: string) =>
    http()
      .post('/api/v1/pricing/quote')
      .set(bearer(admin))
      .send({
        list: 'RETAIL',
        tillId: store.till.id,
        lines: [{ productUnitId: base(p), qty, expiryBarcode: barcode }],
      });
  beforeAll(async () => {
    app = await createHttpApp();
    await app.listen(0, '127.0.0.1');
    sql = await connectAs('app');
    admin = (await posActors(app)).admin;
    store = await posStore(app, admin, 'EBG');
    warehouse = await inventoryApi(app, admin).warehouse('EBGWH');
  });
  afterAll(async () => {
    await edge?.close();
    await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('keeps fixed paid prices, free physical quantities, and the aggregate approval budget', async () => {
    const p = await product();
    const approved = await approve(p);
    const offer = approved.commerce.markdowns[0];
    if (!offer) throw new Error('missing offer');
    expect(offer).toMatchObject({ priceMode: 'FIXED', buyQty: '2', freeQty: '1' });
    const result = (await quote(p, offer.barcode, '3').expect(200)).body as {
      lines: { total: string; bonus: { freeQtyBase: string } }[];
    };
    expect(result.lines[0]?.total).toBe('1400.00');
    expect(result.lines[0]?.bonus.freeQtyBase).toBe('1');
    await quote(p, offer.barcode, '21').expect(409);
    await http()
      .post('/api/v1/pricing/quote')
      .set(bearer(admin))
      .send({
        list: 'RETAIL',
        tillId: store.till.id,
        lines: [
          { productUnitId: base(p), qty: '12', expiryBarcode: offer.barcode },
          { productUnitId: base(p), qty: '9', expiryBarcode: offer.barcode },
        ],
      })
      .expect(409);
    expect((await detail(approved.itemId)).markdowns[0]?.qtySold).toBe('0');
  });

  it('uses current ordinary prices at the edge, but syncs the original immutable sale price after a price change', async () => {
    const p = await product();
    const till = (
      await store.pos
        .createTill({
          edgeNodeId: store.node.id,
          warehouseId: store.store.id,
          code: 'BG2',
          name: 'Synthetic bonus till',
          printerHost: null,
        })
        .expect(201)
    ).body as { id: number; code: string };
    const approved = await approve(p, { unitPrice: null, contextId: till.id });
    const offer = approved.commerce.markdowns[0];
    if (!offer) throw new Error('missing offer');
    expect(offer.priceMode).toBe('ORDINARY');
    const port = (app.getHttpServer().address() as AddressInfo).port;
    edge = await createEdgeApp({
      databaseUrl: await edgeDatabase(),
      centralUrl: `http://127.0.0.1:${port}`,
      nodeToken: store.edgeToken,
    });
    const kiosk = kioskApi(edge);
    const sync = edge.get(SyncRunner);
    await sync.pullOnce();
    const pair = (await store.pos.pairingCode(till.id).expect(200)).body as { code: string };
    const paired = (
      await kiosk.post('/pair', { tillCode: till.code, pairingCode: pair.code }).expect(200)
    ).body as EdgePairResponse;
    kiosk.setDevice(paired.deviceToken);
    const logged = (
      await kiosk.post('/auth/pin', { userId: store.cashierId, pin: '123456' }).expect(200)
    ).body as EdgeLoginResponse;
    kiosk.setSession(logged.token);
    await kiosk.post('/shifts/open', { openingFloat: '0' }).expect(200);
    await sync.pushOnce();
    const lines = [{ productUnitId: base(p), qty: '3', expiryBarcode: offer.barcode }];
    const quoted = (await kiosk.post('/quote', { lines }).expect(200)).body as EdgeQuoteResponse;
    expect(quoted.total).toBe('2600.00');
    expect(quoted.lines[0]?.bonus).toMatchObject({
      n: '2',
      m: '1',
      freeQty: '1',
      paidQty: '2',
      paidEntry: true,
    });
    await kiosk
      .post('/sales', {
        clientId: randomUUID(),
        lines,
        tenders: [{ kind: 'CASH', amount: '2600', tendered: '2600' }],
      })
      .expect(200);
    const prices = pricingApi(app, admin);
    const profile = await prices.profile('Synthetic changed bonus price');
    await prices.terms(p.id, '2000', profile, null);
    expect(await sync.pushOnce()).toMatchObject({ state: 'sent', rejected: 0 });
    const saved = await detail(approved.itemId);
    expect(saved.markdowns[0]?.qtySold).toBe('3');
    expect(saved.exceptions).toEqual([]);
    await sync.pullOnce();
    expect(
      ((await kiosk.post('/quote', { lines }).expect(200)).body as EdgeQuoteResponse).total,
    ).toBe('5200.00');
    const allocation = await sql.query<{ revenue: string; cost: string; loss: string }>(
      'select revenue_amount::text revenue, cost_amount::text cost, loss_amount::text loss from expiry_sale_allocations where markdown_id=$1',
      [offer.id],
    );
    // ADR-0358 #4: the catalogue unit price frozen at approval (1,000) is the loss basis. The two
    // paid units sold at the till's 1,300 lose nothing; the one free unit loses its 1,000.
    expect(allocation.rows[0]).toEqual({ revenue: '2600.00', cost: '3000.00', loss: '1000.00' });
    const [facts] = (
      await sql.query<{ snapshot_version: string; shift_client_id: string }>(
        "select s.snapshot_version,h.client_id::text shift_client_id from pos_sales s join pos_shifts h on h.id=s.shift_id where s.till_id=$1 and s.kind='SALE' order by s.id limit 1",
        [till.id],
      )
    ).rows;
    if (!facts) throw new Error('missing immutable sale facts');
    for (const [sequence, snapshotVersion] of [
      [98, facts.snapshot_version],
      [99, 'unknown-version'],
    ] as const) {
      const forged = saleDoc(
        [{ product: p, qty: '3', unitPrice: '10', discountAmount: '10' }],
        {
          tillCode: till.code,
          shiftClientId: facts.shift_client_id,
          cashierUserId: store.cashierId,
          number: posSaleNumber(till.code, store.today, sequence),
        },
        store.retailPrice,
      );
      (forged.lines as Record<string, unknown>[])[0]!.expiryBarcode = offer.barcode;
      forged.snapshotVersion = snapshotVersion;
      expect((await store.replay([saleEvent(forged)]))[0]?.status).toBe('APPLIED');
    }
    const rejectedEvidence = await detail(approved.itemId);
    expect(rejectedEvidence.markdowns[0]?.qtySold).toBe('3');
    expect(rejectedEvidence.exceptions).toHaveLength(2);
    expect(
      rejectedEvidence.exceptions.every((row) => row.reason === 'EXPIRY_PRICE_EVIDENCE_MISSING'),
    ).toBe(true);
    await edge.close();
    edge = undefined;
  });

  it('recalculates a partial wholesale delivery before invoicing and counts all physical units', async () => {
    const p = await product();
    const shelf = await inventoryApi(app, admin).bin(warehouse.id, 'EBGSHELF');
    const board = (
      await http()
        .post('/api/v1/sales-boards')
        .set(bearer(admin))
        .send({ name: 'Synthetic bonus board' })
        .expect(201)
    ).body as { id: number };
    const pipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({
          boardId: board.id,
          name: 'Synthetic bonus pipeline',
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind: 'SALES',
          transferWarehouseId: null,
          roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
          stages: ['NONE', 'CONFIRM', 'PICK', 'SALE'].map((action) => ({
            name: action,
            action,
            printPickList: false,
            printDeliveryNote: false,
            roles: { VIEW: [], EDIT: [], MOVE: [] },
          })),
        })
        .expect(201)
    ).body as { id: number; stages: { id: number; action: string }[] };
    const approved = await approve(p, {
      warehouseId: warehouse.id,
      channel: 'WHOLESALE',
      contextId: pipeline.id,
      unitPrice: null,
    });
    const offer = approved.commerce.markdowns[0];
    if (!offer) throw new Error('missing offer');
    const customer = await partnersApi(app, admin).customer({ name: 'Synthetic bonus buyer' });
    const orders = salesApi(app, admin);
    const draft = (
      await orders
        .create(
          orderBody(customer.id, [{ productUnitId: base(p), qty: '3' }], {
            pipelineId: pipeline.id,
            lines: [{ productUnitId: base(p), qty: '3', expiryBarcode: offer.barcode }],
          }),
        )
        .expect(201)
    ).body as OrderJson;
    await orders.submit(draft.id).expect(200);
    const pick = pipeline.stages.find((stage) => stage.action === 'PICK');
    const sell = pipeline.stages.find((stage) => stage.action === 'SALE');
    if (!pick || !sell) throw new Error('missing stages');
    await http()
      .post(`/api/v1/sales-orders/${draft.id}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: pick.id })
      .expect(200);
    const current = await orders.get(draft.id);
    await http()
      .post(`/api/v1/sales-orders/${draft.id}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({
        lines: current.lines.map((line) => ({ lineId: line.id, qty: '2', binId: shelf.id })),
      })
      .expect(200);
    const prices = pricingApi(app, admin);
    const profile = await prices.profile('Synthetic wholesale bonus price');
    await prices.terms(p.id, '1500', profile, null);
    await http()
      .post(`/api/v1/sales-orders/${draft.id}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: sell.id })
      .expect(200);
    expect((await detail(approved.itemId)).markdowns[0]?.qtySold).toBe('2');
    const invoice = await sql.query<{ total: string }>(
      'select total::text from invoices where order_id=$1',
      [draft.id],
    );
    expect(invoice.rows[0]?.total).toBe('3000.00');
    expect((await orders.get(draft.id)).total).toBe('3000');
  });
});
