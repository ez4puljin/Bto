import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import sharp from 'sharp';
import request from 'supertest';
import { connectAs, createHttpApp, sqlStateOf } from '../harness/apps';
import { idempotency } from '../harness/catalog';
import { bearer, login, type SeededUser, seedUser } from '../harness/identity';

/**
 * Attendance of a person without a phone (ADR-0398): a colleague registers them with a photo from
 * the person's work site; it counts at once, HR confirms it or strikes it out. Synthetic data.
 */
describe('photo punches', () => {
  let app: NestExpressApplication;
  let migrator: Client;
  let hr: string;
  let phone: SeededUser;
  let phoneToken: string;
  let other: string;
  let person: SeededUser;
  let personToken: string;
  const SITE = { lat: '49.634500', lng: '100.162300' };
  const AWAY = { lat: '49.644500', lng: '100.162300' };
  const BASE = '/api/v1/hr/attendance/photo-punches';
  const http = () => request(app.getHttpServer());

  interface Punch {
    event: {
      id: number;
      userId: number;
      photoUrl: string | null;
      reviewedAt: string | null;
      deletedAt: string | null;
    };
    status: string;
  }

  const upload = async (token: string): Promise<number> => {
    const body = await sharp({
      create: { width: 600, height: 800, channels: 3, background: '#7a8b99' },
    })
      .jpeg()
      .toBuffer();
    const issued = (
      await http()
        .post('/api/v1/files/presign')
        .set(bearer(token))
        .send({ kind: 'hr.punch_upload', contentType: 'image/jpeg', sizeBytes: body.length })
        .expect(201)
    ).body as { fileId: number; uploadUrl: string };
    await http().put(issued.uploadUrl).set('Content-Type', 'image/jpeg').send(body).expect(204);
    return issued.fileId;
  };
  const register = async (
    kind: 'IN' | 'OUT',
    fields: { userId?: number; fileId?: number; where?: typeof SITE } = {},
  ) => {
    // Uploaded before the request below is begun: supertest shares the server between them.
    const fileId = fields.fileId ?? (await upload(phoneToken));
    return http()
      .post(BASE)
      .set(bearer(phoneToken))
      .set(idempotency())
      .send({
        userId: fields.userId ?? person.id,
        kind,
        ...(fields.where ?? SITE),
        accuracyM: 10,
        fileId,
      });
  };
  const stateOf = async () =>
    (
      (await http().get('/api/v1/hr/attendance/me').set(bearer(personToken)).expect(200)).body as {
        state: string | null;
      }
    ).state;
  const list = async (status: string) =>
    (await http().get(BASE).query({ status }).set(bearer(hr)).expect(200)).body as Punch[];
  const waiting = async () =>
    ((await http().get(`${BASE}/waiting`).set(bearer(hr)).expect(200)).body as { waiting: number })
      .waiting;

  beforeAll(async () => {
    app = await createHttpApp();
    migrator = await connectAs('migrator');
    hr = (await login(app, await seedUser(app, { roles: ['HR'] }))).accessToken;
    phone = await seedUser(app, { roles: ['WAREHOUSE'] });
    phoneToken = (await login(app, phone)).accessToken;
    other = (await login(app, await seedUser(app, { roles: ['WAREHOUSE'] }))).accessToken;
    person = await seedUser(app, { roles: ['WAREHOUSE'] });
    personToken = (await login(app, person)).accessToken;
    await http()
      .post('/api/v1/hr/work-sites')
      .set(bearer(hr))
      .send({ name: 'Зурагтай ирцийн байр', ...SITE, radiusM: 150, branchId: null })
      .expect(201);
  });
  afterAll(async () => {
    await migrator.end();
    await app.close();
  });

  it('refuses oneself, a phone away from the site, another’s upload and a wrong turn', async () => {
    expect((await register('IN', { userId: phone.id })).status).toBe(422);
    const away = await register('IN', { where: AWAY });
    expect(away.body).toMatchObject({ code: 'ATTENDANCE_OUT_OF_RANGE' });
    expect((await register('IN', { fileId: await upload(other) })).status).toBe(403);
    const turn = await register('OUT');
    expect(turn.body).toMatchObject({ code: 'ATTENDANCE_EVENT_ORDER' });
    expect(await stateOf()).toBeNull();
    expect(await waiting()).toBe(0);
  });

  it('counts at once with the photo, waits for HR and is confirmed once', async () => {
    const made = await register('IN');
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      status: 'PENDING',
      event: { userId: person.id, kind: 'IN', source: 'COLLEAGUE', reviewedAt: null },
    });
    const { event } = made.body as Punch;
    expect(event.photoUrl).not.toBeNull();
    await http()
      .get(event.photoUrl!)
      .expect(200)
      .expect('Content-Type', /image\/jpeg/);
    expect(await stateOf()).toBe('IN');
    const colleagues = (
      await http().get('/api/v1/hr/attendance/colleagues').set(bearer(phoneToken)).expect(200)
    ).body as { userId: number; state: string | null }[];
    expect(colleagues.find((one) => one.userId === person.id)?.state).toBe('IN');
    expect(colleagues.some((one) => one.userId === phone.id)).toBe(false);

    expect(await waiting()).toBe(1);
    await http().post(`${BASE}/${event.id}/confirm`).set(bearer(phoneToken)).expect(403);
    await http().get(BASE).set(bearer(phoneToken)).expect(403);
    const confirmed = await http().post(`${BASE}/${event.id}/confirm`).set(bearer(hr));
    expect(confirmed.body).toMatchObject({ status: 'CONFIRMED' });
    expect(await waiting()).toBe(0);
    expect((await list('CONFIRMED')).map((one) => one.event.id)).toEqual([event.id]);
  });

  it('strikes a rejected one out of the day; it cannot be confirmed afterwards', async () => {
    const { event } = (await register('OUT')).body as Punch;
    expect(await stateOf()).toBe('OUT');
    const rejected = await http()
      .post(`${BASE}/${event.id}/reject`)
      .set(bearer(hr))
      .send({ reason: 'Өөр хүн' });
    expect(rejected.body).toMatchObject({
      status: 'REJECTED',
      event: { deleteReason: 'Өөр хүн' },
    });
    expect(await stateOf()).toBe('IN');
    await http().post(`${BASE}/${event.id}/confirm`).set(bearer(hr)).expect(409);
    expect((await list('REJECTED')).map((one) => one.event.id)).toEqual([event.id]);
  });

  it('leaves an ordinary punch out of the review, and the app role unable to swap a photo', async () => {
    await http()
      .post('/api/v1/hr/attendance/punch')
      .set(bearer(phoneToken))
      .send({ kind: 'IN', ...SITE })
      .expect(201);
    const own = await migrator.query<{ id: number }>(
      `SELECT id FROM hr_attendance_events WHERE user_id = $1 AND business_date = $2`,
      [phone.id, businessDate()],
    );
    await http().post(`${BASE}/${own.rows[0]!.id}/confirm`).set(bearer(hr)).expect(404);
    const asApp = await connectAs('app');
    try {
      expect(
        await sqlStateOf(asApp.query('UPDATE hr_attendance_events SET photo_file_id = NULL')),
      ).toBe('42501');
    } finally {
      await asApp.end();
    }
  });
});
