import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { bearer, login, seedUser } from '../harness/identity';
import { inventoryApi, type WarehouseJson } from '../harness/inventory';

interface Made {
  device: { id: number; tokenHint: string };
  token: string;
}

/**
 * Door locks (ADR-0381): a device's token names its door; a confirmed movement document of the
 * door's warehouse opens it once, while fresh; every attempt is written down.
 */
describe('door locks', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let wh: WarehouseJson;
  let store: WarehouseJson;
  let other: WarehouseJson;
  let door: Made;
  const http = () => request(app.getHttpServer());
  const ask = (code: string, token = door.token) =>
    http().get('/api/door/verify').query({ code }).set('Authorization', `Bearer ${token}`);

  /** A transfer in the given state, shipped `hoursAgo` hours ago. */
  const transfer = async (
    number: string,
    status: 'REQUESTED' | 'RECEIVED' | 'CANCELLED',
    from: number,
    to: number,
    hoursAgo = 0,
    note: string | null = null,
  ) => {
    const shipped = status === 'RECEIVED';
    await sql.query(
      `INSERT INTO transfers (number, origin, source_warehouse_id, dest_warehouse_id, status, note,
                              requested_at, shipped_at, ship_date, received_at, receive_date,
                              cancelled_at)
       VALUES ($1, $2, $3, $4, $5, $6,
               CASE WHEN $5 = 'REQUESTED' THEN now() END,
               CASE WHEN $7 THEN now() - make_interval(hours => $8) END,
               CASE WHEN $7 THEN current_date END,
               CASE WHEN $7 THEN now() END,
               CASE WHEN $7 THEN current_date END,
               CASE WHEN $5 = 'CANCELLED' THEN now() END)`,
      [
        number,
        status === 'REQUESTED' ? 'REQUEST' : 'PUSH',
        from,
        to,
        status,
        note,
        shipped,
        hoursAgo,
      ],
    );
  };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('DOOR-WH');
    store = await inventory.warehouse('DOOR-ST', 'STORE');
    other = await inventory.warehouse('DOOR-OT');
    door = (
      await http()
        .post('/api/v1/door-locks')
        .set(bearer(admin))
        .send({ name: 'Агуулахын хаалга', warehouseId: wh.id, validHours: 24, openSeconds: 7 })
        .expect(201)
    ).body as Made;
  });
  afterAll(async () => {
    await sql.end();
    await app.close();
  });

  it('keeps only the token’s hash', async () => {
    expect(door.token).toMatch(/^door_[A-Za-z0-9_-]{32}$/);
    const { rows } = await sql.query<{ token_hash: string }>(
      'SELECT token_hash FROM door_devices WHERE id = $1',
      [door.device.id],
    );
    expect(rows[0]?.token_hash).toHaveLength(64);
    expect(rows[0]?.token_hash).not.toContain(door.token);
  });

  it('refuses a wrong token with 401', async () => {
    const answer = await ask('TR-X', 'door_wrong').expect(401);
    expect(answer.body).toEqual({ ok: false, reason: expect.any(String) });
  });

  it('opens once for a confirmed transfer of its warehouse', async () => {
    await transfer('TR-DOOR-000001', 'RECEIVED', wh.id, store.id);
    const first = await ask(' tr-door-000001 ').expect(200);
    expect(first.body).toEqual({ ok: true, doc: 'TR-DOOR-000001', sec: 7 });
    const again = await ask('TR-DOOR-000001').expect(200);
    expect(again.body).toMatchObject({ ok: false });
  });

  it('refuses unconfirmed, cancelled, unknown, other warehouse and stale documents', async () => {
    await transfer('TR-DOOR-000002', 'REQUESTED', store.id, wh.id);
    await transfer('TR-DOOR-000003', 'CANCELLED', wh.id, store.id);
    await transfer('TR-DOOR-000004', 'RECEIVED', other.id, store.id);
    await transfer('TR-DOOR-000005', 'RECEIVED', wh.id, store.id, 30);
    for (const code of [
      'TR-DOOR-000002',
      'TR-DOOR-000003',
      'TR-DOOR-404',
      'TR-DOOR-000004',
      'TR-DOOR-000005',
      '',
    ]) {
      const answer = await ask(code).expect(200);
      expect(answer.body).toMatchObject({ ok: false });
    }
    const { rows } = await sql.query<{ code: string; reason: string }>(
      `SELECT code, reason FROM door_access_log WHERE device_id = $1 AND NOT ok ORDER BY id`,
      [door.device.id],
    );
    expect(rows.map((row) => row.reason)).toEqual([
      'USED',
      'NOT_CONFIRMED',
      'CANCELLED',
      'NOT_FOUND',
      'OTHER_WAREHOUSE',
      'EXPIRED',
      'CODE_EMPTY',
    ]);
  });

  it('opens for a transfer order by its number, through its pushes', async () => {
    await transfer('TR-DOOR-000006', 'RECEIVED', wh.id, store.id, 1, '20261221_9001');
    const answer = await ask('20261221_9001').expect(200);
    expect(answer.body).toEqual({ ok: true, doc: '20261221_9001', sec: 7 });
  });

  it('stops a renewed token and an inactive door, and lists every attempt', async () => {
    const renewed = (
      await http().post(`/api/v1/door-locks/${door.device.id}/token`).set(bearer(admin)).expect(200)
    ).body as Made;
    await ask('TR-DOOR-000001').expect(401);
    await http()
      .patch(`/api/v1/door-locks/${door.device.id}`)
      .set(bearer(admin))
      .send({ name: 'Агуулахын хаалга', warehouseId: wh.id, active: false })
      .expect(200);
    await transfer('TR-DOOR-000007', 'RECEIVED', wh.id, store.id);
    const closed = await ask('TR-DOOR-000007', renewed.token).expect(200);
    expect(closed.body).toMatchObject({ ok: false });
    const log = await http()
      .get('/api/v1/door-locks/log')
      .query({ deviceId: door.device.id, ok: true })
      .set(bearer(admin))
      .expect(200);
    expect(
      (log.body as { data: { docNumber: string }[] }).data.map((row) => row.docNumber),
    ).toEqual(['20261221_9001', 'TR-DOOR-000001']);
  });
});
