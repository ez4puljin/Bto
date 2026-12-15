import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createHttpApp } from '../harness/apps';
import { bearer, login, type SeededUser, seedUser } from '../harness/identity';

/**
 * A punch pressed while the phone could not reach the server (ADR-0366): sent later under its own
 * key, dated by the time the phone measured since the press, checked at the place it was pressed,
 * kept in turn, marked for the office, and never counted twice. Synthetic data.
 */
describe('attendance punched without the server', () => {
  let app: NestExpressApplication;
  let hr: string;
  let keeper: SeededUser;
  let token: string;
  const http = () => request(app.getHttpServer());
  const SITE = { lat: '49.634500', lng: '100.162300' };
  /** About 1.1 km north of the site. */
  const OUTSIDE = { lat: '49.644500', lng: '100.162300' };

  const offline = (
    kind: 'IN' | 'OUT',
    elapsedMs: number,
    options: {
      key?: string;
      where?: { lat: string; lng: string };
      clock?: 'STEADY' | 'PHONE';
    } = {},
  ) =>
    http()
      .post('/api/v1/hr/attendance/punch/offline')
      .set(bearer(token))
      .set('Idempotency-Key', options.key ?? randomUUID())
      .send({
        kind,
        ...(options.where ?? SITE),
        accuracyM: 15,
        elapsedMs,
        clock: options.clock ?? 'STEADY',
      });

  interface Event {
    id: number;
    kind: 'IN' | 'OUT';
    at: string;
    source: string;
    offlineArrivedAt: string | null;
    offlineClock: 'STEADY' | 'PHONE' | null;
  }

  beforeAll(async () => {
    app = await createHttpApp();
    hr = (await login(app, await seedUser(app, { roles: ['HR'] }))).accessToken;
    keeper = await seedUser(app, { roles: ['WAREHOUSE'] });
    token = (await login(app, keeper)).accessToken;
    await http()
      .post('/api/v1/hr/work-sites')
      .set(bearer(hr))
      .send({ name: 'Оргил бөөний төв', ...SITE, radiusM: 150, branchId: null })
      .expect(201);
  });
  afterAll(async () => {
    await app.close();
  });

  it('dates the punch by the time since the press and marks it for the office', async () => {
    const before = Date.now();
    const key = randomUUID();
    const sent = await offline('IN', 120_000, { key }).expect(201);
    const event = sent.body as Event;
    expect(event).toMatchObject({ kind: 'IN', source: 'APP', offlineClock: 'STEADY' });
    const at = Date.parse(event.at);
    expect(at).toBeGreaterThanOrEqual(before - 120_000 - 1000);
    expect(at).toBeLessThanOrEqual(Date.now() - 120_000 + 1000);
    expect(Date.parse(event.offlineArrivedAt ?? '')).toBeGreaterThanOrEqual(before);

    // The same request again is answered by its key.
    const replay = await offline('IN', 120_000, { key }).expect(201);
    expect((replay.body as Event).id).toBe(event.id);
    // The same punch sent again later (its answer lost: the phone measures the time again and so
    // sends it under a new key): the event already there is the answer; nothing counts twice.
    const again = await offline('IN', 119_000).expect(201);
    expect((again.body as Event).id).toBe(event.id);

    const mine = (await http().get('/api/v1/hr/attendance/me').set(bearer(token)).expect(200))
      .body as { state: string; todayEvents: Event[] };
    expect(mine.state).toBe('IN');
    expect(mine.todayEvents).toHaveLength(1);
  });

  it('checks the place it was pressed at and keeps the day in turn', async () => {
    const outside = await offline('OUT', 60_000, { where: OUTSIDE }).expect(409);
    expect(outside.body).toMatchObject({ code: 'ATTENDANCE_OUT_OF_RANGE' });
    // An OUT before the day's IN would break the turns.
    const early = await offline('OUT', 600_000).expect(409);
    expect(early.body).toMatchObject({ code: 'ATTENDANCE_EVENT_ORDER' });
    const out = await offline('OUT', 60_000, { clock: 'PHONE' }).expect(201);
    expect(out.body).toMatchObject({ kind: 'OUT', offlineClock: 'PHONE' });
  });

  it('refuses a punch older than the limit, and a send without its key', async () => {
    const old = await offline('IN', 73 * 3600_000).expect(409);
    expect(old.body).toMatchObject({ code: 'ATTENDANCE_OFFLINE_TOO_OLD' });
    await http()
      .post('/api/v1/hr/attendance/punch/offline')
      .set(bearer(token))
      .send({ kind: 'IN', ...SITE, accuracyM: 15, elapsedMs: 1000, clock: 'STEADY' })
      .expect(400);
  });
});
