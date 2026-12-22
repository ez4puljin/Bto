import type { NestExpressApplication } from '@nestjs/platform-express';
import { isoWeekdayOf } from '@tugeel/shared/sales';
import { businessDate } from '@tugeel/shared/time';
import request from 'supertest';
import { createHttpApp } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { type CustomerJson, partnersApi } from '../harness/partners';

interface StopJson {
  customerId: number;
  name: string;
  planned: boolean;
  visit: { result: string; note: string | null } | null;
}
interface TodayJson {
  date: string;
  weekday: number;
  stops: StopJson[];
}
interface PlanDayJson {
  weekday: number;
  customers: { customerId: number }[];
}
/**
 * A rep's round and visits (ADR-0183): the office or the rep sets a weekday's stores, the day's
 * list joins them with the visits, the office reads the log; a visit no longer reports money taken
 * (ADR-0389). Synthetic data.
 */
describe('rep visits', () => {
  let app: NestExpressApplication;
  let admin: string;
  let rep: string;
  let repId: number;
  let otherRep: string;
  let shop: CustomerJson;
  let kiosk: CustomerJson;
  const today = businessDate();
  const weekday = isoWeekdayOf(today);
  const http = () => request(app.getHttpServer());
  const get = async <T>(path: string, token: string, query: Record<string, unknown> = {}) =>
    (await http().get(`/api/v1${path}`).query(query).set(bearer(token)).expect(200)).body as T;

  beforeAll(async () => {
    app = await createHttpApp();
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const seeded = await seedUser(app, { roles: ['SALES_REP'] });
    repId = seeded.id;
    rep = (await login(app, seeded)).accessToken;
    otherRep = (await login(app, await seedUser(app, { roles: ['SALES_REP'] }))).accessToken;
    const partners = partnersApi(app, admin);
    shop = await partners.customer({ name: 'Айлчлалын дэлгүүр' });
    kiosk = await partners.customer({ name: 'Айлчлалын мухлаг' });
  });
  afterAll(async () => {
    await app.close();
  });

  it('keeps a weekday of a round, set by the office or by the rep', async () => {
    const setDay = (token: string, path: string, customerIds: number[]) =>
      http().put(`/api/v1${path}`).set(bearer(token)).send({ customerIds });
    // The rep may not set another rep's round, the office may.
    await setDay(rep, `/rep-visits/plans/${repId}/${weekday}`, [shop.id]).expect(403);
    await setDay(admin, `/rep-visits/plans/${repId}/8`, [shop.id]).expect(422);
    await setDay(admin, `/rep-visits/plans/${repId}/${weekday}`, [shop.id, 999_999]).expect(422);
    const plan = (
      await setDay(admin, `/rep-visits/plans/${repId}/${weekday}`, [shop.id]).expect(200)
    ).body as PlanDayJson[];
    expect(plan).toHaveLength(7);
    expect(plan.find((day) => day.weekday === weekday)?.customers).toEqual([
      expect.objectContaining({ customerId: shop.id }),
    ]);
    // The rep reorders their own day; the other rep's week stays empty.
    await setDay(rep, `/sales-rep/plan/${weekday}`, [kiosk.id, shop.id]).expect(200);
    const own = await get<PlanDayJson[]>('/sales-rep/plan', rep);
    expect(own.find((day) => day.weekday === weekday)?.customers.map((c) => c.customerId)).toEqual([
      kiosk.id,
      shop.id,
    ]);
    const other = await get<PlanDayJson[]>('/sales-rep/plan', otherRep);
    expect(other.every((day) => day.customers.length === 0)).toBe(true);
    expect((await get<{ id: number }[]>('/rep-visits/reps', admin)).map((row) => row.id)).toEqual(
      expect.arrayContaining([repId]),
    );
  });

  it("joins the day's plan with the visits and logs them for the office", async () => {
    const before = await get<TodayJson>('/sales-rep/visits/today', rep);
    expect(before).toMatchObject({ date: today, weekday });
    expect(before.stops.map((stop) => [stop.customerId, stop.planned, stop.visit])).toEqual([
      [kiosk.id, true, null],
      [shop.id, true, null],
    ]);
    const visit = (body: Record<string, unknown>, token = rep) =>
      http().post('/api/v1/sales-rep/visits').set(bearer(token)).set(idempotency()).send(body);
    await visit({ customerId: shop.id, result: 'SLEPT' }).expect(422);
    await visit({ customerId: shop.id, result: 'PAYMENT' }).expect(422);
    await visit({ customerId: 999_999, result: 'CLOSED' }).expect(404);
    await visit({ customerId: shop.id, result: 'NO_ORDER', note: '  Эзэн байхгүй  ' }).expect(200);
    const after = (await visit({ customerId: shop.id, result: 'ORDERED' }).expect(200))
      .body as TodayJson;
    // The day's last visit of a store shows; both stay in the log.
    expect(after.stops.find((stop) => stop.customerId === shop.id)?.visit).toMatchObject({
      result: 'ORDERED',
    });
    expect(after.stops.find((stop) => stop.customerId === kiosk.id)?.visit).toBeNull();
    const log = await get<{ data: { result: string; note: string | null; userId: number }[] }>(
      '/rep-visits',
      admin,
      { userId: repId, from: today, to: today },
    );
    expect(log.data.map((row) => [row.result, row.note])).toEqual([
      ['ORDERED', null],
      ['NO_ORDER', 'Эзэн байхгүй'],
    ]);
    const summary = await get<{ userId: number; result: string; visits: number; stores: number }[]>(
      '/rep-visits/summary',
      admin,
      { userId: repId },
    );
    expect(summary).toEqual([
      expect.objectContaining({ result: 'NO_ORDER', visits: 1, stores: 1 }),
      expect.objectContaining({ result: 'ORDERED', visits: 1, stores: 1 }),
    ]);
    // The log is the office's.
    await http().get('/api/v1/rep-visits').set(bearer(rep)).expect(403);
  });
});
