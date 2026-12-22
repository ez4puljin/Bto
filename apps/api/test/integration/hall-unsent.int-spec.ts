import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createHttpApp } from '../harness/apps';
import { idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer } from '../harness/identity';
import {
  expectReconciled,
  inventoryApi,
  postReceipt,
  type WarehouseJson,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { posActors, posStore } from '../harness/pos';

interface ReportJson {
  rows: {
    productId: number;
    warehouseId: number;
    firstReceivedAt: string | null;
    daysWaiting: number | null;
    homeFree: string;
    saleReady: boolean;
    orderedQty: string | null;
    suggestQty: string | null;
  }[];
  locations: { warehouseId: number; count: number }[];
}

/**
 * «Заалд гараагүй» (ADR-0390): what a receipt brought to its home warehouse and no hall ever held;
 * the opening stock only when asked for; «Заалд гаргахгүй» takes a product off and puts it back.
 * Synthetic data only.
 */
describe('goods no hall ever held', () => {
  let app: NestExpressApplication;
  let admin: string;
  let wh: WarehouseJson;
  let store: Awaited<ReturnType<typeof posStore>>;
  let supplierId: number;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createHttpApp();
    admin = (await posActors(app)).admin;
    store = await posStore(app, admin, 'HUN');
    wh = await inventoryApi(app, admin).warehouse('HUNW');
    supplierId = (await partnersApi(app, admin).supplier({ name: 'Нийлүүлэгч HUN' })).id;
  });
  afterAll(async () => {
    await expectReconciled(app);
    await app.close();
  });

  const receive = async (product: ProductJson, qty: string) => {
    const draft = await http()
      .post('/api/v1/receipts')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        supplierId,
        lines: [{ productUnitId: unitOf(product, 'PCS').id, enteredQty: qty, docUnitPrice: '700' }],
      })
      .expect(201);
    await postReceipt(app, admin, (draft.body as { id: number }).id);
  };
  const report = async (query: Record<string, string> = {}): Promise<ReportJson> =>
    (
      await http()
        .get('/api/v1/reports/stock-outs/unsent')
        .query({ warehouseId: String(wh.id), ...query })
        .set(bearer(admin))
        .expect(200)
    ).body as ReportJson;
  const idsOf = async (query: Record<string, string> = {}) =>
    (await report(query)).rows.map((row) => row.productId).sort((a, b) => a - b);
  const skip = async (productId: number, on: boolean) =>
    (
      await http()
        .post('/api/v1/pos/stock-outs/hall-skips')
        .set(bearer(admin))
        .set(idempotency())
        .send({ productIds: [productId], skip: on })
        .expect(200)
    ).body as { changed: number };

  it('lists received goods no hall held, and hides what no hall sells', async () => {
    const unsent = await store.product('9301', 'Шинэ цай', '1000', '0');
    const inHall = await store.product('9302', 'Заалны цай', '1000', '4');
    const opening = await store.product('9303', 'Эхний цай', '1000', '0');
    const nowhere = await store.product('9304', 'Байхгүй цай', '1000', '0');
    const inventory = inventoryApi(app, admin);
    const shelf = (await inventory.bin(wh.id, 'A-01-01')).id;
    for (const product of [unsent, inHall, opening, nowhere]) {
      await inventory.homeShelf(product.id, wh.id, shelf);
    }
    await receive(unsent, '20');
    await receive(unsent, '5');
    await receive(inHall, '10');
    const adjustment = (
      await http()
        .post('/api/v1/adjustments')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          warehouseId: wh.id,
          reason: 'SURPLUS',
          lines: [
            {
              productUnitId: unitOf(opening, 'PCS').id,
              enteredQty: '7',
              binId: shelf,
              unitCost: '700',
            },
          ],
        })
        .expect(201)
    ).body as { id: number };
    await http().post(`/api/v1/adjustments/${adjustment.id}/submit`).set(bearer(admin)).expect(200);
    await http()
      .post(`/api/v1/adjustments/${adjustment.id}/post`)
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(200);

    const list = await report();
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0]).toMatchObject({
      productId: unsent.id,
      warehouseId: wh.id,
      daysWaiting: 0,
      homeFree: '25',
      saleReady: true,
      orderedQty: null,
      suggestQty: '1',
    });
    expect(list.rows[0]?.firstReceivedAt).not.toBeNull();
    expect(list.locations.find((place) => place.warehouseId === wh.id)?.count).toBe(1);
    expect(await idsOf({ opening: 'true' })).toEqual([unsent.id, opening.id].sort((a, b) => a - b));
    expect(await idsOf({ q: 'Заалны' })).toEqual([]);

    expect(await skip(unsent.id, true)).toEqual({ changed: 1 });
    expect(await skip(unsent.id, true)).toEqual({ changed: 0 });
    expect(await idsOf()).toEqual([]);
    expect(await idsOf({ hidden: 'true' })).toEqual([unsent.id]);
    expect(await skip(unsent.id, false)).toEqual({ changed: 1 });
    expect(await idsOf()).toEqual([unsent.id]);

    // The hall held it once: gone for good.
    await store.restock(unsent, '1');
    expect(await idsOf()).toEqual([]);
  });

  it('is ordered and hidden only by those who order for the halls', async () => {
    await http().get('/api/v1/reports/stock-outs/unsent').expect(401);
    await http()
      .post('/api/v1/pos/stock-outs/hall-skips')
      .set(idempotency())
      .send({ productIds: [1], skip: true })
      .expect(401);
  });
});
