import type { INestApplicationContext } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { addDays, businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { LabelFollowUpNotifier } from '../../src/modules/notifications/services/label-follow-up-notifier';
import { connectAs, createHttpApp, createWorker } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { posActors, posStore } from '../harness/pos';
import { pricingApi } from '../harness/pricing';

interface ChangeJson {
  productId: number;
  oldPrice: string | null;
  newPrice: string;
  changes: number;
  status: 'printed' | 'pending' | 'not_sold';
  printedAt: string | null;
  printedByName: string | null;
  tillCode: string | null;
}
interface ChangesJson {
  counts: { changed: number; printed: number; pending: number; notSold: number };
  rows: ChangeJson[];
  truncated: boolean;
}

/**
 * «Үнийн өөрчлөлт» (ADR-0288): a changed price waits for its label until a seller prints it; a
 * product no till sells needs none; a station's job that did not print does not count; the
 * morning notice tells the holders of `pricing.labels.followup` once. Synthetic data only.
 */
describe('price changes and their labels', () => {
  let app: NestExpressApplication;
  let worker: INestApplicationContext;
  let sql: Client;
  let admin: string;
  let cashier: string;
  let store: Awaited<ReturnType<typeof posStore>>;
  let cola: ProductJson;
  let water: ProductJson;
  let raw: ProductJson;
  const today = businessDate();
  const http = () => request(app.getHttpServer());

  const changes = async (token = admin): Promise<ChangesJson> =>
    (
      await http()
        .get('/api/v1/price-labels/changes')
        .query({ dateFrom: today, dateTo: today })
        .set(bearer(token))
        .expect(200)
    ).body as ChangesJson;
  const rowOf = (body: ChangesJson, product: ProductJson) =>
    body.rows.find((row) => row.productId === product.id);

  beforeAll(async () => {
    app = await createHttpApp();
    worker = await createWorker();
    sql = await connectAs('app');
    admin = (await posActors(app)).admin;
    store = await posStore(app, admin, 'LF');
    cola = await store.product('9511', 'Кола өөрчлөлт', '1000', '0');
    water = await store.product('9512', 'Ус өөрчлөлт', '500', '0');
    // Priced but never completed for sale: no till sells it.
    const catalog = catalogApi(app, admin);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Өөрчлөлт LF');
    raw = await catalog.product({
      sku: '9513',
      name: 'Түүхий өөрчлөлт',
      categoryId: await catalog.category('Түүхий LF'),
      baseUomId: await catalog.uomId('PCS'),
    });
    await pricing.terms(raw.id, '300', profile, null);
    const seller = await seedUser(app, { roles: ['POS_CASHIER'] });
    await store.pos.setPin(seller.id, '112244').expect(200);
    await store.pos.setCashierTills(seller.id, [store.till.id]).expect(200);
    cashier = (await login(app, seller)).accessToken;
    // The prices change: the label on the shelf is now wrong.
    const termsOf = async (product: ProductJson, price: string) => {
      const view = (
        await http()
          .get('/api/v1/product-prices')
          .query({ productId: product.id })
          .set(bearer(admin))
          .expect(200)
      ).body as { current: { profileId: number; wholeUomId: number | null } };
      await pricing.terms(product.id, price, view.current.profileId, view.current.wholeUomId);
    };
    await termsOf(cola, '1200');
    await termsOf(water, '600');
    await termsOf(raw, '350');
  });

  afterAll(async () => {
    await sql?.end();
    await worker?.close();
    await app?.close();
  });

  it('lists the changed products as waiting, and a product no till sells as needing none', async () => {
    const body = await changes();
    expect(rowOf(body, cola)).toMatchObject({
      oldPrice: '1000',
      newPrice: '1200',
      status: 'pending',
      printedAt: null,
    });
    expect(rowOf(body, water)).toMatchObject({ status: 'pending' });
    expect(rowOf(body, raw)).toMatchObject({
      oldPrice: '300',
      newPrice: '350',
      status: 'not_sold',
    });
    expect(body.counts.pending).toBeGreaterThanOrEqual(2);
    expect(body.counts.changed).toBe(
      body.counts.printed + body.counts.pending + body.counts.notSold,
    );
    expect(body.truncated).toBe(false);
  });

  it('is the holder’s list: a cashier is refused, and the days are checked', async () => {
    await http()
      .get('/api/v1/price-labels/changes')
      .query({ dateFrom: today, dateTo: today })
      .set(bearer(cashier))
      .expect(403);
    await http()
      .get('/api/v1/price-labels/changes')
      .query({ dateFrom: today, dateTo: addDays(today, -1) })
      .set(bearer(admin))
      .expect(422);
    await http()
      .get('/api/v1/price-labels/changes')
      .query({ dateFrom: addDays(today, -200), dateTo: today })
      .set(bearer(admin))
      .expect(422);
  });

  it('offers the seller the waiting products of the till', async () => {
    const waiting = (
      await http()
        .get('/api/v1/price-labels/pending')
        .query({ tillId: store.till.id })
        .set(bearer(cashier))
        .expect(200)
    ).body as { productId: number; oldPrice: string | null }[];
    const ids = waiting.map((one) => one.productId);
    expect(ids).toEqual(expect.arrayContaining([cola.id, water.id]));
    expect(ids).not.toContain(raw.id);
    expect(waiting.find((one) => one.productId === cola.id)?.oldPrice).toBe('1000');
  });

  it('counts a label printed from the phone, with who printed it and at which till', async () => {
    await http()
      .post('/api/v1/price-labels/escpos')
      .set(bearer(cashier))
      .send({ tillId: store.till.id, items: [{ productId: cola.id, copies: 2 }] })
      .expect(200);
    const prints = await sql.query<{ copies: number; price: string }>(
      'SELECT copies, price FROM price_label_prints WHERE product_id = $1',
      [cola.id],
    );
    expect(prints.rows).toHaveLength(1);
    expect(prints.rows[0]?.copies).toBe(2);
    const body = await changes();
    const row = rowOf(body, cola);
    expect(row).toMatchObject({
      status: 'printed',
      printedByName: expect.any(String) as string,
      tillCode: store.till.code,
    });
    expect(row?.printedAt).not.toBeNull();
    expect(rowOf(body, water)).toMatchObject({ status: 'pending' });
    const waiting = (
      await http()
        .get('/api/v1/price-labels/pending')
        .query({ tillId: store.till.id })
        .set(bearer(cashier))
        .expect(200)
    ).body as { productId: number }[];
    expect(waiting.map((one) => one.productId)).not.toContain(cola.id);
  });

  it('does not count a station’s job that did not print', async () => {
    const station = (
      await http()
        .post('/api/v1/printing/stations')
        .set(bearer(admin))
        .set(idempotency())
        // Nothing listens there: the job fails or stays unsent, never DONE.
        .send({ name: 'Хаалттай принтер LF', kind: 'network', host: '127.0.0.1', port: 9 })
        .expect(201)
    ).body as { station: { id: number } };
    await http()
      .post('/api/v1/price-labels/print')
      .set(bearer(cashier))
      .set(idempotency())
      .send({
        tillId: store.till.id,
        stationId: station.station.id,
        items: [{ productId: water.id, copies: 1 }],
      })
      .expect(201);
    const prints = await sql.query(
      'SELECT 1 FROM price_label_prints WHERE product_id = $1 AND job_id IS NOT NULL',
      [water.id],
    );
    expect(prints.rows).toHaveLength(1);
    expect(rowOf(await changes(), water)).toMatchObject({ status: 'pending', printedAt: null });
  });

  it('keeps the prints: app can neither change nor delete them', async () => {
    await expect(sql.query('UPDATE price_label_prints SET copies = 1')).rejects.toMatchObject({
      code: '42501',
    });
    await expect(sql.query('DELETE FROM price_label_prints')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('tells the holders once in the morning, and the bell shows it', async () => {
    const notifier = worker.get(LabelFollowUpNotifier, { strict: false });
    const tomorrow = addDays(today, 1);
    const first = await notifier.remind(tomorrow);
    expect(first.told).toBeGreaterThanOrEqual(1);
    expect((await notifier.remind(tomorrow)).told).toBe(0);
    const inbox = (await http().get('/api/v1/me/notifications').set(bearer(admin)).expect(200))
      .body as {
      data: { kind: string; priceLabels?: { date: string; changed: number; pending: number } }[];
    };
    const notice = inbox.data.find((one) => one.kind === 'PRICE_LABELS');
    expect(notice?.priceLabels?.date).toBe(today);
    expect(notice?.priceLabels?.pending).toBeGreaterThanOrEqual(1);
    expect(notice?.priceLabels?.changed).toBeGreaterThanOrEqual(3);
    // The cashier does not hold the right: nothing for them.
    const theirs = (await http().get('/api/v1/me/notifications').set(bearer(cashier)).expect(200))
      .body as { data: { kind: string }[] };
    expect(theirs.data.some((one) => one.kind === 'PRICE_LABELS')).toBe(false);
  });
});
