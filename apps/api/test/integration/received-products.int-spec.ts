import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, customRoleUser, login, seedUser } from '../harness/identity';
import {
  costReceiptAsTyped,
  inventoryApi,
  postReceipt,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

/** «Агуулахад буусан бараа» by receipts (owner 2026-12-23): list, ticked products, PDF history. */
describe('received products', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let reader: string;
  let outsider: string;
  let keeperId: number;
  let wh1: WarehouseJson;
  let wh2: WarehouseJson;
  let cola: ProductJson;
  let rice: ProductJson;
  let both: number;
  let second: number;
  const today = businessDate();
  const range = { from: today, to: today };
  const path = '/api/v1/reports/received-products';
  const http = () => request(app.getHttpServer());
  const get = (url: string, query: object, token = reader) =>
    http().get(url).query(query).set(bearer(token));

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const keeper = await seedUser(app, { roles: ['WAREHOUSE'] });
    const worker = (await login(app, keeper)).accessToken;
    const { rows } = await sql.query<{ id: string }>(`SELECT id FROM users WHERE username = $1`, [
      keeper.username,
    ]);
    keeperId = Number.parseInt(rows[0]?.id ?? '', 10);
    reader = await customRoleUser(app, admin, ['reports.view']);
    outsider = await customRoleUser(app, admin, ['finance.read']);
    const inventory = inventoryApi(app, admin);
    wh1 = await inventory.warehouse('WH1');
    wh2 = await inventory.warehouse('WH2');
    const supplierId = (await partnersApi(app, admin).supplier({ name: 'МСМ ХХК' })).id;
    const catalog = catalogApi(app, admin);
    const categoryId = await catalog.category('Ундаа');
    const baseUomId = await catalog.uomId('PCS');
    cola = await catalog.product({ sku: '10', name: 'Кола', categoryId, baseUomId });
    rice = await catalog.product({ sku: '11', name: 'Будаа', categoryId, baseUomId });
    await inventory.setHome(cola.id, wh1.id);
    await inventory.setHome(rice.id, wh2.id);
    const receive = async (products: ProductJson[]) => {
      const created = await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId,
          lines: products.map((product) => ({
            productUnitId: unitOf(product, 'PCS').id,
            enteredQty: '5',
            docUnitPrice: '1000',
          })),
        })
        .expect(201);
      const { id } = created.body as { id: number };
      await postReceipt(app, worker, id);
      return id;
    };
    both = await receive([cola, rice]);
    second = await receive([rice]);
  });

  afterAll(async () => {
    await sql.end();
    await app.close();
  });

  it('lists the receipts with their locations, receivers and price status', async () => {
    const all = await get(`${path}/receipts`, range).expect(200);
    expect(all.body.truncated).toBe(false);
    expect(all.body.receipts.map((row: { id: number }) => row.id)).toEqual([second, both]);
    expect(all.body.receipts[1]).toMatchObject({
      supplierName: 'МСМ ХХК',
      date: today,
      products: 2,
      priceStatus: 'UNCHECKED',
      waitingPrices: 0,
      receivers: [{ id: keeperId }],
    });
    expect(all.body.receipts[1].warehouses.map((w: { id: number }) => w.id).sort()).toEqual(
      [wh1.id, wh2.id].sort(),
    );
    const one = await get(`${path}/receipts`, { ...range, warehouseIds: wh1.id }).expect(200);
    expect(one.body.receipts).toHaveLength(1);
    expect(one.body.receipts[0]).toMatchObject({
      id: both,
      products: 1,
      warehouses: [{ id: wh1.id, name: wh1.name }],
    });
  });

  it('follows the price review: checked with a price waiting, then answered', async () => {
    await costReceiptAsTyped(app, admin, both);
    const statusOf = async () => {
      const list = await get(`${path}/receipts`, range).expect(200);
      const row = list.body.receipts.find((item: { id: number }) => item.id === both);
      return [row.priceStatus, row.waitingPrices];
    };
    // No price rule for the supplier: both prices wait for a person.
    expect(await statusOf()).toEqual(['REVIEWING', 2]);
    await sql.query(
      `INSERT INTO price_reviews (event_id, product_id, outcome, price, reviewed_by)
       SELECT id, product_id, 'KEPT', NULL, $2 FROM base_price_events WHERE receipt_id = $1`,
      [both, keeperId],
    );
    expect(await statusOf()).toEqual(['REVIEWED', 0]);
  });

  it('takes the products of the ticked receipts only', async () => {
    const skus = async (query: object) =>
      (await get(path, { ...range, ...query }).expect(200)).body.products
        .map((row: { sku: string }) => row.sku)
        .sort();
    expect(await skus({})).toEqual(['10', '11']);
    expect(await skus({ receiptIds: `${second}` })).toEqual(['11']);
    expect(await skus({ receiptIds: `${both},${second}`, warehouseIds: wh1.id })).toEqual(['10']);
    await get(path, { ...range, receiptIds: '1,x' }).expect(422);
  });

  it('keeps who downloaded a PDF and with which conditions', async () => {
    const body = {
      ...range,
      warehouseIds: [wh2.id],
      receiptIds: [both, second],
      receiverId: keeperId,
      price: 'open',
    };
    const key = idempotency();
    const post = (token: string, sent: object, header = idempotency()) =>
      http().post(`${path}/pdfs`).set(bearer(token)).set(header).send(sent);
    await post(reader, body, key).expect(204);
    await post(reader, body, key).expect(204);
    const list = await get(`${path}/pdfs`, {}).expect(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({
      ...range,
      warehouses: [{ id: wh2.id, name: wh2.name }],
      receiver: { id: keeperId },
      price: 'open',
      products: 1,
      receipts: [{ id: both }, { id: second }],
    });
    expect(list.body.data[0].userName).not.toBe('');
    await post(reader, { ...body, receiptIds: [] }).expect(422);
    await post(outsider, body).expect(403);
    await get(`${path}/pdfs`, {}, outsider).expect(403);
    await get(`${path}/receipts`, range, outsider).expect(403);
  });
});
