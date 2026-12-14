import type { NestExpressApplication } from '@nestjs/platform-express';
import { businessDate } from '@tugeel/shared/time';
import request from 'supertest';
import { createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { expectReconciled, inventoryApi, type WarehouseJson } from '../harness/inventory';
import { partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';
import { salesApi } from '../harness/sales';

interface ProblemJson {
  code: string;
  params?: Record<string, unknown>;
}
interface PipelineJson {
  id: number;
  stages: { id: number; name: string; archivedAt: string | null }[];
}
interface PlacesJson {
  warehouseLeft: string;
  hallLeft: string;
  moved: string;
  waiting: string;
  movable: string;
  hallEmpty: boolean;
  halls: { warehouseId: number; name: string }[];
  moves: {
    id: number;
    qty: string;
    state: 'WAITING' | 'MOVED' | 'CANCELLED';
    movedQty: string | null;
    orderId: number;
    orderNumber: string | null;
    transfers: { id: number; number: string }[];
  }[];
}

const ROLES = { VIEW: [], EDIT: [], MOVE: [] };
const NO_ROLES = { VIEW: [], MANAGE: [], ALL_ORDERS: [] };
const stageBody = (name: string, action: string) => ({
  name,
  action,
  printPickList: false,
  printDeliveryNote: false,
  roles: ROLES,
});

/**
 * ADR-0358 #3: «Заал руу шилжүүлэх» on an expiry record places an order on the hall's transfer
 * pipeline; the move is done at the TRANSFER stage's TR- transfer, at the picked quantity, and gone
 * with a cancelled order. The record's counts never change. Synthetic data only.
 */
describe('expiry warehouse-to-hall moves', () => {
  let app: NestExpressApplication;
  let admin: string;
  let wh: WarehouseJson;
  let store: WarehouseJson;
  let shelf: number;
  let milk: ProductJson;
  let pipeline: PipelineJson;
  const http = () => request(app.getHttpServer());
  const stage = (name: string) => {
    const found = pipeline.stages.find((entry) => entry.name === name && !entry.archivedAt);
    if (!found) throw new Error(`no stage ${name}`);
    return found;
  };
  const moveCard = (orderId: number, stageId: number) =>
    http()
      .post(`/api/v1/sales-orders/${orderId}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId });

  beforeAll(async () => {
    app = await createHttpApp();
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    wh = await inventory.warehouse('EMW1');
    store = await inventory.warehouse('EMS1', 'STORE');
    shelf = (await inventory.bin(wh.id, 'A-01-01')).id;
    const catalog = catalogApi(app, admin);
    milk = await catalog.product({
      sku: '8851',
      name: 'Сүү',
      categoryId: await catalog.category('Хугацаатай бараа'),
      baseUomId: await catalog.uomId('PCS'),
    });
    await inventory.setHome(milk.id, wh.id);
    const pricing = pricingApi(app, admin);
    await pricing.terms(milk.id, '1000', await pricing.profile('Хугацааны шилжүүлэг'), null);
    await http()
      .post('/api/v1/pricing/sale-ready')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [milk.id] })
      .expect(200);
    const created = await http()
      .post('/api/v1/adjustments')
      .set(bearer(admin))
      .set(idempotency())
      .send({
        warehouseId: wh.id,
        reason: 'SURPLUS',
        lines: [
          {
            productUnitId: unitOf(milk, 'PCS').id,
            enteredQty: '20',
            binId: shelf,
            unitCost: '700',
          },
        ],
      })
      .expect(201);
    const adjustment = (created.body as { id: number }).id;
    await http().post(`/api/v1/adjustments/${adjustment}/submit`).set(bearer(admin)).expect(200);
    await http()
      .post(`/api/v1/adjustments/${adjustment}/post`)
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(200);
    const boardId = (
      (
        await http()
          .post('/api/v1/sales-boards')
          .set(bearer(admin))
          .send({ name: 'Заал хугацаа' })
          .expect(201)
      ).body as { id: number }
    ).id;
    pipeline = (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({
          boardId,
          name: 'Агуулах ---> Заал',
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind: 'TRANSFER',
          transferWarehouseId: store.id,
          roles: NO_ROLES,
          stages: [
            stageBody('Худалдагчийн Захиалга', 'CONFIRM'),
            stageBody('Бэлдэх', 'PICK'),
            stageBody('Зааланд орсон', 'TRANSFER'),
          ],
        })
        .expect(201)
    ).body as PipelineJson;
    const hall = await partnersApi(app, admin).customer({ name: 'Заал-Х' });
    await http()
      .put(`/api/v1/pos/conversions/settings/${store.id}`)
      .set(bearer(admin))
      .send({
        pipelineId: pipeline.id,
        stageId: stage('Худалдагчийн Захиалга').id,
        customerId: hall.id,
      })
      .expect(200);
  });
  afterAll(async () => {
    await expectReconciled(app);
    await app.close();
  });

  const places = async (id: number) =>
    (await http().get(`/api/v1/expiry/items/${id}/places`).set(bearer(admin)).expect(200))
      .body as PlacesJson;
  const ask = (id: number, qty: string) =>
    http()
      .post(`/api/v1/expiry/items/${id}/moves`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ qty });

  it('orders, moves at the picked quantity and follows a cancel', async () => {
    const item = (
      await http()
        .post('/api/v1/expiry/items')
        .set(bearer(admin))
        .set(idempotency())
        .send({ productId: milk.id, expiryDate: businessDate(), qtyFloor: '0', qtyWarehouse: '8' })
        .expect(201)
    ).body as { id: number };

    // Nothing in the hall, 8 in the warehouse: the record asks for a move.
    expect(await places(item.id)).toMatchObject({
      warehouseLeft: '8',
      hallLeft: '0',
      movable: '8',
      hallEmpty: true,
      halls: [{ warehouseId: store.id }],
      moves: [],
    });
    expect(((await ask(item.id, '9').expect(422)).body as ProblemJson).code).toBe(
      'EXPIRY_MOVE_TOO_MUCH',
    );

    // 5 asked: one order on the hall's pipeline, noted with the record; the move waits.
    let now = (await ask(item.id, '5').expect(201)).body as PlacesJson;
    expect(now).toMatchObject({ waiting: '5', movable: '3', hallEmpty: false });
    const first = now.moves[0];
    expect(first).toMatchObject({ qty: '5', state: 'WAITING', movedQty: null, transfers: [] });
    const order = await salesApi(app, admin).get(first?.orderId ?? 0);
    expect(order).toMatchObject({
      stageName: 'Худалдагчийн Захиалга',
      note: `Хугацааны хяналт #${item.id}`,
    });
    expect(order.lines.map((line) => [line.productId, line.qty])).toEqual([[milk.id, '5']]);

    // The board picks 4 (one short) and moves the card into the hall: moved 4, with its TR-.
    await moveCard(order.id, stage('Бэлдэх').id).expect(200);
    await http()
      .post(`/api/v1/sales-orders/${order.id}/pick`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ lines: order.lines.map((line) => ({ lineId: line.id, qty: '4', binId: shelf })) })
      .expect(200);
    await moveCard(order.id, stage('Зааланд орсон').id).expect(200);
    now = await places(item.id);
    expect(now).toMatchObject({
      warehouseLeft: '4',
      hallLeft: '4',
      moved: '4',
      waiting: '0',
      movable: '4',
    });
    expect(now.moves[0]).toMatchObject({ state: 'MOVED', movedQty: '4' });
    expect(now.moves[0]?.transfers[0]?.number).toMatch(/^TR-/);

    // Another 2, then its order is cancelled on the board: the move is gone, nothing waits.
    now = (await ask(item.id, '2').expect(201)).body as PlacesJson;
    const second = now.moves[1];
    await http()
      .post(`/api/v1/sales-orders/${second?.orderId ?? 0}/cancel`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ reason: 'Туршилт' })
      .expect(200);
    now = await places(item.id);
    expect(now).toMatchObject({ waiting: '0', movable: '4', moved: '4' });
    expect(now.moves[1]).toMatchObject({ state: 'CANCELLED' });

    // The record's own counts never moved.
    const record = (
      await http().get(`/api/v1/expiry/items/${item.id}`).set(bearer(admin)).expect(200)
    ).body as { qtyFloor: string; qtyWarehouse: string };
    expect(record).toMatchObject({ qtyFloor: '0', qtyWarehouse: '8' });
  });
});
