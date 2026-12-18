import type { NestExpressApplication } from '@nestjs/platform-express';
import { CustomerAppAccountsService } from '../../src/modules/partners/services/customer-app-accounts.service';
import { createHttpApp } from '../harness/apps';
import { type AppStore, appAccountApi, appStore } from '../harness/customer-app';
import { login, seedUser } from '../harness/identity';

interface MeJson {
  ordersHeld: boolean;
}

/**
 * The month's settlement hold of «Оргил» (owner 2026-12-18, ADR-0377): «Мөрөн» stores on the 21st,
 * «Орон нутаг» on the 1st; a held store still signs in, sees only the message and cannot order;
 * «Аппыг нээх» lifts it and a second run of the same month holds it no more.
 */
describe('customer app month hold (ADR-0377)', () => {
  let app: NestExpressApplication;
  let office: string;
  let town: AppStore;
  let rural: AppStore;
  const hold = (today: string) => app.get(CustomerAppAccountsService).holdForMonthClose(today);
  const held = async (store: AppStore) =>
    ((await store.api.get('/me').expect(200)).body as MeJson).ordersHeld;
  const order = { fulfilment: 'PICKUP', deliveryDate: '2099-01-21', paymentMethod: 'CASH' };

  beforeAll(async () => {
    app = await createHttpApp();
    office = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    town = await appStore(app, office, { settlementGroup: 'DAY_20' });
    rural = await appStore(app, office, { settlementGroup: 'MONTH_END' });
  });
  afterAll(async () => {
    await app.close();
  });

  it('holds nothing on an ordinary day', async () => {
    expect(await hold('2099-01-18')).toEqual([]);
    expect(await held(town)).toBe(false);
    expect(await held(rural)).toBe(false);
  });

  it('holds «Мөрөн» on the 21st: signed in, no order, the card shows the hold', async () => {
    const result = await hold('2099-01-21');
    expect(result).toEqual([
      expect.objectContaining({ group: 'DAY_20', period: 'DAY_20:2099-01' }),
    ]);
    expect(result[0]?.held).toBeGreaterThanOrEqual(1);
    expect(await held(town)).toBe(true);
    expect(await held(rural)).toBe(false);
    const refused = await town.api
      .send({ ...order, lines: [{ productUnitId: 1, qty: '1' }] })
      .expect(409);
    expect((refused.body as { code: string }).code).toBe('CUSTOMER_ORDERS_HELD');
    const card = (await appAccountApi(app, office).get(town.customerId).expect(200)).body as {
      account: { status: string; ordersHeldAt: string | null };
    };
    expect(card.account.status).toBe('ACTIVE');
    expect(card.account.ordersHeldAt).not.toBeNull();
  });

  it('lifts the hold with «Аппыг нээх» and never holds the same month twice', async () => {
    const opened = (await appAccountApi(app, office).enable(town.customerId).expect(200)).body as {
      ordersHeldAt: string | null;
    };
    expect(opened.ordersHeldAt).toBeNull();
    expect(await held(town)).toBe(false);
    await hold('2099-01-22');
    expect(await held(town)).toBe(false);
  });

  it('holds «Орон нутаг» on the 1st, and a closed app stays closed', async () => {
    await appAccountApi(app, office).disable(town.customerId).expect(200);
    await hold('2099-02-01');
    expect(await held(rural)).toBe(true);
    const card = (await appAccountApi(app, office).get(town.customerId).expect(200)).body as {
      account: { status: string; ordersHeldAt: string | null };
    };
    expect(card.account).toMatchObject({ status: 'DISABLED', ordersHeldAt: null });
  });
});
