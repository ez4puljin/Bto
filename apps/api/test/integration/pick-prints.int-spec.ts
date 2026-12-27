import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Client } from 'pg';
import request from 'supertest';
import { connectAs, createHttpApp } from '../harness/apps';
import { catalogApi, idempotency, type ProductJson, unitOf } from '../harness/catalog';
import { bearer, login, seedUser } from '../harness/identity';
import { inventoryApi, type WarehouseJson } from '../harness/inventory';
import { type CustomerJson, partnersApi } from '../harness/partners';
import { pricingApi } from '../harness/pricing';
import { orderBody, salesApi } from '../harness/sales';

interface StationJson {
  id: number;
  health: string;
  warehouses: { id: number; name: string }[];
}
interface ResultJson {
  jobs: { jobId: number; warehouseId: number; stationName: string; orderIds: number[] }[];
  left: { warehouseId: number; reason: string; orderIds: number[] }[];
}

/**
 * The board's pick lists on each warehouse's own 80 mm printer (ADR-0410): one printer a warehouse,
 * a warehouse's goods alone on its slips, what no printer takes left for the browser with its
 * reason, the printer's state from its bridge, and the warehouse lead's list. Synthetic data.
 */
describe('pick lists on the warehouses’ printers', () => {
  let app: NestExpressApplication;
  let sql: Client;
  let admin: string;
  let keeperA: string;
  let lead: string;
  let whA: WarehouseJson;
  let whB: WarehouseJson;
  let cola: ProductJson;
  let beer: ProductJson;
  let shop: CustomerJson;
  let pipelineId: number;
  let stageIds: number[];
  let stationA: { station: StationJson; key: string };
  let both: number;
  let onlyA: number;
  const http = () => request(app.getHttpServer());
  const pcs = (product: ProductJson) => unitOf(product, 'PCS').id;

  const station = async (name: string, warehouseIds: number[]) =>
    (
      await http()
        .post('/api/v1/printing/stations')
        .set(bearer(admin))
        .set(idempotency())
        .send({ name, kind: 'bridge', warehouseIds })
        .expect(201)
    ).body as { station: StationJson; key: string };
  const stations = async () =>
    (await http().get('/api/v1/printing/stations').set(bearer(admin)).expect(200))
      .body as StationJson[];
  const next = async (key: string, state?: string) => {
    const call = http()
      .get('/api/v1/print-bridge/next')
      .set('Authorization', `Bearer ${key}`)
      .set('X-Printer-Name', 'XP-80C');
    if (state) call.set('X-Printer-State', state);
    return (
      (await call.expect(200)).body as { job: { id: number; labels: number; data: string } | null }
    ).job;
  };
  /** The bridge called a moment ago, without the long wait of an empty queue. */
  const seen = (id: number, state: string | null) =>
    sql.query('UPDATE print_stations SET last_seen_at = now(), printer_state = $2 WHERE id = $1', [
      id,
      state,
    ]);
  const print = async (token: string, body: Record<string, unknown>) =>
    (
      await http()
        .post('/api/v1/printing/pick-lists')
        .set(bearer(token))
        .set(idempotency())
        .send(body)
        .expect(201)
    ).body as ResultJson;
  const order = async (lines: ProductJson[]) =>
    (
      await salesApi(app, admin).draft(
        orderBody(
          shop.id,
          lines.map((product) => ({ productUnitId: pcs(product), qty: '2' })),
          { pipelineId },
        ),
      )
    ).id;
  /** An order at the reserving stage: its warehouses have parts to pick. */
  const confirmed = async (lines: ProductJson[]) => {
    const id = await order(lines);
    await http()
      .post(`/api/v1/sales-orders/${id}/move`)
      .set(bearer(admin))
      .set(idempotency())
      .send({ stageId: stageIds[1] })
      .expect(200);
    return id;
  };
  const pipeline = async (boardId: number, name: string) =>
    (
      await http()
        .post('/api/v1/sales-pipelines')
        .set(bearer(admin))
        .send({
          boardId,
          name,
          visibility: 'PUBLIC',
          ownOrdersOnly: false,
          kind: 'SALES',
          roles: { VIEW: [], MANAGE: [], ALL_ORDERS: [] },
          stages: ['NONE', 'CONFIRM', 'PICK', 'SALE'].map((action, index) => ({
            name: `Шат ${index + 1}`,
            action,
            printPickList: false,
            printDeliveryNote: false,
            roles: { VIEW: [], EDIT: [], MOVE: [] },
          })),
        })
        .expect(201)
    ).body as { id: number; stages: { id: number }[] };

  beforeAll(async () => {
    app = await createHttpApp();
    sql = await connectAs('app');
    admin = (await login(app, await seedUser(app, { roles: ['ADMIN'] }))).accessToken;
    const inventory = inventoryApi(app, admin);
    whA = await inventory.warehouse('PPA');
    whB = await inventory.warehouse('PPB');
    const a = await seedUser(app, { roles: ['WAREHOUSE'], warehouseIds: [whA.id] });
    keeperA = (await login(app, a)).accessToken;
    const leadRole = (
      (
        await http()
          .post('/api/v1/roles')
          .set(bearer(admin))
          .send({
            name: 'Агуулахын ахлах PP',
            permissions: ['sales.orders.read', 'sales.boards.overview'],
          })
          .expect(201)
      ).body as { id: number }
    ).id;
    const leadUser = await seedUser(app, { roles: [], warehouseIds: [whA.id, whB.id] });
    await http()
      .patch(`/api/v1/users/${leadUser.id}`)
      .set(bearer(admin))
      .send({ roleIds: [leadRole] })
      .expect(200);
    lead = (await login(app, leadUser)).accessToken;

    const catalog = catalogApi(app, admin);
    const categoryId = await catalog.category('Падааны бараа');
    const baseUomId = await catalog.uomId('PCS');
    cola = await catalog.product({ sku: '7951', name: 'Падаан кола', categoryId, baseUomId });
    beer = await catalog.product({ sku: '7952', name: 'Падаан пиво', categoryId, baseUomId });
    await inventory.setHome(cola.id, whA.id);
    await inventory.setHome(beer.id, whB.id);
    const pricing = pricingApi(app, admin);
    const profile = await pricing.profile('Падаан: Ундаа');
    await pricing.terms(cola.id, '1000', profile, null);
    await pricing.terms(beer.id, '2000', profile, null);
    await http()
      .post('/api/v1/pricing/sale-ready')
      .set(bearer(admin))
      .set(idempotency())
      .send({ productIds: [cola.id, beer.id] })
      .expect(200);
    shop = await partnersApi(app, admin).customer({ name: 'Падааны дэлгүүр' });
    const boardId = (
      (
        await http()
          .post('/api/v1/sales-boards')
          .set(bearer(admin))
          .send({ name: 'Падаан' })
          .expect(201)
      ).body as { id: number }
    ).id;
    const made = await pipeline(boardId, 'Падааны борлуулалт');
    pipelineId = made.id;
    stageIds = made.stages.map((entry) => entry.id);
    both = await order([cola, beer]);
    onlyA = await order([cola]);
  });

  afterAll(async () => {
    await sql?.end();
    await app?.close();
  });

  it('leaves everything to the browser while no warehouse has a printer', async () => {
    const result = await print(admin, { orderIds: [both, onlyA] });
    expect(result.jobs).toEqual([]);
    expect(result.left).toHaveLength(2);
    expect(result.left).toContainEqual({
      warehouseId: whA.id,
      warehouseName: whA.name,
      reason: 'no_printer',
      orderIds: [both, onlyA],
    });
    expect(result.left).toContainEqual({
      warehouseId: whB.id,
      warehouseName: whB.name,
      reason: 'no_printer',
      orderIds: [both],
    });
  });

  it('gives a warehouse one printer; naming it on another moves it', async () => {
    const first = await station('Хоёр агуулах 80', [whA.id, whB.id]);
    expect(first.station.warehouses.map((one) => one.id).sort((a, b) => a - b)).toEqual(
      [whA.id, whB.id].sort((a, b) => a - b),
    );
    stationA = await station('А агуулах 80', [whA.id]);
    const list = await stations();
    expect(list.find((one) => one.id === first.station.id)?.warehouses).toEqual([
      { id: whB.id, name: whB.name },
    ]);
    expect(list.find((one) => one.id === stationA.station.id)).toMatchObject({
      health: 'offline',
      warehouses: [{ id: whA.id, name: whA.name }],
    });
    // Emptied, and an unknown warehouse refused.
    const emptied = await http()
      .put(`/api/v1/printing/stations/${first.station.id}`)
      .set(bearer(admin))
      .send({ warehouseIds: [] })
      .expect(200);
    expect(emptied.body).toMatchObject({ warehouses: [] });
    await http()
      .put(`/api/v1/printing/stations/${first.station.id}`)
      .set(bearer(admin))
      .send({ warehouseIds: [999_999] })
      .expect(422);
    // Any other change keeps them.
    const renamed = await http()
      .put(`/api/v1/printing/stations/${stationA.station.id}`)
      .set(bearer(admin))
      .send({ name: 'Архи 80 мм' })
      .expect(200);
    expect(renamed.body).toMatchObject({ name: 'Архи 80 мм', warehouses: [{ id: whA.id }] });
  });

  it('sends a warehouse’s part to its printer and leaves the others with why', async () => {
    // The bridge has not called yet.
    const early = await print(admin, { orderIds: [both] });
    expect(early.jobs).toEqual([]);
    expect(early.left.find((part) => part.warehouseId === whA.id)?.reason).toBe('not_ready');

    await seen(stationA.station.id, 'OK');
    const result = await print(admin, { orderIds: [both, onlyA] });
    expect(result.left).toEqual([
      { warehouseId: whB.id, warehouseName: whB.name, reason: 'no_printer', orderIds: [both] },
    ]);
    expect(result.jobs).toHaveLength(1);
    const [sent] = result.jobs;
    expect(sent).toMatchObject({
      warehouseId: whA.id,
      stationName: 'Архи 80 мм',
      orderIds: [both, onlyA],
    });
    // One job, a cut after each order's slip.
    const job = await next(stationA.key, 'OK');
    expect(job).toMatchObject({ id: sent?.jobId, labels: 2 });
    const bytes = Buffer.from(job?.data ?? '', 'base64');
    expect([...bytes.subarray(0, 2)]).toEqual([0x1b, 0x40]);
    expect(bytes.toString('latin1').split('\x1dVB\x00').length - 1).toBe(2);
    const status = async () =>
      (await http().get(`/api/v1/print-jobs/${sent?.jobId}`).set(bearer(admin)).expect(200)).body;
    expect(await status()).toMatchObject({ status: 'printing' });
    await http()
      .post(`/api/v1/print-bridge/jobs/${sent?.jobId}/done`)
      .set('Authorization', `Bearer ${stationA.key}`)
      .send({ ok: true })
      .expect(200);
    expect(await status()).toMatchObject({ status: 'done' });
  });

  it('sends nothing to a printer Windows finds off or out of paper', async () => {
    for (const [state, health] of [
      ['NO_PAPER', 'no_paper'],
      ['OFFLINE', 'printer_off'],
      ['MISSING', 'printer_off'],
      ['ERROR', 'printer_error'],
    ] as const) {
      await seen(stationA.station.id, state);
      expect((await stations()).find((one) => one.id === stationA.station.id)?.health).toBe(health);
      const result = await print(admin, { orderIds: [onlyA] });
      expect(result.jobs).toEqual([]);
      expect(result.left.map((part) => part.reason)).toEqual(['not_ready']);
    }
    // A bridge from before ADR-0410 does not say: its printer is taken for ready.
    await seen(stationA.station.id, null);
    expect((await print(admin, { orderIds: [onlyA] })).jobs).toHaveLength(1);
  });

  it('keeps to what the caller sees, and needs the right', async () => {
    await seen(stationA.station.id, 'OK');
    const mine = await print(keeperA, { orderIds: [both] });
    expect(mine.jobs.map((job) => job.warehouseId)).toEqual([whA.id]);
    expect(mine.left).toEqual([]);
    const cashier = (await login(app, await seedUser(app, { roles: ['POS_CASHIER'] }))).accessToken;
    await http()
      .post('/api/v1/printing/pick-lists')
      .set(bearer(cashier))
      .set(idempotency())
      .send({ orderIds: [both] })
      .expect(403);
    await http()
      .post('/api/v1/printing/pick-lists')
      .set(bearer(admin))
      .set(idempotency())
      .send({})
      .expect(422);
  });

  it('prints a batch’s sheet of each warehouse', async () => {
    await seen(stationA.station.id, 'OK');
    const orderIds = [await confirmed([cola, beer]), await confirmed([cola])];
    const created = await http()
      .post('/api/v1/sales-batches')
      .set(bearer(admin))
      .set(idempotency())
      .send({ orderIds })
      .expect(201);
    const batchId = (created.body as { id: number }).id;
    const result = await print(admin, { batchId });
    expect(result.jobs).toMatchObject([{ warehouseId: whA.id, orderIds: [] }]);
    expect(result.left).toMatchObject([
      { warehouseId: whB.id, reason: 'no_printer', orderIds: [] },
    ]);
    const one = await print(admin, { batchId, warehouseId: whB.id });
    expect(one.jobs).toEqual([]);
    expect(one.left.map((part) => part.warehouseId)).toEqual([whB.id]);
  });

  it('prints a sample the installer asks for with the bridge’s key', async () => {
    await http().post('/api/v1/print-bridge/test').expect(401);
    const made = (
      await http()
        .post('/api/v1/print-bridge/test')
        .set('Authorization', `Bearer ${stationA.key}`)
        .expect(201)
    ).body as { id: number; status: string; labels: number };
    expect(made).toMatchObject({ status: 'queued', labels: 1 });
  });

  it('shows the lead every warehouse’s printer and today’s slips', async () => {
    await seen(stationA.station.id, 'NO_PAPER');
    await http().get('/api/v1/printing/warehouses').set(bearer(keeperA)).expect(403);
    const rows = (await http().get('/api/v1/printing/warehouses').set(bearer(lead)).expect(200))
      .body as { warehouseId: number; health: string; printedToday: number }[];
    expect(rows.find((row) => row.warehouseId === whA.id)).toMatchObject({
      warehouseName: whA.name,
      stationName: 'Архи 80 мм',
      health: 'no_paper',
      printedToday: 2,
      failedToday: 0,
      lastPrintedAt: expect.any(String),
      lastSeenAt: expect.any(String),
    });
    expect(rows.find((row) => row.warehouseId === whB.id)).toMatchObject({
      stationName: null,
      health: 'none',
    });
    // Those with a printer stand first.
    expect(rows[0]?.warehouseId).toBe(whA.id);
  });
});
