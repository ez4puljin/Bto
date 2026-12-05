import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { PriceChangesService } from '../../src/modules/pricing';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, postReceipt } from '../harness/inventory';
import { partnersApi } from '../harness/partners';

interface SettingsJson {
  version: number;
}

const jpeg = (size: number) => {
  const body = Buffer.alloc(size, 7);
  body.set([0xff, 0xd8, 0xff]);
  return body;
};

/**
 * Prices set by themselves (ADR-0287): a receipt prices each product from its own supplier line
 * and completes it, registration prices from the invoice price typed, a changed line reprices on
 * request, and every change is on the one list with its cause.
 */
describe('automatic prices from supplier rules', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let supplierId: number;
  let warehouseId: number;
  let plain: number;
  let special: number;
  let pcs: number;
  let box: number;
  let version = 0;
  let sequence = 0;
  const http = () => request(app.getHttpServer());
  const auth = () => bearer(admin);

  const product = async (categoryId: number): Promise<ProductJson> => {
    const result = await catalogApi(app, admin).product({
      sku: String(9977700 + ++sequence),
      name: 'Synthetic automatic price ' + sequence,
      categoryId,
      baseUomId: pcs,
      units: [{ uomId: box, factorToBase: '12' }],
    });
    await inventoryApi(app, admin).setHome(result.id, warehouseId);
    return result;
  };
  const receive = async (item: ProductJson, boxPrice: string): Promise<number> => {
    const draft = await http()
      .post('/api/v1/receipts')
      .set(auth())
      .set(idempotency())
      .send({
        supplierId,
        lines: [{ productUnitId: unitOf(item, 'BOX').id, enteredQty: '1', docUnitPrice: boxPrice }],
      })
      .expect(201);
    const id = (draft.body as { id: number }).id;
    await postReceipt(app, admin, id);
    return id;
  };
  const state = async (productId: number) =>
    (
      await sql.query<{ price: string; retail: string; ready: boolean }>(
        `SELECT pp.warehouse_price::text AS price, v.retail_markup_pct::text AS retail,
                p.sale_ready_at IS NOT NULL AS ready
         FROM products p
         JOIN product_prices pp ON pp.product_id = p.id AND pp.valid_to IS NULL
         JOIN price_profile_versions v ON v.profile_id = pp.profile_id AND v.valid_to IS NULL
         WHERE p.id = $1`,
        [productId],
      )
    ).rows[0];
  const causes = async (productId: number) =>
    (await app.get(PriceChangesService, { strict: false }).list({ productIds: [productId] })).data;
  const settings = async (categoryPct: string) => {
    const saved = await http()
      .put('/api/v1/pricing/supplier-settings/' + supplierId)
      .set(auth())
      .set(idempotency())
      .send({
        expectedVersion: version,
        enabled: true,
        rules: [
          { scope: 'ALL', markupPct: '10', markupAmount: '0', rounding: 'WHOLE', retail: null },
          {
            scope: 'CATEGORY',
            categoryId: special,
            markupPct: categoryPct,
            markupAmount: '0',
            rounding: 'WHOLE',
            retail: {
              markupPct: '30',
              markupAmount: '0',
              rounding: 'WHOLE',
              bulkMinQty: null,
              bulkMarkupPct: null,
              tillIds: null,
            },
          },
        ],
      })
      .expect(200);
    version = (saved.body as SettingsJson).version;
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    warehouseId = (await inventoryApi(app, admin).warehouse('SAP')).id;
    supplierId = (await partnersApi(app, admin).supplier({ name: 'Synthetic automatic prices' }))
      .id;
    const catalog = catalogApi(app, admin);
    plain = await catalog.category('Synthetic automatic plain');
    special = await catalog.category('Synthetic automatic special');
    pcs = await catalog.uomId('PCS');
    box = await catalog.uomId('BOX');
    await settings('20');
  });
  afterAll(async () => {
    await expectReconciled(app);
    await sql?.end();
    await app?.close();
  });

  it("prices a new product from its category's line at its first receipt and completes it", async () => {
    const fine = await product(special);
    const common = await product(plain);
    const receiptId = await receive(fine, '12000');
    await receive(common, '12000');
    // 12,000 a box of 12 is 1,000 a piece: + 20 % in the category, + 10 % elsewhere.
    expect(await state(fine.id)).toEqual({ price: '1200.00', retail: '30.00', ready: true });
    expect(await state(common.id)).toMatchObject({ price: '1100.00', ready: true });
    expect(await causes(fine.id)).toMatchObject([
      {
        cause: 'NEW_PRODUCT',
        oldBasePrice: null,
        newBasePrice: '1200',
        receiptId,
        supplierId,
      },
    ]);

    // The next receipt at a higher invoice price raises the selling price the same day.
    await receive(fine, '24000');
    expect(await state(fine.id)).toMatchObject({ price: '2400.00', retail: '30.00' });
    expect(
      (await causes(fine.id)).map((one) => [one.cause, one.oldBasePrice, one.newBasePrice]),
    ).toEqual([
      ['RECEIPT', '1200', '2400'],
      ['NEW_PRODUCT', null, '1200'],
    ]);
  });

  it('reprices from the last receipt when the line changed, on request', async () => {
    const item = await product(special);
    await receive(item, '12000');
    await settings('50');
    // A changed line alone moves nothing.
    expect(await state(item.id)).toMatchObject({ price: '1200.00' });
    const done = await http()
      .post(`/api/v1/pricing/supplier-rules/${supplierId}/reprice`)
      .set(auth())
      .set(idempotency())
      .expect(200);
    expect((done.body as { changed: number }).changed).toBeGreaterThanOrEqual(1);
    expect(await state(item.id)).toMatchObject({ price: '1500.00' });
    expect((await causes(item.id))[0]).toMatchObject({
      cause: 'RULE_CHANGE',
      oldBasePrice: '1200',
      newBasePrice: '1500',
    });
    // A second run finds every price where its line puts it.
    const again = await http()
      .post(`/api/v1/pricing/supplier-rules/${supplierId}/reprice`)
      .set(auth())
      .set(idempotency())
      .expect(200);
    expect((again.body as { changed: number }).changed).toBe(0);
    await settings('20');
  });

  it('previews and writes the prices of a product registered with its invoice price', async () => {
    const preview = await http()
      .get(`/api/v1/pricing/supplier-rules/${supplierId}/preview`)
      .query({ categoryId: special, purchasePrice: '1000' })
      .set(auth())
      .expect(200);
    expect(preview.body).toEqual({
      configured: true,
      scope: 'CATEGORY',
      warehousePrice: '1200',
      retailPrice: '1560',
      retailBulkPrice: null,
      retailBulkMinQty: null,
    });
    const other = (await partnersApi(app, admin).supplier({ name: 'Synthetic no rules' })).id;
    const none = await http()
      .get(`/api/v1/pricing/supplier-rules/${other}/preview`)
      .query({ categoryId: special, purchasePrice: '1000' })
      .set(auth())
      .expect(200);
    expect(none.body).toMatchObject({ configured: false, warehousePrice: null });

    const ids: number[] = [];
    for (const [kind, size] of [
      ['catalog.product_image', 2048],
      ['catalog.product_thumb', 512],
    ] as const) {
      const content = jpeg(size);
      const issued = await http()
        .post('/api/v1/files/presign')
        .set(auth())
        .send({ kind, contentType: 'image/jpeg', sizeBytes: content.length })
        .expect(201);
      const file = issued.body as { uploadUrl: string; fileId: number };
      await http().put(file.uploadUrl).set('Content-Type', 'image/jpeg').send(content).expect(204);
      ids.push(file.fileId);
    }
    const body = (sku: string, supplier: number, purchasePrice: string | null) => ({
      sku,
      name: 'Synthetic registered ' + sku,
      categoryId: special,
      baseUomId: pcs,
      boxFactor: '12',
      supplierId: supplier,
      homeWarehouseId: warehouseId,
      images: [{ imageFileId: ids[0], thumbFileId: ids[1] }],
      purchasePrice,
    });
    const priced = await http()
      .post('/api/v1/product-registrations')
      .set(auth())
      .set('Idempotency-Key', randomUUID())
      .send(body('9977801', supplierId, '1000'))
      .expect(201);
    const made = priced.body as { productId: number; priced: boolean };
    expect(made.priced).toBe(true);
    expect(await state(made.productId)).toEqual({ price: '1200.00', retail: '30.00', ready: true });
    expect(await causes(made.productId)).toMatchObject([
      { cause: 'NEW_PRODUCT', oldBasePrice: null, newBasePrice: '1200', receiptId: null },
    ]);
  });
});
