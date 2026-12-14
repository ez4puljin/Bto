import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { ReceiptsService } from '../../src/modules/inventory';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import {
  costReceiptAsTyped,
  expectReconciled,
  inventoryApi,
  postReceipt,
} from '../harness/inventory';
import { partnersApi } from '../harness/partners';

/**
 * Erkhet's last 2026 receipt prices (ADR-0353): a reference table read by its own route for cost
 * holders; Bto's own last receipt prices (`GET /receipts/last-prices`, `ReceiptsService.lastPrices`,
 * the price alerts, supplier returns and order estimates behind it) never see it. The web shows the
 * newer of the two. Synthetic data only.
 */
describe('Erkhet last receipt prices', () => {
  let app: NestExpressApplication;
  let migrator: Client;
  let appSql: Client;
  let admin: string;
  let worker: string;
  let costClerk: string;
  let onlyErkhet: ProductJson;
  let both: ProductJson;
  let neither: ProductJson;
  let receiptId: number;
  let receiptNumber: string;
  const http = () => request(app.getHttpServer());
  const today = businessDate();
  const older = addDays(today, -30);

  const insertRow = (productId: number, price: string, date: string, partner: string | null) =>
    migrator.query(
      `INSERT INTO erkhet_last_receipt_prices
              (product_id, erkhet_code, unit_price, receipt_date, doc_number, partner_code,
               partner_name, location_code, location_name, source)
       VALUES ($1, $2, $3, $4, $5, NULL, $6, 'L1', 'Төв агуулах ЭҮ', 'test.csv')`,
      [productId, `E${productId}`, price, date, `ЭБ-${productId}`, partner],
    );
  const erkhetPrices = async (token: string, ids: number[], status = 200) =>
    (
      await http()
        .get('/api/v1/erkhet/last-receipt-prices')
        .query(ids.map((id) => `productIds=${id}`).join('&'))
        .set(bearer(token))
        .expect(status)
    ).body as Record<string, unknown>[];
  const btoPrices = async (ids: number[]) =>
    (
      await http()
        .get('/api/v1/receipts/last-prices')
        .query(ids.map((id) => `productIds=${id}`).join('&'))
        .set(bearer(costClerk))
        .expect(200)
    ).body as Record<string, unknown>[];

  beforeAll(async () => {
    app = await createHttpApp();
    migrator = await connectAs('migrator');
    appSql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    worker = (await login(app, await seedUser(app, { roles: ['WAREHOUSE'] }))).accessToken;
    costClerk = (await login(app, await seedUser(app, { roles: ['WAREHOUSE', 'ACCOUNTANT'] })))
      .accessToken;
    const inventory = inventoryApi(app, admin);
    const wh = await inventory.warehouse('ELR');
    const supplier = (await partnersApi(app, admin).supplier({ name: 'Нийлүүлэгч ЭҮ' })).id;
    const catalog = catalogApi(app, admin);
    const category = await catalog.category('Бараа ЭҮ');
    const pcs = await catalog.uomId('PCS');
    const product = (sku: string, name: string) =>
      catalog.product({ sku, name, categoryId: category, baseUomId: pcs });
    onlyErkhet = await product('7801', 'Зөвхөн Эрхэт ЭҮ');
    both = await product('7802', 'Хоёулаа ЭҮ');
    neither = await product('7803', 'Аль нь ч биш ЭҮ');
    await inventory.setHome(both.id, wh.id);

    const draft = (
      await http()
        .post('/api/v1/receipts')
        .set(bearer(admin))
        .set(idempotency())
        .send({
          supplierId: supplier,
          supplierDocDate: today,
          lines: [{ productUnitId: unitOf(both, 'PCS').id, enteredQty: '2', docAmount: '2400' }],
        })
        .expect(201)
    ).body as { id: number };
    const posted = (await postReceipt(app, admin, draft.id)).body as { id: number; number: string };
    await costReceiptAsTyped(app, admin, posted.id);
    receiptId = posted.id;
    receiptNumber = posted.number;

    await insertRow(onlyErkhet.id, '1850.4754', '2026-11-20', 'Эрхэт нийлүүлэгч ЭҮ');
    await insertRow(both.id, '999.995', older, null);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await migrator.end();
    await appSql.end();
    await app.close();
  });

  it('answers the reference rows asked for, rounded to two decimals HALF_UP', async () => {
    expect(await erkhetPrices(costClerk, [onlyErkhet.id, both.id, neither.id])).toEqual([
      {
        productId: onlyErkhet.id,
        erkhetCode: `E${onlyErkhet.id}`,
        docNumber: `ЭБ-${onlyErkhet.id}`,
        date: '2026-11-20',
        partnerName: 'Эрхэт нийлүүлэгч ЭҮ',
        locationName: 'Төв агуулах ЭҮ',
        basePrice: '1850.48',
      },
      {
        productId: both.id,
        erkhetCode: `E${both.id}`,
        docNumber: `ЭБ-${both.id}`,
        date: older,
        partnerName: null,
        locationName: 'Төв агуулах ЭҮ',
        basePrice: '1000.00',
      },
    ]);
    expect(await erkhetPrices(costClerk, [neither.id])).toEqual([]);
  });

  it('leaves Bto’s own last receipt prices on Bto’s receipts only', async () => {
    expect(await btoPrices([onlyErkhet.id, both.id, neither.id])).toEqual([
      {
        productId: both.id,
        receiptId,
        receiptNumber,
        date: today,
        supplierName: 'Нийлүүлэгч ЭҮ',
        unitName: 'ш',
        unitPrice: '1200.00',
        basePrice: '1200.00',
      },
    ]);
    const service = await app.get(ReceiptsService).lastPrices([onlyErkhet.id, both.id, neither.id]);
    expect(service.map((price) => [price.productId, price.receiptId])).toEqual([
      [both.id, receiptId],
    ]);
  });

  it('is cost data: refused without the cost right, and needs the products', async () => {
    await erkhetPrices(worker, [onlyErkhet.id], 403);
    await http().get('/api/v1/erkhet/last-receipt-prices').set(bearer(admin)).expect(422);
    const tooMany = Array.from({ length: 51 }, (_, i) => i + 1);
    await erkhetPrices(admin, tooMany, 422);
  });

  it('is read-only to the api and refuses a price that is not positive', async () => {
    expect(
      await sqlStateOf(
        appSql.query(`UPDATE erkhet_last_receipt_prices SET unit_price = 1 WHERE product_id = $1`, [
          onlyErkhet.id,
        ]),
      ),
    ).toBe('42501');
    expect(
      await sqlStateOf(
        appSql.query(`DELETE FROM erkhet_last_receipt_prices WHERE product_id = $1`, [both.id]),
      ),
    ).toBe('42501');
    expect(await sqlStateOf(insertRow(neither.id, '0', today, null))).toBe('23514');
    expect(await sqlStateOf(insertRow(neither.id, 'NaN', today, null))).toBe('23514');
    expect(await sqlStateOf(insertRow(9_999_999, '10', today, null))).toBe('23503');
  });
});
