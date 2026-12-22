import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
import type { Client } from 'pg';
import request from 'supertest';
import { StockCountParticipantsService } from '../../src/modules/inventory';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { inventoryApi, type WarehouseJson } from '../harness/inventory';

interface ParticipantJson {
  userId: number;
  name: string;
  came: boolean | null;
  rating: string | null;
  note: string | null;
  markedByName: string | null;
  products: number;
}
interface CountJson {
  id: number;
  participants: number;
  unmarked: number;
}

describe('stock counts: who is called and how they took part (ADR-0393)', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let keeperId: number;
  let keeper: string;
  let rep: string;
  let repId: number;
  let second: number;
  let third: number;
  let wh: WarehouseJson;
  let product: number;
  const http = () => request(app.getHttpServer());
  const base = '/api/v1/stock-counts';

  const create = async (participantIds?: number[]) =>
    (
      await http()
        .post(base)
        .set(bearer(keeper))
        .set(idempotency())
        .send({
          warehouseId: wh.id,
          scopeMode: 'SCANNED',
          ...(participantIds ? { participantIds } : {}),
        })
        .expect(201)
    ).body as CountJson;
  const list = async (id: number, token = keeper) =>
    (await http().get(`${base}/${id}/participants`).set(bearer(token)).expect(200))
      .body as ParticipantJson[];
  const put = (id: number, userIds: number[], token = keeper) =>
    http().put(`${base}/${id}/participants`).set(bearer(token)).send({ userIds });
  const mark = (id: number, marks: object[], token = keeper) =>
    http().put(`${base}/${id}/participants/marks`).set(bearer(token)).send({ marks });

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    const admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('SCP');
    const manager = await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [wh.id] });
    keeperId = manager.id;
    keeper = (await login(app, manager)).accessToken;
    const seller = await seedUser(app, { roles: ['SALES_REP'] });
    repId = seller.id;
    rep = (await login(app, seller)).accessToken;
    second = (await seedUser(app)).id;
    third = (await seedUser(app)).id;
    const catalog = catalogApi(app, admin);
    product = (
      await catalog.product({
        sku: '98701',
        name: 'Гурил СП',
        categoryId: await catalog.category('Гурил СП'),
        baseUomId: await catalog.uomId('PCS'),
      })
    ).id;
    await inventory.setHome(product, wh.id);
  });
  afterAll(async () => {
    await sql.end();
    await app.close();
  });

  it('calls people when the count is made, each once, and only who works here', async () => {
    const made = await create([repId, second, repId]);
    expect(made).toMatchObject({ participants: 2, unmarked: 2 });
    expect((await list(made.id)).map((row) => row.userId).sort((a, b) => a - b)).toEqual(
      [repId, second].sort((a, b) => a - b),
    );
    expect(await create()).toMatchObject({ participants: 0, unmarked: 0 });
    await http()
      .post(base)
      .set(bearer(keeper))
      .set(idempotency())
      .send({
        warehouseId: wh.id,
        scopeMode: 'SCANNED',
        participantIds: [99999999],
      })
      .expect(422);
  });

  it('marks who came and how they did, and shows it to them', async () => {
    const { id } = await create([repId, second, keeperId]);
    await mark(id, [{ userId: repId, came: true }]).expect(422);
    await mark(id, [{ userId: repId, came: true, rating: 'FAIR' }]).expect(422);
    await mark(id, [{ userId: third, came: true, rating: 'GOOD' }]).expect(404);
    await mark(id, [{ userId: keeperId, came: true, rating: 'GOOD' }]).expect(403);
    await mark(id, [{ userId: repId, came: false }], rep).expect(403);

    const marked = (
      await mark(id, [
        { userId: repId, came: true, rating: 'FAIR', note: 'Хоцорч ирсэн' },
        // A rating beside «Ирээгүй» says nothing and is dropped.
        { userId: second, came: false, rating: 'GOOD' },
      ]).expect(200)
    ).body as ParticipantJson[];
    const of = (userId: number) => marked.find((row) => row.userId === userId);
    expect(of(repId)).toMatchObject({ came: true, rating: 'FAIR', note: 'Хоцорч ирсэн' });
    expect(of(repId)?.markedByName).toBeTruthy();
    expect(of(second)).toMatchObject({ came: false, rating: null });
    expect(of(keeperId)).toMatchObject({ came: null, rating: null });

    const own = await http().get(`${base}/participation/mine`).set(bearer(rep)).expect(200);
    expect(own.body).toContainEqual(
      expect.objectContaining({
        stocktakeId: id,
        came: true,
        rating: 'FAIR',
        note: 'Хоцорч ирсэн',
      }),
    );
    // A mark may be changed; the audit keeps the old one.
    await mark(id, [{ userId: repId, came: true, rating: 'GOOD' }]).expect(200);
    const audited = await sql.query<{ before: { marks?: { rating: string }[] } }>(
      `SELECT before FROM audit_log
        WHERE entity = 'stocktakes' AND entity_id = $1 AND action = 'PARTICIPANTS'
        ORDER BY id DESC LIMIT 1`,
      [String(id)],
    );
    expect(audited.rows[0]?.before.marks?.[0]?.rating).toBe('FAIR');
  });

  it('changes the list later, and takes a person’s mark with them', async () => {
    const { id } = await create([repId, second]);
    await mark(id, [{ userId: second, came: false }]).expect(200);
    await put(id, [repId, third], rep).expect(403);
    const changed = (await put(id, [repId, third]).expect(200)).body as ParticipantJson[];
    expect(changed.map((row) => row.userId).sort((a, b) => a - b)).toEqual(
      [repId, third].sort((a, b) => a - b),
    );
    const back = (await put(id, [second]).expect(200)).body as ParticipantJson[];
    expect(back).toEqual([expect.objectContaining({ userId: second, came: null })]);
  });

  it('gives the KPI the counts that began in the days, never a cancelled one', async () => {
    const day = businessDate();
    const service = app.get(StockCountParticipantsService);
    const mine = async () =>
      (await service.attendance({ from: day, to: day })).filter((row) => row.userId === third);
    const before = (await mine()).length;
    const { id } = await create([third]);
    expect(await mine()).toHaveLength(before + 1);
    await mark(id, [{ userId: third, came: true, rating: 'GOOD' }]).expect(200);
    expect(await mine()).toContainEqual({ userId: third, day, came: true, rating: 'GOOD' });
    await http().post(`${base}/${id}/cancel`).set(bearer(keeper)).send({}).expect(200);
    expect(await mine()).toHaveLength(before);
    await mark(id, [{ userId: third, came: false }]).expect(409);
    expect(await service.attendance({ from: '2026-01-02', to: '2026-01-01' })).toEqual([]);
  });
});
