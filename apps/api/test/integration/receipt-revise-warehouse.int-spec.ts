import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, postReceipt } from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface ReceiptJson {
  id: number;
  lines: { id: number; productId: number; warehouseId: number; enteredQty: string }[];
  revisions: {
    changes: { kind: string; warehouseName: string; warehouseNameBefore: string | null }[];
  }[];
}

/**
 * Owner 2026-12-16 (receipt R-20261214-0005): a product received into Жижиглэн was found to belong
 * to Гэрээт, and its home was changed. The posted receipt's «Засах» moves the line to the new
 * warehouse: its goods leave the old warehouse and come into the new one under the same number, and
 * the receipt's history says where the line lay before.
 */
describe('a posted receipt’s line moves to another warehouse', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let supplierId: number;
  let first: number;
  let second: number;
  let store: number;
  let item: ProductJson;
  const http = () => request(app.getHttpServer());
  const onHand = async (warehouseId: number) =>
    (
      await sql.query<{ q: string }>(
        `SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_ledger
          WHERE warehouse_id = $1 AND product_id = $2`,
        [warehouseId, item.id],
      )
    ).rows[0]?.q;
  const revise = (id: number, lines: Record<string, unknown>[]) =>
    http()
      .post(`/api/v1/receipts/${id}/revise`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ lines, reason: 'Гэрээтийн бараа' });

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    first = (await inventory.warehouse('RRW1')).id;
    second = (await inventory.warehouse('RRW2')).id;
    store = (await inventory.warehouse('RRW3', 'STORE')).id;
    supplierId = (await partnersApi(app, admin).supplier({ name: 'RRW нийлүүлэгч' })).id;
    const catalog = catalogApi(app, admin);
    item = await catalog.product({
      sku: '9974301',
      name: 'RRW шоколад',
      categoryId: await catalog.category('RRW чихэр'),
      baseUomId: await catalog.uomId('PCS'),
    });
    await inventory.setHome(item.id, first);
  });
  afterAll(async () => {
    if (app) await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it('moves the goods and writes the move into the history', async () => {
    const draft = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId,
        lines: [
          { productUnitId: unitOf(item, 'PCS').id, enteredQty: '160', docUnitPrice: '12200' },
          { productUnitId: unitOf(item, 'PCS').id, enteredQty: '40', docUnitPrice: '12200' },
        ],
      })
      .expect(201);
    const id = (draft.body as { id: number }).id;
    await postReceipt(app, admin, id);
    expect(await onHand(first)).toBe('200.000');
    await inventoryApi(app, admin).setHome(item.id, second);

    const posted = (await http().get(`/api/v1/receipts/${id}`).set(bearer(admin)).expect(200))
      .body as ReceiptJson;
    const [big, small] = posted.lines;
    if (!big || !small) throw new Error('two lines expected');

    // A wholesale line does not move into a store.
    await revise(id, [
      {
        lineId: big.id,
        productUnitId: unitOf(item, 'PCS').id,
        enteredQty: '160',
        warehouseId: store,
      },
      { lineId: small.id, productUnitId: unitOf(item, 'PCS').id, enteredQty: '40' },
    ]).expect(422);

    const moved = (
      await revise(id, [
        {
          lineId: big.id,
          productUnitId: unitOf(item, 'PCS').id,
          enteredQty: '160',
          warehouseId: second,
        },
        { lineId: small.id, productUnitId: unitOf(item, 'PCS').id, enteredQty: '40' },
      ]).expect(200)
    ).body as ReceiptJson;

    expect(await onHand(first)).toBe('40.000');
    expect(await onHand(second)).toBe('160.000');
    expect(moved.lines.map((line) => line.warehouseId).sort()).toEqual([first, second].sort());
    expect(moved.revisions[0]?.changes).toEqual([
      expect.objectContaining({
        kind: 'CHANGED',
        warehouseName: 'Агуулах RRW2',
        warehouseNameBefore: 'Агуулах RRW1',
      }),
    ]);
    const layers = await sql.query<{ warehouse_id: number; q: string }>(
      `SELECT warehouse_id::int, sum(qty_left)::text AS q FROM stock_cost_layers
        WHERE product_id = $1 GROUP BY warehouse_id ORDER BY warehouse_id`,
      [item.id],
    );
    expect(layers.rows).toEqual([
      { warehouse_id: first, q: '40.000' },
      { warehouse_id: second, q: '160.000' },
    ]);
  });
});
